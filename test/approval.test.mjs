import { test } from 'node:test';
import assert from 'node:assert/strict';
import { today } from '../src/store.mjs';
import { act, draft, line, office, password, send } from './helpers.mjs';

test('순서대로 결재하고, 반려 뒤 재상신해도 상신 원본이 남는다', (t) => {
  const { store, staff, finance, admin, hr, other } = office(t);
  const made = draft(store, staff, 'memo', { project: '가상 사업' }, line(finance, admin), { readers: [other.id] });
  const bytes = Buffer.from('첫 상신 원본');
  const file = store.addAttachment(staff, made.id, '원본.txt', bytes);
  assert.throws(() => store.getDocument(other, made.id), { status: 404 });
  assert.throws(() => store.getDocument(admin, made.id), { status: 404 });
  const first = store.submit(staff, made.id, made.updated);
  assert.equal(first.number, null, '번호는 결재가 끝난 뒤에 붙는다');
  assert.throws(() => store.getDocument(hr, made.id), { status: 404 });
  assert.throws(() => act(store, admin, first), { status: 409 });
  const second = act(store, finance, first);
  assert.equal(second.stage, 2);
  assert.throws(() => store.decide(admin, made.id, { action: 'approve', revision: 1, stage: 1 }), { status: 409 });
  assert.throws(() => act(store, admin, second, 'reject'), { status: 400 });
  assert.equal(act(store, admin, second, 'reject', '수정해 주세요.').status, 'rejected');
  assert.throws(() => store.getDocument(other, made.id), { status: 404 });
  const current = store.getDocument(staff, made.id);
  store.removeAttachment(staff, made.id, file.id);
  const saved = store.saveDocument(staff, { ...made.input, updated: current.updated, body: '바꾼 내용' }, made.id);
  assert.throws(() => store.submit(staff, made.id, current.updated), { status: 409 });
  const again = store.submit(staff, made.id, saved.updated);
  assert.equal(again.revision, 2);
  assert.equal(again.steps.every((step) => !step.decision), true);
  assert.equal(again.attachments.length, 0);
  assert.equal(store.getRevision(staff, made.id, 1).body, '첫 내용');
  assert.deepEqual(Buffer.from(store.getRevision(staff, made.id, 1, file.id).data), bytes);
  assert.throws(() => store.getRevision(other, made.id, 1), { status: 404 });
  const done = act(store, admin, act(store, finance, again));
  assert.equal(done.status, 'approved');
  assert.match(done.number, /^문서-\d{4}-0001$/);
  assert.equal(store.listing(other, { box: 'archive' }).total, 1);
  assert.throws(() => store.addAttachment(staff, made.id, '늦은자료.txt', bytes), { status: 409 });
  assert.throws(() => store.removeDraft(staff, made.id), { status: 409 });
});

test('나란한 협조자는 동시에 검토하고 모두 끝나야 다음으로 넘어간다', (t) => {
  const { store, staff, finance, hr, manager, director } = office(t);
  const doc = send(store, staff, 'memo', {}, line(manager, [finance], [hr], director));
  assert.deepEqual(doc.steps.map((step) => step.stage), [1, 2, 2, 3]);
  assert.throws(() => act(store, hr, doc), { status: 409 });
  act(store, manager, doc);
  assert.equal(act(store, hr, doc, 'approve', '의견 있음').stage, 2);
  assert.throws(() => act(store, hr, doc), { status: 409 });
  assert.throws(() => act(store, director, doc), { status: 409 });
  assert.equal(act(store, finance, doc).stage, 3);
  assert.equal(act(store, director, doc).status, 'approved');
  assert.throws(() => send(store, staff, 'memo', {}, line(manager, [finance])), /마지막은 협조가 아닌 결재/);
  assert.throws(() => send(store, staff, 'memo', {}, line([finance])), { status: 400 });
});

