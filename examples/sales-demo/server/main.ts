// 启动：一个 Node 进程同时提供页面（dist/）和接口（/api）。
//   pnpm build && pnpm start                     演示模式：SQLite 文件、模拟数仓、不用登录
//   ANBI_MODE=production node dist-server/main.js   生产模式：MySQL、StarRocks、公司登录，变量见 deploy/env.example
//   node dist-server/main.js schema mysql        只打印建表语句（mysql 或 sqlite），给 DBA 手工执行
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schemaSql, serve } from '@anbi/server';
import { createDemoApp } from './app';
import { createProductionApp } from './production';

if (process.argv[2] === 'schema') {
  const d = process.argv[3] ?? 'mysql';
  if (d !== 'mysql' && d !== 'sqlite') { console.error('用法：main.js schema <mysql|sqlite>'); process.exit(1); }
  console.log(schemaSql(d));
  process.exit(0);
}
// 当前目录有 .env.local 时读进来（已经设置的环境变量优先）
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

const { env } = process, production = env.ANBI_MODE === 'production';
if (env.ANBI_MODE && !production && env.ANBI_MODE !== 'demo') { console.error(`ANBI_MODE 只能是 production 或 demo，现在是 ${env.ANBI_MODE}`); process.exit(1); }
const app = await (production ? createProductionApp(env) : createDemoApp({ db: env.ANBI_DB ?? '.data/anbi.db' }).then(a => ({ ...a, base: '/', embedHosts: [] }))).catch((e: Error) => { console.error(e.message); process.exit(1); });
const http = await serve({
  api: app.api, port: Number(env.PORT ?? 8080), base: app.base, embedHosts: app.embedHosts, frame: (env.ANBI_FRAME ?? '').split(/\s+/).filter(Boolean), drain: Number(env.ANBI_DRAIN_MS ?? (production ? 5000 : 0)),
  // 页面默认取 dist-server 旁边的 dist，从哪个目录启动都一样
  root: resolve(env.ANBI_STATIC ?? fileURLToPath(new URL('../dist', import.meta.url)))
}).catch((e: Error) => { console.error(`启动失败：${e.message}`); process.exit(1); });
console.log(`ANBI 已启动（${production ? '生产模式' : '演示模式：不用登录，谁都能换身份，不要对外开放'}）：http://localhost:${http.port}${app.base}`);

let asked = false;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => {
  // 按第二次就立刻退出
  if (asked) process.exit(1);
  asked = true;
  http.stop().then(() => app.close()).then(() => process.exit(0), e => { console.error(e); process.exit(1); });
});
