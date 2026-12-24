import { boxClass, esc } from './paper.js';

// 온앤쿨서명과 같은 방식의 PDF 뷰어: 쪽마다 캔버스에 그리고, 그 위 투명한 층에 입력 칸이나 서명을 비율 좌표로 얹는다.
let library;
function load() {
  library ||= import('/pdfjs/pdf.min.mjs').then((lib) => { lib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'; return lib; }, () => {
    library = null;
    throw new Error('PDF 뷰어를 불러오지 못했습니다. 보관 PC의 프로그램을 최신 버전으로 업데이트해 주세요.');
  });
  return library;
}

const zooms = { min: 0.5, max: 3 };

/** PDF를 뷰어로 연다. source는 주소이거나 방금 고른 파일의 바이트이다. pages[n].layer에 칸을 얹으면 확대·축소해도 제자리를 지킨다. */
export async function openPdf(target, source, { note = '', maxScale = 1.6 } = {}) {
  target.innerHTML = `<div class="pdf-view"><div class="pdf-bar"><span class="pdf-note">${note}</span><span class="pdf-tools"><span class="muted" data-count></span><button type="button" class="button small" data-fit>화면 맞춤</button><button type="button" class="button small" data-zoom="-0.2" aria-label="축소">−</button><b data-percent aria-live="polite">100%</b><button type="button" class="button small" data-zoom="0.2" aria-label="확대">+</button></span></div><div class="pdf-scroll" tabindex="0" aria-label="양식 PDF"><p class="muted">PDF를 여는 중입니다.</p></div></div>`;
  const scroll = target.querySelector('.pdf-scroll');
  const lib = await load();
  let file;
  try {
    file = await lib.getDocument({ ...(typeof source === 'string' ? { url: source } : { data: source }), cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', useWasm: false, isEvalSupported: false, enableXfa: false }).promise;
  } catch (error) {
    throw new Error(error?.name === 'PasswordException' ? '암호가 걸린 PDF입니다.' : 'PDF를 열지 못했습니다.');
  }
  scroll.textContent = '';
  target.querySelector('[data-count]').textContent = file.numPages + '쪽';
  const pages = [];
  for (let number = 1; number <= file.numPages; number += 1) {
    const page = await file.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    const node = document.createElement('div');
    node.className = 'pdf-page';
    node.dataset.page = number;
    node.innerHTML = '<canvas></canvas><div class="pdf-layer"></div>';
    scroll.append(node);
    pages.push({ number, page, width, height, node, layer: node.querySelector('.pdf-layer'), canvas: node.querySelector('canvas'), task: null, drawn: 0 });
  }
  let zoom = 1;
  let fitted = 0;
  const widest = Math.max(...pages.map((page) => page.width));
  async function draw() {
    if (!scroll.clientWidth) return;
    fitted = scroll.clientWidth;
    const scale = Math.min(maxScale, (fitted - (fitted < 600 ? 4 : 28)) / widest) * zoom;
    target.querySelector('[data-percent]').textContent = Math.round(zoom * 100) + '%';
    for (const item of pages) {
      item.node.style.width = item.width * scale + 'px';
      item.node.style.height = item.height * scale + 'px';
      item.node.style.aspectRatio = item.width + ' / ' + item.height;
      // 1pt를 '쪽 너비의 몇 분의 일'로 정한다. 확대하거나 종이에 인쇄해도 글자와 칸의 비율이 그대로다.
      item.node.style.setProperty('--pt', `calc(100cqw / ${item.width})`);
    }
    pages.forEach((item) => { item.scale = scale; });
    await Promise.all(pages.filter((item) => item.near).map(paintPage));
  }
  // 쪽수가 많은 서류도 빨리 열리도록, 화면 가까이에 온 쪽만 그린다.
  async function paintPage(item) {
    const { scale } = item;
    if (!scale || item.drawn === scale) return;
    item.drawn = scale;
 item.task?.cancel();
 const density = Math.min(window.devicePixelRatio || 1, 2.5, Math.sqrt(2.4e7 / (item.width * item.height * scale * scale)));
 const viewport = item.page.getViewport({ scale: scale * density });
 // 새로 그리는 동안 깜빡이지 않게 따로 그려서 바꿔 놓는다.
 const fresh = document.createElement('canvas');
 fresh.width = Math.floor(viewport.width);
 fresh.height = Math.floor(viewport.height);
 item.task = item.page.render({ canvas: fresh, viewport });
 try { await item.task.promise; } catch (error) { if (error?.name === 'RenderingCancelledException') return; throw error; }
 item.canvas.replaceWith(fresh);
 item.canvas = fresh;
 item.ready?.();
  }
  const watcher = new IntersectionObserver((entries) => entries.forEach((entry) => {
    const item = pages[entry.target.dataset.page - 1];
    item.near = entry.isIntersecting;
    if (item.near) paintPage(item).catch((error) => console.error(error));
  }), { rootMargin: '900px 0px' });
  // 첫 쪽은 빈 자리를 찾는 데 쓰므로 화면 밖에 있어도 그린다.
  pages[0].near = true;
  pages.forEach((item) => { item.first = new Promise((done) => { item.ready = done; }); watcher.observe(item.node); });
  const setZoom = (value) => { zoom = Math.min(zooms.max, Math.max(zooms.min, Math.round(value * 100) / 100)); return draw(); };
  target.querySelector('[data-fit]').addEventListener('click', () => setZoom(1));
  target.querySelectorAll('[data-zoom]').forEach((button) => button.addEventListener('click', () => setZoom(zoom + Number(button.dataset.zoom))));
  let timer;
  const observer = new ResizeObserver(() => {
    if (!scroll.isConnected) { observer.disconnect(); watcher.disconnect(); file.loadingTask.destroy(); return; }
    clearTimeout(timer);
    if (Math.abs(scroll.clientWidth - fitted) > 4) timer = setTimeout(draw, 120);
  });
  observer.observe(scroll);
  // 칸은 쪽 크기만 정해지면 바로 놓을 수 있다. 그림이 다 그려지기를 기다리지 않는다(가려진 창에서는 그리기가 멈춰 있다).
  draw().catch((error) => console.error(error));
  // 한 쪽을 조금 줄여 아래로 내리고 위에 결재란 자리를 만든다.
  const setRoom = (number) => pages.forEach((item) => item.node.classList.toggle('with-room', item.number === number));
  // 인쇄하기 전에 아직 그리지 않은 쪽까지 모두 그린다.
  const drawAll = () => Promise.all(pages.map((item) => { item.near = true; return paintPage(item).then(() => item.first); }));
  return { pages, setZoom, setRoom, drawAll, note: target.querySelector('.pdf-note'), layer: (number) => pages[number - 1]?.layer };
}

// 화면 보안 정책이 style 속성을 막으므로 위치는 스크립트로 정한다.
export function place(node, box) {
  Object.assign(node.style, { left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.w * 100 + '%', height: box.h * 100 + '%' });
  if (box.size) node.style.fontSize = `calc(var(--pt) * ${box.size})`;
  return node;
}

export function drawBoxes(viewer, boxes, name = 'shown') {
  viewer.pages.forEach(({ layer }) => layer.querySelectorAll('[data-group="' + name + '"]').forEach((node) => node.remove()));
  for (const box of boxes) {
    const node = document.createElement('div');
    node.className = boxClass(box);
    node.dataset.group = name;
    node.innerHTML = '<span>' + box.html + '</span>';
    viewer.layer(box.page)?.append(place(node, box));
  }
}

/** 글자나 그림이 없는 자리를 찾는다. 오른쪽 위부터 보고, 없으면 null. 크기와 결과는 쪽에 대한 비율이다. */
export async function findBlank(page, w, h) {
  await page.first;
  const width = 240;
  const height = Math.round(width * page.height / page.width);
  const small = document.createElement('canvas');
  Object.assign(small, { width, height });
  const pen = small.getContext('2d', { willReadFrequently: true });
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, width, height);
  pen.drawImage(page.canvas, 0, 0, width, height);
  const { data } = pen.getImageData(0, 0, width, height);
  const inked = (x, y) => { const at = (y * width + x) * 4; return data[at] + data[at + 1] + data[at + 2] < 705; };
  const gap = 3;
  const clear = (left, top) => {
    const [x1, y1, x2, y2] = [left * width - gap, top * height - gap, (left + w) * width + gap, (top + h) * height + gap].map(Math.round);
    for (let y = Math.max(0, y1); y < Math.min(height, y2); y += 1) for (let x = Math.max(0, x1); x < Math.min(width, x2); x += 1) if (inked(x, y)) return false;
    return true;
  };
  for (let y = 0.02; y < 0.3; y += 0.008) for (const x of [0.95 - w, 0.05]) if (x > 0 && clear(x, y)) return { x, y };
  for (let y = 0.97 - h; y > 0.7; y -= 0.008) for (const x of [0.95 - w, 0.05]) if (x > 0 && clear(x, y)) return { x, y };
  return null;
}

export const pdfError = (target, error) => { target.innerHTML = '<div class="notice rejected">' + esc(error.message) + '</div>'; };
