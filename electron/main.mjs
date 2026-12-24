import { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, session, shell } from 'electron';
import { X509Certificate } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkBackup, databaseName, restoreBackup, startHost } from '../src/host.mjs';
import { application, findHosts, isPrivate } from '../src/network.mjs';
import { fingerprint, pairingCode } from '../src/tls.mjs';
import { renderDocument, startArchive } from './archive.mjs';
import { safeName } from '../src/util.mjs';
import { openConfig } from './config.mjs';
import { firewallReady, openFirewall } from './firewall.mjs';
import { startUpdates } from './updater.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const icon = join(here, '..', 'build', 'icon.png');
const setupPage = pathToFileURL(join(here, 'ui', 'index.html')).href;
const title = '복지관 전자결재';

// 시험할 때는 다른 폴더를 써서 실제 자료를 건드리지 않는다.
app.setPath('userData', process.env.LOCAL_APPROVAL_DATA ? resolve(process.env.LOCAL_APPROVAL_DATA) : join(app.getPath('appData'), 'local-approval'));
app.setAppUserModelId('kr.parkjuim.local-approval');
const userData = app.getPath('userData');
const config = openConfig(userData);

function log(message) {
  const file = join(userData, 'errors.log');
  try {
    if (existsSync(file) && statSync(file).size > 1024 * 1024) writeFileSync(file, '');
    appendFileSync(file, new Date().toISOString() + ' ' + message + '\n');
  } catch { /* 기록하지 못해도 결재는 계속한다. */ }
}
const problem = (error) => log(String(error?.stack || error));
process.on('uncaughtException', problem);
process.on('unhandledRejection', problem);

let host = null;
let demo = false;
let archive = null;
let win = null;
let infoWin = null;
let tray = null;
let updates = null;
let blocker = null;
let base = '';
let trusted = '';
let quitting = false;
let waiting = 0;
let hostError = '';

const changed = () => {
  for (const target of [win, infoWin]) if (target && !target.isDestroyed()) target.webContents.send('setup:change');
  paintTray();
};

/* ---------- 창 ---------- */
// 보관 PC의 인증서는 외부 기관이 보증하지 않는다. 처음 연결할 때 확인한 바로 그 인증서만 받아들인다.
function guardSession() {
  const view = session.fromPartition('persist:approval');
  view.setCertificateVerifyProc(({ certificate }, callback) => {
    try { callback(trusted && fingerprint(new X509Certificate(certificate.data).raw) === trusted ? 0 : -2); } catch { callback(-2); }
  });
  const fromApp = (url) => Boolean(base) && String(url).startsWith(base + '/');
  view.setPermissionRequestHandler((contents, permission, callback) => callback(permission === 'notifications' && fromApp(contents.getURL())));
  view.setPermissionCheckHandler((_contents, permission, origin) => permission === 'notifications' && fromApp(origin.replace(/\/?$/, '/')));
  return view;
}

const preferences = () => ({ preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false });

