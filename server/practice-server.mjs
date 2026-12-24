// 课件练习后端的 Node 入口。Key 只从环境变量读。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createApp, MAX_BODY, tooLarge } from './app.mjs';

export function createServer({ stateFile, bankFile = ':memory:', ...options }) {
  let spent;
  if (stateFile) try { spent = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* 首次启动 */ }
  const onSpend = stateFile ? value => fs.writeFile(stateFile, JSON.stringify(value), () => {}) : undefined;
  const db = new DatabaseSync(bankFile);
  let timer, due = Infinity, closed = false;
  const schedule = ms => {
    const at = Date.now() + ms;
    if (closed || at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => {
      due = Infinity;
      app.runBlind().then(next => { if (next !== null) schedule(next); }, error => console.error(error));
    }, ms);
    timer.unref();
  };
  const app = createApp({ spent, onSpend, schedule, sql: (query, ...values) => db.prepare(query).all(...values), ...options });

  const server = http.createServer(async (req, res) => {
    const readBody = async () => {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) throw tooLarge();
        chunks.push(chunk);
      }
      return Buffer.concat(chunks).toString('utf8');
    };
    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress);
    const url = new URL(req.url, 'http://localhost');
    const out = await app.handle({
      method: req.method, path: url.pathname, query: url.searchParams, origin: req.headers.origin, authorization: req.headers.authorization, ip, readBody,
    });
    res.writeHead(out.status, out.headers);
    res.end(out.body ?? undefined);
  });
  server.on('close', () => { closed = true; clearTimeout(timer); app.close(); db.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const apiKey = process.env.PRACTICE_API_KEY;
  if (!apiKey) throw new Error('缺少环境变量 PRACTICE_API_KEY');
  const port = Number(process.env.PRACTICE_PORT) || 8787;
  const dir = process.env.STATE_DIRECTORY;
  createServer({
    apiKey,
    bankToken: process.env.BANK_TOKEN,
    layoutToken: process.env.PADDLEOCR_ACCESS_TOKEN,
    origins: process.env.PRACTICE_ORIGINS?.split(','),
    bankFile: dir && path.join(dir, 'bank.sqlite'),
    dailyTokens: Number(process.env.PRACTICE_DAILY_TOKENS) || undefined,
    stateFile: dir && path.join(dir, 'usage.json'),
  }).listen(port, '127.0.0.1', () => console.log('课件练习后端监听 127.0.0.1:' + port));
}
