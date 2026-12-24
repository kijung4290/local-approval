import { libs } from './libs.js';
import { pageView } from './page-view.js';
import { openPdf } from './pdf-view.js';
import { esc } from './paper.js';
import { showSheets, showTable } from './sheet-view.js';
import { unzip } from './xlsx.js';

// 첨부파일을 내려받지 않고 바로 보는 뷰어. 한글은 일잘랩오피스가 쓰는 rhwp 엔진으로 그린다.
const kinds = { pdf: ['pdf'], hangul: ['hwp', 'hwpx'], sheet: ['xlsx', 'xlsm'], word: ['docx'], image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'], text: ['txt', 'csv', 'md'] };
export const kindLabels = { pdf: 'PDF', hangul: '한글', sheet: '엑셀', word: '워드', image: '그림', text: '글' };
export const viewKind = (name) => { const end = /\.([^.]+)$/.exec(name)?.[1].toLowerCase(); return Object.keys(kinds).find((key) => kinds[key].includes(end)) || ''; };
export const viewable = Object.values(kinds).flat().map((end) => '.' + end).join(',');

let engine;
const hangul = () => engine ||= (async () => {
  // 글자 폭은 브라우저가 실제로 쓰는 글꼴로 잰다. 한컴 글꼴이 없는 PC에서도 줄이 크게 어긋나지 않게 한다.
  const pen = document.createElement('canvas').getContext('2d');
  let now = '';
  globalThis.measureTextWidth = (font, text) => { if (font !== now) { pen.font = font; now = font; } return pen.measureText(text).width; };
  const lib = await import(libs.rhwp + 'rhwp.js');
  await lib.default({ module_or_path: libs.rhwp + 'rhwp_bg.wasm' });
  return lib;
})().catch((error) => { console.error(error); engine = null; throw new Error('한글 뷰어를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.'); });

const openHangul = (target, bytes) => pageView(target, { label: '한글 문서', message: '한글 문서를 여는 중입니다. 처음에는 몇 초 걸립니다.', maxScale: 1.25 }, async () => {
  const lib = await hangul();
  let file;
  try {
    file = new lib.HwpDocument(bytes);
    const pages = Array.from({ length: file.pageCount() }, (_, index) => {
      const { width, height } = JSON.parse(file.getPageInfo(index));
      return { width, height, render(canvas, scale) { file.renderPageToCanvas(index, canvas, scale); return { promise: Promise.resolve(), cancel() {} }; } };
    });
    if (!pages.length) throw new Error('쪽이 없습니다.');
    return { pages, close: () => file.free() };
  } catch (error) {
    console.error(error);
    throw new Error(/password|암호|encrypt/i.test(String(error)) ? '암호가 걸린 한글 문서입니다. 내려받아 확인해 주세요.' : '이 한글 문서는 화면에서 열 수 없습니다. 내려받아 확인해 주세요.');
  }
});

const scripts = new Map();
const script = (url) => {
  if (!scripts.has(url)) scripts.set(url, new Promise((done, fail) => {
    const node = document.createElement('script');
    Object.assign(node, { src: url, onload: done, onerror: () => { scripts.delete(url); fail(new Error('워드 뷰어를 불러오지 못했습니다.')); } });
    document.head.append(node);
  }));
  return scripts.get(url);
};

async function openWord(target, bytes) {
  target.innerHTML = '<p class="panel-note muted">워드 문서를 여는 중입니다.</p>';
  // 풀면 수 GB가 되는 압축 폭탄을 먼저 걸러 낸다.
  try {
    const zip = unzip(bytes, 40e6);
    let total = 0;
    for (const name of zip.names) { total += (await zip.read(name))?.length || 0; if (total > 150e6) throw new Error('너무 큼'); }
  } catch (error) { console.error(error); throw new Error('이 워드 문서는 화면에서 열 수 없습니다. 내려받아 확인해 주세요.'); }
  await script(libs.zip);
  await script(libs.docx);
  const [body, styles] = [document.createElement('div'), document.createElement('div')];
  try {
    await window.docx.renderAsync(bytes, body, styles, { inWrapper: true, ignoreFonts: true, renderAltChunks: false, useBase64URL: true, renderChanges: true });
  } catch (error) { console.error(error); throw new Error('이 워드 문서는 화면에서 열 수 없습니다. 내려받아 확인해 주세요.'); }
  // 문서 안의 연결은 웹 주소만 남기고, 새 창에서 열리게 한다.
  body.querySelectorAll('a[href]').forEach((link) => { if (/^https?:/i.test(link.getAttribute('href'))) Object.assign(link, { target: '_blank', rel: 'noopener noreferrer' }); else link.removeAttribute('href'); });
  body.querySelectorAll('iframe,object,embed,script').forEach((node) => node.remove());
  const holder = document.createElement('div');
  holder.className = 'file-scroll word-view';
  // 화면 보안 정책이 style 태그를 막으므로, 꾸밈은 따로 떼어 그림자 영역에만 입힌다.
  const inside = holder.attachShadow({ mode: 'open' });
  const extra = '.docx-wrapper{background:none;padding:0;zoom:var(--fit,1)}.docx-wrapper>section.docx{margin:0 auto 16px;box-shadow:0 4px 16px rgba(25,35,52,.24)}';
  inside.adoptedStyleSheets = [...[...styles.querySelectorAll('style')].map((node) => node.textContent), extra].map((text) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    // 조작한 문서가 색 이름 자리에 규칙을 끼워 넣어 앱 화면을 덮지 못하게, 문서 밖을 건드리는 규칙은 버린다.
    for (let at = sheet.cssRules.length - 1; at >= 0; at -= 1) if (/:host|:root|::slotted|\bhtml\b|\bbody\b/i.test(sheet.cssRules[at].selectorText || '') || /position\s*:\s*fixed/i.test(sheet.cssRules[at].cssText)) sheet.deleteRule(at);
    return sheet;
  });
  inside.append(body);
  target.replaceChildren(holder);
  const widest = Math.max(1, ...[...body.querySelectorAll('section')].map((node) => node.offsetWidth));
  const fit = new ResizeObserver(() => { if (!holder.isConnected) fit.disconnect(); else holder.style.setProperty('--fit', Math.min(1, (holder.clientWidth - 24) / widest)); });
  fit.observe(holder);
}