function guardWindow(target) {
  const contents = target.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => { if (!(base && event.url.startsWith(base + '/')) && !event.url.startsWith(setupPage)) event.preventDefault(); });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function createWindow(hidden) {
  win = new BrowserWindow({ width: 1360, height: 900, minWidth: 420, minHeight: 560, show: false, icon, title, backgroundColor: '#f0f5f7', webPreferences: { ...preferences(), session: guardSession(), plugins: true, backgroundThrottling: false } });
  guardWindow(win);
  win.once('ready-to-show', () => { if (!hidden) win.show(); });
  win.on('close', (event) => {
    if (quitting || !config.get().mode) return;
    event.preventDefault();
    win.hide();
    if (!config.get().trayTold) {
      config.set({ trayTold: true });
      new Notification({ title, icon, body: '창을 닫아도 트레이에서 계속 실행되며 결재 알림을 받습니다. 끝내려면 트레이 아이콘을 눌러 종료하세요.' }).show();
    }
  });
  win.webContents.on('will-prevent-unload', (event) => {
    const leave = dialog.showMessageBoxSync(win, { type: 'question', title, message: '작성 중인 문서가 있습니다.', detail: '저장하지 않은 내용은 사라집니다.', buttons: ['계속 작성', '나가기'], defaultId: 0, cancelId: 0 }) === 1;
    if (leave) event.preventDefault();
    else quitting = false;
  });
  win.webContents.on('did-fail-load', (_event, code, _text, url, main) => { if (main && code !== -3 && base && url.startsWith(base)) showOffline(); });
  win.webContents.on('page-title-updated', (event) => event.preventDefault());
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow(false);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const loadSetup = (view) => win.loadURL(setupPage + '#' + view).catch(problem);
const loadApp = () => win.loadURL(base + '/').catch(() => {});

function showInfo() {
  if (infoWin && !infoWin.isDestroyed()) { infoWin.show(); infoWin.focus(); return; }
  infoWin = new BrowserWindow({ width: 640, height: 800, minWidth: 480, icon, title: '보관 PC 정보', backgroundColor: '#f0f5f7', autoHideMenuBar: true, webPreferences: preferences() });
  guardWindow(infoWin);
  infoWin.removeMenu();
  infoWin.loadURL(setupPage + '#host').catch(problem);
}

/* ---------- 보관 PC / 접속 PC ---------- */
// 윈도우는 127.0.0.1에서 이미 쓰는 번호도 0.0.0.0으로는 열어 주므로, 두 주소를 모두 확인한다.
const canListen = (port, address) => new Promise((done) => {
  const probe = createServer();
  probe.once('error', () => done(false));
  probe.listen(port, address, () => probe.close(() => done(true)));
});
const portFree = async (port) => await canListen(port, '127.0.0.1') && await canListen(port, '0.0.0.0');

async function pickPort(from) {
  for (let port = from; port < from + 20; port += 1) if (await portFree(port)) return port;
  throw new Error('사용할 수 있는 연결 번호(포트)를 찾지 못했습니다.');
}

function stopHost() {
  archive?.stop();
  host?.closeNow();
  if (blocker != null) powerSaveBlocker.stop(blocker);
  [archive, host, blocker, base, trusted] = [null, null, null, '', ''];
  demo = false;
}

async function runHost(hidden, fresh = false) {
  const { folder, port, lan, keepAwake } = config.get();
  host = await startHost({ folder, port, lan, mustExist: !fresh, version: app.getVersion(), extraBackup: () => config.get().extraBackup, renderPdf: (data) => renderDocument(folder, data), onProblem: problem });
  base = host.address;
  trusted = host.tls?.fingerprint || '';
  archive = startArchive({ store: host.store, folder, onProblem: problem });
  if (lan && keepAwake) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!win) createWindow(hidden);
  await loadApp();
}

