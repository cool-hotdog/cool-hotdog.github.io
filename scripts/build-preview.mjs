// 开发环境的页面：只有 /practice/，接口走同一个地址，不计入访问统计。由 wrangler.preview.jsonc 调用。
import fs from 'node:fs/promises';
import path from 'node:path';
import { renderPractice } from '../site/practice.mjs';
import { statsHead } from '../site/stats.mjs';

const root = path.join(import.meta.dirname, '..'), out = path.join(root, '.local/preview');
await fs.rm(out, { recursive: true, force: true });
// 暂时关停（2026-12-25）：开发环境也不生成练习页，只留一个 404 页。恢复时删掉这一段
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, '404.html'), '<!doctype html><meta charset="utf-8"><title>404</title>404');
console.log('练习页已关停，未生成页面');
process.exit(0);
await fs.cp(path.join(root, 'site/assets'), path.join(out, 'assets'), { recursive: true });
const file = path.join(out, 'assets/practice/config.json');
await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), apiBase: 'same-origin' }));
const branch = (process.env.WORKERS_CI_BRANCH || '本地').replace(/[<>&"]/g, '');
const html = renderPractice().replace(statsHead, '').replace('<title>', '<title>[开发] ')
  .replace(/<body[^>]*>/, m => `${m}<div style="background:#c33;color:#fff;text-align:center;font-size:13px;padding:4px">开发环境（${branch}）：题目和额度与正式网站分开</div>`);
await fs.mkdir(path.join(out, 'practice'), { recursive: true });
await fs.writeFile(path.join(out, 'practice/index.html'), html);
await fs.writeFile(path.join(out, 'index.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/practice/"><title>开发环境</title>');
console.log('开发环境页面已生成');