// 확장자를 바꿔 붙인 파일이 다른 것으로 열리지 않도록, 그림은 앞부분을 보고 종류를 정한다.
function imageType(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  return head.startsWith('\x89PNG') ? 'image/png' : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : head.startsWith('GIF8') ? 'image/gif' : head.startsWith('BM') ? 'image/bmp' : head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : '';
}

function openImage(target, bytes, name) {
  const type = imageType(bytes);
  if (!type) throw new Error('그림을 열지 못했습니다. 내려받아 확인해 주세요.');
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  target.innerHTML = `<div class="file-scroll image-view"><button type="button" aria-label="원래 크기로 보기"><img alt="${esc(name)}"></button></div>`;
  const button = target.querySelector('button');
  const image = button.firstElementChild;
  image.onload = () => URL.revokeObjectURL(url);
  image.onerror = () => { URL.revokeObjectURL(url); target.innerHTML = '<div class="notice rejected">그림을 열지 못했습니다. 내려받아 확인해 주세요.</div>'; };
  image.src = url;
  button.addEventListener('click', () => { button.setAttribute('aria-label', button.classList.toggle('full') ? '화면에 맞춰 보기' : '원래 크기로 보기'); });
}

function openText(target, bytes, name) {
  let text;
  // 메모장·엑셀에서 저장한 옛 한글(CP949) 파일도 읽는다.
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('euc-kr').decode(bytes); }
  if (/\.csv$/i.test(name)) { showTable(target, text); return; }
  target.innerHTML = (text.length > 500000 ? '<p class="sheet-note muted">앞부분 50만 자까지만 보여 줍니다. 나머지는 내려받아 확인해 주세요.</p>' : '') + '<div class="file-scroll"><pre class="text-view"></pre></div>';
  target.querySelector('pre').textContent = text.slice(0, 500000);
}

