import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { appendixHtml, formatDate, pdfBoxes } from '../public/paper.js';
import { composePdf, pageSizes } from '../src/pdf.mjs';
import { base, steps } from '../src/schema.mjs';
import { makeStore, today } from '../src/store.mjs';
import { act, line, office, send, year } from './helpers.mjs';

async function sample(pages = [{}]) {
  const pdf = await PDFDocument.create();
  for (const { size = [595, 842], turn = 0, crop } of pages) { const page = pdf.addPage(size); page.setRotation(degrees(turn)); if (crop) page.setCropBox(...crop); }
  return Buffer.from(await pdf.save());
}
const box = (x, y, w = 0.2, h = 0.03, extra = {}) => ({ page: 1, x, y, w, h, ...extra });

async function leaveForm(store, admin, extra = {}) {
  const bytes = await sample();
  const file = store.saveFormFile(admin, '휴가신청서.pdf', bytes, await pageSizes(bytes));
  return store.saveForm(admin, {
    file_id: file.id, name: '휴가신청서', base: 'leave', category: 'general', retention: '5', replace: true,
    fields: [{ key: 'a', ref: 'kind', box: box(0.1, 0.1) }, { key: 'b', ref: 'start', box: box(0.1, 0.2, 0.2, 0.03, { format: 'kor' }) }, { key: 'c', ref: 'end', box: box(0.4, 0.2) }, { key: 'd', ref: 'days', box: box(0.7, 0.2) }, { key: 'e', label: '비상 연락처', type: 'text', box: box(0.1, 0.3) }, { key: 'f', label: '개인정보 동의', type: 'check', box: box(0.1, 0.4, 0.02, 0.02) }],
    marks: [{ type: 'author', box: box(0.6, 0.8) }, { type: 'authorSign', box: box(0.8, 0.78, 0.08, 0.06) }, { type: 'copy', field: 'ref:start', box: box(0.1, 0.5, 0.1, 0.03, { format: 'month' }) }, { type: 'sign', job: '부장', box: box(0.5, 0.05, 0.08, 0.06) }, { type: 'signDate', job: '부장', box: box(0.5, 0.12, 0.08, 0.02) }], ...extra
  });
}

test('PDF 양식을 휴가신청에 연결하면 휴가대장에 그대로 반영된다', async (t) => {
  const { store, admin, staff, manager, hr } = office(t);
  const { id } = await leaveForm(store, admin);
  const form = store.forms()[id];
  assert.deepEqual([form.category, form.posting, form.pdf.sizes[0]], ['hr', 'leave', { w: 595, h: 842 }]);
  assert.deepEqual(form.fields.map((item) => item.id), ['kind', 'start', 'end', 'days', 'handover', 'deputyId', 'f1', 'f2']);
  assert.equal(store.forms().leave.active, false, '기본 휴가신청은 숨는다');
  assert.equal(store.forms().leave.next, id);
  assert.throws(() => send(store, staff, 'leave', {}, line(manager)), { status: 400 });
  const day = year + '-12-30';
  const fields = { kind: '연차', start: day, end: day, days: 1, f1: '010-0000-0000', f2: '1' };
  assert.throws(() => send(store, staff, id, { ...fields, days: 2 }, line(manager)), /신청 기간보다 깁니다/);
  const doc = send(store, staff, id, fields, line(manager), { body: '' });
  assert.equal(doc.base, 'leave');
  const done = act(store, manager, doc);
  assert.equal(store.listLeave(staff, { year }).balances[0].used, 1);
  assert.equal(store.calendar({ month: year + '-12' }).items.length, 1);
  assert.equal(store.verify(staff, doc.id).ok, true);
  // 뷰어와 인쇄가 함께 쓰는 글자층
  const texts = pdfBoxes(done, { org: '기관', info: {} }, () => '').map((item) => item.html);
  for (const expected of ['연차', `${year}년 12월 30일`, '010-0000-0000', '✓', '12', '기안자']) assert.ok(texts.includes(expected), expected);
  assert.equal(texts.filter((html) => html.includes('class="stamp"')).length, 2);
  assert.equal(appendixHtml(done, { org: '기관', info: {} }, () => ''), '', '모두 PDF에 들어갔으면 확인표를 붙이지 않는다');
  // 고친 양식으로 바뀌어도 이미 쓴 문서는 예전 자리를 지킨다.
  const next = await leaveForm(store, admin, { id: Number(id.slice(1)), marks: [] });
  assert.equal(store.getDocument(staff, doc.id).pdf.marks.length, 5);
  assert.equal(store.verify(staff, doc.id).ok, true);
  assert.equal(store.forms().leave.next, next.id);
  store.hideForm(admin, Number(next.id.slice(1)));
  assert.notEqual(store.forms().leave.active, false, '대신하던 양식을 숨기면 기본 양식이 돌아온다');
  assert.ok(hr);
});

test('PDF에 자리가 없는 결재자·의견·업무 칸은 확인표로 남는다', async (t) => {
  const { store, admin, staff, manager, director } = office(t);
  const { id } = await leaveForm(store, admin);
  const day = year + '-12-29';
  const doc = send(store, staff, id, { kind: '병가', start: day, end: day, days: 1, handover: '<b>인계</b>' }, line(manager, director));
  act(store, manager, doc, 'approve', '확인');
  const done = act(store, director, doc);
  const html = appendixHtml(done, { org: '기관', info: {} }, () => '');
  assert.ok(html.includes('&lt;b&gt;인계') && !html.includes('<b>인계'));
  assert.ok(html.includes('확인') && html.includes('관장'));
});

