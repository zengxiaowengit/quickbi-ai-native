import { existsSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// 服务端的环境变量（模型、数据库文件等）写在 .env.local 里，见 .env.example；已经设置的环境变量优先
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

/** 开发时把示例服务端挂在 /api 下：配置库存在 .data/litebi.db，改服务端代码后重启 dev 生效 */
function litebiApi(): Plugin {
  return {
    name: 'litebi-api',
    configureServer(server) {
      let app: Promise<{ api(req: unknown, res: unknown, path?: string): Promise<void> }> | undefined;
      const load = () => (app ??= server.ssrLoadModule('/server/app.ts').then(m => m.createDemoApp({ db: process.env.LITEBI_DB ?? '.data/litebi.db', latency: 120 })));
      server.middlewares.use('/api', (req, res) => {
        load().then(a => a.api(req, res, req.url)).catch(e => {
          console.error(e);
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ message: `服务端启动失败：${(e as Error).message}` }));
        });
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), litebiApi()],
  base: './',
  server: { port: 5181 },
  // 服务端构建（pnpm build 的第二步）把工作区里的包一起打进去，只依赖 Node 自带模块
  ssr: { noExternal: [/^@litebi\//] },
  build: {
    // ECharts 单独一块约 640 KB（gzip 约 214 KB），已经按需引入了图表类型
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // 图表库和 React 单独成块，业务代码更新时浏览器缓存还能用
        codeSplitting: {
          groups: [
            { name: 'echarts', test: /node_modules[\\/](echarts|zrender)[\\/]/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }
          ]
        }
      }
    }
  }
});
