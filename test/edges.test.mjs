import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBackup, restoreBackup, startHost } from '../src/host.mjs';
import { makeStore, today } from '../src/store.mjs';
import { act, draft, line, office, send, year } from './helpers.mjs';

const later = (days) => new Date(Date.parse(today()) + days * 86400000).toISOString().slice(0, 10);

test('퇴직자 차례로 되돌아가 결재가 멈추지 않는다', (t) => {
  const { store, admin, staff, manager, director } = office(t);
  const doc = send(store, staff, 'memo', {}, line(manager, director));
  act(store, manager, doc);
  store.adminSave(admin, { ...manager, active: false }, manager.id);
  assert.equal(store.getDocument(director, doc.id).turn.canReturn, false);
  assert.throws(() => act(store, director, doc, 'return', '다시'), /사용 중지된 결재자/);
  assert.equal(act(store, director, doc, 'reject', '보완').status, 'rejected');
});

test('기본 결재선에서 빠진 사람을 알려 준다', (t) => {
  const { store, admin, staff, manager, director } = office(t);
  store.setRule(admin, { form: 'memo', instruction: '', steps: line(manager, director) });
  store.saveLine(staff, { name: '보통', steps: line(manager, director) });
  store.adminSave(admin, { ...director, active: false }, director.id);
  assert.deepEqual([store.rules().memo.steps.length, store.rules().memo.missing], [1, ['관장']]);
  assert.deepEqual(store.listLines(staff)[0].missing, ['관장']);
});

test('최종 결재자 직위에 있는 사람도 기안할 수 있다', (t) => {
  const { store, admin, manager, director } = office(t);
  assert.equal(store.dashboard(admin).tips.noFinal, true);
  assert.equal(store.dashboard(manager).tips, undefined);
  store.saveOptions(admin, { numbering: 'category', numberAt: 'final', finalPosition: '관장' });
  assert.equal(send(store, director, 'memo', {}, line(manager)).status, 'pending');
  assert.equal(store.dashboard(admin).tips.noFinal, false);
});

test('관련 문서 기록은 상신할 때 남고 인사 문서 제목은 드러나지 않는다', (t) => {
  const { store, staff, manager, hr } = office(t);
  const shared = act(store, manager, send(store, staff, 'memo', {}, line(manager), { access: 'all' }));
  const made = draft(store, staff, 'leave', { kind: '병가', start: today(), end: today(), days: 1 }, line(hr), { title: '수술 휴가', links: [shared.id] });
  const notes = () => store.getDocument(manager, shared.id).events.filter((event) => event.action === '다른 문서에 연결').map((event) => event.detail);
  assert.deepEqual(notes(), []);
  store.submit(staff, made.id);
  assert.deepEqual(notes(), ['인사 문서']);
});

test('대행자는 비어 있는 날에만 등록되고, 휴가를 취소하면 남은 휴가 몫이 다시 등록된다', (t) => {
  const { store, admin, staff, other, manager, hr } = office(t);
  store.addAbsence(staff, { start: later(2), end: later(2), deputy_id: manager.id });
  const trip = { start: later(0), end: later(5), destination: '서울', purpose: '교육', deputyId: other.id };
  act(store, manager, send(store, staff, 'trip', trip, line(manager)));
  assert.deepEqual(store.listAbsences(staff).map((row) => [row.start, row.end, row.deputy]), [[later(0), later(1), '참조자'], [later(2), later(2), '부장'], [later(3), later(5), '참조자']]);
  const half = { kind: '연차', start: later(9), end: later(9), days: 0.5 };
  if (later(9).slice(0, 4) !== String(year)) store.setGrant(hr, { id: staff.id, year: year + 1, days: 15 });
  const morning = act(store, hr, send(store, staff, 'leave', { ...half, deputyId: other.id }, line(hr)));
  act(store, hr, send(store, staff, 'leave', { ...half, deputyId: manager.id }, line(hr)));
  act(store, hr, send(store, staff, 'leaveCancel', { leaveId: morning.id, reason: '변경' }, line(hr)));
  assert.deepEqual(store.listAbsences(staff).filter((row) => row.start === later(9)).map((row) => row.deputy), ['부장']);
  // 기안자가 사용 중지되어도 남은 결재는 끝낼 수 있다.
  const last = send(store, staff, 'trip', { ...trip, start: later(20), end: later(21) }, line(manager));
  store.adminSave(admin, { ...staff, active: false }, staff.id);
  assert.equal(act(store, manager, last).status, 'approved');
});

