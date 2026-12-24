import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestAnnual } from '../src/ledgers.mjs';
import { today } from '../src/store.mjs';
import { act, draft, line, office, send, year } from './helpers.mjs';

function budgets(store, finance) {
  store.saveBudget(finance, { year, kind: 'expense', code: '101', name: '운영비', initial: 100 });
  store.saveBudget(finance, { year, kind: 'expense', code: '102', name: '사업비', initial: 50 });
  store.saveBudget(finance, { year, kind: 'income', code: '201', name: '수입', initial: 500 });
  const find = (code) => store.budgets().find((row) => row.code === code);
  return { find, ids: ['101', '102', '201'].map((code) => find(code).id) };
}

test('지출은 최종 결재에서 원장에 반영되고 예산을 넘지 못한다', (t) => {
  const { store, staff, finance, admin, other } = office(t);
  const { find, ids: [expense, , income] } = budgets(store, finance);
  const values = { budgetId: expense, amount: 60, party: '가상 거래처', date: today(), method: '현금' };
  const first = send(store, staff, 'expense', values, line(finance, admin));
  const second = send(store, staff, 'expense', values, line(admin));
  assert.equal(find('101').pending, 120);
  act(store, finance, first);
  assert.equal(store.listLedger(finance, { year }).length, 0);
  act(store, admin, first);
  assert.throws(() => act(store, admin, second), { status: 409 });
  assert.equal(store.getDocument(staff, second.id).status, 'pending', '실패한 결재는 아무것도 바꾸지 않는다');
  const [row] = store.listLedger(finance, { year });
  assert.throws(() => store.settle(staff, row.id, { date: today() }), { status: 403 });
  store.settle(finance, row.id, { date: today(), note: '증빙 확인' });
  assert.equal(store.listLedger(staff, { year })[0].settled_note, '증빙 확인');
  assert.equal(store.listLedger(other, { year }).length, 0);
  store.settle(finance, row.id, { cancel: true, note: '중복 기록' });
  assert.equal(store.listLedger(finance, { year })[0].settled, null);
  act(store, admin, send(store, finance, 'budgetChange', { budgetId: expense, amount: 25, direction: '증액', date: today() }, line(admin)));
  act(store, admin, second);
  act(store, admin, send(store, finance, 'income', { ...values, budgetId: income, method: '계좌입금' }, line(admin)));
  assert.equal(find('101').adjustment, 25);
  assert.equal(find('101').used, 120);
  assert.equal(store.listLedger(admin, { year, kind: 'income' }).length, 1);
  assert.throws(() => store.saveBudget(finance, { name: '운영비', initial: 90 }, expense), { status: 409 });
});

test('과목전용은 한쪽에서 빼서 다른 쪽에 더하고, 여입은 지출을 되돌린다', (t) => {
  const { store, staff, finance, admin } = office(t);
  const { find, ids: [expense, program, income] } = budgets(store, finance);
  const move = (amount, targetId = program) => send(store, finance, 'transfer', { budgetId: expense, targetId, amount, date: today() }, line(admin));
  assert.throws(() => move(101), { status: 409 });
  assert.throws(() => move(10, expense), { status: 400 });
  assert.throws(() => move(10, income), { status: 400 });
  act(store, admin, move(40));
  assert.deepEqual([find('101').adjustment, find('102').adjustment], [-40, 40]);
  act(store, admin, send(store, staff, 'expense', { budgetId: expense, amount: 60, party: '가게', date: today(), method: '현금' }, line(admin)));
  const back = (amount) => send(store, staff, 'refund', { budgetId: expense, amount, party: '가게', date: today(), cause: '반품' }, line(admin));
  assert.throws(() => back(61), { status: 409 });
  act(store, admin, back(20));
  assert.equal(find('101').used, 40);
});

test('내역표를 쓰면 금액은 서버가 계산한 합계가 된다', (t) => {
  const { store, staff, finance, admin } = office(t);
  const { ids: [expense] } = budgets(store, finance);
  const rows = [{ name: '연필', qty: 2.5, price: 10 }, { name: '종이', spec: 'A4', qty: '', price: '15' }];
  const doc = send(store, staff, 'expense', { budgetId: expense, items: rows, amount: 1, party: '가게', date: today(), method: '현금' }, line(admin));
  assert.equal(doc.fields.amount, 40);
  assert.throws(() => draft(store, staff, 'expense', { items: [{ name: '', price: 1 }] }, line(admin)), { status: 400 });
  assert.throws(() => draft(store, staff, 'expense', { items: [{ name: '연필', price: -1 }] }, line(admin)), { status: 400 });
});