/** 파일 하나를 target에 보여 준다. load()는 파일의 바이트를 돌려주는 함수이다. */
export async function showFile(target, name, load) {
  const stage = document.createElement('div');
  stage.className = 'file-view';
  stage.innerHTML = '<p class="panel-note muted">파일을 불러오는 중입니다.</p>';
  target.replaceChildren(stage);
  try {
    const kind = viewKind(name);
    if (!kind) throw new Error('이 형식은 화면에서 볼 수 없습니다. 내려받아 확인해 주세요.');
    const bytes = await load();
    // 불러오는 동안 다른 파일을 눌렀으면 그만둔다.
    if (!stage.isConnected) return;
    await { pdf: () => openPdf(stage, bytes), hangul: () => openHangul(stage, bytes), sheet: () => showSheets(stage, bytes), word: () => openWord(stage, bytes), image: () => openImage(stage, bytes, name), text: () => openText(stage, bytes, name) }[kind]();
  } catch (error) {
    if (stage.isConnected) stage.innerHTML = '<div class="panel-note"><div class="notice rejected">' + esc(error.message) + '</div></div>';
  }
}

/** 첨부파일 묶음: 위에 파일 이름표를 두고, 고른 파일을 그 아래에 연다. url(file)은 내려받을 주소, load(file)은 바이트를 준다. */
export function filePanel(target, files, { url, load, enlarge }) {
  const cache = new Map();
  // PDF 뷰어가 받은 바이트를 가져가 버리므로, 갖고 있는 것의 사본을 준다.
  const bytes = async (file) => { if (!cache.has(file.id)) cache.set(file.id, load(file)); try { return (await cache.get(file.id)).slice(); } catch (error) { cache.delete(file.id); throw error; } };
  target.innerHTML = `<div class="file-tabs" role="tablist" aria-label="첨부파일">${files.map((file, index) => `<button type="button" role="tab" data-at="${index}" aria-selected="false"><b class="file-kind kind-${viewKind(file.filename) || 'none'}">${kindLabels[viewKind(file.filename)] || '파일'}</b><span>${esc(file.filename)}</span><small>${esc(file.size)}</small></button>`).join('')}</div>
    <div class="file-bar"><strong data-name></strong><span class="file-actions"><button type="button" class="button small" data-big>크게 보기</button><a class="button small" data-save download>내려받기</a></span></div><div class="file-stage"></div>`;
  const find = (selector) => target.querySelector(selector);
  let now = -1;
  const open = (index) => {
    now = index;
    const file = files[index];
    target.querySelectorAll('[role=tab]').forEach((tab, at) => tab.setAttribute('aria-selected', at === index));
    find('.file-bar').hidden = false;
    find('[data-name]').textContent = file.filename;
    find('[data-save]').href = url(file);
    find('[data-big]').hidden = !viewKind(file.filename);
    return showFile(find('.file-stage'), file.filename, () => bytes(file));
  };
  target.querySelector('.file-tabs').addEventListener('click', (event) => { const tab = event.target.closest('[role=tab]'); if (tab) open(Number(tab.dataset.at)); });
  find('[data-big]').addEventListener('click', () => { const file = files[now]; showFile(enlarge(file), file.filename, () => bytes(file)); });
  find('.file-bar').hidden = true;
  // 화면에 가까워졌을 때 첫 파일을 연다. 문서만 보고 넘기는 사람에게 큰 파일을 미리 받게 하지 않는다.
  const first = Math.max(0, files.findIndex((file) => viewKind(file.filename)));
  const watcher = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { watcher.disconnect(); if (now < 0) open(first); } }, { rootMargin: '300px 0px' });
  watcher.observe(target);
  return { open };
}
