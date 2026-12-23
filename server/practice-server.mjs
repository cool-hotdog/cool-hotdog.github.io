// 课件练习后端：Key 只在这里。提示词在服务端拼，浏览器只能传页面图片和出题参数。
// 出题、核验耗时长，做成任务 + 轮询；没人再来取结果的任务自动中止。
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as core from '../site/assets/practice/core.js';

export const ROLES = {
  gen: { model: 'doubao-seed-2.1-pro', thinking: false, max_tokens: 4000, concurrency: 4 },
  review: { model: 'doubao-seed-2.1-pro', thinking: true, effort: 'low', max_tokens: 4000, concurrency: 6 },
  blind: { model: 'deepseek-v4-flash', thinking: true, max_tokens: 16000, concurrency: 6 },
};

const MB = 1024 * 1024;
const IMAGE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

class Bad extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const need = (ok, message) => { if (!ok) throw new Bad(message); };
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

function checkPages(pages, max) {
  need(Array.isArray(pages) && pages.length >= 1 && pages.length <= max, '页面数量不对');
  for (const p of pages) {
    need(Number.isInteger(p?.no) && p.no > 0 && p.no < 100000, '页号不对');
    need(typeof p.image === 'string' && p.image.length <= 0.6 * MB && IMAGE.test(p.image), '页面图片不对');
  }
}

const pageParts = pages => pages.flatMap(p => [
  { type: 'text', text: `【第 ${p.no} 页】` },
  { type: 'image_url', image_url: { url: p.image } },
]);

