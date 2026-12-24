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

const spot = (room = false) => ({ box: { page: 1, x: 0.5, y: 0.02, w: 0.45, h: 0.07 }, room });

test('올린 PDF 서류에 결재란을 붙이고, 결재할 때마다 도장이 하나씩 늘어난다', async (t) => {
  const { store, staff, finance, manager, director, other } = office(t);
  const make = (extra = {}) => ({ form: 'pdfdoc', title: '협약서 결재', body: '', fields: {}, steps: line(finance, [other], manager, director), readers: [], layout: spot(), ...extra });
  const saved = store.saveDocument(staff, make());
  assert.throws(() => store.submit(staff, saved.id), /PDF 서류를 올려/);
  const bytes = await sample([{}, {}]);
  const paper = store.setPaper(staff, saved.id, '협약서.pdf', bytes, await pageSizes(bytes));
  assert.throws(() => store.setPaper(finance, saved.id, 'x.pdf', bytes, []), { status: 404 });
  assert.throws(() => store.removeAttachment(staff, saved.id, paper.id), { status: 404 });
  store.addAttachment(staff, saved.id, '참고.txt', Buffer.from('참고'));
  let doc = store.submit(staff, saved.id);
  assert.deepEqual(doc.attachments.map((file) => file.filename), ['참고.txt'], '서류 자체는 붙임에 넣지 않는다');
  const stamps = () => pdfBoxes(store.getDocument(staff, saved.id), { org: '기관', info: {} }, () => '').find((item) => item.table).html;
  const count = () => (stamps().match(/도장/g) || []).length;
  assert.equal(count(), 1, '상신하면 기안자 도장');
  for (const [index, person] of [finance, other, manager, director].entries()) { doc = act(store, person, doc); assert.equal(count(), index + 2); }
  assert.equal(doc.status, 'approved');
  assert.ok(stamps().includes('협조'));
  assert.match(appendixHtml(doc, { org: '기관', info: {} }, () => ''), /붙임.*참고\.txt/s, '따로 붙인 파일은 확인표에 적힌다');
  assert.equal(store.verify(staff, saved.id).ok, true);
  store.db.exec("UPDATE documents SET paper_layout = '{}'");
  assert.equal(store.verify(staff, saved.id).ok, false, '결재란 자리가 바뀌어도 알아낸다');
});

test('서류는 반려된 뒤 바꿔 올릴 수 있고, 상신했던 원본이 남는다', async (t) => {
  const { store, staff, manager, admin, hr, other } = office(t);
  const first = await sample();
  const input = { form: 'pdfdoc', category: 'hr', title: '인사 서류', body: '', fields: {}, steps: line(manager), readers: [], layout: spot(true), access: 'all' };
  const { id } = store.saveDocument(staff, input);
  const old = store.setPaper(staff, id, '가.pdf', first, await pageSizes(first));
  const sent = store.submit(staff, id);
  assert.deepEqual([sent.category, sent.access, sent.pdf.room], ['hr', 'line', 1]);
  assert.throws(() => store.getDocument(admin, id), { status: 404 }, '인사로 고른 서류는 관리자도 볼 수 없다');
  act(store, manager, sent, 'reject', '다시');
  const second = await sample([{}, {}]);
  const next = store.setPaper(staff, id, '나.pdf', second, await pageSizes(second));
  store.saveDocument(staff, { ...input, layout: { box: { ...spot().box, page: 3 } } }, id);
  assert.throws(() => store.submit(staff, id), /결재란 자리/);
  store.saveDocument(staff, input, id);
  const done = act(store, manager, store.submit(staff, id));
  assert.ok(done.pdf.url.includes('/files/' + next.id));
  const before = store.getRevision(staff, id, 1);
  assert.ok(before.pdf.url.includes('/revisions/1/files/' + old.id));
  assert.deepEqual(Buffer.from(store.getRevision(staff, id, 1, old.id).data), first);
  assert.deepEqual(Buffer.from(store.forPdf(id).paper), second);
  assert.equal(store.getDocument(hr, id).id, id);
  assert.throws(() => store.attachment(other, id, next.id), { status: 404 });
});

test('자리를 만들 때는 돌려 저장된 쪽도 보이는 위쪽이 비도록 줄인다', async () => {
  for (const turn of [0, 90, 180, 270]) for (const crop of [null, [30, 50, 400, 600]]) {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const at = [130, 260];
    page.drawText('BODY', { x: at[0], y: at[1], size: 12, font: await pdf.embedFont(StandardFonts.Helvetica) });
    page.setRotation(degrees(turn));
    if (crop) page.setCropBox(...crop);
    const original = Buffer.from(await pdf.save());
    const where = async (bytes) => {
      const one = await (await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise).getPage(1);
      const view = one.getViewport({ scale: 1 });
      const { transform } = (await one.getTextContent()).items[0];
      const [x, y] = view.convertToViewportPoint(transform[4], transform[5]);
      return [x / view.width, y / view.height];
    };
    const [x, y] = await where(original);
    // 함께 얹는 결재란(글자층)은 줄어들지 않고 제자리에 있어야 한다.
    const [{ w, h }] = await pageSizes(original);
    const layer = await PDFDocument.create();
    layer.addPage([w, h]).drawText('SIGN', { x: w * 0.6, y: h * 0.95, size: 8, font: await layer.embedFont(StandardFonts.Helvetica) });
    const both = await composePdf(original, [await layer.save()], null, '', 1);
    const one = await (await getDocument({ data: new Uint8Array(both), verbosity: 0 }).promise).getPage(1);
    const view = one.getViewport({ scale: 1 });
    const sign = (await one.getTextContent()).items.find((item) => item.str === 'SIGN').transform;
    const [sx, sy] = view.convertToViewportPoint(sign[4], sign[5]);
    assert.ok(Math.abs(sx / view.width - 0.6) < 0.003 && Math.abs(sy / view.height - 0.05) < 0.003, turn + '도 결재란 ' + [sx / view.width, sy / view.height]);
    const [nx, ny] = await where(both);
    assert.ok(Math.abs(nx - (0.05 + 0.9 * x)) < 0.002 && Math.abs(ny - (0.1 + 0.9 * y)) < 0.002, turn + '도 ' + [x, y, nx, ny]);
  }
});

