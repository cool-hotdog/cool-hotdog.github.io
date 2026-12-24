// 课件练习后端的 Cloudflare Worker 入口。任务状态、限额计数要常驻内存，所以全部请求交给同一个 Durable Object。
import { DurableObject } from 'cloudflare:workers';
import { createApp, MAX_BODY, tooLarge } from '../server/app.mjs';

// 开发环境（wrangler.preview.jsonc）：页面和接口同一个地址，只认自己的页面，也不做难度盲测
const SELF = 'self';
const sameOrigin = (request, url) => {
  const origin = request.headers.get('origin'); // 同源的 GET 不带 Origin
  return origin ? origin === url.origin : request.headers.get('sec-fetch-site') === 'same-origin';
};

export class PracticeRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.preview = env.APP_ENV === 'preview';
    ctx.blockConcurrencyWhile(async () => {
      this.app = createApp({
        apiKey: env.PRACTICE_API_KEY,
        bankToken: env.BANK_TOKEN,
        layoutToken: env.PADDLEOCR_ACCESS_TOKEN,
        sql: (query, ...values) => ctx.storage.sql.exec(query, ...values).toArray(),
        baseUrl: env.BASE_URL || undefined,
        dailyTokens: Number(env.DAILY_TOKENS) || undefined,
        spent: await ctx.storage.get('spent'),
        onSpend: value => ctx.storage.put('spent', value),
        ...(this.preview ? { origins: [SELF] } : { schedule: ms => this.schedule(ms) }),
      });
    });
  }

  // 难度盲测用定时器（alarm）在后台跑：没有请求进来时对象也会被唤醒。已有更晚的定时就提前，更早的不动
  async schedule(ms) {
    const at = Date.now() + ms, current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    const next = await this.app.runBlind();
    if (next !== null) await this.schedule(next);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const out = await this.app.handle({
      method: request.method,
      path: url.pathname,
      query: url.searchParams,
      authorization: request.headers.get('authorization'),
      origin: this.preview ? (sameOrigin(request, url) ? SELF : null) : request.headers.get('origin'),
      ip: request.headers.get('cf-connecting-ip') || 'unknown',
      readBody: async () => {
        if (Number(request.headers.get('content-length')) > MAX_BODY) throw tooLarge();
        const text = await request.text();
        if (text.length > MAX_BODY) throw tooLarge();
        return text;
      },
    });
    return new Response(out.body, { status: out.status, headers: out.headers });
  }
}

export default {
  fetch(request, env) {
    return env.PRACTICE.get(env.PRACTICE.idFromName('main'), { locationHint: 'apac' }).fetch(request);
  },
};