export function createServer({ apiKey, baseUrl = 'https://finlab.pku.edu.cn/computemart/v1', origins = ['https://cool-hotdog.github.io'],
  dailyTokens = 1_500_000, hourlyPerIp = 200, maxJobs = 60, idleMs = 180000, stateFile, fetch, wait } = {}) {
  const call = core.createClient({ baseUrl, apiKey, roles: ROLES, fetch, wait });
  const highCall = core.createClient({ baseUrl, apiKey, roles: { ...ROLES, gen: { ...ROLES.gen, max_tokens: 8000 } }, fetch, wait });
  const jobs = new Map();
  const hits = new Map();
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  let spent = { day: today(), tokens: 0 };
  if (stateFile) try { spent = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* 首次启动 */ }
  const budgetLeft = () => {
    if (spent.day !== today()) spent = { day: today(), tokens: 0 };
    return dailyTokens - spent.tokens;
  };
  const meter = job => tokens => {
    budgetLeft();
    spent.tokens += tokens;
    job.tokens += tokens;
    if (stateFile) fs.writeFile(stateFile, JSON.stringify(spent), () => {});
  };

  const tasks = {
    async gen({ level, n, avoid = [], pages }, options) {
      need(['低阶', '高阶', '混合'].includes(level), '层级不对');
      need(Number.isInteger(n) && n >= 1 && n <= 4, '题量不对');
      need(Array.isArray(avoid) && avoid.length <= 30 && avoid.every(t => text(t, 60)), '考点列表不对');
      checkPages(pages, core.PAGES_PER_CHUNK);
      return async () => {
        const reply = await (level === '高阶' ? highCall : call)('gen', [...pageParts(pages), { type: 'text', text: core.genPrompt(n, level, avoid) }], options);
        const valid = new Set(pages.map(p => p.no));
        const questions = (Array.isArray(reply.questions) ? reply.questions : []).filter(q => !core.checkShape(q, valid));
        return {
          questions: questions.map(q => ({
            topic: String(q.topic || '').slice(0, 60), summary: String(q.summary || ''), stem: String(q.stem), pages: q.pages,
            options: core.shuffled(q.options).map(o => ({ id: o.id, content: String(o.content), isCorrect: o.isCorrect, explanation: String(o.explanation) })),
          })),
        };
      };
    },
    async verify({ level, question: q, pages }, options) {
      need(['低阶', '高阶', '混合'].includes(level), '层级不对');
      need(text(q?.stem, 4000), '题干不对');
      need(Array.isArray(q.options) && q.options.map(o => o?.id).join('') === core.LETTERS
        && q.options.every(o => text(o.content, 2000) && text(o.explanation, 4000) && typeof o.isCorrect === 'boolean'), '选项不对');
      checkPages(pages, 6);
      return async () => {
        const [blind, review] = await Promise.all([
          call('blind', core.blindPrompt(core.publicText(q, q.options, false)), options),
          call('review', [...pageParts(pages), { type: 'text', text: core.reviewPrompt(core.publicText(q, q.options, true), level) }], options),
        ]);
        return { bad: core.judge(q.options, blind, review, level) };
      };
    },
  };

  function limitIp(ip) {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(t => now - t < 3600000);
    if (list.length >= hourlyPerIp) throw new Bad('请求太频繁，请一小时后再试。', 429);
    list.push(now);
    hits.set(ip, list);
  }

  async function createJob(req, body) {
    const task = Object.hasOwn(tasks, body?.type) ? tasks[body.type] : null;
    need(task, '任务类型不对');
    const job = { status: 'pending', tokens: 0, seen: Date.now(), controller: new AbortController() };
    const run = await task(body, { signal: job.controller.signal, meter: meter(job) });
    if (budgetLeft() <= 0) throw new Bad('今天的出题额度已用完，明天再来。', 429);
    if ([...jobs.values()].filter(j => j.status === 'pending').length >= maxJobs) throw new Bad('现在出题的人太多，请稍后再试。', 503);
    limitIp(String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress));
    const id = randomUUID();
    jobs.set(id, job);
    run().then(result => Object.assign(job, { status: 'done', result }), error => {
      if (!(error instanceof core.Stopped)) console.error(body.type, error.message);
      Object.assign(job, { status: 'error', fatal: error instanceof core.Fatal, error: error instanceof core.Fatal ? error.message : '模型调用失败' });
    });
    return { id };
  }

  const sweep = setInterval(() => {
    for (const [id, job] of jobs) {
      if (Date.now() - job.seen > idleMs) { job.controller.abort(); jobs.delete(id); }
    }
    for (const [ip, list] of hits) if (!list.some(t => Date.now() - t < 3600000)) hits.delete(ip);
  }, Math.min(idleMs, 15000));
  sweep.unref();

  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 6 * MB) throw new Bad('请求过大', 413);
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Bad('不是 JSON'); }
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const allowed = origins.includes(origin);
    const send = (status, data) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin',
        ...(allowed ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' } : {}),
      });
      res.end(status === 204 ? undefined : JSON.stringify(data));
    };
    try {
      if (req.url === '/health') return send(200, { ok: true });
      if (!allowed) return send(403, { error: '来源不允许' });
      if (req.method === 'OPTIONS') return send(204);
      if (req.method === 'POST' && req.url === '/api/jobs') return send(200, await createJob(req, await readJson(req)));
      const id = req.url.match(/^\/api\/jobs\/([0-9a-f-]{36})$/)?.[1];
      const job = id && jobs.get(id);
      if (!job) return send(404, { error: '任务不存在' });
      if (req.method === 'DELETE') { job.controller.abort(); jobs.delete(id); return send(200, {}); }
      job.seen = Date.now();
      const { status, result, error, fatal, tokens } = job;
      return send(200, { status, result, error, fatal, tokens });
    } catch (error) {
      if (!(error instanceof Bad)) console.error(error);
      send(error.status || 500, { error: error instanceof Bad ? error.message : '服务器错误' });
    }
  });
  server.on('close', () => clearInterval(sweep));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const apiKey = process.env.PRACTICE_API_KEY;
  if (!apiKey) throw new Error('缺少环境变量 PRACTICE_API_KEY');
  const port = Number(process.env.PRACTICE_PORT) || 8787;
  createServer({
    apiKey,
    dailyTokens: Number(process.env.PRACTICE_DAILY_TOKENS) || undefined,
    stateFile: process.env.STATE_DIRECTORY && path.join(process.env.STATE_DIRECTORY, 'usage.json'),
  }).listen(port, '127.0.0.1', () => console.log('课件练习后端监听 127.0.0.1:' + port));
}