test('칸보다 긴 글은 잘리지 않고 전문이 확인표에 실린다', async (t) => {
  const { store, admin, staff, manager } = office(t);
  const { id } = await leaveForm(store, admin);
  const day = year + '-12-28';
  const office1 = { org: '기관', info: {} };
  const long = '비상 연락처를 아주 길게 적은 내용입니다. '.repeat(8).trim();
  const doc = send(store, staff, id, { kind: '연차', start: day, end: day, days: 1, f1: long }, line(manager), { body: '' });
  assert.ok(pdfBoxes(doc, office1, () => '').some((item) => item.html === '뒤쪽 확인표에 적음'));
  assert.ok(appendixHtml(doc, office1, () => '').includes(long));
  const short = send(store, staff, id, { kind: '연차', start: year + '-12-27', end: year + '-12-27', days: 1, f1: '010-0000-0000' }, line(manager), { body: '' });
  assert.equal(appendixHtml(short, office1, () => ''), '');
});

test('같은 직위의 협조자가 있어도 결재한 사람이 서명 칸에 들어간다', async (t) => {
  const { store, admin, add, staff, director } = office(t);
  const [helper, boss] = [add('협조팀장', 'helper', 'staff', { position: '부장' }), add('결재팀장', 'boss', 'staff', { position: '부장' })];
  const { id } = await leaveForm(store, admin);
  const values = (day) => ({ kind: '병가', start: year + day, end: year + day, days: 1 });
  let doc = send(store, staff, id, values('-12-20'), line([helper], boss, director), { body: '' });
  doc = act(store, boss, act(store, helper, doc));
  const signs = () => pdfBoxes(doc, { org: '기관', info: {} }, () => '').filter((item) => item.sign).map((item) => item.html);
  assert.ok(signs().some((html) => html.includes('결재팀장')) && !signs().some((html) => html.includes('협조팀장')));
  doc = act(store, helper, send(store, staff, id, values('-12-21'), line([helper], director), { body: '' }));
  assert.ok(signs().some((html) => html.includes('협조팀장') && html.includes('<small>협조')));
});

test('업무를 바꾼 PDF 양식은 기본 양식을 돌려주고, 대장은 한 묶음으로 보인다', async (t) => {
  const { store, admin, staff, manager } = office(t);
  const first = await leaveForm(store, admin);
  const day = (value) => ({ kind: '병가', start: year + value, end: year + value, days: 1, f1: '가' });
  act(store, manager, send(store, staff, first.id, day('-12-11'), line(manager)));
  const second = await leaveForm(store, admin, { id: Number(first.id.slice(1)) });
  act(store, manager, send(store, staff, second.id, day('-12-12'), line(manager)));
  assert.equal(store.register(staff, { kind: 'form', form: 'leave', year }).length, 2);
  assert.equal(store.register(staff, { kind: 'form', form: second.id, year }).length, 2);
  assert.equal(store.listing(staff, { form: 'leave' }).total, 2);
  assert.equal(store.forms().leave.active, false);
  await leaveForm(store, admin, { id: Number(second.id.slice(1)), base: '', fields: [], marks: [] });
  assert.notEqual(store.forms().leave.active, false);
  // 칸의 자리나 이름을 자료에서 몰래 바꾸면 위변조로 알아낸다.
  const [row] = store.register(staff, { kind: 'form', form: 'leave', year });
  assert.equal(store.verify(staff, row.id).ok, true);
  store.db.exec("UPDATE custom_forms SET fields = replace(fields, '비상 연락처', '다른 이름')");
  store.saveForm(admin, { name: '아무', category: 'general', retention: '1', fields: [] });
  assert.equal(store.verify(staff, row.id).ok, false);
});

test('적어 넣는 칸이 든 PDF는 굳히고, 용지보다 큰 자르기 영역은 용지에 맞춘다', async () => {
  const { solidPdf } = await import('../src/pdf.mjs');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([400, 200]);
  const input = pdf.getForm().createTextField('name');
  input.setText('ABC');
  input.addToPage(page, { x: 50, y: 50, width: 120, height: 20 });
  const solid = await PDFDocument.load(await solidPdf(Buffer.from(await pdf.save())));
  assert.equal(solid.getForm().getFields().length, 0);
  const plain = await sample();
  assert.equal(await solidPdf(plain), plain);
  assert.deepEqual(await pageSizes(await sample([{ size: [400, 200], crop: [-30, -40, 460, 280] }])), [{ w: 400, h: 200 }]);
});
