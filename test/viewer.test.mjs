import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { libs, versions } from '../public/libs.js';
import { appendixHtml, pdfBoxes } from '../public/paper.js';
import { columnName, openWorkbook, parseXml, unzip } from '../public/xlsx.js';
import { startHost } from '../src/host.mjs';
import { pageSizes } from '../src/pdf.mjs';
import { act, draft, line, office, send } from './helpers.mjs';

// 시험용 압축 파일을 만든다.
function zip(files) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [title, raw] = [Buffer.from(name), Buffer.from(text)];
    const body = deflateRawSync(raw);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, title, body);
    list.push(entry, title);
    at += 30 + title.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, ...list, end]));
}

const rel = (items) => '<Relationships>' + items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`).join('') + '</Relationships>';
const book = (sheet, extra = {}) => zip({
  '_rels/.rels': rel([['r1', 'officeDocument', 'xl/workbook.xml']]),
  'xl/workbook.xml': '<x:workbook xmlns:x="a"><x:sheets><x:sheet name="예산 &amp; 결산" sheetId="1" r:id="r1"/><x:sheet name="숨김" state="hidden" sheetId="2" r:id="r1"/></x:sheets></x:workbook>',
  'xl/_rels/workbook.xml.rels': rel([['r1', 'worksheet', 'worksheets/sheet1.xml'], ['r2', 'sharedStrings', 'sharedStrings.xml'], ['r3', 'styles', '/xl/styles.xml']]),
  'xl/sharedStrings.xml': '<sst><si><t>제목</t></si><si><r><t>굵은</t></r><r><t xml:space="preserve"> 글</t></r><rPh><t>무시</t></rPh></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="#,##0&quot;원&quot;"/></numFmts><fonts><font><sz val="11"/></font><font><b/><sz val="14"/><color rgb="FFFF0000"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor indexed="13"/></patternFill></fill></fills><borders><border/><border><left style="thin"><color auto="1"/></left></border></borders><cellXfs><xf/><xf numFmtId="164" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': sheet, ...extra
});

test('엑셀 파일에서 값·서식·병합을 읽는다', async () => {
  const made = await openWorkbook(book(`<worksheet><cols><col min="2" max="3" width="20"/><col min="4" max="4" hidden="1"/></cols><sheetData><row r="1" ht="30"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="3"><c r="A3" s="1"><v>12000</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="inlineStr"><is><t>&lt;b&gt;</t></is></c><c r="E3"><f>SUM(A1:A3)</f></c><c r="F3" t="e"><v>#N/A</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B2"/></mergeCells></worksheet>`));
  assert.deepEqual([made.sheets.map((item) => item.name), made.hidden], [['예산 & 결산'], 1]);
  const sheet = await made.sheets[0].read();
  assert.deepEqual(sheet.rows[0].cells.map((cell) => cell.value), ['제목', '굵은 글']);
  assert.deepEqual([...sheet.rows[2].cells].map((cell) => cell?.value), [12000, undefined, true, '<b>', { formula: '=SUM(A1:A3)' }, { error: '#N/A' }]);
  assert.deepEqual([sheet.merges, sheet.cols[1].width, sheet.cols[3].hidden, sheet.hiddenParts, sheet.rows[0].height], [[[0, 0, 1, 1]], 20, true, true, 30]);
  const [, style] = made.styles;
  assert.deepEqual([style.format, style.font.bold, style.font.color, style.fill, style.border.left.style, style.align, style.wrap], ['#,##0"원"', true, '#FF0000', '#FFFF00', 'thin', 'center', true]);
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
});

test('깨지거나 부풀린 압축 파일은 열지 않는다', async () => {
  assert.throws(() => unzip(new Uint8Array(50)), /압축/);
  await assert.rejects(openWorkbook(zip({ 'a.txt': 'x' })), /엑셀/);
  const bomb = zip({ 'big.xml': '0'.repeat(1000) });
  new DataView(bomb.buffer).setUint32(bomb.length - 22 - 7 - 46 + 24, 0x7fffffff, true);
  await assert.rejects(unzip(bomb).read('big.xml'), /너무 큰/);
  assert.equal(parseXml('<!DOCTYPE a [<!ENTITY e "x">]><a b="1 &#48;">&e;<![CDATA[<c>]]></a>').items[0].text, '&e;<c>', '외부에서 정한 낱말은 풀지 않는다');
});

test('뷰어 부품은 설치된 버전과 같은 주소로 내보내고, 오래 보관하게 한다', async (t) => {
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.deepEqual(versions, { rhwp: dependencies['@rhwp/core'], docx: dependencies['docx-preview'], zip: dependencies.jszip, numfmt: dependencies.numfmt });
  const host = await startHost({ folder: mkdtempSync(join(tmpdir(), 'approval-viewer-')), port: 8821, demo: true });
  t.after(() => host.close());
  for (const [path, type] of [[libs.rhwp + 'rhwp.js', 'text/javascript; charset=utf-8'], [libs.rhwp + 'rhwp_bg.wasm', 'application/wasm'], [libs.docx, 'text/javascript; charset=utf-8'], [libs.zip, 'text/javascript; charset=utf-8'], [libs.numfmt, 'text/javascript; charset=utf-8']]) {
    const answer = await fetch(host.address + path);
    assert.deepEqual([answer.status, answer.headers.get('content-type')], [200, type], path);
    assert.match(answer.headers.get('cache-control'), /immutable/);
    await answer.arrayBuffer();
  }
  const page = await fetch(host.address + '/');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval';/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
});

