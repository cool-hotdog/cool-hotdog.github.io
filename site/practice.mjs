// /practice/：课件练习页。交互逻辑在 site/assets/practice/。
import { renderStats, statsHead } from './stats.mjs';

const count = [5, 10, 20, 30].map(n => `<option value="${n}"></option>`).join('');
const level = [['低阶', '低阶（一步可判）'], ['高阶', '高阶（需要推理）'], ['混合', '混合']]
  .map(([v, label], i) => `<label><input type="radio" name="level" value="${v}"${i === 0 ? ' checked' : ''}> ${label}</label>`).join('');

export function renderPractice() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>课件练习 · James Liang</title><link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="/assets/vendor/katex/katex.min.css"><link rel="stylesheet" href="/assets/practice/practice.css"><script src="/assets/theme-init.js"></script><script src="/assets/vendor/katex/katex.min.js" defer></script><script src="/assets/vendor/katex/auto-render.min.js" defer></script><script type="module" src="/assets/practice/app.js"></script>${statsHead}</head><body><header class="site-header"><a class="brand" href="/" aria-label="James Liang · Home"><span class="brand-mark">j<span>.</span></span><span class="brand-name">James Liang<span>COOL HOTDOG</span></span></a><nav aria-label="主导航"><a href="/">首页</a><a href="/notes/">公开笔记</a><a href="/practice/" aria-current="page">课件练习</a></nav><div class="header-tools"><button class="theme-toggle" aria-label="切换主题" title="切换主题">◐</button></div></header><main class="site-main"><div class="practice">
<h1>课件练习</h1>
<p>上传课件 PDF，选题量和层级，生成不定项选择题，做完当场批改。</p>
<p class="meta">题目由 AI 生成、经模型核验，<strong>未经人工审核</strong>，发现问题以课件为准。课件文件留在你的浏览器里，只有出题用到的页面图片会发送给 ComputeMart 模型服务。</p>

<section class="card"><h2>1. 访问码</h2>
<div id="code-row"><input id="code" type="password" autocomplete="off" placeholder="输入访问码"></div>
<details id="own"><summary class="meta">使用自己的 API Key</summary><p><input id="own-key" type="password" autocomplete="off" placeholder="ComputeMart API Key"></p><p class="meta">Key 只用于从你的浏览器直接请求模型服务，本页不保存。</p></details></section>

<section class="card"><h2>2. 上传课件</h2>
<label class="drop" id="drop">点击选择或拖入 PDF（可多选）<br><span class="meta">单个不超过 200 MB，合计不超过 300 MB；PPT 请先另存为 PDF</span><input id="files" type="file" accept="application/pdf,.pdf" multiple></label>
<p class="meta" id="file-status" role="status">还没有选择文件。</p></section>

<section class="card"><h2>3. 出题设置</h2>
<div class="choices"><label>题目数量（1–50） <input id="count" type="number" min="1" max="50" value="10" list="counts"></label><datalist id="counts">${count}</datalist></div>
<div class="choices" role="radiogroup" aria-label="层级">${level}</div>
<div class="actions"><button id="start" class="button" type="button" disabled>生成题目</button><button id="stop" class="plain" type="button" hidden>停止</button><button id="restore" class="plain" type="button" hidden></button></div>
<p class="meta">通过一道显示一道，可以边出边做。参考速度：5 道低阶约 1–2 分钟，高阶约 4 分钟。</p>
<p id="run-status" role="status"></p></section>

<section id="results" hidden><div class="scorebar"><strong id="score"></strong><button id="submit-all" class="plain" type="button">提交全部已作答</button></div><div id="questions"></div></section>
</div></main><footer class="site-footer"><a class="footer-name" href="/">James Liang <span>© 2026</span></a><span>课件练习 · 练习版</span><div><a href="/notes/">公开笔记</a></div>${renderStats('zh')}</footer><script src="/assets/site.js" defer></script></body></html>`;
}
