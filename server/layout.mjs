// 扫描件的版面识别：调用 PaddleOCR 官方接口（PaddleOCR-VL-1.8，内含 PP-DocLayoutV4）。接口不允许网页跨域调用，结果地址也是，只能由后端转。
import { Fatal } from '../site/assets/practice/core.js';

const JOBS = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
const MODEL = 'PaddleOCR-VL-1.8';
const OPTIONS = { useDocOrientationClassify: false, useDocUnwarping: false, useChartRecognition: false, visualize: false };
const SKIP = new Set(['header', 'footer', 'number', 'header_image', 'footer_image', 'aside_text', 'seal']);
const TITLES = new Set(['doc_title', 'paragraph_title']);

/** 接口的一页结果 → cut.js 用的小段，坐标换成比例。 */
export function readLayout({ width, height, parsing_res_list: list }) {
  const figure = b => /^(table|image|chart)$/.test(b.block_label);
  return (Array.isArray(list) ? list : []).filter(b => Array.isArray(b.block_bbox) && (figure(b) || String(b.block_content || '').trim())).map(b => ({
    x0: b.block_bbox[0] / width, y0: b.block_bbox[1] / height, x1: b.block_bbox[2] / width, y1: b.block_bbox[3] / height,
    text: figure(b) ? '' : String(b.block_content || '').slice(0, 2000),
    title: TITLES.has(b.block_label), block: true, skip: SKIP.has(b.block_label),
  }));
}

export function createLayout({ token, fetch: fetcher = globalThis.fetch, poll = 1500, timeout = 90000 }) {
  const headers = { authorization: 'Bearer ' + token };
  const pause = (ms, signal) => new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new Error('已取消')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });

  /** image 为 JPEG 的 base64（不带前缀）。返回小段列表。 */
  return async function layout(image, signal) {
    const bytes = Uint8Array.from(atob(image), c => c.charCodeAt(0));
    const deadline = Date.now() + timeout;
    let id;
    for (let attempt = 0; !id; attempt++) {
      const form = new FormData();
      form.append('model', MODEL);
      form.append('optionalPayload', JSON.stringify(OPTIONS));
      form.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'page.jpg');
      const res = await fetcher(JOBS, { method: 'POST', headers, body: form, signal });
      const data = await res.json().catch(() => ({}));
      id = data.data?.jobId;
      if (id) break;
      if (data.code === 12001) throw new Fatal('飞桨今天的识别额度已用完，请明天再上传');
      const busy = res.status === 429 || res.status >= 500 || data.code === 10010;
      if (!busy || attempt >= 3) throw new Error(`版面识别提交失败（HTTP ${res.status}，${data.code ?? ''} ${data.msg ?? ''}）`);
      await pause(poll * 2 ** (attempt + 1), signal);
    }
    while (Date.now() < deadline) {
      await pause(poll, signal);
      const res = await fetcher(`${JOBS}/${id}`, { headers, signal });
      const { data } = await res.json().catch(() => ({}));
      if (data?.state === 'failed') throw new Error('版面识别失败：' + data.errorMsg);
      if (data?.state !== 'done') continue;
      const text = await (await fetcher(data.resultUrl.jsonUrl, { signal })).text();
      const page = JSON.parse(text.split('\n').find(l => l.trim())).result.layoutParsingResults[0].prunedResult;
      return readLayout(page);
    }
    throw new Error('版面识别超时');
  };
}