test('첨부해서 결재받는 내부기안은 파일이 있어야 올릴 수 있다', (t) => {
  const { store, staff, manager } = office(t);
  const doc = draft(store, staff, 'internal', { docKind: '계획서' }, line(manager));
  assert.throws(() => store.submit(staff, doc.id), /파일을 첨부/);
  const file = store.addAttachment(staff, doc.id, '계획서.pdf', Buffer.from('%PDF-'));
  store.removeAttachment(staff, doc.id, file.id);
  assert.throws(() => store.submit(staff, doc.id), /파일을 첨부/);
  store.addAttachment(staff, doc.id, '계획서.hwp', Buffer.from('hwp'));
  const done = act(store, manager, store.submit(staff, doc.id));
  assert.equal(done.status, 'approved');
  assert.equal(store.verify(manager, doc.id).ok, true);
});

const box = (x, y, w, h, extra = {}) => ({ page: 1, x, y, w, h, ...extra });
const blank = async () => { const pdf = await PDFDocument.create(); pdf.addPage([595, 842]); return Buffer.from(await pdf.save()); };

test('PDF 양식의 문서 정보표와 본문 칸에 일반기안과 같은 내용이 들어간다', async (t) => {
  const { store, admin, staff, manager } = office(t);
  const bytes = await blank();
  const file_id = store.saveFormFile(admin, 'a.pdf', bytes, await pageSizes(bytes)).id;
  const make = (marks, extra = {}) => store.saveForm(admin, { file_id, name: '기안지', category: 'general', retention: '10', fields: [], stamp: false, marks, ...extra });
  assert.throws(() => make([{ type: 'facts', rows: ['없음'], box: box(0.1, 0.1, 0.4, 0.08) }]), /항목을 하나 이상/);
  assert.throws(() => make([], { room: 2 }), { status: 400 });
  const { id } = make([{ type: 'facts', rows: ['title', 'number', 'draftDate', 'drafter', 'doneDate', 'retention', '이상한 값'], box: box(0.05, 0.02, 0.42, 0.08) }, { type: 'signTable', box: box(0.55, 0.02, 0.4, 0.08) },
    { type: 'disclosure', named: true, box: box(0.05, 0.12, 0.3, 0.03) }, { type: 'author', named: true, box: box(0.4, 0.12, 0.3, 0.03) }, { type: 'body', box: box(0.05, 0.2, 0.9, 0.3) }], { room: 1 });
  const { pdf } = store.forms()[id];
  assert.deepEqual([pdf.marks[0].rows, pdf.room, pdf.marks[2].named, pdf.marks[3].named], [['number', 'draftDate', 'drafter', 'doneDate', 'retention', 'title'], 1, true, undefined]);
  const org = { org: '기관', info: {} };
  const shown = (doc) => pdfBoxes(doc, org, () => '').map((item) => item.html).join('\n');
  let doc = send(store, staff, id, {}, line(manager), { body: '', rich: [{ t: 'p', r: [{ s: '본문 <첫> 줄' }] }, { t: 'table', rows: [[{ r: [{ s: '표 칸' }] }]] }], disclosure: '부분공개' });
  assert.ok(shown(doc).includes('결재 완료 시 부여') && shown(doc).includes('진행 중'));
  doc = act(store, manager, doc);
  const html = shown(doc);
  for (const text of [doc.number, '운영팀 직원 기안자', '10년', '시험 문서', '공개 구분  부분공개', '본문 &lt;첫&gt; 줄', '표 칸']) assert.ok(html.includes(text), text);
  assert.equal(appendixHtml(doc, org, () => ''), '', '본문까지 PDF에 들어갔으면 확인표를 붙이지 않는다');
  assert.equal(store.verify(staff, doc.id).ok, true);
  // 칸보다 긴 본문은 잘리지 않고 확인표로 간다. 아주 긴 제목도 전문이 남는다.
  const long = send(store, staff, id, {}, line(manager), { body: '긴 본문입니다. '.repeat(700), title: '아주 긴 제목 '.repeat(18).trim() });
  assert.ok(shown(long).includes('뒤쪽 확인표에') && !shown(long).includes('긴 본문입니다. 긴'));
  const extra = appendixHtml(long, org, () => '');
  assert.ok(extra.includes('긴 본문입니다. 긴') && extra.includes(long.title));
});

