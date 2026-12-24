// /practice/：课件练习页。交互逻辑在 site/assets/practice/。
import { renderStats, statsHead } from './stats.mjs';
import { SCAN_HOURLY, SCAN_PAGES } from './assets/practice/scan.js';

const count = [5, 10, 20, 30].map(n => `<option value="${n}"></option>`).join('');
const level = [['低阶', '低阶（考察基础概念）'], ['高阶', '高阶（考察推导）'], ['混合', '混合']]
  .map(([v, label], i) => `<label><input type="radio" name="level" value="${v}"${i === 0 ? ' checked' : ''}> ${label}</label>`).join('');

export function renderPractice() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>AI出题练习 · James Liang</title><link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="/assets/vendor/katex/katex.min.css"><link rel="stylesheet" href="/assets/practice/practice.css"><script src="/assets/theme-init.js"></script><script src="/assets/vendor/katex/katex.min.js" defer></script><script src="/assets/vendor/katex/auto-render.min.js" defer></script><script type="module" src="/assets/practice/app.js"></script>${statsHead}</head><body><header class="site-header"><a class="brand" href="/" aria-label="James Liang · Home"><span class="brand-mark">j<span>.</span></span><span class="brand-name">James Liang<span>COOL HOTDOG</span></span></a><nav aria-label="主导航"><a href="/">首页</a><a href="/notes/">公开笔记</a><a href="/practice/" aria-current="page">AI出题练习</a></nav><div class="header-tools"><button class="theme-toggle" aria-label="切换主题" title="切换主题">◐</button></div></header><main class="site-main"><div class="practice">
<h1>AI出题练习</h1>
<p>上传课件、笔记或往年题，生成不定项选择题，即时批改，可溯源解析</p>
<p class="meta">除了用于判断题目领域，您上传的文件将不会有其他用途。AI生成的题目有可能用于改进用户体验和学术研究</p>

<section class="card"><h2>1. 上传资料</h2>
<label class="drop" id="drop">点击选择或拖入文件（可多选）：PDF、Word、PPT、Markdown、txt<br><span class="meta">单个不超过 200 MB，合计不超过 300 MB。老格式 .doc、.ppt 请先另存为 .docx、.pptx 或 PDF。笔记和试卷会按段落、题号切开；PDF 里的扫描页会发给百度飞桨识别版面，每份最多识别 ${SCAN_PAGES} 页，同一网络每小时最多 ${SCAN_HOURLY} 页，超出的按空白行切割</span><input id="files" type="file" accept=".pdf,.docx,.pptx,.md,.markdown,.txt,application/pdf" multiple></label>
<p class="meta" id="file-status" role="status">还没有选择文件。</p><div id="file-list"></div></section>

<section class="card"><h2>2. 出题设置</h2>
<div class="choices"><label>题目数量（1–30） <input id="count" type="number" inputmode="numeric" step="1" required min="1" max="30" value="10" list="counts"></label><datalist id="counts">${count}</datalist></div>
<div class="choices" role="radiogroup" aria-label="层级">${level}</div>
<div class="actions"><button id="start" class="button" type="button" disabled>生成题目</button><button id="stop" class="plain" type="button" disabled>停止</button></div>
<p class="meta">通过一道显示一道，可以边出边做</p>
<p id="run-status" role="status"></p></section>

<p class="meta">AI生成仅供参考，以实际课件为准</p>

<section id="results" hidden><div class="scorebar"><strong id="score"></strong><span class="tools"><button id="download" class="plain" type="button" disabled>下载题目</button> <button id="submit-all" class="plain" type="button">提交全部已作答</button></span></div><div id="questions"></div></section>
</div></main><footer class="site-footer"><a class="footer-name" href="/">James Liang <span>© 2026</span></a><span>AI出题练习 · 练习版</span><div><a href="/notes/">公开笔记</a></div>${renderStats('zh')}</footer><script src="/assets/site.js" defer></script></body></html>`;
}
