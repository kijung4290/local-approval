import { constants, createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { seedDemo } from './demo.mjs';
import { createWeb } from './http.mjs';
import { answerDiscovery, mainAddresses } from './network.mjs';
import { schemaVersion } from './schema.mjs';
import { makeStore, today } from './store.mjs';
import { ensureCertificate } from './tls.mjs';

const publicFolder = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
export const databaseName = 'approval.sqlite';
const backupName = /^전자결재-\d{4}-\d{2}-\d{2}\.sqlite$/;

// 백업 파일이 맞는지, 이 프로그램이 읽을 수 있는 판인지 확인한다.
export function checkBackup(file) {
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    const names = source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
    const valid = source.prepare('PRAGMA quick_check').all().every((row) => row.quick_check === 'ok');
    if (!valid || !['documents', 'users', 'ledger', 'sessions', 'settings'].every((name) => names.includes(name))) throw new Error('전자결재 백업 파일이 아니거나 손상되었습니다.');
    if (source.prepare('PRAGMA user_version').get().user_version > schemaVersion) throw new Error('더 새로운 버전에서 만든 백업입니다. 프로그램을 먼저 업데이트해 주세요.');
  } finally {
    source.close();
  }
}

export async function restoreBackup(file, folder) {
  checkBackup(file);
  await mkdir(folder, { recursive: true });
  const target = join(folder, databaseName);
  if (existsSync(target)) throw new Error('이 폴더에는 이미 결재 자료가 있습니다. 빈 폴더를 선택해 주세요.');
  await copyFile(file, target, constants.COPYFILE_EXCL);
  const restored = new DatabaseSync(target);
  try { restored.exec('DELETE FROM sessions'); } finally { restored.close(); }
}

async function writeCopy(store, path) {
  await backup(store.db, path);
  const copy = new DatabaseSync(path);
  try { copy.exec('PRAGMA journal_mode = DELETE; DELETE FROM sessions;'); } finally { copy.close(); }
}

/** 결재 자료를 보관하는 PC에서 돌아가는 서버 한 벌. Electron 앱과 명령줄이 함께 쓴다. */
export async function startHost({ folder, port, lan = false, demo = false, version = '', extraBackup = () => '', onProblem = console.error }) {
  await mkdir(folder, { recursive: true });
  const database = join(folder, databaseName);
  const backups = join(folder, 'backups');
  // 새 버전이 자료 구조를 바꾸기 전에, 바꾸기 전 모습을 따로 남겨 둔다.
  if (existsSync(database)) {
    const before = new DatabaseSync(database);
    try {
      const { user_version: old } = before.prepare('PRAGMA user_version').get();
      if (old < schemaVersion && before.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name = 'users'").get()) {
        await mkdir(backups, { recursive: true });
        await backup(before, join(backups, '업데이트전-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '.sqlite'));
      }
    } finally { before.close(); }
  }
  const store = makeStore(database);
  let web;
  let discovery;
  try {
    if (demo && store.needsSetup()) seedDemo(store);
    store.tidy();
    const tls = lan ? ensureCertificate(folder) : null;

    const download = async (res, attachmentName) => {
      const temporary = await mkdtemp(join(folder, 'backup-'));
      const path = join(temporary, databaseName);
      try {
        await writeCopy(store, path);
        const { size } = await stat(path);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Content-Disposition': attachmentName('전자결재-' + today() + '.sqlite') });
        await pipeline(createReadStream(path), res);
      } finally {
        for (const name of await readdir(temporary)) await unlink(join(temporary, name));
        await rmdir(temporary);
      }
    };
    web = await createWeb({ store, port, publicFolder, tls, demo, version, backup: download, onProblem });
    await new Promise((resolve, reject) => {
      web.server.once('error', reject);
      web.server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => { web.server.off('error', reject); resolve(); });
    });
    web.server.on('error', onProblem);
    if (lan) discovery = answerDiscovery(() => ({ port, org: store.org(), fingerprint: tls.fingerprint }), onProblem);

    let working = null;
    // 하루 한 번 자료를 복사해 14일치를 남긴다. 따로 고른 폴더(외장 디스크 등)에도 함께 둔다.
    const dailyBackup = (force = false) => working ||= (async () => {
      const name = '전자결재-' + today() + '.sqlite';
      const result = { path: join(backups, name), extra: '' };
      await mkdir(backups, { recursive: true });
      if (force || !existsSync(result.path)) {
        const part = result.path + '.part';
        if (existsSync(part)) await unlink(part);
        await writeCopy(store, part);
        await rename(part, result.path);
      }
      const old = (await readdir(backups)).filter((item) => backupName.test(item)).sort().slice(0, -14);
      for (const item of old) await unlink(join(backups, item));
      const extra = extraBackup();
      if (extra && existsSync(extra) && (force || !existsSync(join(extra, name)))) {
        await copyFile(result.path, join(extra, name));
        result.extra = join(extra, name);
      }
      return result;
    })().finally(() => { working = null; });
    let timer;
    let firstRun;
    if (!demo) {
      const quietly = () => dailyBackup().catch(onProblem);
      firstRun = setTimeout(quietly, 5000);
      firstRun.unref();
      timer = setInterval(quietly, 3 * 3600000);
      timer.unref();
    }
    return {
      store, web, folder, port, tls, dailyBackup, backups,
      address: (tls ? 'https://' : 'http://') + '127.0.0.1:' + port,
      addresses: () => lan ? mainAddresses().map((ip) => 'https://' + ip + ':' + port) : [],
      // 프로그램이 꺼질 때는 기다릴 수 없으므로 바로 닫는다. 저장은 문서마다 이미 확정되어 있다.
      closeNow() {
        clearInterval(timer);
        clearTimeout(firstRun);
        discovery?.close();
        web.close();
        try { store.db.close(); } catch { /* 백업 중이면 프로그램 종료와 함께 닫힌다. */ }
      },
      async close() {
        clearInterval(timer);
        clearTimeout(firstRun);
        discovery?.close();
        web.close();
        await working?.catch(() => {});
        store.db.close();
      }
    };
  } catch (error) {
    discovery?.close();
    web?.close();
    store.db.close();
    throw error;
  }
}
