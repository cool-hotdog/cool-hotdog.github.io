// 课件练习后端的核心：与运行环境无关，Node（practice-server.mjs）和 Cloudflare Worker（worker/）共用。
// 提示词在服务端拼，浏览器只能传页面图片和出题参数。出题、核验耗时长，做成任务 + 轮询；没人再来取结果的任务自动中止。
import * as core from '../site/assets/practice/core.js';
import { createBank, labelPrompt, readLabels } from './bank.mjs';
import { createLayout } from './layout.mjs';

export const MAX_BODY = 6 * 1024 * 1024;

export const ROLES = {
  gen: { model: 'doubao-seed-2.1-pro', thinking: false, max_tokens: 4000, concurrency: 4 },
  review: { model: 'doubao-seed-2.1-pro', thinking: true, effort: 'low', max_tokens: 4000, concurrency: 6 },
  blind: { model: 'deepseek-v4-flash', thinking: true, max_tokens: 16000, concurrency: 6 },
};

const MB = 1024 * 1024;
const IMAGE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

class Bad extends Error {
  constructor(message, status = 400, retry = false) { super(message); this.status = status; this.retry = retry; }
}

const need = (ok, message) => { if (!ok) throw new Bad(message); };
const isId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

function checkPages(pages, max) {
  need(Array.isArray(pages) && pages.length >= 1 && pages.length <= max, '页面数量不对');
  for (const p of pages) {
    need(Number.isInteger(p?.no) && p.no > 0 && p.no < 100000, '页号不对');
    need(typeof p.image === 'string' && p.image.length <= 0.6 * MB && IMAGE.test(p.image), '页面图片不对');
  }
}

function parseBody(raw) {
  try { return JSON.parse(raw); } catch { throw new Bad('不是 JSON'); }
}

const pageParts = (pages, kind) => pages.flatMap(p => [
  { type: 'text', text: core.imageLabel(p.no, kind) },
  { type: 'image_url', image_url: { url: p.image } },
]);

/** 限额按谁算：IPv6 用户能在自己的 /64 网段里随意换地址，所以只看前 64 位。 */
export function clientOf(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::').map(part => part.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map(g => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

async function sameSecret(a, b) {
  const digest = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).join();
  return await digest(a) === await digest(b);
}

