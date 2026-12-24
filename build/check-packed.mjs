// 포장한 앱 안에서 서버와 업데이트 모듈이 실제로 불러와지는지 확인한다: node build/check-packed.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const folder = resolve('dist/win-unpacked');
const program = join(folder, readdirSync(folder).find((name) => name.endsWith('.exe')));
const asar = pathToFileURL(join(folder, 'resources', 'app.asar')).href;
const code = `
  const { startHost } = await import('${asar}/src/host.mjs');
  await import('${asar}/node_modules/electron-updater/out/main.js');
  const host = await startHost({ folder: process.env.CHECK_FOLDER, port: 8899, demo: true });
  const page = await (await fetch(host.address + '/')).text();
  const session = await (await fetch(host.address + '/api/session')).json();
  if (!page.includes('전자결재') || session.application !== 'welfare-local-approval' || host.store.budgets().length !== 3) throw new Error('응답이 다릅니다.');
  await host.close();
  console.log('포장된 앱 확인 완료');`;
execFileSync(program, ['--input-type=module', '-e', code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CHECK_FOLDER: mkdtempSync(join(tmpdir(), 'approval-check-')) }, stdio: 'inherit', timeout: 60000 });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!readFileSync('dist/latest.yml', 'utf8').includes('version: ' + version)) throw new Error('latest.yml 버전이 다릅니다.');