test('올린 PDF 서류에 문서 정보표를 함께 붙이고, 자리를 확인한다', async (t) => {
  const { store, staff, manager } = office(t);
  const bytes = await blank();
  const input = (facts) => ({ form: 'pdfdoc', title: '협약서', body: '', fields: {}, steps: line(manager), readers: [], layout: { box: box(0.55, 0.02, 0.4, 0.07), room: false, facts } });
  const { id } = store.saveDocument(staff, input(box(0.05, 0.02, 0.42, 0.07, { page: 2 })));
  store.setPaper(staff, id, 'a.pdf', bytes, await pageSizes(bytes));
  assert.throws(() => store.submit(staff, id), /자리를 정해/);
  assert.throws(() => store.saveDocument(staff, input(box(0.9, 0.02, 0.42, 0.07)), id), { status: 400 });
  store.saveDocument(staff, input(box(0.05, 0.02, 0.42, 0.07)), id);
  const done = act(store, manager, store.submit(staff, id));
  const [, facts] = pdfBoxes(done, { org: '기관', info: {} }, () => '');
  assert.ok(facts.html.includes(done.number) && facts.html.includes('협약서'));
  store.saveDocument(staff, { ...input(), title: '정보표 없음' });
  assert.equal(store.verify(staff, id).ok, true);
});

test('칸에서 넘친 내용은 칸 이름이 같거나 제목이어도 모두 확인표에 남는다', async (t) => {
  const { store, admin, staff, manager } = office(t);
  const bytes = await blank();
  const file_id = store.saveFormFile(admin, 'a.pdf', bytes, await pageSizes(bytes)).id;
  const field = (label, y) => ({ label, type: 'text', box: box(0.1, y, 0.1, 0.02) });
  const { id } = store.saveForm(admin, { file_id, name: '넘침', category: 'general', retention: '1', fields: [field('제목', 0.1), field('비고', 0.2), field('비고', 0.3)], marks: [{ type: 'author', box: box(0.1, 0.4, 0.02, 0.02) }] });
  const long = (word) => (word + ' ').repeat(20).trim();
  const doc = send(store, staff, id, { f1: long('가나'), f2: long('첫째'), f3: long('둘째') }, line(manager), { body: '' });
  const html = appendixHtml(doc, { org: '기관', info: {} }, () => '');
  for (const text of [long('가나'), long('첫째'), long('둘째')]) assert.ok(html.includes(text), text);
});

test('기호·대문자와 칸이 많은 표도 본문 칸에서 잘리지 않게 넉넉히 잰다', async (t) => {
  const { store, admin, staff, manager } = office(t);
  const bytes = await blank();
  const file_id = store.saveFormFile(admin, 'a.pdf', bytes, await pageSizes(bytes)).id;
  const { id } = store.saveForm(admin, { file_id, name: '본문', category: 'general', retention: '1', fields: [], marks: [{ type: 'body', box: box(0.13, 0.3, 0.74, 0.31) }] });
  const size = (body, rich) => { const made = pdfBoxes(send(store, staff, id, {}, line(manager), { body, rich }), { org: '기관', info: {} }, () => '').find((item) => item.page === 1); return made.rich ? made.size : 0; };
  assert.equal(size('가나다라 '.repeat(60)), 10);
  assert.equal(size('□○※①■'.repeat(500)), 0, '기호는 글자 크기만큼 자리를 차지한다');
  assert.ok(size('ABCDEFGH '.repeat(170)) < size('abcdefgh '.repeat(170)));
  const table = { t: 'table', rows: Array.from({ length: 9 }, () => Array.from({ length: 11 }, () => ({ r: [{ s: '세부 추진 내용과 일정, 담당' }] }))) };
  assert.equal(size('', [table, { t: 'p', r: [{ s: '총 예산은 다음과 같습니다.' }] }]), 0, '좁은 칸에서 줄이 늘어나는 것까지 센다');
});

test('망가뜨린 엑셀을 열어도 화면이 멈추지 않는다', async () => {
  const start = performance.now();
  const broken = await openWorkbook(book('<worksheet><cols><col min="-300000000" max="3" width="9"/></cols><sheetData>' + '<row>'.repeat(200000) + '</sheetData></worksheet>'));
  assert.deepEqual((await broken.sheets[0].read()).rows, []);
  const cells = await openWorkbook(book('<worksheet><sheetData><row r="1">' + '<c r="A1">'.repeat(200000) + '</row></sheetData></worksheet>'));
  await cells.sheets[0].read();
  await assert.rejects(openWorkbook(book('<worksheet/>', { 'xl/sharedStrings.xml': '<sst>' + '<a/>'.repeat(500000) + '</sst>' })), /너무 큰/);
  assert.ok(performance.now() - start < 3000, Math.round(performance.now() - start) + 'ms');
  const empty = await (await openWorkbook(book('<worksheet><sheetData><row r="1"><c r="A1"><f>B1*2</f><v></v></c><c r="B1"><v/></c></row></sheetData></worksheet>'))).sheets[0].read();
  assert.deepEqual(empty.rows[0].cells.map((cell) => cell.value), [{ formula: '=B1*2' }, undefined]);
});