test('전결은 규정에 있는 직위와 금액까지만 되고, 남은 결재자는 생략된다', (t) => {
  const { store, admin, staff, finance, manager, director } = office(t);
  store.saveBudget(finance, { year: Number(today().slice(0, 4)), kind: 'expense', code: '1', name: '운영비', initial: 1000000 });
  const budgetId = store.budgets()[0].id;
  const spend = (amount) => send(store, staff, 'expense', { budgetId, amount, party: '가게', date: today(), method: '현금' }, line(manager, director));
  const before = spend(1000);
  assert.equal(store.getDocument(manager, before.id).turn.canFinalize, false);
  assert.throws(() => act(store, manager, before, 'finalize'), { status: 403 });
  assert.throws(() => store.saveDelegation(staff, { form: 'expense', position: '부장' }), { status: 403 });
  store.saveDelegation(admin, { form: 'expense', position: '부장', max_amount: 50000 });
  const large = spend(50001);
  assert.throws(() => act(store, manager, large, 'finalize'), { status: 403 });
  const done = act(store, manager, spend(50000), 'finalize');
  assert.equal(done.status, 'approved');
  assert.deepEqual(done.steps.map((step) => [step.decision, step.delegated]), [['approve', 1], ['skip', 0]]);
  assert.equal(store.budgets()[0].used, 50000);
});

test('부재 중에는 대결자가 처리하고, 돌아온 결재자가 사후 확인한다', (t) => {
  const { store, staff, manager, director, other, hr } = office(t);
  const doc = send(store, staff, 'memo', {}, line(manager, director));
  assert.throws(() => store.getDocument(other, doc.id), { status: 404 });
  store.addAbsence(manager, { start: today(), end: today(), deputy_id: other.id, reason: '출장' });
  assert.throws(() => store.addAbsence(manager, { start: today(), end: today(), deputy_id: hr.id }), { status: 409 });
  assert.throws(() => store.addAbsence(hr, { user_id: director.id, start: today(), end: today(), deputy_id: hr.id }), { status: 403 }, '남의 결재를 스스로 가져갈 수 없다');
  assert.throws(() => store.addAbsence(staff, { user_id: manager.id, start: today(), end: today(), deputy_id: hr.id }), { status: 403 });
  assert.equal(store.dashboard(other).counts.inbox, 1);
  assert.equal(store.getDocument(other, doc.id).turn.proxyFor, '부장 부장');
  const next = act(store, other, doc);
  assert.equal(next.steps[0].actor_name, '참조자');
  assert.equal(next.steps[0].name, '부장');
  assert.equal(store.dashboard(manager).counts.review, 1);
  assert.throws(() => store.confirmReview(other, doc.id), { status: 409 });
  store.confirmReview(manager, doc.id);
  assert.equal(store.dashboard(manager).counts.review, 0);
  // 기안자가 대결자로 지정되어도 자기 문서는 결재할 수 없다.
  store.addAbsence(director, { start: today(), end: today(), deputy_id: staff.id });
  assert.equal(store.getDocument(staff, doc.id).canDecide, false);
  assert.throws(() => act(store, staff, doc), { status: 409 });
});

test('보류·이전 단계로 반려·결재자 변경·회수', (t) => {
  const { store, admin, staff, finance, manager, director, other } = office(t);
  const doc = send(store, staff, 'memo', {}, line(finance, manager, director));
  assert.throws(() => act(store, finance, doc, 'return', '다시'), { status: 409 });
  act(store, finance, doc);
  assert.match(act(store, manager, doc, 'hold', '자료 확인 중').held, /자료 확인 중/);
  act(store, manager, doc, 'return', '금액 확인');
  const back = store.getDocument(finance, doc.id);
  assert.equal(back.stage, 1);
  assert.equal(back.held, '');
  assert.equal(back.canDecide, true);
  act(store, finance, doc);
  assert.throws(() => store.reassign(staff, doc.id, { seq: 2, user_id: other.id, reason: '휴직' }), { status: 403 });
  assert.throws(() => store.reassign(admin, doc.id, { seq: 1, user_id: other.id, reason: '휴직' }), { status: 404 });
  assert.throws(() => store.reassign(admin, doc.id, { seq: 2, user_id: staff.id, reason: '휴직' }), { status: 400 });
  assert.throws(() => store.adminSave(admin, { ...manager, active: false }, manager.id), { status: 409 });
  store.reassign(admin, doc.id, { seq: 2, user_id: other.id, reason: '휴직' });
  store.adminSave(admin, { ...manager, active: false }, manager.id);
  assert.equal(act(store, other, doc).stage, 3);
  assert.equal(store.decide(staff, doc.id, { action: 'recall', revision: 1, stage: 3 }).status, 'recalled');
  assert.throws(() => store.getDocument(director, doc.id), { status: 404 });
});