test('PDF 양식은 관리자만 만들고, 자리와 종류를 확인한다', async (t) => {
  const { store, admin, staff } = office(t);
  const bytes = await sample([{}, { size: [842, 595] }]);
  const sizes = await pageSizes(bytes);
  assert.deepEqual(sizes[1], { w: 842, h: 595 });
  assert.throws(() => store.saveFormFile(staff, 'a.pdf', bytes, sizes), { status: 403 });
  const file_id = store.saveFormFile(admin, 'a.pdf', bytes, sizes).id;
  const make = (fields, marks = [], extra = {}) => store.saveForm(admin, { file_id, name: '서식', category: 'general', retention: '3', fields, marks, ...extra });
  const text = (place) => ({ label: '이름', type: 'text', box: place });
  for (const bad of [undefined, box(0.9, 0.1), box(0.1, NaN), { ...box(0.1, 0.1), page: 3 }, box(-0.1, 0.1), box(0.1, 0.1, 0, 0)]) assert.throws(() => make([text(bad)]), { status: 400 });
  assert.throws(() => make([text(box(0.1, 0.1, 0.2, 0.1, { align: 'x" onload="' }))]), { status: 400 });
  assert.throws(() => make([{ ...text(box(0.1, 0.1)), type: 'items' }]), { status: 400 });
  assert.throws(() => make([], [{ type: 'copy', field: '없음', box: box(0.1, 0.1) }]), { status: 400 });
  assert.throws(() => make([], [], { base: 'outgoing' }), { status: 400 });
  assert.throws(() => make([], [], { file_id: 999 }), { status: 404 });
  assert.ok(make([{ ...text(box(0.1, 0.1)), key: 'k1' }], [{ type: 'copy', field: 'k1', box: { ...box(0.1, 0.2), page: 2 } }]).id);
  await assert.rejects(pageSizes(Buffer.from('<html>')), /PDF 파일을/);
  await assert.rejects(pageSizes(Buffer.from('%PDF-1.4 깨진 파일')), /읽지 못했습니다/);
  await assert.rejects(pageSizes(await sample(Array.from({ length: 21 }, () => ({})))), /20쪽/);
  store.toggleBuiltin(admin, { form: 'vehicle', hidden: true });
  assert.equal(store.forms().vehicle.active, false);
  store.toggleBuiltin(admin, { form: 'vehicle', hidden: false });
  assert.equal(store.forms().vehicle.active, undefined);
});

test('돌려서 저장되거나 가장자리를 자른 PDF에도 보이는 자리에 정확히 겹친다', async () => {
  const pages = [{}, { size: [595, 842], turn: 90 }, { size: [595, 842], turn: 180 }, { size: [842, 595], turn: 270 }, { crop: [40, 60, 400, 500] }];
  const original = await sample(pages);
  const sizes = await pageSizes(original);
  const layers = [];
  for (const { w, h } of sizes) {
    const pdf = await PDFDocument.create();
    pdf.addPage([w, h]).drawText('MARK', { x: w * 0.25, y: h * 0.75, size: 12, font: await pdf.embedFont(StandardFonts.Helvetica) });
    layers.push(await pdf.save());
  }
  const made = await getDocument({ data: new Uint8Array(await composePdf(original, layers, await sample())), useSystemFonts: false, verbosity: 0 }).promise;
  assert.equal(made.numPages, 6, '확인표가 맨 뒤에 붙는다');
  for (const [index, { w, h }] of sizes.entries()) {
    const page = await made.getPage(index + 1);
    const view = page.getViewport({ scale: 1 });
    assert.deepEqual([Math.round(view.width), Math.round(view.height)], [Math.round(w), Math.round(h)]);
    const { items } = await page.getTextContent();
    const [x, y] = view.convertToViewportPoint(items[0].transform[4], items[0].transform[5]);
    assert.ok(Math.abs(x - w * 0.25) < 1 && Math.abs(y - h * 0.25) < 1, `${index + 1}쪽 ${x},${y}`);
  }
});

test('날짜 모양과 1.0 자료 옮기기', () => {
  assert.deepEqual(['dot', 'kor', 'year', 'month', 'day'].map((format) => formatDate('2026-03-05', format)), ['2026.03.05', '2026년 3월 5일', '2026', '3', '5']);
  const file = join(mkdtempSync(join(tmpdir(), '되살리기-')), 'approval.sqlite');
  const db = new DatabaseSync(file);
  db.exec(base + steps[0] + 'PRAGMA user_version = 1;');
  db.exec(`INSERT INTO users(id, username, password, name, department, position, role) VALUES(1, 'admin', 'x', '관리자', '팀', '팀장', 'admin');
    INSERT INTO documents(author_id, form, category, title, body, fields, status, created, updated) VALUES(1, 'expense', 'finance', '지출', '', '{"budgetId":1,"amount":70}', 'pending', '2026-01-01', '2026-01-01');
    INSERT INTO budgets VALUES(1, 2026, 'expense', '1', '운영비', 100);`);
  db.close();
  const store = makeStore(file);
  try {
    assert.equal(store.budgets()[0].pending, 70);
    assert.equal(store.get('SELECT base FROM documents').base, 'expense');
  } finally { store.db.close(); }
  assert.equal(today().length, 10);
});
