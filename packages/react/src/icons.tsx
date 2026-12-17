// 线性图标，自绘，不依赖图标库
const P = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" aria-hidden="true"><path d={d} /></svg>;
export const Icon = {
  menu: () => <P d="M2 4h12M2 8h12M2 12h12" />,
  theme: () => <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.8" /><path d="M8 2.2a5.8 5.8 0 0 1 0 11.6z" fill="currentColor" /></svg>,
  star: () => <P d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" />,
  reload: () => <P d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.8v3h-3" />,
  full: () => <P d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />,
  share: () => <P d="M8 10V2M5 5l3-3 3 3M3.5 8v5.5h9V8" />,
  close: () => <P d="M4 4l8 8M12 4l-8 8" />,
  undo: () => <P d="M5 3L2 6l3 3M2 6h7.5a4 4 0 0 1 0 8H7" />,
  redo: () => <P d="M11 3l3 3-3 3M14 6H6.5a4 4 0 0 0 0 8H9" />,
  info: () => <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" /><path d="M8 7.2v4" /><circle cx="8" cy="4.9" r=".5" fill="currentColor" /></svg>,
  edit: () => <P d="M10.8 2.6l2.6 2.6-7.7 7.7-3.2.6.6-3.2zM9.4 4l2.6 2.6" />,
  data: () => <P d="M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" />,
  history: () => <P d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8M2.4 2.2v3h3M8 5.2v3l2.2 1.5" />,
  spark: () => <P d="M8 1.5l1.6 4.2L14 7.3l-4.4 1.6L8 13.5 6.4 8.9 2 7.3l4.4-1.6z" />,
  more: () => <svg viewBox="0 0 16 16" className="dots" aria-hidden="true"><circle cx="8" cy="3.5" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="8" cy="12.5" r="1.2" /></svg>
};