test('참조·공람 확인 시각, 의견, 알림이 남는다', (t) => {
  const { store, staff, manager, other, hr, admin } = office(t);
  const doc = send(store, staff, 'memo', {}, line(manager), { readers: [other.id] });
  assert.equal(store.notices(manager).unread, 1);
  assert.throws(() => store.circulate(staff, doc.id, { users: [hr.id] }), { status: 403 });
  act(store, manager, doc);
  assert.equal(store.dashboard(other).counts.unread, 1);
  assert.ok(store.openDocument(other, doc.id).readers[0].read_at);
  assert.equal(store.dashboard(other).counts.unread, 0);
  const round = store.circulate(staff, doc.id, { users: [hr.id, admin.id] });
  assert.equal(round.readers.filter((reader) => reader.kind === 'circulate').length, 2);
  store.comment(hr, doc.id, { body: '확인했습니다.' });
  assert.equal(store.notices(staff).items[0].kind, 'comment');
  store.readNotices(staff);
  assert.equal(store.notices(staff).unread, 0);
});

test('완료 문서는 무결성 확인값으로 바뀐 내용을 찾아낸다', (t) => {
  const { store, staff, manager } = office(t);
  const made = draft(store, staff, 'memo', {}, line(manager));
  store.addAttachment(staff, made.id, '증빙.txt', Buffer.from('증빙'));
  const doc = act(store, manager, store.submit(staff, made.id));
  assert.equal(store.verify(staff, doc.id).ok, true);
  store.db.exec("UPDATE attachments SET data = x'00'");
  assert.equal(store.verify(staff, doc.id).ok, false);
});

test('열람 범위와 관련 문서 연결', (t) => {
  const { store, add, staff, manager, hr, director } = office(t);
  const peer = add('같은 부서', 'peer');
  const outsider = add('다른 부서', 'outsider', 'staff', { department: '지역팀' });
  const shared = act(store, manager, send(store, staff, 'memo', {}, line(manager), { access: 'department' }));
  assert.equal(store.getDocument(peer, shared.id).id, shared.id);
  assert.throws(() => store.getDocument(outsider, shared.id), { status: 404 });
  const leave = act(store, hr, send(store, staff, 'leave', { kind: '병가', start: today(), end: today(), days: 1 }, line(hr), { access: 'all' }));
  assert.equal(leave.access, 'line', '인사 문서는 열람 범위를 넓힐 수 없다');
  assert.throws(() => store.getDocument(peer, leave.id), { status: 404 });
  // 같은 부서 사람이 볼 수 있는 문서를 연결하면, 새 문서의 결재자도 그 연결을 거쳐 읽을 수 있다.
  const linked = send(store, peer, 'memo', {}, line(director), { links: [shared.id] });
  assert.throws(() => store.getDocument(director, shared.id), { status: 404 });
  assert.equal(store.getDocument(director, shared.id, linked.id).canDecide, undefined);
  assert.throws(() => store.getDocument(outsider, shared.id, linked.id), { status: 404 });
  // 참조자는 연결된 문서의 제목도 볼 수 없다.
  const copied = send(store, peer, 'memo', {}, line(director), { links: [shared.id], readers: [outsider.id] });
  assert.throws(() => store.getDocument(outsider, shared.id, copied.id), { status: 404 });
  assert.deepEqual(store.getDocument(outsider, copied.id).links.map((link) => [link.open, link.title]), [[false, '열람 권한이 없는 문서']]);
  assert.equal(store.getDocument(staff, shared.id).events[0].action, '다른 문서에 연결');
  assert.throws(() => draft(store, hr, 'memo', {}, line(director), { links: [leave.id] }), { status: 403 });
});

test('결재 비밀번호, 일괄 결재, 처음 로그인 비밀번호 변경', (t) => {
  const { store, admin, staff, manager, director } = office(t);
  assert.equal(staff.must_change, 1);
  assert.equal(admin.must_change, 0);
  store.changePassword(staff, { current: password, password: 'another-password' });
  assert.equal(store.user(staff.id).must_change, 0);
  store.saveOptions(admin, { numbering: 'org', numberAt: 'submit', shortName: '시험복', approvalPassword: true });
  const one = send(store, staff, 'memo', {}, line(manager));
  const two = send(store, staff, 'memo', {}, line(manager, director));
  assert.match(one.number, /^시험복 \d{4}-001$/);
  assert.throws(() => act(store, manager, one), { status: 403 });
  assert.throws(() => store.decideMany(manager, { items: [one], password: 'wrong-password' }), { status: 403 });
  const { results } = store.decideMany(manager, { password, items: [{ id: one.id, revision: 1, stage: 1 }, { id: two.id, revision: 1, stage: 2 }, { id: 9999, revision: 1, stage: 1 }] });
  assert.deepEqual(results.map((row) => row.ok), [true, false, false]);
});

