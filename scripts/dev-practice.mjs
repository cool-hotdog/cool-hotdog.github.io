// 本地试用 /practice/：页面和后端一起启动，不用构建整站，也不碰线上。
// 需要环境变量 PRACTICE_API_KEY（出题）和 PADDLEOCR_ACCESS_TOKEN（扫描件版面识别）。
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../server/practice-server.mjs';
import { renderPractice } from '../site/practice.mjs';

const site = path.join(import.meta.dirname, '../site');
const port = Number(process.env.PORT) || 4321, api = port + 1;
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

createServer({
  apiKey: process.env.PRACTICE_API_KEY || process.env.COMPUTEMART_API_KEY,
  layoutToken: process.env.PADDLEOCR_ACCESS_TOKEN,
  origins: [`http://localhost:${port}`, `http://127.0.0.1:${port}`],
}).listen(api, '127.0.0.1');

http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const send = (type, body) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
  try {
    if (pathname === '/' || pathname === '/practice/') return send('text/html; charset=utf-8', renderPractice());
    if (pathname === '/assets/practice/config.json') {
      const config = JSON.parse(await fs.readFile(path.join(site, pathname), 'utf8'));
      return send('application/json', JSON.stringify({ ...config, apiBase: `http://127.0.0.1:${api}` }));
    }
    const file = path.resolve(site, '.' + decodeURIComponent(pathname));
    if (!file.startsWith(path.join(site, 'assets') + path.sep)) throw new Error();
    send(mime[path.extname(file)] || 'application/octet-stream', await fs.readFile(file));
  } catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`打开 http://localhost:${port}/practice/`));
