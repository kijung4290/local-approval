import { whenGone } from './keep.js';

// 쪽이 있는 문서(PDF·한글)를 보여 주는 공용 틀. 쪽마다 캔버스에 그리고, 그 위 투명한 층에 칸이나 서명을 비율 좌표로 얹는다.
const zooms = { min: 0.5, max: 3 };

/**
 * open()은 { pages: [{ width, height, render(canvas, scale) → { promise, cancel } }], close() }를 돌려준다.
 * pages[n].layer에 칸을 얹으면 확대·축소해도 제자리를 지킨다.
 */
export async function pageView(target, { note = '', maxScale = 1.6, label = '문서', message = '문서를 여는 중입니다.' }, open) {
  target.innerHTML = `<div class="pdf-view"><div class="pdf-bar"><span class="pdf-note">${note}</span><span class="pdf-tools"><span class="muted" data-count></span><button type="button" class="button small" data-fit>화면 맞춤</button><button type="button" class="button small" data-zoom="-0.2" aria-label="축소">−</button><b data-percent aria-live="polite">100%</b><button type="button" class="button small" data-zoom="0.2" aria-label="확대">+</button></span></div><div class="pdf-scroll" tabindex="0" aria-label="${label}"><p class="muted">${message}</p></div></div>`;
  const scroll = target.querySelector('.pdf-scroll');
  const source = await open();
  // 여는 동안 화면이 바뀌었으면 바로 놓아 준다.
  if (!scroll.isConnected) { source.close(); throw new Error('화면이 바뀌었습니다.'); }
  scroll.textContent = '';
  target.querySelector('[data-count]').textContent = source.pages.length + '쪽';
  const pages = source.pages.map((page, index) => {
    const node = document.createElement('div');
    node.className = 'pdf-page';
    node.dataset.page = index + 1;
    node.innerHTML = '<canvas></canvas><div class="pdf-layer"></div>';
    scroll.append(node);
    return { ...page, number: index + 1, node, layer: node.querySelector('.pdf-layer'), canvas: node.querySelector('canvas'), task: null, drawn: 0 };
  });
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
      item.scale = scale;
    }
    await Promise.all(pages.filter((item) => item.near).map(paintPage));
  }
  // 쪽수가 많은 서류도 빨리 열리도록, 화면 가까이에 온 쪽만 그린다.
  async function paintPage(item) {
    const { scale } = item;
    if (!scale || item.drawn === scale) return;
    item.drawn = scale;
    item.task?.cancel();
    const density = Math.min(window.devicePixelRatio || 1, 2.5, Math.sqrt(2.4e7 / (item.width * item.height * scale * scale)));
    // 새로 그리는 동안 깜빡이지 않게 따로 그려서 바꿔 놓는다.
    const fresh = document.createElement('canvas');
    item.task = item.render(fresh, scale * density);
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
    clearTimeout(timer);
    if (Math.abs(scroll.clientWidth - fitted) > 4) timer = setTimeout(draw, 120);
  });
  observer.observe(scroll);
  whenGone(scroll, () => { observer.disconnect(); watcher.disconnect(); clearTimeout(timer); pages.forEach((item) => item.task?.cancel()); source.close(); });
  // 칸은 쪽 크기만 정해지면 바로 놓을 수 있다. 그림이 다 그려지기를 기다리지 않는다(가려진 창에서는 그리기가 멈춰 있다).
  draw().catch((error) => console.error(error));
  // 한 쪽을 조금 줄여 아래로 내리고 위에 결재란 자리를 만든다.
  const setRoom = (number) => pages.forEach((item) => item.node.classList.toggle('with-room', item.number === number));
  // 인쇄하기 전에 아직 그리지 않은 쪽까지 모두 그린다.
  const drawAll = () => Promise.all(pages.map((item) => { item.near = true; return paintPage(item).then(() => item.first); }));
  return { pages, setZoom, setRoom, drawAll, note: target.querySelector('.pdf-note'), layer: (number) => pages[number - 1]?.layer };
}
