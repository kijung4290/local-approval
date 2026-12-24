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

/** 한 양식 PDF를 뷰어로 연다. pages[n].layer에 칸을 얹으면 확대·축소해도 제자리를 지킨다. */
export async function openPdf(target, url, { note = '', maxScale = 1.6 } = {}) {
  target.innerHTML = `<div class="pdf-view"><div class="pdf-bar"><span class="pdf-note">${note}</span><span class="pdf-tools"><span class="muted" data-count></span><button type="button" class="button small" data-fit>화면 맞춤</button><button type="button" class="button small" data-zoom="-0.2" aria-label="축소">−</button><b data-percent aria-live="polite">100%</b><button type="button" class="button small" data-zoom="0.2" aria-label="확대">+</button></span></div><div class="pdf-scroll" tabindex="0" aria-label="양식 PDF"><p class="muted">PDF를 여는 중입니다.</p></div></div>`;
  const scroll = target.querySelector('.pdf-scroll');
  const lib = await load();
  let file;
  try {
    file = await lib.getDocument({ url, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', useWasm: false, isEvalSupported: false, enableXfa: false }).promise;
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
    pages.push({ number, page, width, height, node, layer: node.querySelector('.pdf-layer'), canvas: node.querySelector('canvas'), task: null });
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
      // 글자 크기는 PDF의 pt에 이 값을 곱해 정하므로, 확대해도 인쇄본과 비율이 같다.
      item.node.style.setProperty('--pt', scale + 'px');
    }
    await Promise.all(pages.map(async (item) => {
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
    }));
  }
  const setZoom = (value) => { zoom = Math.min(zooms.max, Math.max(zooms.min, Math.round(value * 100) / 100)); return draw(); };
  target.querySelector('[data-fit]').addEventListener('click', () => setZoom(1));
  target.querySelectorAll('[data-zoom]').forEach((button) => button.addEventListener('click', () => setZoom(zoom + Number(button.dataset.zoom))));
  let timer;
  const observer = new ResizeObserver(() => {
    if (!scroll.isConnected) { observer.disconnect(); file.loadingTask.destroy(); return; }
    clearTimeout(timer);
    if (Math.abs(scroll.clientWidth - fitted) > 4) timer = setTimeout(draw, 120);
  });
  observer.observe(scroll);
  // 칸은 쪽 크기만 정해지면 바로 놓을 수 있다. 그림이 다 그려지기를 기다리지 않는다(가려진 창에서는 그리기가 멈춰 있다).
  draw().catch((error) => console.error(error));
  return { pages, setZoom, note: target.querySelector('.pdf-note'), layer: (number) => pages[number - 1]?.layer };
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

export const pdfError = (target, error) => { target.innerHTML = '<div class="notice rejected">' + esc(error.message) + '</div>'; };