test('시행문은 결재 뒤 문서 담당이 직인을 찍고 발송을 기록한다', (t) => {
  const { store, admin, add, staff, manager, other } = office(t);
  const clerk = add('문서담당', 'clerk', 'clerk');
  const doc = send(store, staff, 'outgoing', { recipient: '가상시장', date: today() }, line(manager));
  assert.throws(() => store.sealDocument(clerk, doc.id), { status: 409 });
  act(store, manager, doc);
  assert.equal(store.notices(clerk).items[0].kind, 'dispatch');
  assert.throws(() => store.sealDocument(clerk, doc.id), /직인 그림/);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  assert.throws(() => store.saveImage(clerk, 'seal', png), { status: 403 });
  assert.throws(() => store.saveImage(admin, 'seal', Buffer.from('<svg onload="alert(1)">')), { status: 400 });
  const seal = store.saveImage(admin, 'seal', png);
  assert.throws(() => store.sealDocument(staff, doc.id), { status: 403 });
  store.sealDocument(clerk, doc.id);
  store.sendDocument(clerk, doc.id, { date: today(), method: '이메일' });
  assert.equal(store.dashboard(clerk).counts.dispatch, 0);
  assert.equal(store.register(clerk, { kind: 'outgoing' })[0].method, '이메일');
  assert.equal(store.getImage(staff, seal.id).kind, 'seal');
  assert.throws(() => store.getImage(other, seal.id), { status: 404 });
  const received = send(store, clerk, 'incoming', { sender: '가상시청', date: today(), handler: '운영팀' }, line(manager));
  assert.match(received.number, /^접수-\d{4}-0001$/);
});

test('남은 결재를 한꺼번에 넘기고, 인사 문서 공람은 기안자와 인사 담당만 한다', (t) => {
  const { store, admin, staff, manager, director, hr, other } = office(t);
  const first = send(store, staff, 'memo', {}, line(manager, director));
  const second = send(store, staff, 'leave', { kind: '병가', start: today(), end: today(), days: 1 }, line(manager, hr));
  const third = send(store, staff, 'memo', {}, line(other, manager));
  assert.throws(() => store.reassign(admin, second.id, { seq: 1, user_id: admin.id, reason: '열람' }), { status: 403 });
  assert.equal(store.adminUsers(admin).find((row) => row.id === manager.id).waiting, 3);
  assert.throws(() => store.transferSteps(staff, { from: manager.id, to: other.id, reason: '퇴직' }), { status: 403 });
  assert.throws(() => store.transferSteps(admin, { from: manager.id, to: manager.id, reason: '퇴직' }), { status: 400 });
  assert.deepEqual(store.transferSteps(admin, { from: manager.id, to: other.id, reason: '퇴직' }), { moved: 2, skipped: 1 });
  assert.equal(store.getDocument(other, first.id).canDecide, true);
  act(store, other, third);
  store.reassign(admin, third.id, { seq: 2, user_id: director.id, reason: '퇴직' });
  store.adminSave(admin, { ...manager, active: false }, manager.id);
  act(store, other, second);
  act(store, hr, second);
  assert.throws(() => store.circulate(other, second.id, { users: [director.id] }), { status: 403 });
  assert.equal(store.circulate(hr, second.id, { users: [director.id] }).readers.length, 1);
});

test('마지막 결재자의 직위를 정해 두면 동료끼리 결재를 끝낼 수 없다', (t) => {
  const { store, admin, staff, other, manager, director } = office(t);
  store.saveOptions(admin, { numbering: 'category', numberAt: 'final', finalPosition: '관장' });
  assert.throws(() => send(store, staff, 'memo', {}, line(other)), /마지막 결재자는 관장/);
  assert.throws(() => send(store, staff, 'memo', {}, line(manager)), /마지막 결재자는 관장/);
  assert.equal(send(store, staff, 'memo', {}, line(other, director)).status, 'pending');
  store.saveDelegation(admin, { form: 'memo', position: '부장' });
  assert.equal(act(store, manager, send(store, staff, 'memo', {}, line(manager))).steps[0].delegated, 1);
  store.setRule(admin, { form: 'plan', instruction: '', final: '직원', steps: [] });
  assert.equal(send(store, staff, 'plan', { project: '가', start: today(), end: today() }, line(other)).status, 'pending');
});
