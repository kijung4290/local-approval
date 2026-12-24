import { BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { categories } from '../public/catalog.js';
import { esc, paperHtml } from '../public/paper.js';
import { cleanFileName } from '../src/util.mjs';

const publicFolder = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
// 윈도우에서 쓸 수 없는 글자와 끝의 점·공백을 없애고, 경로가 너무 길어지지 않게 자른다.
export const safeName = (value, max = 60) => [...cleanFileName(value).replaceAll('_', ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').replace(/[. ]+$/, '') || '문서';

export function placeOf(doc) {
  const year = new Date(Date.parse(doc.approved) + 9 * 3600000).getUTCFullYear();
  return [String(year), categories[doc.category].name, safeName([doc.number, doc.title].filter(Boolean).join(' '), 80)];
}

function pageHtml({ doc, org, info, images }) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
    <title>${esc(doc.title)}</title><style>*{box-sizing:border-box}body{margin:0}h2,h3,p{margin:0}${readFileSync(join(publicFolder, 'paper.css'), 'utf8')}</style></head><body>${paperHtml(doc, { org, info }, (id) => images[id] || '')}</body></html>`;
}

// 결재가 끝난 문서를 PDF와 첨부파일로 풀어 둔다. 프로그램이 없어도 폴더에서 바로 열 수 있다.
export function startArchive({ store, folder, onProblem }) {
  const root = join(folder, '보관함');
  const failures = new Map();
  let working = false;
  let stopped = false;

  async function save(id) {
    const data = store.forArchive(id);
    const place = placeOf(data.doc);
    const target = join(root, ...place);
    const page = join(folder, `보관중-${id}.html`);
    const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, partition: 'archive' } });
    try {
      await writeFile(page, pageHtml(data));
      await win.loadURL(pathToFileURL(page).href);
      const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
      await mkdir(target, { recursive: true });
      await writeFile(join(target, place[2] + '.pdf'), pdf);
      for (const [index, file] of data.files.entries()) await writeFile(join(target, '붙임' + (index + 1) + ' ' + safeName(file.filename.replace(/(\.[^.]{1,8})?$/, ''), 60) + (/\.[^.\\/:*?"<>| ]{1,8}$/.exec(file.filename)?.[0] || '')), file.data);
    } finally {
      win.destroy();
      await unlink(page).catch(() => {});
    }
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
    for (const name of (await readdir(folder)).filter((item) => /^보관중-\d+\.html$/.test(item))) await unlink(join(folder, name));
    await drain();
  };
  setTimeout(() => begin().catch(onProblem), 3000).unref();
  return { root, drain, stop() { stopped = true; off(); } };
}
