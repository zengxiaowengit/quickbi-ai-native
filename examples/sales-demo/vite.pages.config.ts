// 在线预览（GitHub Pages）：打包成纯静态文件，不需要服务器。演示服务端跑在浏览器里，见 pages/worker.ts。
//   pnpm pages        打包到 examples/sales-demo/dist-pages
//   pnpm pages:dev    本地看，http://localhost:5182
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const at = (f: string) => fileURLToPath(new URL(`./pages/node/${f}.ts`, import.meta.url));
const node = { 'node:sqlite': at('sqlite'), 'node:crypto': at('crypto'), ...Object.fromEntries(['fs/promises', 'fs', 'http', 'path', 'util', 'zlib', 'async_hooks'].map(m => [`node:${m}`, at('other')])) };
/** 预览里没有配置模型，两个模型适配器用不到，不打进去 */
const agents = { '@anbi/ai/claude': at('agents'), '@anbi/ai/openai': at('agents') };
/** 换成预览的入口，它会先准备好浏览器里的服务端 */
const entry: Plugin = { name: 'anbi-pages', transformIndexHtml: { order: 'pre', handler: html => html.replace('./src/main.tsx', './pages/main.ts').replace('ANBI · 示例', 'ANBI · 在线预览') } };

export default defineConfig({
  mode: 'pages', plugins: [react(), entry], base: './',
  resolve: { alias: { ...node, ...agents } }, define: { __BUILD__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 8) ?? 'dev') },
  server: { port: 5182 }, preview: { port: 5182 },
  // 服务端要打成一个文件：拆开后别的文件会反过来引用入口，Safari 会把入口再执行一份，数据库就没准备好
  worker: { format: 'es', rolldownOptions: { output: { codeSplitting: false } } },
  optimizeDeps: { exclude: ['sql.js'] },
  build: { outDir: 'dist-pages', target: 'es2022', chunkSizeWarningLimit: 900 }
});
