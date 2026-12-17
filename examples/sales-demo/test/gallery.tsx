// 边界场景截图页，只在开发时用：pnpm dev 后打开 http://localhost:5181/test/gallery.html#single
// 用的是真实的看板界面和样式，数据来自 packages/react/test/scenarios.ts（和单元测试同一份）。左侧目录切换场景，?theme=dark 看深色。
// 改动只留在内存里，刷新就恢复。
import { createRoot } from 'react-dom/client';
import { createEngine } from '@litebi/core';
import { LiteBI } from '@litebi/react';
import '@litebi/react/styles.css';
import { createScenarioSource, edgeConfig } from '../../../packages/react/test/scenarios';

const theme = (new URLSearchParams(location.search).get('theme') ?? 'auto') as 'auto' | 'light' | 'dark';
const engine = await createEngine({ config: edgeConfig, source: createScenarioSource(), layout: { sidebar: true, assistant: false } }, decodeURIComponent(location.hash.slice(1)) || 'single');
Object.assign(window, { litebi: engine });
createRoot(document.getElementById('root')!).render(<LiteBI engine={engine} brand="数据可视化" tag="边界场景" theme={theme} />);
