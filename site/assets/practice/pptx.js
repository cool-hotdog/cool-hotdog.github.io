// PPTX → 页面图片（浏览器端），全程不上传原文件。
// 渲染库（vendor/pptx-renderer）画出来的是网页元素，再借 SVG 的 foreignObject 拍成 canvas。
// 放在单独的 iframe 里：不受本站样式影响；CSP 不许它访问外网（PPT 里可能有外链图片）。
import { readPptx } from './office.js';

const LIB = '/assets/vendor/pptx-renderer/pptx-renderer.min.js';
const SETTLE = 15000; // 一页最多等多久

const BLOB = /blob:[^"')\s&<]+/g;
const dataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

async function openFrame() {
  const frame = document.createElement('iframe');
  frame.title = 'PPT 渲染';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1600px;height:1200px;border:0;pointer-events:none';
  const origin = location.origin;
  // 标签页在后台时 requestAnimationFrame 会停，渲染就卡住了，换成定时器
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${origin} 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; connect-src blob: data:"><style>body{margin:0;background:#fff}</style>
<script>requestAnimationFrame=f=>setTimeout(()=>f(performance.now()),16);cancelAnimationFrame=clearTimeout;lib=import('${origin}${LIB}');lib.catch(()=>{})<\/script><body></body>`;
  await new Promise((resolve, reject) => {
    frame.onload = resolve;
    frame.onerror = () => reject(new Error('PPT 渲染组件打不开'));
    document.body.append(frame);
  });
  try { return { frame, win: frame.contentWindow, lib: await frame.contentWindow.lib }; }
  catch { frame.remove(); throw new Error('PPT 渲染组件加载失败，请刷新后再试'); }
}

/** 一页的网页元素 → canvas。图片、画布都要先变成 data: 地址，否则拍不进去。 */
async function snapshot(node, width, height, longSide, inlined) {
  const scale = longSide / Math.max(width, height);
  const copy = node.cloneNode(true), drawn = [...node.querySelectorAll('canvas')];
  [...copy.querySelectorAll('canvas')].forEach((canvas, i) => {
    const image = copy.ownerDocument.createElement('img');
    image.src = drawn[i].toDataURL();
    image.style.cssText = canvas.style.cssText;
    canvas.replaceWith(image);
  });
  copy.querySelectorAll('video,audio,script').forEach(e => e.remove());
  copy.style.transform = 'none';
  let html = new XMLSerializer().serializeToString(copy).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '');
  const urls = [...new Set(html.match(BLOB) || [])];
  // 背景图每页都一样，转过的留着；太大的不留，免得占内存
  const ready = new Map(await Promise.all(urls.map(async url => {
    const data = await (inlined.get(url) || fetch(url).then(r => r.blob()).then(dataUrl).catch(() => 'data:,'));
    if (data.length < 4e6 && inlined.size < 40) inlined.set(url, data);
    return [url, data];
  })));
  html = html.replace(/[%#\n\r\t]/g, encodeURIComponent).replace(BLOB, url => ready.get(url)); // data: 地址里只有这几个字符必须转义
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const image = new Image();
  // 按原尺寸拍、由 canvas 缩放：Safari 不会缩放 foreignObject 里绝对定位的元素
  image.src = 'data:image/svg+xml;charset=utf-8,'
    + `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="${width}" height="${height}">${html}</foreignObject></svg>`;
  await image.decode();
  const ctx = canvas.getContext('2d');
  const draw = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height); };
  draw();
  if (/<img|url\(/.test(html) && /^((?!chrome|android).)*safari/i.test(navigator.userAgent)) { // Safari 第一次画时，里面的图片常常还没解码
    await new Promise(r => setTimeout(r, 150));
    draw();
  }
  return canvas;
}

/** → { numPages, width, height, texts, canvas(页号, 长边), destroy() }。texts 是各页文字。 */
export async function openPptx(buffer) {
  const texts = await readPptx(buffer);
  const { frame, win, lib } = await openFrame();
  try {
    const host = win.document.createElement('div');
    host.style.cssText = 'width:1280px';
    win.document.body.append(host);
    const bytes = new win.Uint8Array(buffer.byteLength); // 换成 iframe 里的类型，渲染库要做 instanceof 检查
    bytes.set(new Uint8Array(buffer));
    // 拍照时用不到 PPT 内嵌的字体，载入它们只会拖慢，还让排版和画面不一致
    const viewer = new lib.PptxViewer(host, { zipLimits: lib.RECOMMENDED_ZIP_LIMITS, externalMedia: 'block', lazyMedia: true, lazySlides: true, pdfjs: false, embeddedFontLimits: { maxFaces: 0 } });
    await viewer.open(bytes, { renderMode: 'slide', lazyMedia: true, lazySlides: true });
    host.style.display = 'none';
    const { slideCount: numPages, slideWidth: width, slideHeight: height } = viewer;
    if (!numPages) throw new Error('PPT 里没有页面');
    const inlined = new Map();
    return {
      numPages, width, height, texts: texts.length === numPages ? texts : [],
      async canvas(number, longSide) {
        const box = win.document.createElement('div');
        box.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;overflow:hidden`;
        win.document.body.append(box);
        const handle = viewer.renderSlideToContainer(number - 1, box, 1);
        let timer;
        try {
          if (!handle) throw new Error(`第 ${number} 页画不出来`);
          await Promise.race([handle.ready, new Promise(r => { timer = setTimeout(r, SETTLE); })]);
          await new Promise(r => setTimeout(r, 50)); // 文字缩放在随后两帧里完成
          return await snapshot(box.firstElementChild, width, height, longSide, inlined);
        } finally {
          clearTimeout(timer);
          handle?.dispose();
          box.remove();
        }
      },
      destroy() { viewer.destroy?.(); frame.remove(); },
    };
  } catch (error) {
    frame.remove();
    throw error;
  }
}