test('소수 수량과 금액 칸 이름이 다른 양식의 전결 한도', (t) => {
  const { store, admin, staff, manager, director } = office(t);
  for (const qty of [1.1, 2.2, 2.3, 4.1, 0.07]) assert.ok(draft(store, staff, 'settlement', { items: [{ name: '가', qty, price: 100 }] }, line(manager)).id);
  assert.throws(() => draft(store, staff, 'settlement', { items: [{ name: '가', qty: 1.234, price: 100 }] }, line(manager)), { status: 400 });
  store.saveDelegation(admin, { form: 'trip', position: '부장', max_amount: 100000 });
  const trip = (cost) => store.getDocument(manager, send(store, staff, 'trip', { start: today(), end: today(), destination: '원거리', purpose: '회의', cost }, line(manager, director)).id).turn.canFinalize;
  assert.deepEqual([trip(5000), trip(''), trip(100001)], [true, true, false]);
});

test('양식을 고쳐도 옛 양식 문서의 전결 규정이 남는다', (t) => {
  const { store, admin, staff, manager, director } = office(t);
  const input = { name: '대여', category: 'general', retention: '3', fields: [{ label: '물품', type: 'text' }] };
  const { id } = store.saveForm(admin, input);
  store.saveDelegation(admin, { form: id, position: '부장' });
  const doc = send(store, staff, id, {}, line(manager, director));
  const next = store.saveForm(admin, { ...input, id: Number(id.slice(1)), name: '물품 대여' });
  assert.equal(store.forms()[id].next, next.id);
  assert.equal(store.getDocument(manager, doc.id).turn.canFinalize, true);
  assert.equal(store.getDocument(manager, send(store, staff, next.id, {}, line(manager, director)).id).turn.canFinalize, true);
});

test('다른 협조자가 보류한 문서는 보류 표시가 남고, 접수번호는 반려돼도 대장에 남는다', (t) => {
  const { store, add, staff, finance, hr, director } = office(t);
  const doc = send(store, staff, 'memo', {}, line([finance], [hr], director));
  act(store, finance, doc, 'hold', '확인 중');
  assert.match(act(store, hr, doc).held, /확인 중/);
  assert.equal(act(store, finance, doc).held, '');
  const clerk = add('문서담당', 'clerk', 'clerk');
  const received = send(store, staff, 'incoming', { sender: '시청', date: today(), handler: '운영팀' }, line(director));
  act(store, director, received, 'reject', '중복 접수');
  assert.equal(store.register(clerk, { kind: 'incoming' })[0].status, 'rejected');
});

test('기안자 서명은 상신할 때 모습으로 남고, 발송하면 보관본을 다시 만든다', (t) => {
  const { store, admin, staff, manager } = office(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const first = store.saveImage(staff, 'sign', png).id;
  const doc = act(store, manager, send(store, store.user(staff.id), 'outgoing', { recipient: '시청', date: today() }, line(manager)));
  store.saveImage(staff, 'sign', png);
  assert.equal(store.getDocument(staff, doc.id).author_sign, first);
  store.markArchived(doc.id, '보관됨');
  assert.deepEqual(store.archiveQueue(), []);
  store.sendDocument(admin, doc.id, { date: today(), method: '우편' });
  assert.deepEqual(store.archiveQueue(), [doc.id]);
});

test('쓰는 동안 로그인이 이어지고, 자료 파일이 사라지면 새로 시작하지 않는다', async (t) => {
  const { store, staff } = office(t);
  const token = store.issueSession(staff);
  assert.equal(store.touchSession(token), false);
  store.db.exec('UPDATE sessions SET expires = expires - 7200000');
  assert.equal(store.touchSession(token), true);
  assert.equal(store.touchSession('x'.repeat(43)), false);
  await assert.rejects(startHost({ folder: join(mkdtempSync(join(tmpdir(), '없는자료-')), 'data'), port: 8899, mustExist: true }), /찾을 수 없습니다/);
});

test('비정상 종료로 -wal이 남은 자료를 골라도 최근 문서까지 되살린다', async () => {
  const folder = mkdtempSync(join(tmpdir(), '되살리기-'));
  const store = makeStore(join(folder, 'approval.sqlite'));
  store.db.exec('PRAGMA wal_autocheckpoint = 0');
  const admin = store.setup({ org: '기관', username: 'admin', password: 'admin-password', name: '관리자', department: '팀', position: '팀장' });
  store.saveDocument(admin, { form: 'memo', title: '최근 문서', body: '', fields: {}, steps: [], readers: [] });
  checkBackup(join(folder, 'approval.sqlite'));
  await restoreBackup(join(folder, 'approval.sqlite'), join(folder, '새폴더'));
  store.db.close();
  const restored = makeStore(join(folder, '새폴더', 'approval.sqlite'));
  try { assert.equal(restored.get('SELECT count(*) AS n FROM documents').n, 1); } finally { restored.db.close(); }
});
