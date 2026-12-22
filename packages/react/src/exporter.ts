// 导出的入口：内核的 export_widget / export_dashboard 命令通过这里存成文件或打开打印窗口。
// 真正干活的代码在 export/ 下，用到时才加载，不拖慢打开看板。下载方式可由接入方替换。
import { BIError, type Engine, type ExportResult, type Host, type WidgetDef } from '@anbi/core';
import { startJob, type Job } from './export/job';
import { load } from './load';

export type Download = (filename: string, blob: Blob) => Promise<void>;

const browserDownload: Download = async (filename, blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // 几十 MB 的文件写盘要一会儿，过早收回地址会下载失败
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};

interface HostOptions { toast(m: string): void; download?: Download; root?: Element | null }
export function createHost(e: Engine, o: HostOptions): Host {
  const dl = o.download ?? browserDownload;
  let busy = false;
  /** 同时只做一个：两个大文件一起生成时谁都快不了，两个打印窗口也会互相盖掉 */
  const once = async (title: string, fn: (j: Job) => Promise<ExportResult>): Promise<ExportResult> => {
    if (busy) throw new BIError('上一个导出还没做完，请等它完成或者先取消');
    busy = true;
    const j = startJob(o.root, title);
    try {
      const r = await fn(j);
      if (r.note) o.toast(r.note);
      return r;
    } finally { j.end(); busy = false; }
  };
  return {
    save: (w: WidgetDef, format, rows) => once(`正在导出「${w.title}」${rows ? '的明细' : ''}`, async j => {
      if (format === 'png') return (await load(import('./export/image'))).saveImage(e, w, { dl, job: j });
      return (await load(import('./export/files'))).saveWidget(e, w, format, { dl, job: j }, rows);
    }),
    saveBoard: (format, p) => once(format === 'pdf' ? '正在准备打印' : `正在导出「${e.board().title}」`, async j => {
      if (format === 'pdf') return (await load(import('./export/pages'))).printBoard(e, { portrait: p?.portrait, job: j });
      return (await load(import('./export/files'))).saveBook(e, { dl, job: j });
    })
  };
}