// 보관 PC에 직접 물어 인증서와 기관 이름을 확인한다. 아직 믿는 단계가 아니므로 아무 정보도 보내지 않는다.
function probe(address, port) {
  return new Promise((done, fail) => {
    const req = request({ host: address, port, path: '/api/session', rejectUnauthorized: false, agent: false, timeout: 5000 }, (res) => {
      const print = fingerprint(res.socket.getPeerCertificate(true).raw);
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { text += part; if (text.length > 20000) req.destroy(); });
      res.on('end', () => {
        try {
          const data = JSON.parse(text);
          if (data.application !== application) throw new Error();
          done({ address, port, fingerprint: print, code: pairingCode(print), org: String(data.org).slice(0, 80) });
        } catch { fail(new Error('이 주소에는 전자결재 보관 PC가 없습니다.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => fail(new Error('연결할 수 없습니다. 보관 PC가 켜져 있는지, 같은 인터넷망인지, 방화벽이 열려 있는지 확인해 주세요.')));
    req.end();
  });
}

async function runClient(hidden) {
  const target = config.get().host;
  base = `https://${target.address}:${target.port}`;
  trusted = target.fingerprint;
  if (!win) createWindow(hidden);
  await loadApp();
}

let retryTimer = null;
function showOffline() {
  clearTimeout(retryTimer);
  loadSetup('offline');
  retryTimer = setTimeout(reconnect, 6000);
}

// 공유기가 주소를 바꿔도, 같은 인증서를 가진 보관 PC를 찾아 새 주소로 다시 잇는다.
async function reconnect() {
  clearTimeout(retryTimer);
  const { mode, host: target } = config.get();
  if (quitting || !win || win.isDestroyed()) return false;
  if (mode === 'host' || demo) { if (host) { await loadApp(); return true; } return false; }
  if (mode !== 'client') return false;
  const same = async (address, port) => (await probe(address, port).catch(() => null))?.fingerprint === target.fingerprint;
  let found = await same(target.address, target.port) ? target : null;
  if (!found) {
    // 찾기 응답은 누구나 흉내 낼 수 있으므로, 직접 연결해 인증서를 확인한 주소만 쓴다.
    for (const item of (await findHosts(1500, true)).filter((entry) => entry.fingerprint === target.fingerprint).slice(0, 10)) if (await same(item.address, item.port)) { found = item; break; }
  }
  // 문서를 쓰는 중이면 화면을 바꾸지 않고 기다린다.
  if (!found || await composing()) { retryTimer = setTimeout(reconnect, 10000); return false; }
  if (found.address !== target.address || found.port !== target.port) config.set({ host: { ...target, address: found.address, port: found.port } });
  await runClient(false);
  return true;
}

// 열어 둔 화면은 보관 PC의 주소가 바뀐 것을 스스로 알 수 없으므로, 1분마다 살펴보고 두 번 이어서 실패하면 새 주소를 찾는다.
let missed = 0;
async function watchHost() {
  const { mode, host: target } = config.get();
  if (mode !== 'client' || !base || !win || win.isDestroyed() || !win.webContents.getURL().startsWith(base)) return;
  const alive = await probe(target.address, target.port).then((item) => item.fingerprint === target.fingerprint, () => false);
  missed = alive ? 0 : missed + 1;
  if (missed >= 2) { missed = 0; await reconnect(); }
}

/* ---------- 트레이 ---------- */
function paintTray() {
  if (!tray) return;
  const { mode } = config.get();
  const update = updates?.state() || { phase: 'off' };
  const labels = { ready: `새 버전 ${update.version} 설치하고 다시 시작`, downloading: `새 버전 내려받는 중 ${update.percent}%`, checking: '업데이트 확인 중', error: '업데이트 다시 확인', latest: '업데이트 확인 (최신 버전)', idle: '업데이트 확인' };
  tray.setToolTip(title + (waiting ? ` · 결재 대기 ${waiting}건` : '') + (mode === 'host' ? ' · 보관 PC' : ''));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '전자결재 열기', click: showWindow },
    ...(mode === 'host' ? [{ type: 'separator' }, { label: '보관 PC 정보·직원 연결 안내', click: showInfo }, { label: 'PDF 보관함 열기', click: () => openFolder('archive') }, { label: '백업 폴더 열기', click: () => openFolder('backups') }] : []),
    { type: 'separator' },
    ...(update.phase === 'off' ? [] : [{ label: labels[update.phase], enabled: !['checking', 'downloading'].includes(update.phase), click: () => update.phase === 'ready' ? installUpdate() : updates.check() }]),
    { label: '윈도우를 켤 때 자동 실행', type: 'checkbox', checked: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin, enabled: app.isPackaged, click: (item) => setAutoStart(item.checked) },
    ...(mode === 'client' ? [{ label: '다른 보관 PC로 바꾸기', click: confirmReset }] : []),
    { type: 'separator' }, { label: `버전 ${app.getVersion()}`, enabled: false }, { label: '종료', click: quit }
  ]));
}

const setAutoStart = (on) => { if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] }); };
function openFolder(kind) {
  if (!host) return;
  const folder = { archive: archive?.root, backups: host.backups, data: host.folder }[kind];
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  shell.openPath(folder);
}

