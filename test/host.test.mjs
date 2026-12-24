import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from 'node:tls';
import { restoreBackup, startHost } from '../src/host.mjs';
import { cleanAnswer, findHosts, isPrivate } from '../src/network.mjs';
import { base } from '../src/schema.mjs';
import { makeStore, today } from '../src/store.mjs';
import { createCertificate, fingerprint, pairingCode } from '../src/tls.mjs';

const folder = mkdtempSync(join(tmpdir(), '전자결재-시험-'));
// 한글 경로에서 rmSync(recursive)가 죽는 Node 판이 있어 하나씩 지운다.
const wipe = (path) => { for (const name of readdirSync(path)) { const item = join(path, name); statSync(item).isDirectory() ? wipe(item) : unlinkSync(item); } rmdirSync(path); };
const freePort = () => new Promise((resolve) => { const probe = createServer().listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const lanAddress = Object.values(networkInterfaces()).flat().find((item) => item.family === 'IPv4' && !item.internal && isPrivate(item.address))?.address;

let host;
let port;
const admin = { username: 'admin', password: 'admin-password', name: '관리자', department: '운영팀', position: '팀장', org: '시험 기관' };
before(async () => {
  port = await freePort();
  host = await startHost({ folder: join(folder, '자료'), port, lan: true, version: '1.0.0', onProblem: () => {} });
});
after(async () => { await host.close(); wipe(folder); });

function call(method, path, { data, cookie, headers = {}, to = '127.0.0.1', raw } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw ?? (data === undefined ? null : JSON.stringify(data));
    const req = request({ host: to, port, method, path, rejectUnauthorized: false, agent: false,
      headers: { ...(payload ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        let json;
        try { json = JSON.parse(bytes); } catch { /* 파일 응답 */ }
        resolve({ status: res.statusCode, headers: res.headers, bytes, json, cookie: res.headers['set-cookie']?.[0].split(';')[0] });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('자체 인증서로 암호화하고, 확인 코드는 인증서마다 다르다', async () => {
  const cert = await new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => { resolve(socket.getPeerCertificate(true).raw); socket.end(); });
    socket.on('error', reject);
  });
  assert.equal(fingerprint(cert), host.tls.fingerprint);
  assert.match(host.tls.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const other = new X509Certificate(createCertificate().cert);
  assert.ok(other.verify(other.publicKey), '스스로 서명한 인증서가 유효하다');
  assert.notEqual(pairingCode(fingerprint(other.raw)), host.tls.code);
});

test('첫 관리자는 보관 PC에서만 만들고, 다른 PC는 로그인만 할 수 있다', { skip: !lanAddress }, async () => {
  assert.equal((await call('POST', '/api/setup', { data: admin, to: lanAddress })).status, 403);
  const made = await call('POST', '/api/setup', { data: admin });
  assert.equal(made.status, 200);
  assert.match(made.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; .*Secure/);
  assert.equal((await call('POST', '/api/setup', { data: admin })).status, 409);
  const login = await call('POST', '/api/login', { data: admin, to: lanAddress });
  assert.equal(login.json.actor.role, 'admin');
  assert.equal(login.json.actor.password, undefined);
});

test('주소를 속이거나 다른 사이트에서 온 요청, 로그인하지 않은 요청을 막는다', async () => {
  assert.equal((await call('GET', '/api/session', { headers: { Host: 'evil.example:' + port } })).status, 403);
  assert.equal((await call('GET', '/api/session', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('GET', '/api/session', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  for (const path of ['/api/home', '/api/people', '/api/backup', '/api/documents/1', '/api/images/1', '/api/stream', '/api/admin/users']) assert.equal((await call('GET', path)).status, 401, path);
  assert.equal((await call('GET', '/../package.json')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/server.mjs')).status, 404);
  assert.equal((await call('GET', '/')).headers['content-security-policy'].includes("script-src 'self'"), true);
  for (const address of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '']) assert.equal(isPrivate(address), false, address);
  for (const address of ['192.168.0.3', '10.1.2.3', '172.16.0.1', '::ffff:192.168.0.3', '100.64.0.1', '::1']) assert.equal(isPrivate(address), true, address);
});

test('비밀번호를 바꾸기 전에는 다른 기능을 쓸 수 없고, 첨부는 안전하게 내려간다', async () => {
  const { cookie } = await call('POST', '/api/login', { data: admin });
  const person = { username: 'staff', password: 'first-password', name: '직원', department: '지역팀', position: '사원', role: 'staff' };
  assert.equal((await call('POST', '/api/admin/users', { data: person, cookie })).status, 200);
  const first = await call('POST', '/api/login', { data: person });
  assert.equal((await call('GET', '/api/home', { cookie: first.cookie })).status, 403);
  const changed = await call('POST', '/api/password', { data: { current: person.password, password: 'second-password' }, cookie: first.cookie });
  assert.equal((await call('GET', '/api/home', { cookie: first.cookie })).status, 401);
  const mine = changed.cookie;
  assert.equal((await call('GET', '/api/home', { cookie: mine })).status, 200);
  assert.equal((await call('GET', '/api/backup', { cookie: mine })).status, 403);
  const doc = (await call('POST', '/api/documents', { cookie: mine, data: { form: 'memo', title: '첨부 시험', body: '', fields: {}, steps: [], readers: [] } })).json;
  const upload = (name, raw) => call('POST', `/api/documents/${doc.id}/files?name=${encodeURIComponent(name)}`, { cookie: mine, raw });
  const tricky = (await upload('견적서\u202Efdp.exe', Buffer.from('x'))).json;
  assert.equal(tricky.filename, '견적서_fdp.exe');
  const page = (await upload('공격.html', Buffer.from('<script>alert(1)</script>'))).json;
  const pdf = (await upload('문서.pdf', Buffer.from('%PDF-1.4 시험'))).json;
  const file = (key, query = '') => call('GET', `/api/documents/${doc.id}/files/${key}${query}`, { cookie: mine });
  assert.equal((await file(page.id)).headers['content-type'], 'application/octet-stream');
  assert.equal((await file(page.id, '?preview=1')).status, 415);
  assert.equal((await file(pdf.id, '?preview=1')).headers['content-type'], 'application/pdf');
  assert.equal((await call('GET', `/api/documents/${doc.id}/files/${pdf.id}`, { cookie })).status, 404, '임시저장 문서는 관리자도 볼 수 없다');
});

test('비밀번호를 계속 틀리면 잠시 막는다', async () => {
  let last;
  for (let count = 0; count < 11; count += 1) last = await call('POST', '/api/login', { data: { username: 'nobody', password: 'wrong' } });
  assert.equal(last.status, 429);
  // 다른 아이디까지 막히지는 않지만, 중간에 자기 계정으로 로그인해도 주소별 횟수는 지워지지 않는다.
  const login = (username, password) => call('POST', '/api/login', { data: { username, password } });
  assert.equal((await login('staff', 'second-password')).status, 200);
  await Promise.all(Array.from({ length: 25 }, (_, index) => login('guess' + index, 'wrong-password')));
  assert.equal((await login('staff', 'second-password')).status, 429);
  assert.ok(host.store.audit({ role: 'admin' }, 1).items.some((item) => item.action === '로그인 실패'));
  const big = await call('POST', '/api/login', { data: { username: 'x'.repeat(9000), password: 'x' } });
  assert.equal(big.status, 413);
});

test('같은 망의 앱이 보관 PC를 찾고, 이상한 응답은 버린다', async () => {
  const found = await findHosts(900);
  assert.equal(found.find((item) => item.fingerprint === host.tls.fingerprint)?.port, port);
  assert.equal(cleanAnswer({ application: 'welfare-local-approval', port: 80, fingerprint: host.tls.fingerprint }, '10.0.0.1'), null);
  assert.equal(cleanAnswer({ application: 'welfare-local-approval', port: 8787, fingerprint: '<b>' }, '10.0.0.1'), null);
  assert.equal(cleanAnswer(null, '10.0.0.1'), null);
});

test('하루 백업을 만들고 새 폴더에 복원한다', async () => {
  const { path } = await host.dailyBackup(true);
  const target = join(folder, '복원');
  await restoreBackup(path, target);
  await assert.rejects(restoreBackup(path, target), /이미 결재 자료/);
  await assert.rejects(restoreBackup(new URL(import.meta.url).pathname.slice(1), join(folder, '아님')));
  const store = makeStore(join(target, 'approval.sqlite'));
  try {
    assert.equal(store.org(), '시험 기관');
    assert.equal(store.get('SELECT count(*) AS n FROM sessions').n, 0);
    assert.equal(store.login('staff', 'second-password').name, '직원');
  } finally { store.db.close(); }
});

test('1.0 이전 자료를 새 구조로 옮기고, 옮기기 전 사본을 남긴다', async () => {
  const old = join(folder, '옛자료');
  mkdirSync(old);
  const db = new DatabaseSync(join(old, 'approval.sqlite'));
  db.exec(base);
  db.exec(`
    INSERT INTO settings VALUES('org', '옛 기관');
    INSERT INTO users(id, username, password, name, department, position, role) VALUES(1, 'admin', 'x', '관리자', '운영팀', '팀장', 'admin'), (2, 'staff', 'x', '직원', '지역팀', '사원', 'staff');
    INSERT INTO budgets VALUES(1, 2026, 'expense', '1', '운영비', 1000);
    INSERT INTO documents VALUES(1, '회계-2026-0001', 2, 'expense', 'finance', '지출', '본문', '{"budgetId":1,"amount":10}', 'approved', 1, 1, '2026-11-27T00:00:00.000Z', '2026-11-27T00:00:00.000Z', '2026-11-27T00:00:00.000Z', '2026-11-27T01:00:00.000Z');
    INSERT INTO documents VALUES(2, '문서-2026-0001', 2, 'memo', 'general', '진행 중', '본문', '{}', 'pending', 1, 1, '2026-11-27T00:00:00.000Z', '2026-11-27T00:00:00.000Z', '2026-11-27T00:00:00.000Z', NULL);
    INSERT INTO approvers VALUES(1, 1, 1, 'approve', '좋습니다', '2026-11-27T01:00:00.000Z'), (2, 1, 1, NULL, NULL, NULL);
    INSERT INTO ledger VALUES(1, 1, 'expense', 10, '2026-11-27', '가게', '2026-11-28', '이체');
    INSERT INTO counters VALUES(2026, 'finance', 1);
    INSERT INTO rules VALUES('memo', '기본', '[1]');
    INSERT INTO revisions VALUES(1, 1, '{"title":"지출","body":"본문","fields":{},"form":"expense","approvers":[{"position":1,"id":1,"name":"관리자","job":"팀장","decision":null}],"readers":[],"attachments":[]}', '2026-11-27T00:00:00.000Z');
  `);
  db.close();
  const moved = await startHost({ folder: old, port: await freePort(), onProblem: () => {} });
  try {
    const { store } = moved;
    const [boss, staff] = [store.user(1), store.user(2)];
    const done = store.getDocument(staff, 1);
    assert.deepEqual([done.number, done.steps[0].comment, done.steps[0].actor_name, done.author], ['회계-2026-0001', '좋습니다', '관리자', '직원']);
    assert.equal(store.getRevision(staff, 1, 1).steps[0].kind, 'approve');
    assert.equal(store.budgets()[0].used, 10);
    assert.equal(store.listLedger(boss, { year: 2026 })[0].settled_note, '이체');
    assert.deepEqual(store.rules().memo.steps, [{ id: 1, kind: 'approve' }]);
    assert.equal(store.decide(boss, 2, { action: 'approve', revision: 1, stage: 1 }).number, '문서-2026-0001', '이미 받은 번호는 그대로 쓴다');
    assert.equal(readdirSync(moved.backups).filter((name) => name.startsWith('업데이트전-')).length, 1);
    assert.equal(today().length, 10);
  } finally { await moved.close(); }
});
