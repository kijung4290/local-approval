// 설치하지 않고 명령줄로 실행할 때 쓰는 시작 파일. 설치형 앱은 electron/main.mjs에서 같은 서버를 켠다.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreBackup, startHost } from './src/host.mjs';

const base = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const value = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const demo = args.includes('--demo');
const lan = args.includes('--lan');
const port = Number(value('--port') ?? (demo ? 8788 : 8787));
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('포트는 1024~65535 사이의 숫자여야 합니다.');
const folder = value('--data') ? resolve(value('--data')) : join(base, demo ? 'tmp/demo' : 'data');

function openBrowser(address) {
  const [command, list] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', address]]
    : process.platform === 'darwin' ? ['open', [address]] : ['xdg-open', [address]];
  const child = spawn(command, list, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log('브라우저에서 ' + address + ' 주소를 열어 주세요.'));
  child.unref();
}

if (args.includes('--restore')) {
  if (!value('--data')) throw new Error('--restore를 사용할 때는 --data로 새 저장 폴더를 지정해 주세요.');
  await restoreBackup(resolve(value('--restore')), folder);
  console.log('백업을 복원했습니다.  ' + folder);
} else {
  try {
    const { version } = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
    const host = await startHost({ folder, port, lan, demo, version });
    console.log((demo ? '체험용 ' : '') + '전자결재  ' + host.address);
    host.addresses().forEach((address) => console.log('다른 PC에서  ' + address + '  (확인 코드 ' + host.tls.code + ')'));
    console.log('저장 폴더  ' + folder);
    if (args.includes('--open')) openBrowser(host.address);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => host.close().then(() => process.exit(0)));
  } catch (error) {
    if (error.code === 'EADDRINUSE' && args.includes('--open')) openBrowser((lan ? 'https' : 'http') + '://127.0.0.1:' + port);
    console.error(error.code === 'EADDRINUSE' ? '포트 ' + port + '를 이미 사용하고 있습니다. 이미 켜 둔 전자결재가 있는지 확인해 주세요.' : error.message);
    process.exitCode = 1;
  }
}
