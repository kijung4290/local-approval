import { app, session } from 'electron';

const repository = 'kijung4290/local-approval';

// 업데이트 통신은 우리 저장소의 릴리스 주소로만 나가게 한다. 결재 자료나 사용자 정보는 보내지 않는다.
export function allowedRequest({ url, method }) {
  if (!['GET', 'HEAD'].includes(method)) return false;
  let target;
  try { target = new URL(url); } catch { return false; }
  if (target.protocol !== 'https:' || target.username || target.password || target.port) return false;
  if (target.hostname === 'github.com') return target.pathname.startsWith('/' + repository + '/releases/');
  return ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname);
}

export async function startUpdates({ onChange, log }) {
  const state = { phase: app.isPackaged ? 'idle' : 'off', version: '', percent: 0 };
  const set = (change) => { Object.assign(state, change); onChange({ ...state }); };
  if (!app.isPackaged) return { state: () => ({ ...state }), check: async () => {}, install() {} };
  const { default: updaterModule } = await import('electron-updater');
  const updateSession = session.fromPartition('electron-updater', { cache: false });
  updateSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowedRequest(details) }));
  const updater = new updaterModule.NsisUpdater({ provider: 'generic', url: `https://github.com/${repository}/releases/latest/download/` });
  Object.assign(updater, { logger: null, autoDownload: true, autoInstallOnAppQuit: true, allowPrerelease: false, allowDowngrade: false, disableWebInstaller: true, disableDifferentialDownload: true });
  updater.on('checking-for-update', () => state.phase !== 'ready' && set({ phase: 'checking' }));
  updater.on('update-not-available', () => set({ phase: 'latest' }));
  updater.on('update-available', ({ version }) => { log('새 버전 ' + version + ' 내려받기 시작'); set({ phase: 'downloading', version, percent: 0 }); });
  updater.on('download-progress', ({ percent }) => set({ percent: Math.round(percent) }));
  updater.on('update-downloaded', ({ version }) => { log('새 버전 ' + version + ' 준비됨'); set({ phase: 'ready', version }); });
  updater.on('error', (error) => { log('업데이트 오류 ' + (error.code || error.name)); if (state.phase !== 'ready') set({ phase: 'error' }); });
  // 윈도우가 꺼지는 중에는 설치를 시작하지 않는다. 다음에 켤 때 다시 준비한다.
  app.on('browser-window-created', (_event, win) => win.on('query-session-end', () => { updater.autoInstallOnAppQuit = false; }));
  const check = () => ['checking', 'downloading', 'ready'].includes(state.phase) ? Promise.resolve() : updater.checkForUpdates().then(() => {}, () => {});
  setTimeout(check, 8000).unref();
  setInterval(check, 3 * 3600000).unref();
  return { state: () => ({ ...state }), check, install: () => updater.quitAndInstall(true, true) };
}
