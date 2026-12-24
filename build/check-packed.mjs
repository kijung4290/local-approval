// 포장한 앱 안에서 서버와 업데이트 모듈이 실제로 불러와지는지 확인한다: node build/check-packed.mjs
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// 프로젝트 안에서 돌리면 빠진 부품을 바깥 node_modules에서 찾아 쓰고 통과해 버린다. 반드시 다른 곳으로 옮겨 확인한다.
const folder = join(mkdtempSync(join(tmpdir(), 'approval-check-')), 'app');
cpSync(resolve('dist/win-unpacked'), folder, { recursive: true });
const program = join(folder, readdirSync(folder).find((name) => name.endsWith('.exe')));
const asar = pathToFileURL(join(folder, 'resources', 'app.asar')).href;
const code = `
  const { startHost } = await import('${asar}/src/host.mjs');
  await import('${asar}/node_modules/electron-updater/out/main.js');
  const host = await startHost({ folder: process.env.CHECK_FOLDER, port: 8899, demo: true });
  const page = await (await fetch(host.address + '/')).text();
  const session = await (await fetch(host.address + '/api/session')).json();
  if (!page.includes('전자결재') || session.application !== 'welfare-local-approval' || host.store.budgets().length !== 3) throw new Error('응답이 다릅니다.');
  const { libs } = await import('${asar}/public/libs.js');
  for (const path of [libs.rhwp + 'rhwp.js', libs.rhwp + 'rhwp_bg.wasm', libs.docx, libs.zip, libs.numfmt, '/pdfjs/pdf.min.mjs', '/pdfjs/pdf.worker.min.mjs', '/pdfjs/cmaps/KSC-EUC-H.bcmap', '/fonts/PretendardVariable.woff2', '/img/icon-document.svg']) {
    if ((await fetch(host.address + path)).status !== 200) throw new Error('빠진 파일: ' + path);
  }
  const { pageSizes, composePdf } = await import('${asar}/src/pdf.mjs');
  const { PDFDocument } = await import('${asar}/node_modules/pdf-lib/cjs/index.js');
  const make = async () => { const pdf = await PDFDocument.create(); pdf.addPage([300, 400]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 }); return Buffer.from(await pdf.save()); };
  const made = await composePdf(await make(), [await make()], await make());
  if ((await pageSizes(made)).length !== 2) throw new Error('PDF 합성이 되지 않습니다.');
  await host.close();
  console.log('포장된 앱 확인 완료');`;
execFileSync(program, ['--input-type=module', '-e', code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CHECK_FOLDER: mkdtempSync(join(tmpdir(), 'approval-check-')) }, stdio: 'inherit', timeout: 60000 });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!readFileSync('dist/latest.yml', 'utf8').includes('version: ' + version)) throw new Error('latest.yml 버전이 다릅니다.');
