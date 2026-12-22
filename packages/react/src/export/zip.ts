// 把几个文件打成一个 zip（xlsx 就是 zip）。边生成边压缩，几十 MB 的内容不用整份放在内存里。
// 浏览器有 CompressionStream 就压缩，没有（老版本）就原样存放，文件大一些但一样能打开。
import { breathe, type Job } from './job';

export interface ZipEntry { name: string; /** 内容，可以分块给出 */ data: string | Iterable<string> | AsyncIterable<string> }

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = (b: Uint8Array, c: number) => { for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return c; };

function deflater(): CompressionStream | null {
  try { return typeof CompressionStream === 'undefined' ? null : new CompressionStream('deflate-raw'); } catch { return null; }
}
/** 压缩一个文件，返回压缩后的内容和校验值 */
async function pack(e: ZipEntry, raw: boolean, j?: Job) {
  const cs = raw ? null : deflater(), enc = new TextEncoder(), parts: Uint8Array<ArrayBuffer>[] = [];
  const w = cs?.writable.getWriter(), out = cs ? new Response(cs.readable).blob() : null;
  let sum = 0xffffffff, size = 0;
  out?.catch(() => {});
  try {
    for await (const s of typeof e.data === 'string' ? [e.data] : e.data) {
      const b = enc.encode(s);
      sum = crc(b, sum); size += b.length;
      if (w) await w.write(b); else parts.push(b);
      await breathe(j);
    }
    await w?.close();
  } catch (err) { w?.abort(err).catch(() => {}); throw err; }
  const body = out ? await out : new Blob(parts);
  return { body, crc: (sum ^ 0xffffffff) >>> 0, size, method: cs ? 8 : 0 };
}

const pad = (n: number, len: number) => Array.from({ length: len }, (_, i) => (n >>> (8 * i)) & 255);
const u16 = (n: number) => pad(n, 2), u32 = (n: number) => pad(n, 4);

/** store：不压缩（测试用，以及浏览器不支持压缩时） */
export async function zip(files: ZipEntry[], type: string, o: { job?: Job; store?: boolean; now?: Date } = {}): Promise<Blob> {
  const t = o.now ?? new Date(), time = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1), date = ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
  const out: BlobPart[] = [], dir: Uint8Array<ArrayBuffer>[] = [], enc = new TextEncoder();
  let at = 0;
  for (const f of files) {
    const name = enc.encode(f.name), p = await pack(f, !!o.store, o.job);
    // 0x0800：文件名是 UTF-8
    const meta = [...u16(20), ...u16(0x0800), ...u16(p.method), ...u16(time), ...u16(date), ...u32(p.crc), ...u32(p.body.size), ...u32(p.size), ...u16(name.length), ...u16(0)];
    const head = Uint8Array.from([0x50, 0x4b, 3, 4, ...meta, ...name]);
    out.push(head, p.body);
    dir.push(Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(20), ...meta, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at), ...name]));
    at += head.length + p.body.size;
  }
  const len = dir.reduce((s, d) => s + d.length, 0);
  return new Blob([...out, ...dir, Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(len), ...u32(at), 0, 0])], { type });
}
