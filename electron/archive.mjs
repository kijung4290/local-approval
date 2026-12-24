import { BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { categories } from '../public/catalog.js';
import { appendixHtml, boxClass, esc, paperHtml, pdfBoxes } from '../public/paper.js';
import { composePdf } from '../src/pdf.mjs';
import { Problem, safeName } from '../src/util.mjs';

const publicFolder = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
export function placeOf(doc) {
  const year = new Date(Date.parse(doc.approved) + 9 * 3600000).getUTCFullYear();
  return [String(year), categories[doc.category].name, safeName([doc.number, doc.title].filter(Boolean).join(' '), 80)];
}

const pageHtml = (title, body, style = '') => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>${esc(title)}</title><style>*{box-sizing:border-box}body{margin:0}h2,h3,p{margin:0}${readFileSync(join(publicFolder, 'paper.css'), 'utf8')}${style}</style></head><body>${body}</body></html>`;

let queue = Promise.resolve();
let waiting = 0;
// 숨은 창 하나에서 차례로 만든다. 스크립트는 끄고, 외부 주소는 불러오지 않는다.
function printHtml(folder, html, options) {
  if (waiting >= 40) return Promise.reject(new Problem('PDF를 만드는 요청이 많습니다. 잠시 뒤 다시 시도해 주세요.', 503));
  waiting += 1;
  const run = queue.then(async () => {
    const page = join(folder, `보관중-${Date.now()}.html`);
    const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, partition: 'archive' } });
    try {
      await writeFile(page, html);
      await win.loadURL(pathToFileURL(page).href);
      return await win.webContents.printToPDF({ printBackground: true, ...options });
    } finally {
      win.destroy();
      await unlink(page).catch(() => {});
    }
  }).finally(() => { waiting -= 1; });
  queue = run.catch(() => {});
  return run;
}

const a4 = { pageSize: 'A4', margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } };

/** 결재문서 한 부를 PDF로 만든다. PDF 양식이면 원본 PDF 위에 글자와 서명을 겹친다. */
export async function renderDocument(folder, { doc, org, info, images, paper }) {
  const image = (id) => images[id] || '';
  const office = { org, info };
  if (!doc.pdf) return printHtml(folder, pageHtml(doc.title, paperHtml(doc, office, image)), a4);
  const boxes = pdfBoxes(doc, office, image);
  const layers = [];
  for (const [index, size] of doc.pdf.sizes.entries()) {
    const mine = boxes.filter((box) => box.page === index + 1);
    if (!mine.length) { layers.push(null); continue; }
    const pct = (value) => Math.round(value * 1e6) / 1e4 + '%';
    const html = mine.map((box) => `<div class="${boxClass(box)}" style="left:${pct(box.x)};top:${pct(box.y)};width:${pct(box.w)};height:${pct(box.h)};font-size:${box.size}pt"><span>${box.html}</span></div>`).join('');
    layers.push(await printHtml(folder, pageHtml(doc.title, `<div class="pdf-layer" style="position:relative;width:${size.w}pt;height:${size.h}pt;overflow:hidden">${html}</div>`, `@page{size:${size.w}pt ${size.h}pt;margin:0}`),
      { preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } }));
  }
  const appendix = appendixHtml(doc, office, image);
  return composePdf(paper, layers, appendix ? await printHtml(folder, pageHtml(doc.title, appendix), a4) : null, doc.title, doc.pdf.room);
}

// 결재가 끝난 문서를 PDF와 첨부파일로 풀어 둔다. 프로그램이 없어도 폴더에서 바로 열 수 있다.
export function startArchive({ store, folder, onProblem }) {
  const root = join(folder, '보관함');
  const failures = new Map();
  let working = false;
  let stopped = false;

  async function save(id) {
    const data = store.forPdf(id);
    const place = placeOf(data.doc);
    const target = join(root, ...place);
    const pdf = await renderDocument(folder, data);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, place[2] + '.pdf'), pdf);
    for (const [index, file] of data.files.entries()) await writeFile(join(target, '붙임' + (index + 1) + ' ' + safeName(file.filename.replace(/(\.[^.]{1,8})?$/, ''), 60) + (/\.[^.\\/:*?"<>| ]{1,8}$/.exec(file.filename)?.[0] || '')), file.data);
    if (!stopped) store.markArchived(id, place.join('/'));
  }

  async function drain() {
    if (working || stopped) return;
    working = true;
    try {
      for (;;) {
        const next = stopped ? undefined : store.archiveQueue().find((id) => (failures.get(id) || 0) < 3);
        if (!next) break;
        try { await save(next); } catch (error) { failures.set(next, (failures.get(next) || 0) + 1); onProblem(error); }
      }
    } finally { working = false; }
  }
  const off = store.onCompleted(() => setImmediate(drain));
  // 지난번에 만들다가 꺼진 임시 파일이 있으면 치우고 이어서 만든다.
  const begin = async () => {
    for (const name of (await readdir(folder)).filter((item) => Number(/^보관중-(\d+)\.html$/.exec(item)?.[1]) < Date.now() - 60000)) await unlink(join(folder, name));
    await drain();
  };
  setTimeout(() => begin().catch(onProblem), 3000).unref();
  return { root, drain, stop() { stopped = true; off(); } };
}