function quit() {
  if (config.get().mode === 'host' && config.get().lan && host && !demo && host.web.watching() > 0) {
    const go = dialog.showMessageBoxSync({ type: 'warning', title, message: '다른 직원이 접속해 있습니다.', detail: '보관 PC에서 전자결재를 끝내면 모든 직원이 결재를 볼 수 없습니다.', buttons: ['계속 실행', '그래도 종료'], defaultId: 0, cancelId: 0 });
    if (go !== 1) return;
  }
  quitting = true;
  app.quit();
}

function confirmReset() {
  showWindow();
  if (dialog.showMessageBoxSync(win, { type: 'question', title, message: '연결한 보관 PC를 바꿀까요?', detail: '결재 자료는 보관 PC에 그대로 있습니다. 이 PC에서 연결 정보만 지웁니다.', buttons: ['취소', '바꾸기'], defaultId: 0, cancelId: 0 }) !== 1) return;
  resetMode();
}

async function resetMode() {
  clearTimeout(retryTimer);
  stopHost();
  config.set({ mode: '', host: null });
  await session.fromPartition('persist:approval').clearStorageData();
  await loadSetup('start');
  changed();
}

/* ---------- 업데이트 ---------- */
async function installUpdate() {
  if (updates?.state().phase !== 'ready') return;
  if (await composing()) {
    showWindow();
    dialog.showMessageBoxSync(win, { type: 'info', title, message: '작성 중인 문서를 먼저 저장해 주세요.', detail: '문서를 저장하거나 다른 화면으로 옮긴 뒤 다시 설치해 주세요. 전자결재를 종료할 때도 자동으로 설치됩니다.', buttons: ['확인'] });
    return;
  }
  if (host && !demo) await host.dailyBackup(true).catch(problem);
  quitting = true;
  updates.install();
}

const composing = async () => { try { return Boolean(win && !win.isDestroyed() && await win.webContents.executeJavaScript("Boolean(document.querySelector('#compose, dialog[open]'))")); } catch { return false; } };
// 자리를 20분 넘게 비웠고 다른 직원도 쓰지 않을 때 조용히 새 버전으로 바꾼다. 보관 PC는 늘 켜져 있어 종료할 때만 설치하면 업데이트가 미뤄지기 때문이다.
async function updateWhenIdle() {
  if (updates?.state().phase !== 'ready' || powerMonitor.getSystemIdleTime() < 20 * 60) return;
  const others = host ? host.web.watching() > 0 : false;
  if ((others && new Date().getHours() >= 5) || await composing()) return;
  log('쉬는 시간에 새 버전 설치');
  config.set({ quietStart: !win?.isVisible() });
  await installUpdate();
}