test('휴가는 0.5일 단위로 차감되고, 취소하면 되돌아온다', (t) => {
  const { store, admin, staff, hr, other, manager } = office(t);
  const day = year + '-12-30';
  const values = { kind: '연차', start: day, end: day, days: 0.5 };
  const mine = () => store.listLeave(staff, { year });
  store.setGrant(hr, { id: staff.id, year, days: 1 });
  const morning = send(store, staff, 'leave', { ...values, deputyId: other.id }, line(hr));
  assert.throws(() => store.getDocument(admin, morning.id), { status: 404 });
  assert.equal(mine().balances[0].used, 0);
  act(store, hr, morning);
  assert.equal(store.listAbsences(other)[0].user_id, staff.id, '업무 대행자가 대결자로 등록된다');
  act(store, hr, send(store, staff, 'leave', values, line(hr)));
  assert.equal(mine().balances[0].used, 1, '반차 두 번은 하루로 합쳐진다');
  assert.throws(() => send(store, staff, 'leave', values, line(hr)), { status: 409 });
  assert.throws(() => send(store, staff, 'leave', { ...values, days: 1, start: year + '-12-29', end: year + '-12-29' }, line(hr)), { status: 409 });
  act(store, hr, send(store, staff, 'leaveCancel', { leaveId: morning.id, reason: '일정 변경' }, line(hr)));
  assert.equal(mine().balances[0].used, 0.5);
  assert.equal(store.listAbsences(other).length, 0);
  assert.throws(() => send(store, staff, 'leaveCancel', { leaveId: morning.id, reason: '또' }, line(hr)), { status: 400 });
  assert.throws(() => draft(store, manager, 'leaveCancel', { leaveId: morning.id, reason: '남의 휴가' }, line(hr)), { status: 400 });
  assert.throws(() => store.setGrant(other, { id: staff.id, year, days: 10 }), { status: 403 });
  assert.throws(() => store.setGrant(hr, { id: staff.id, year, days: 0 }), { status: 400 });
  assert.equal(store.calendar({ month: year + '-12' }).items[0].kind, '반차');
});

test('연차 참고 일수', () => {
  assert.equal(suggestAnnual('2020-03-02', 2021), 15);
  assert.equal(suggestAnnual('2020-03-02', 2023), 16);
  assert.equal(suggestAnnual('1995-03-02', 2026), 25);
  assert.equal(suggestAnnual('2026-03-15', 2026), 9);
  assert.equal(suggestAnnual('2026-03-01', 2026), 10);
  assert.equal(suggestAnnual('', 2026), null);
});

test('직접 만든 양식은 고쳐도 옛 문서의 칸이 그대로 남고, 대장으로 모아 볼 수 있다', (t) => {
  const { store, admin, staff, manager } = office(t);
  const base = { name: '시설 사용', category: 'general', retention: '3', fields: [{ label: '장소', type: 'text', required: true }, { label: '인원', type: 'number' }] };
  assert.throws(() => store.saveForm(staff, base), { status: 403 });
  const { id } = store.saveForm(admin, base);
  assert.throws(() => send(store, staff, id, {}, line(manager)), /장소/);
  const doc = act(store, manager, send(store, staff, id, { f1: '강당', f2: 30 }, line(manager)));
  const next = store.saveForm(admin, { ...base, id: Number(id.slice(1)), fields: [{ label: '사용일', type: 'date', required: true }] });
  assert.notEqual(next.id, id);
  assert.equal(store.getDocument(staff, doc.id).formFields[0].label, '장소');
  assert.throws(() => draft(store, staff, id, {}, line(manager)), { status: 400 });
  assert.equal(store.register(staff, { kind: 'form', form: id, year })[0].fields.f1, '강당');
  assert.match(store.register(staff, { kind: 'documents', year })[0].until, new RegExp('^' + (year + 3)));
});

test('직원·예산 일괄 등록은 한 줄이라도 틀리면 모두 취소된다', (t) => {
  const { store, admin, finance } = office(t);
  const people = [{ username: 'user01', name: '가나', department: '지역팀', position: '사원', role: '회계 담당' }, { username: 'x', name: '다라', department: '지역팀', position: '사원' }];
  const count = store.adminUsers(admin).length;
  assert.throws(() => store.importUsers(admin, { rows: people }), /2번째 줄/);
  assert.equal(store.adminUsers(admin).length, count);
  const { made } = store.importUsers(admin, { rows: [people[0], { ...people[0], username: 'user02' }], password: 'shared-password' });
  assert.notEqual(made[0].password, made[1].password, '첫 비밀번호는 사람마다 다르다');
  assert.throws(() => store.login('user01', 'shared-password'), { status: 401 });
  assert.equal(store.login('user01', made[0].password).role, 'finance');
  store.db.exec("UPDATE users SET first_until = '2020-01-01' WHERE username = 'user01'");
  assert.throws(() => store.login('user01', made[0].password), /기간이 지났습니다/);
  const person = store.adminUsers(admin).find((row) => row.username === 'user01');
  const again = store.adminSave(admin, { ...person, active: true, reset: true }, person.id).first_password;
  assert.equal(store.login('user01', again).must_change, 1);
  assert.throws(() => store.importBudgets(finance, { year, rows: [{ kind: 'expense', code: '1', name: '가', initial: 1 }, { kind: 'expense', code: '1', name: '나', initial: 1 }] }), /2번째 줄/);
  assert.equal(store.budgets().length, 0);
  assert.equal(store.stats(admin, { year }).storage.files, 0);
});
