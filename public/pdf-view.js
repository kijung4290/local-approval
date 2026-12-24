import { libs } from './libs.js';
import { pageView } from './page-view.js';
import { boxClass, esc } from './paper.js';

// PDF는 pdf.js로 그린다. 외부 주소에서 받지 않고 프로그램에 든 것을 쓴다.
let library;
function load() {
  library ||= import(libs.pdfjs + 'pdf.min.mjs').then((lib) => { lib.GlobalWorkerOptions.workerSrc = libs.pdfjs + 'pdf.worker.min.mjs'; return lib; }, () => {
    library = null;
    throw new Error('PDF 뷰어를 불러오지 못했습니다. 보관 PC의 프로그램을 최신 버전으로 업데이트해 주세요.');
  });
  return library;
}

/** PDF를 뷰어로 연다. source는 주소이거나 방금 고른 파일의 바이트이다. */
export const openPdf = (target, source, options = {}) => pageView(target, { label: 'PDF', message: 'PDF를 여는 중입니다.', ...options }, async () => {
  const lib = await load();
  let file;
  try {
    file = await lib.getDocument({ ...(typeof source === 'string' ? { url: source } : { data: source }), cMapUrl: libs.pdfjs + 'cmaps/', cMapPacked: true, standardFontDataUrl: libs.pdfjs + 'standard_fonts/', wasmUrl: libs.pdfjs + 'wasm/', useWasm: false, isEvalSupported: false, enableXfa: false }).promise;
  } catch (error) {
    throw new Error(error?.name === 'PasswordException' ? '암호가 걸린 PDF입니다.' : 'PDF를 열지 못했습니다.');
  }
  const pages = [];
  for (let number = 1; number <= file.numPages; number += 1) {
    const page = await file.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ page, width, height, render(canvas, scale) {
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      return page.render({ canvas, viewport });
    } });
  }
  return { pages, close: () => file.loadingTask.destroy() };
});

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
