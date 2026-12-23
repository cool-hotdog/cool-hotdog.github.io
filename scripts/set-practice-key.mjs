// 把算力市场 Key 用访问码加密后写进课件练习的配置。仓库是公开的，明文 Key 绝不能进仓库。
// 用法：PRACTICE_KEY=... [PRACTICE_CODE=访问码] node scripts/set-practice-key.mjs
//      不给访问码时随机生成一个并打印。
import fs from 'node:fs/promises';
import { webcrypto as crypto } from 'node:crypto';

const file = new URL('../site/assets/practice/config.json', import.meta.url);
const key = process.env.PRACTICE_KEY?.trim();
if (!key) throw new Error('请通过环境变量 PRACTICE_KEY 提供 Key。');
const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => alphabet[b % alphabet.length]).join('').replace(/(.{4})(?=.)/g, '$1-');
const code = process.env.PRACTICE_CODE?.trim() || random();
if (code.length < 10) throw new Error('访问码至少 10 个字符：仓库公开，短码能被离线穷举。');

const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const iterations = 600000;
const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey']);
const aes = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(key)));
const base64 = b => Buffer.from(b).toString('base64');

const config = JSON.parse(await fs.readFile(file, 'utf8'));
config.vault = { salt: base64(salt), iv: base64(iv), data: base64(data), iterations };
await fs.writeFile(file, JSON.stringify(config, null, 2) + '\n');
console.log('已写入加密 Key。访问码：' + code);