/* ---------- 설정 화면과 주고받기 ---------- */
const fromSetup = (event) => event.senderFrame === event.sender.mainFrame && event.senderFrame.url.startsWith(setupPage);
const handle = (name, callback) => ipcMain.handle('setup:' + name, async (event, value) => {
  if (!fromSetup(event)) return { error: '허용되지 않은 요청입니다.' };
  try { return { value: await callback(value, BrowserWindow.fromWebContents(event.sender)) }; } catch (error) {
    if (!/[가-힣]/.test(error.message)) problem(error);
    return { error: /[가-힣]/.test(error.message) ? error.message : '처리하지 못했습니다. (' + (error.code || error.message) + ')' };
  }
});
const target = (value) => {
  const port = Number(value?.port ?? 8787);
  if (typeof value?.address !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(value.address) || !isPrivate(value.address)) throw new Error('같은 인터넷망의 주소를 입력해 주세요. 예: 192.168.0.10');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('포트 번호를 확인해 주세요.');
  return { address: value.address, port };
};
const inside = (parent, child) => { const path = relative(parent, child); return !path || (!path.startsWith('..') && !isAbsolute(path)); };
// 드라이브 문자만으로는 네트워크·클라우드 드라이브인지 알 수 없어 윈도우에 물어본다.
const driveOf = (folder) => new Promise((done) => {
  const letter = /^[a-z]:/i.exec(parse(folder).root)?.[0];
  if (!letter) { done(''); return; }
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$d = [System.IO.DriveInfo]::new('${letter}'); [Console]::OutputEncoding = [Text.Encoding]::UTF8; "$($d.DriveType) $($d.VolumeLabel)"`], { windowsHide: true, timeout: 15000 }, (_error, text) => done(String(text || '').trim()));
});
async function checkFolder(folder) {
  // 업데이트할 때 설치 폴더는 통째로 지워지고 새로 만들어진다.
  if (inside(dirname(process.execPath), folder)) throw new Error('프로그램이 설치된 폴더에는 자료를 둘 수 없습니다. 업데이트할 때 함께 지워집니다. 다른 폴더를 선택해 주세요.');
  if (folder.startsWith('\\\\')) throw new Error('네트워크 공유 폴더에는 자료를 안전하게 보관할 수 없습니다. 이 PC의 디스크를 선택해 주세요.');
  const drive = await driveOf(folder);
  if (/^Network/.test(drive)) throw new Error('네트워크 드라이브에는 자료를 안전하게 보관할 수 없습니다. 이 PC의 디스크를 선택해 주세요.');
  if (/^(Removable|CDRom)/.test(drive)) throw new Error('USB처럼 뺄 수 있는 디스크에는 자료를 둘 수 없습니다. 이 PC의 디스크를 선택해 주세요.');
  if (/Google Drive|iCloud|Dropbox|OneDrive/i.test(drive) || /[\\/](OneDrive|Dropbox|Google ?Drive|Google 드라이브|내 드라이브|My Drive|iCloud ?Drive|네이버|MYBOX)/i.test(folder)) throw new Error('클라우드와 동기화되는 폴더에서는 자료가 깨질 수 있습니다. 다른 폴더를 선택해 주세요.');
}

function registerIpc() {
  handle('info', () => {
    const { mode, lan, folder, port, host: saved, extraBackup, keepAwake } = config.get();
    return { mode, demo, lan, port, folder: folder || join(userData, 'data'), saved, extraBackup, keepAwake, version: app.getVersion(), computer: hostname(), error: hostError, packaged: app.isPackaged,
      autoStart: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin, update: updates?.state() || { phase: 'off' },
      running: host ? { org: host.store.org(), addresses: host.addresses(), code: host.tls?.code || '', hex: host.tls?.hex || '', watching: host.web.watching(), needsSetup: host.store.needsSetup() } : null };
  });
  handle('find', async () => (await findHosts(2000)).map((item) => ({ ...item, code: pairingCode(item.fingerprint) })));
  handle('probe', (value) => { const { address, port } = target(value); return probe(address, port); });
  handle('folder', async (_value, owner) => {
    const { filePaths } = await dialog.showOpenDialog(owner, { title: '결재 자료를 보관할 폴더', properties: ['openDirectory', 'createDirectory'] });
    if (!filePaths[0]) return null;
    await checkFolder(filePaths[0]);
    return existsSync(join(filePaths[0], databaseName)) ? filePaths[0] : join(filePaths[0], '전자결재자료');
  });
  handle('backupFile', async (_value, owner) => {
    const { filePaths } = await dialog.showOpenDialog(owner, { title: '전자결재 백업 파일', filters: [{ name: '전자결재 백업', extensions: ['sqlite'] }], properties: ['openFile'] });
    if (!filePaths[0]) return null;
    checkBackup(filePaths[0]);
    return filePaths[0];
  });
  handle('host', async (value) => {
    const folder = value.folder ? resolve(value.folder) : join(userData, 'data');
    await checkFolder(folder);
    if (value.backup) await restoreBackup(resolve(value.backup), folder);
    stopHost();
    config.set({ mode: 'host', folder, port: await pickPort(8787), lan: value.lan === true, host: null });
    setAutoStart(value.autoStart === true);
    try { await runHost(false, true); } catch (error) { config.set({ mode: '' }); stopHost(); throw error; }
    hostError = '';
    changed();
    if (value.lan === true) showInfo();
    return true;
  });
  handle('client', async (value) => {
    const { address, port } = target(value);
    const found = await probe(address, port);
    if (found.fingerprint !== value.fingerprint) throw new Error('확인한 보관 PC와 다른 PC가 응답했습니다. 다시 찾아 주세요.');
    stopHost();
    config.set({ mode: 'client', host: { address, port, fingerprint: found.fingerprint, org: found.org } });
    setAutoStart(value.autoStart === true);
    await runClient(false);
    changed();
    return true;
  });
  handle('demo', async () => {
    stopHost();
    demo = true;
    host = await startHost({ folder: join(userData, 'demo'), port: await pickPort(8807), demo: true, version: app.getVersion(), renderPdf: (data) => renderDocument(join(userData, 'demo'), data), onProblem: problem });
    base = host.address;
    await loadApp();
    return true;
  });
  handle('firewall', async (open) => { config.set({ firewallAsked: true }); return open ? openFirewall() : firewallReady(); });
  handle('option', async ({ name, value }) => {
    if (name === 'autoStart') setAutoStart(value === true);
    if (name === 'keepAwake') {
      config.set({ keepAwake: value === true });
      if (blocker != null) { powerSaveBlocker.stop(blocker); blocker = null; }
      if (value === true && host && config.get().lan) blocker = powerSaveBlocker.start('prevent-app-suspension');
    }
    if (name === 'lan' && config.get().mode === 'host') {
      if (await composing()) throw new Error('작성 중인 문서를 먼저 저장해 주세요. 바꾸면 화면이 다시 열립니다.');
      config.set({ lan: value === true });
      stopHost();
      await runHost(false);
    }
    changed();
    return true;
  });
  handle('open', (kind) => openFolder(kind));
  handle('backupNow', async () => (await host.dailyBackup(true)).extra ? '백업했습니다. 따로 고른 폴더에도 복사했습니다.' : '백업했습니다.');
  handle('extraBackup', async (clear, owner) => {
    if (clear) { config.set({ extraBackup: '' }); return ''; }
    const { filePaths } = await dialog.showOpenDialog(owner, { title: '백업을 하나 더 둘 폴더 (외장 디스크 등)', properties: ['openDirectory', 'createDirectory'] });
    if (filePaths[0]) { config.set({ extraBackup: filePaths[0] }); await host.dailyBackup(true); }
    return config.get().extraBackup;
  });
  handle('retry', async () => {
    if (config.get().mode === 'host' && !host) { await boot(false); return Boolean(host); }
    return reconnect();
  });
  handle('reset', resetMode);
  // 자료를 열지 못할 때 같은 폴더에 백업을 되살린다. 문제가 생긴 파일은 지우지 않고 이름만 바꿔 남긴다.
  handle('restore', async (_value, owner) => {
    const { mode, folder } = config.get();
    if (mode !== 'host' || host) throw new Error('자료가 열려 있을 때는 되살릴 수 없습니다.');
    const { filePaths } = await dialog.showOpenDialog(owner, { title: '되살릴 백업 파일', defaultPath: join(folder, 'backups'), filters: [{ name: '전자결재 백업', extensions: ['sqlite'] }], properties: ['openFile'] });
    if (!filePaths[0]) return false;
    checkBackup(filePaths[0]);
    if (dialog.showMessageBoxSync(owner, { type: 'warning', title, message: '이 백업으로 되살릴까요?', detail: '백업한 뒤에 작성한 문서는 들어 있지 않습니다. 지금 파일은 이름을 바꿔 그대로 남겨 둡니다.', buttons: ['취소', '되살리기'], defaultId: 0, cancelId: 0 }) !== 1) return false;
    const mark = '.' + new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '.old';
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(join(folder, databaseName + suffix))) renameSync(join(folder, databaseName + suffix), join(folder, databaseName + suffix + mark));
    await restoreBackup(filePaths[0], folder);
    await boot(false);
    return Boolean(host);
  });
  handle('update', () => updates?.state().phase === 'ready' ? installUpdate() : updates?.check());

  const fromApproval = (event) => win && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame && Boolean(base) && event.senderFrame.url.startsWith(base + '/');
  ipcMain.on('shell:show', (event) => { if (fromApproval(event)) showWindow(); });
  ipcMain.on('shell:badge', (event, count) => {
    if (!fromApproval(event) || !Number.isInteger(count) || count < 0) return;
    if (count > waiting && !win.isFocused()) win.flashFrame(true);
    waiting = count;
    win.setOverlayIcon(count ? nativeImage.createFromPath(join(here, '..', 'build', 'dot.png')) : null, count ? '결재 대기 ' + count + '건' : '');
    paintTray();
  });
  ipcMain.handle('shell:pdf', async (event, name) => {
    if (!fromApproval(event)) return false;
    const { filePath } = await dialog.showSaveDialog(win, { title: 'PDF로 저장', defaultPath: join(app.getPath('documents'), safeName(name, 80) + '.pdf'), filters: [{ name: 'PDF 문서', extensions: ['pdf'] }] });
    if (!filePath) return false;
    writeFileSync(filePath, await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }));
    return true;
  });
}

/* ---------- 시작과 끝 ---------- */
async function boot(hidden) {
  const { mode } = config.get();
  try {
    if (mode === 'host') await runHost(hidden);
    else if (mode === 'client') await runClient(hidden);
    else { createWindow(false); await loadSetup('start'); }
    hostError = '';
  } catch (error) {
    problem(error);
    hostError = error.code === 'EADDRINUSE' ? `연결 번호 ${config.get().port}을(를) 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄거나 PC를 다시 시작해 주세요.` : /[가-힣]/.test(error.message) ? error.message : '결재 자료를 열지 못했습니다. (' + (error.code || error.message) + ')';
    if (!win) createWindow(false);
    await loadSetup('offline');
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => { if (!config.get().mode) app.quit(); });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', stopHost);
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '보기', submenu: [{ label: '새로고침', accelerator: 'F5', click: () => { if (base) loadCurrent(); } }, { role: 'zoomIn', label: '크게', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut', label: '작게' }, { role: 'resetZoom', label: '원래 크기' }, { role: 'togglefullscreen', label: '전체 화면' }] },
      { label: '편집', submenu: [{ role: 'undo', label: '실행 취소' }, { role: 'redo', label: '다시 실행' }, { type: 'separator' }, { role: 'cut', label: '잘라내기' }, { role: 'copy', label: '복사' }, { role: 'paste', label: '붙여넣기' }, { role: 'selectAll', label: '모두 선택' }] }
    ]));
    registerIpc();
    const { quietStart } = config.get();
    if (quietStart) config.set({ quietStart: false });
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
    tray.on('click', showWindow);
    await boot(quietStart || process.argv.includes('--hidden'));
    win.setAutoHideMenuBar(true);
    updates = await startUpdates({ onChange: changed, log }).catch((error) => { problem(error); return null; });
    paintTray();
    setInterval(() => updateWhenIdle().catch(problem), 10 * 60000).unref();
    setInterval(() => watchHost().catch(problem), 60000).unref();
  });
}
function loadCurrent() { win.webContents.getURL().startsWith(base) ? win.webContents.reload() : reconnect(); }