export function createApp({ apiKey, layoutToken, sql, bankToken, baseUrl = 'https://finlab.pku.edu.cn/computemart/v1', origins = ['https://cool-hotdog.github.io'],
  dailyTokens = 1_500_000, hourlyPerIp = 200, hourlyQuestions = 50, hourlyLayouts = 200, maxJobs = 60, maxJobsPerIp = 18, idleMs = 180000, spent: saved, onSpend = () => {}, fetch, wait, layoutPoll }) {
  const key = String(apiKey || '').trim(); // 后台粘贴密钥容易带上空格或换行
  const call = core.createClient({ baseUrl, apiKey: key, roles: ROLES, fetch, wait });
  const highCall = core.createClient({ baseUrl, apiKey: key, roles: { ...ROLES, gen: { ...ROLES.gen, max_tokens: 8000 } }, fetch, wait });
  const layoutKey = String(layoutToken || '').trim();
  const readPage = layoutKey && createLayout({ token: layoutKey, fetch, poll: layoutPoll });
  const layoutSlots = core.limiter(4);
  const layoutHits = new Map(); // IP → 最近一小时识别版面的时间，和出题任务分开计
  const bank = sql && createBank(sql);
  const bankKey = String(bankToken || '').trim();
  const made = new Map(); // 服务端出过的题：编号 → { question, topic, level, kind, at }
  const jobs = new Map();
  const hits = new Map();
  const passed = new Map(); // IP → 最近一小时通过核验的时间
  const recentPassed = ip => (passed.get(ip) || []).filter(t => Date.now() - t < 3600000);
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  let spent = saved ? { ...saved } : { day: today(), tokens: 0 };
  const budgetLeft = () => {
    if (spent.day !== today()) spent = { day: today(), tokens: 0 };
    return dailyTokens - spent.tokens;
  };
  const meter = job => tokens => {
    budgetLeft();
    spent.tokens += tokens;
    job.tokens += tokens;
    onSpend({ ...spent });
  };

  const tasks = {
    async gen({ level, n, avoid = [], pages, kind = 'slides' }, options) {
      need(core.KINDS.includes(kind), '资料类型不对');
      need(['低阶', '高阶', '混合'].includes(level), '层级不对');
      need(Number.isInteger(n) && n >= 1 && n <= 4, '题量不对');
      need(Array.isArray(avoid) && avoid.length <= 30 && avoid.every(isId), '已出题目编号不对');
      checkPages(pages, core.PAGES_PER_CHUNK);
      const topics = avoid.map(id => made.get(id)?.topic).filter(Boolean);
      return async () => {
        const reply = await (level === '高阶' ? highCall : call)('gen', [...pageParts(pages, kind), { type: 'text', text: core.genPrompt(n, level, topics, kind) }], options);
        const valid = new Set(pages.map(p => p.no));
        const questions = (Array.isArray(reply.questions) ? reply.questions : []).filter(q => !core.checkShape(q, valid));
        const out = [];
        for (const q of questions) {
          const id = crypto.randomUUID();
          const pageList = [...new Set(q.pages)].sort((a, b) => a - b).slice(0, 6);
          const question = {
            topic: String(q.topic || '').slice(0, 60), summary: String(q.summary || ''), stem: String(q.stem), pages: pageList,
            options: core.shuffled(q.options).map(o => ({ id: o.id, content: String(o.content), isCorrect: o.isCorrect, explanation: String(o.explanation) })),
          };
          made.set(id, { question, topic: question.topic, level, kind, at: Date.now() });
          out.push({ id, pages: pageList });
        }
        return { questions: out };
      };
    },
    async verify({ id, pages, refs = [] }, options) {
      need(isId(id), '页面版本太旧，请刷新后再试');
      checkPages(pages, 6);
      need(Array.isArray(refs) && refs.length <= 6 && refs.every(r => text(r?.file, 200) && Number.isInteger(r?.page)), '课件出处不对');
      const entry = made.get(id);
      const q = entry?.question;
      if (!q) throw new Bad('题目不存在或已过期', 404);
      need(pages.map(p => p.no).sort((a, b) => a - b).join() === q.pages.join(), '页面与题目不符');
      const { level, kind } = entry;
      const files = [...new Set(refs.map(r => r.file))];
      return async () => {
        if (!entry.question) throw new Bad('题目不存在或已过期', 404); // 同时提交的另一次核验抢先了
        entry.question = null; // 认领：每题只核验一次，免得反复试到通过
        const [blind, review] = await Promise.all([
          call('blind', core.blindPrompt(core.publicText(q, q.options, false)), options),
          call('review', [...pageParts(pages, kind), { type: 'text', text: core.reviewPrompt(core.publicText(q, q.options, true), level, kind) + (bank ? labelPrompt(files) : '') }], options),
        ]);
        const bad = core.judge(q.options, blind, review, level);
        if (!bad.length) store(level, q, review.labels, refs.map(r => ({ file: r.file, page: r.page })));
        return bad.length ? { bad } : { bad, question: q }; // 通过才给题目内容
      };
    },
    // 扫描页的版面识别，不花出题额度
    async layout({ image }, { signal }) {
      if (!readPage) throw new Bad('没有配置版面识别', 503);
      need(typeof image === 'string' && image.length <= 2 * MB && IMAGE.test(image), '页面图片不对');
      return () => layoutSlots(async () => ({ segments: await readPage(image.slice(image.indexOf(',') + 1), signal) }));
    },
  };

  function store(level, question, labels, refs) {
    if (!bank) return;
    try { bank.add({ level, question, labels: readLabels(labels), refs }); }
    catch (error) { console.error('题目入库失败', error); } // 不影响同学做题
  }

  function limitIp(ip, hits, max) {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter(t => now - t < 3600000);
    if (list.length >= max) throw new Bad('请求太频繁，请一小时后再试。', 429);
    list.push(now);
    hits.set(ip, list);
  }

  async function createJob(ip, body) {
    const task = Object.hasOwn(tasks, body?.type) ? tasks[body.type] : null;
    need(task, '任务类型不对');
    const job = { ip, status: 'pending', tokens: 0, seen: Date.now(), controller: new AbortController() };
    const run = await task(body, { signal: job.controller.signal, meter: meter(job) });
    const layout = body.type === 'layout';
    if (!layout && budgetLeft() <= 0) throw new Bad('今天的出题额度已用完，明天再来。', 429);
    const pending = [...jobs.values()].filter(j => j.status === 'pending');
    // 一个页面最多同时 13 个任务（3 出题 + 6 核验 + 4 识别）。同一网络的人共用 IP，所以超了是让页面等，不是报错
    if (pending.filter(j => j.ip === ip).length >= maxJobsPerIp) throw new Bad('你所在的网络同时出题太多，请稍后再试。', 429, true);
    if (pending.length >= maxJobs) throw new Bad('现在出题的人太多，请稍后再试。', 503);
    const full = `每小时最多出 ${hourlyQuestions} 道题，请稍后再试。`;
    if (!layout && recentPassed(ip).length >= hourlyQuestions) throw new Bad(full, 429);
    if (layout) limitIp(ip, layoutHits, hourlyLayouts); else limitIp(ip, hits, hourlyPerIp);
    const id = crypto.randomUUID();
    jobs.set(id, job);
    watch();
    run().then(result => {
      if (body.type === 'verify' && !result.bad.length) {
        const list = recentPassed(ip);
        // 同时在核验的题可能越过上限，越过的不给
        if (list.length >= hourlyQuestions) result = { bad: [full] };
        else passed.set(ip, [...list, Date.now()]);
      }
      Object.assign(job, { status: 'done', result });
    }, error => {
      if (!(error instanceof core.Stopped)) console.error(body.type, error.message);
      Object.assign(job, { status: 'error', fatal: error instanceof core.Fatal, error: error instanceof core.Fatal || body.type === 'layout' ? String(error.message).slice(0, 200) : '模型调用失败' });
    });
    return { id };
  }

  // 只在有任务时计时：Durable Object 空闲后要能被回收
  let sweeper = null;
  function watch() {
    if (sweeper) return;
    sweeper = setInterval(sweep, Math.min(idleMs, 15000));
    sweeper.unref?.();
  }
  function close() {
    clearInterval(sweeper);
    sweeper = null;
  }
  function sweep() {
    for (const [id, job] of jobs) {
      if (Date.now() - job.seen > idleMs) { job.controller.abort(); jobs.delete(id); }
    }
    for (const map of [hits, layoutHits]) for (const [ip, list] of map) if (!list.some(t => Date.now() - t < 3600000)) map.delete(ip);
    for (const ip of passed.keys()) if (!recentPassed(ip).length) passed.delete(ip);
    for (const [key, entry] of made) if (Date.now() - entry.at > 3600000) made.delete(key);
    if (!jobs.size) close();
  }

  // 题库接口给自己的脚本用，凭 BANK_TOKEN 访问，不看来源
  async function handleBank({ method, path, query, authorization, readBody }) {
    if (!bank || !bankKey) throw new Bad('题库没有配置访问口令', 503);
    if (!await sameSecret(String(authorization || ''), 'Bearer ' + bankKey)) throw new Bad('口令不对', 401);
    if (path === '/api/bank' && method === 'GET') return bank.list(query);
    const id = path.match(/^\/api\/bank\/([0-9a-f-]{36})$/)?.[1];
    if (!id || !bank.get(id)) throw new Bad('题目不存在', 404);
    if (method === 'PATCH') {
      const problem = bank.update(id, parseBody(await readBody()));
      if (problem) throw new Bad(problem);
    } else if (method !== 'GET') throw new Bad('不支持的操作', 405);
    return bank.get(id);
  }

  /** readBody() 返回请求体字符串，超过 MAX_BODY 时应抛 tooLarge()。 */
  async function handle({ method, path, query = new URLSearchParams(), origin, authorization, ip, readBody }) {
    const allowed = origins.includes(origin);
    const send = (status, data) => ({
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Origin',
        ...(allowed ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' } : {}),
      },
      body: status === 204 ? null : JSON.stringify(data),
    });
    try {
      if (path === '/health') return send(200, { ok: true, keySet: Boolean(key), bankSet: Boolean(bank && bankKey), layoutSet: Boolean(layoutKey) });
      if (path === '/api/bank' || path.startsWith('/api/bank/')) return send(200, await handleBank({ method, path, query, authorization, readBody }));
      if (!allowed) return send(403, { error: '来源不允许' });
      if (method === 'OPTIONS') return send(204);
      if (method === 'POST' && path === '/api/jobs') {
        return send(200, await createJob(clientOf(ip), parseBody(await readBody())));
      }
      const id = path.match(/^\/api\/jobs\/([0-9a-f-]{36})$/)?.[1];
      const job = id && jobs.get(id);
      if (!job) return send(404, { error: '任务不存在' });
      if (method === 'DELETE') { job.controller.abort(); jobs.delete(id); return send(200, {}); }
      job.seen = Date.now();
      const { status, result, error, fatal, tokens } = job;
      return send(200, { status, result, error, fatal, tokens });
    } catch (error) {
      if (!(error instanceof Bad)) console.error(error);
      return send(error.status || 500, { error: error instanceof Bad ? error.message : '服务器错误', ...(error.retry ? { retry: true } : {}) });
    }
  }

  return { handle, close };
}

export const tooLarge = () => new Bad('请求过大', 413);
