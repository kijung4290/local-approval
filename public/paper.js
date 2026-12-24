import { factTypes, retentionLabel, stepKinds } from './catalog.js';
import { fromPlain, toHtml } from './rich.js';

// 글자 한 자의 폭을 넉넉히 어림한다. 한글·기호(□ ○ ※)·대문자는 글자 크기만큼, 소문자와 숫자는 그 6할로 본다.
const charWidth = (char) => /[A-Z%@&#mw]/.test(char) || char.codePointAt(0) > 0x7e ? 1 : 0.6;
const widthOf = (text) => [...String(text)].reduce((sum, char) => sum + charWidth(char), 0);
// 글자가 줄 끝에서 넘어가는 모습을 그대로 따라 줄 수를 센다. 줄마다 남는 자투리까지 셈에 들어간다.
function linesOf(text, size, width) {
  const room = Math.max(1, width / size / 1.03);
  return String(text).split('\n').reduce((sum, line) => {
    let used = 0;
    let count = 1;
    for (const char of line) { const wide = charWidth(char); if (used + wide > room) { count += 1; used = 0; } used += wide; }
    return sum + count;
  }, 0);
}

// 화면·인쇄·PDF 보관본이 같은 모양이 되도록 문서 한 장을 그리는 일은 모두 여기서 한다.
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const money = (value) => new Intl.NumberFormat('ko-KR').format(value) + '원';
const local = (value) => new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 10);
export const day = (value) => value ? (value.length > 10 ? local(value) : value).replaceAll('-', '.') : '';
const short = (value) => { const [, month, date] = local(value).split('-'); return Number(month) + '/' + Number(date); };

// 서명 그림을 올리지 않은 사람은 이름으로 만든 둥근 도장을 쓴다.
export function stamp(name) {
  const label = [...String(name || '')].slice(0, 5).join('');
  const size = [22, 22, 20, 16, 13, 11][[...label].length] || 11;
  return `<svg class="stamp" viewBox="0 0 60 60" role="img" aria-label="${esc(label)} 도장"><circle cx="30" cy="30" r="26" fill="none" stroke="#c8322b" stroke-width="2.4"/><text x="30" y="${30 + size * 0.36}" text-anchor="middle" font-size="${size}" font-weight="700" fill="#c8322b">${esc(label)}</text></svg>`;
}

const mark = (name, sign, image) => sign ? `<img class="sign" src="${esc(image(sign))}" alt="${esc(name)} 서명">` : stamp(name);

export function fieldValue(field, fields) {
  const value = fields[field.id];
  if (value == null || value === '') return '';
  if (field.type === 'money') return money(value);
  if (field.type === 'budget') return fields[field.id.endsWith('targetId') ? 'targetName' : 'budgetName'] || '';
  if (field.type === 'date') return day(value);
  if (field.type === 'check') return '✓';
  if (field.type === 'person') return fields.deputyName || '';
  if (field.type === 'leave') return fields.leaveName || '';
  if (field.type === 'number') return new Intl.NumberFormat('ko-KR').format(value);
  if (field.type === 'items') return value.length + '건 · ' + money(value.reduce((sum, row) => sum + row.amount, 0));
  return String(value);
}

function itemsTable(field, rows) {
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const number = (value) => new Intl.NumberFormat('ko-KR').format(value);
  return `<table class="paper-items"><caption>${esc(field.label)}</caption><thead><tr><th>적요</th><th>규격</th><th>수량</th><th>단가</th><th>금액</th></tr></thead>
    <tbody>${rows.map((row) => `<tr><td>${esc(row.name)}</td><td>${esc(row.spec)}</td><td class="align-right">${number(row.qty)}</td><td class="align-right">${number(row.price)}</td><td class="align-right">${number(row.amount)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><th colspan="4">합계</th><td class="align-right">${number(total)}</td></tr></tfoot></table>`;
}

const labels = (step) => [step.delegated ? '전결' : '', step.actor_id && step.actor_id !== step.id ? '대결' : ''].filter(Boolean);
// 서명하지 않은 사람의 칸은 결재가 끝난 문서에 만들지 않는다(시행규칙 제7조 제4항).
const shown = (doc) => doc.steps.filter((step) => doc.status !== 'approved' || step.decision === 'approve');

function signTable(doc, image) {
  const steps = shown(doc).filter((step) => step.kind === 'approve');
  const cells = [
    { job: doc.author_position || '기안', mark: doc.submitted ? mark(doc.author, doc.author_sign, image) : '', date: doc.submitted ? short(doc.submitted) : '', tags: ['기안'] },
    ...steps.map((step) => ({
      job: step.job, tags: labels(step), date: step.acted && step.decision !== 'skip' ? short(step.acted) : '',
      mark: step.decision === 'approve' ? mark(step.actor_name || step.name, step.sign_id, image) : step.decision === 'reject' ? '<b class="sign-reject">반려</b>' : '<span class="sign-empty">' + esc(step.name) + '</span>'
    }))
  ];
  const row = (tag, key, className) => `<tr class="${className}">${cells.map((cell) => `<${tag}>${key(cell)}</${tag}>`).join('')}</tr>`;
  return `<table class="sign-table"><tbody><tr><th rowspan="3" class="sign-title">결<br>재</th>${cells.map((cell) => '<th>' + esc(cell.job) + '</th>').join('')}</tr>
    ${row('td', (cell) => (cell.tags.length ? '<small>' + cell.tags.join('·') + '</small>' : '') + cell.mark, 'sign-marks')}${row('td', (cell) => cell.date, 'sign-dates')}</tbody></table>`;
}

function opinions(doc) {
  const agree = shown(doc).filter((step) => step.kind === 'agree');
  const notes = doc.steps.filter((step) => step.comment);
  return (agree.length ? `<table class="paper-agree"><tbody><tr><th>협조</th><td>${agree.map((step) => esc(step.actor_job || step.job) + ' <strong>' + esc(step.actor_name || step.name) + '</strong>' +
      (step.decision === 'approve' ? ' ' + short(step.acted) + (step.comment ? ' (의견 있음)' : '') : ' (검토 중)')).join('<span class="gap"></span>')}</td></tr></tbody></table>` : '') +
    (notes.length ? `<div class="paper-notes"><h3>결재 의견</h3><ul>${notes.map((step) => '<li><strong>' + esc((step.actor_job || step.job) + ' ' + (step.actor_name || step.name)) + '</strong> ' + esc(step.comment) + '</li>').join('')}</ul></div>` : '');
}

const bodyOf = (doc, ending) => toHtml(doc.rich || fromPlain(doc.body), ending);

function attached(doc, ending) {
  if (!doc.attachments.length) return '';
  const one = doc.attachments.length === 1;
  return `<dl class="paper-attached"><dt>붙임</dt><dd>${doc.attachments.map((file, index) => '<div>' + (one ? '' : index + 1 + '. ') + esc(file.filename) + ' 1부.' + (ending && index === doc.attachments.length - 1 ? '&nbsp;&nbsp;' + ending : '') + '</div>').join('')}</dd></dl>`;
}

const seal = (doc) => doc.seal ? `<p class="paper-seal">무결성 확인값 ${esc(doc.seal.slice(0, 32))}</p>` : '';

function internalPaper(doc, office, image) {
  const facts = [
    ['문서번호', doc.number || (doc.status === 'approved' ? '' : '결재 완료 시 부여')], ['기안일', day(doc.submitted || doc.created)],
    ['기안자', [doc.department, doc.author_position, doc.author].filter(Boolean).join(' ')], ['결재 완료일', day(doc.approved) || '진행 중'],
    ['보존기간', retentionLabel(doc.retention || '')], ['공개 구분', doc.disclosure || '']
  ];
  const fields = doc.formFields.filter((field) => field.type !== 'items' && fieldValue(field, doc.fields) !== '');
  const pairs = [];
  for (const field of fields) {
    const wide = field.type === 'textarea' || String(fieldValue(field, doc.fields)).length > 28;
    if (!wide && pairs.at(-1)?.length === 1 && !pairs.at(-1)[0].wide) pairs.at(-1).push({ field });
    else pairs.push([{ field, wide }]);
  }
  const cell = ({ field }, span) => `<th>${esc(field.label)}</th><td${span ? ' colspan="3"' : ''}>${esc(fieldValue(field, doc.fields)).replaceAll('\n', '<br>')}</td>`;
  const received = doc.form === 'incoming' && doc.number ? `<table class="receipt"><tbody><tr><th rowspan="3">접<br>수</th><td>${esc(doc.number)}</td></tr><tr><td>${day(doc.submitted)}</td></tr><tr><td>${esc(doc.fields.handler)}</td></tr></tbody></table>` : '';
  return `<article class="paper"><header class="paper-top"><div class="paper-name"><small>${esc(office.org)}</small><h2>${esc(doc.formName)}</h2>${received}</div>${signTable(doc, image)}</header>
    <table class="paper-facts"><tbody>${[0, 2, 4].map((at) => '<tr>' + facts.slice(at, at + 2).map(([label, value]) => `<th>${label}</th><td>${esc(value)}</td>`).join('') + '</tr>').join('')}
    <tr class="paper-title"><th>제목</th><td colspan="3">${doc.urgent ? '<b class="urgent">긴급</b> ' : ''}${esc(doc.title)}</td></tr>
    ${pairs.map((pair) => '<tr>' + (pair.length === 1 ? cell(pair[0], true) : cell(pair[0]) + cell(pair[1])) + '</tr>').join('')}</tbody></table>
    ${doc.formFields.filter((field) => field.type === 'items' && doc.fields[field.id]?.length).map((field) => itemsTable(field, doc.fields[field.id])).join('')}
    <div class="paper-body rich">${bodyOf(doc, '')}</div>${attached(doc, '')}
    ${doc.links?.length ? '<dl class="paper-attached"><dt>관련</dt><dd>' + doc.links.map((link) => '<div>' + esc((link.number || '') + ' ' + link.title) + '</div>').join('') + '</dd></dl>' : ''}
    ${opinions(doc)}${seal(doc)}</article>`;
}

// 공문(시행문): 두문 - 본문 - 결문 순서. 결문에는 발신명의·결재자·시행번호·연락처·공개 구분을 적는다.
function letterPaper(doc, office, image) {
  const { org, info } = office;
  const steps = shown(doc);
  const line = steps.filter((step) => step.kind === 'approve');
  const agree = steps.filter((step) => step.kind === 'agree');
  const person = (step, last) => `<span class="letter-person">${labels(step).length ? '<small>' + labels(step).join('·') + '</small> ' : ''}${esc(step.actor_job || step.job)} <strong>${esc(step.actor_name || step.name)}</strong>${last && step.acted ? ' ' + short(step.acted) : ''}</span>`;
  const files = doc.attachments.length > 0;
  const signer = doc.fields.sender || info.signer || org;
  const contact = [[info.postcode && '우 ' + info.postcode, info.address, info.homepage && '/ ' + info.homepage], [info.phone && '전화 ' + info.phone, info.fax && '/ 전송 ' + info.fax, info.email && '/ ' + info.email, '/ ' + (doc.disclosure || '')]];
  return `<article class="paper letter"><h2 class="letter-org">${esc(org)}</h2>
    <dl class="letter-head"><dt>수신</dt><dd>${esc(doc.fields.recipient || '내부결재')}</dd>${doc.fields.via ? '<dt>(경유)</dt><dd>' + esc(doc.fields.via) + '</dd>' : ''}<dt>제목</dt><dd><strong>${esc(doc.title)}</strong></dd></dl>
    <div class="paper-body rich">${bodyOf(doc, files ? '' : '끝.')}</div>${attached(doc, '끝.')}
    <p class="letter-signer"><span>${esc(signer)}${doc.dispatch?.sealed ? '<img class="seal" src="' + esc(image(doc.dispatch.seal_id)) + '" alt="직인">' : ''}</span></p>
    <footer class="letter-foot"><div>${person({ job: doc.author_position, name: doc.author, id: 0 })}${line.map((step, index) => person(step, index === line.length - 1)).join('')}</div>
      ${agree.length ? '<div>협조자 ' + agree.map((step) => person(step) + (step.comment ? '(의견 있음)' : '')).join('') + '</div>' : ''}
      <div>시행 ${esc(doc.number || '(결재 완료 시 부여)')} (${day(doc.dispatch?.sent || doc.approved || doc.fields.date)})<span class="gap"></span>접수</div>
      ${contact.map((row) => '<div>' + esc(row.filter(Boolean).join(' ').replace(/^\/ /, '')) + '</div>').join('')}</footer>${seal(doc)}</article>`;
}

export function paperHtml(doc, office, image) {
  if (doc.pdf) return appendixHtml(doc, office, image);
  return doc.form === 'outgoing' ? letterPaper(doc, office, image) : internalPaper(doc, office, image);
}

/* ---------- PDF 양식 ---------- */
export function formatDate(value, format = 'dot') {
  if (!value) return '';
  const [year, month, date] = (value.length > 10 ? local(value) : value).split('-').map(Number);
  return { kor: `${year}년 ${month}월 ${date}일`, year: String(year), month: String(month), day: String(date) }[format] || day(value);
}

const drafterOf = (doc) => [doc.department, doc.author_position, doc.author].filter(Boolean).join(' ');

/** 문서 정보표를 SVG로 그린다. 일반기안의 머리표(문서번호·기안일·기안자·결재 완료일·보존기간·공개 구분·제목)와 같다. 단위는 pt. */
export const factSplit = 0.57;
export const factsSize = (rows) => ({ w: 268, h: 15.5 * (Math.ceil(rows.filter((key) => key !== 'title').length / 2) + (rows.includes('title') ? 1 : 0)) });
const factValue = (doc, key) => ({ number: doc.number || (doc.status === 'approved' ? '' : '결재 완료 시 부여'), draftDate: day(doc.submitted || doc.created), drafter: drafterOf(doc), doneDate: day(doc.approved) || '진행 중',
  retention: retentionLabel(doc.retention || ''), disclosure: doc.disclosure || '', title: doc.title }[key] || '');
export function factsSvg(doc, rows) {
  const { w, h } = factsSize(rows);
  const pairs = [];
  const short = rows.filter((key) => key !== 'title');
  while (short.length) pairs.push(short.splice(0, 2));
  if (rows.includes('title')) pairs.push(['title']);
  const cut = [];
  const write = (x, y, width, value, bold, faint) => {
    // 좁으면 글자를 60%까지 줄이고, 그래도 넘치면 끝을 줄인다. 줄인 글의 전문은 확인표에 싣는다.
    const size = Math.max(4.8, Math.min(8, width / Math.max(1, widthOf(value)) / 1.03));
    let text = String(value);
    if (widthOf(text) * size > width + 0.5) { while (text && widthOf(text + '…') * size > width) text = [...text].slice(0, -1).join(''); text += '…'; }
    return [`<text x="${x}" y="${y + size * 0.36}" font-size="${Math.round(size * 100) / 100}" ${bold ? 'font-weight="700"' : ''} ${faint ? 'fill="#8a979f"' : ''}>${esc(text)}</text>`, text !== String(value)];
  };
  const body = pairs.map((pair, at) => pair.map((key, side) => {
    // 기안자(부서·직위·이름)가 들어가는 왼쪽 칸을 조금 넓게 쓴다.
    const [left, top] = [side * w * factSplit, at * 15.5];
    const right = pair.length === 1 || side ? w : w * factSplit;
    const value = factValue(doc, key);
    const [text, shortened] = write(left + 47, top + 7.75, right - left - 50, value, key === 'title', (key === 'number' && !doc.number) || (key === 'doneDate' && !doc.approved));
    if (shortened) cut.push({ key: 'doc:' + key, label: factTypes[key], text: value });
    return `<rect x="${left}" y="${top}" width="44" height="15.5" fill="#f3f6f7" stroke="#333" stroke-width=".6"/><rect x="${left + 44}" y="${top}" width="${right - left - 44}" height="15.5" fill="#fff" stroke="#333" stroke-width=".6"/>` + write(left + 3, top + 7.75, 39, factTypes[key], true)[0] + text;
  }).join('')).join('');
  return { cut, html: `<svg class="sign-svg" viewBox="-0.5 -0.5 ${w + 1} ${h + 1}" preserveAspectRatio="xMinYMin meet" role="img" aria-label="문서 정보: ${esc(rows.map((key) => factTypes[key] + ' ' + factValue(doc, key)).join(', '))}"><g fill="#111" font-family="'Malgun Gothic','맑은 고딕',sans-serif">${body}</g></svg>` };
}

// 본문 칸에 들어갈 높이를 넉넉히 어림한다. 표는 칸 너비를 똑같이 나눈 것으로 본다. CSS(.pdf-rich)의 간격과 짝이 맞아야 한다.
function richHeight(model, size, width) {
  const rows = (runs, room, big = 1) => linesOf(runs.map((run) => run.s).join(''), size * big, room);
  return model.reduce((sum, block) => {
    if (block.t === 'table') {
      const columns = Math.max(1, ...block.rows.map((row) => row.reduce((count, cell) => count + (cell.cs || 1), 0)));
      return sum + size * 0.8 + block.rows.reduce((high, row) => high + Math.max(1, ...row.map((cell) => rows(cell.r, width * (cell.cs || 1) / columns - size * 0.75 - 1.5))) * size * 1.4 + size * 0.3 + 1.2, 0);
    }
    if (block.items) return sum + block.items.reduce((high, item) => high + rows(item, width - size * 1.7) * size * 1.5, 0);
    return sum + rows(block.r, width, block.t === 'h' ? 1.15 : 1) * size * 1.5 * (block.t === 'h' ? 1.25 : 1);
  }, 0);
}

// 칸에 다 들어가는 글자 크기를 찾는다(최대 40%까지 줄임). 그래도 넘치면 0을 돌려주고, 전문은 뒤쪽 확인표에 싣는다.
// 한글은 글자 크기만큼, 영문·숫자는 절반쯤 차지한다고 보고 여유를 조금 둔다.
function fitSize(text, size, width, height, multiline) {
  for (let now = size; now >= size * 0.6 - 0.01; now -= 0.25) {
    const need = linesOf(text, now, width);
    if (multiline ? need * now * 1.5 + 3 <= Math.max(height, now * 1.5 + 3) : need === 1) return now;
  }
  return 0;
}

const matches = (mark, step, order) => mark.job ? step.job === mark.job : step.kind === 'approve' && order === mark.order;
// 서명 칸에 들어갈 결재자. 순서로 정한 칸은 '결재'만 세고, 직위로 정한 칸은 협조자도 찾는다.
function signerOf(doc, mark) {
  let order = 0;
  const found = doc.steps.filter((step) => { if (step.kind === 'approve') order += 1; return matches(mark, step, order); });
  // 직위가 같은 협조자가 앞에 있어도, 결재한 사람의 칸이 먼저다.
  return found.find((step) => step.kind === 'approve') || found[0];
}

// 화면과 인쇄가 같은 모양을 쓰도록 칸의 꾸밈을 한 이름으로 정한다.
export const boxClass = (box) => ['pdf-box', 'align-' + box.align, box.multiline ? 'multi' : '', box.sign ? 'pdf-sign' : '', box.table ? 'pdf-table' : '', box.bold ? 'strong' : '', box.footer ? 'pdf-footer' : '', box.rich ? 'pdf-rich rich' : ''].filter(Boolean).join(' ');

/** 결재란 한 벌을 SVG로 그린다. 결재할 때마다 그 사람 칸에 도장과 날짜가 들어간다. 단위는 pt. */
export const signTableSize = (count) => ({ w: 14 + 46 * (count + 1), h: 62 });
export function signTableSvg(doc, image) {
  const cells = [
    { job: doc.author_position || '기안', tag: '기안', name: doc.author, sign: doc.author_sign, signed: Boolean(doc.submitted), date: doc.submitted ? short(doc.submitted) : '' },
    ...shown(doc).filter((step) => step.decision !== 'skip').map((step) => ({ job: step.job || '', tag: [step.kind === 'agree' ? '협조' : '', ...labels(step)].filter(Boolean).join('·'), name: step.actor_name || step.name, sign: step.sign_id,
      signed: step.decision === 'approve', rejected: step.decision === 'reject', date: step.acted ? short(step.acted) : '' }))
  ];
  const { w, h } = signTableSize(cells.length - 1);
  const write = (x, y, size, value, extra = '') => {
    const wide = [...String(value)].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 1 : 0.56), 0) * size > 42;
    return `<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" ${wide ? 'textLength="42" lengthAdjust="spacingAndGlyphs"' : ''} ${extra}>${esc(value)}</text>`;
  };
  const body = cells.map((cell, index) => {
    const left = 14 + 46 * index;
    const middle = left + 23;
    const picture = cell.signed ? cell.sign ? `<image href="${esc(image(cell.sign))}" x="${left + 4}" y="17" width="38" height="31" preserveAspectRatio="xMidYMid meet"/>` : stamp(cell.name).replace('<svg class="stamp"', `<svg x="${left + 7.5}" y="16.5" width="31" height="31"`)
      : cell.rejected ? write(middle, 36, 9, '반려', 'font-weight="700" fill="#b03a2e"') : write(middle, 35, 7.5, cell.name, 'fill="#9aa5ac"');
    return `<path d="M${left} 0V${h}"/>` + write(middle, 10, 7.5, cell.job, 'font-weight="700"') + picture + (cell.tag ? `<text x="${left + 2}" y="19.5" font-size="5" font-weight="700" fill="#35505c">${esc(cell.tag)}</text>` : '') + write(middle, h - 4, 7, cell.date);
  }).join('');
  return `<svg class="sign-svg" viewBox="-0.5 -0.5 ${w + 1} ${h + 1}" preserveAspectRatio="xMaxYMin meet" role="img" aria-label="결재란: ${esc(cells.map((cell) => cell.job + ' ' + cell.name + (cell.signed ? ' 서명' : '')).join(', '))}"><g fill="#111" stroke="none" font-family="'Malgun Gothic','맑은 고딕',sans-serif"><rect width="${w}" height="${h}" fill="#fff"/><g stroke="#333" stroke-width=".7" fill="none"><rect width="${w}" height="${h}"/><path d="M14 14H${w}M14 ${h - 13}H${w}"/></g>${write(7, 28, 7.5, '결', 'font-weight="700"')}${write(7, 42, 7.5, '재', 'font-weight="700"')}${body.replaceAll('<path d=', '<path stroke="#333" stroke-width=".7" d=')}</g></svg>`;
}

/** PDF 위에 얹을 글자와 서명의 목록. 화면은 이것을 뷰어 위에 놓고, 보관 PC는 같은 자리에 인쇄한다. */
export const pdfBoxes = (doc, office, image) => layoutPdf(doc, office, image).boxes;

function layoutPdf(doc, office, image) {
  const { sizes, marks, stamp: footer } = doc.pdf;
  const boxes = [];
  const overflow = [];
  // key는 넘친 내용을 구분하는 이름. 칸 이름이 같은 칸이 여럿이어도 저마다 확인표에 남는다.
  const put = (box, text, extra = {}, label = '', key = label) => {
    if (text === '' || text == null) return;
    const { w, h } = sizes[box.page - 1];
    const fit = (value) => fitSize(value, box.size, Math.max(1, w * box.w - 4), h * box.h, extra.multiline);
    let size = fit(text);
    let shownText = text;
    if (!size) {
      if (label && !overflow.some((item) => item.key === key)) overflow.push({ key, label, text });
      shownText = '뒤쪽 확인표에 적음';
      size = fit(shownText) || box.size * 0.6;
    }
    boxes.push({ ...box, size, html: esc(shownText).replaceAll('\n', '<br>'), ...extra });
  };
  const fieldText = (field, box) => field.type === 'date' ? formatDate(doc.fields[field.id], box.format) : fieldValue(field, doc.fields);
  for (const field of doc.formFields) {
    if (!field.box || fieldValue(field, doc.fields) === '') continue;
    if (field.type === 'textarea') put(field.box, fieldText(field, field.box), { multiline: true }, field.label, 'field:' + field.id);
    else if (field.type === 'check') put({ ...field.box, align: 'center', size: Math.max(field.box.size, 11) }, '✓', { bold: true });
    else put(field.box, fieldText(field, field.box), {}, field.label, 'field:' + field.id);
  }
  const picture = (mark, name, sign, tags, faded) => boxes.push({ ...mark, align: 'center', sign: true, html: faded ? '<span class="sign-empty">' + esc(name) + '</span>' : (tags.length ? '<small>' + tags.join('·') + '</small>' : '') + markImage(name, sign, image) });
  const submitted = Boolean(doc.submitted);
  const model = doc.rich || fromPlain(doc.body);
  const written = model.some((block) => block.t === 'table' || block.items?.length || block.r?.some((run) => run.s.trim()));
  let bodyShown = !written;
  for (const mark of marks) {
    if (mark.type === 'body') {
      if (!written) continue;
      const { w, h } = sizes[mark.page - 1];
      let size = mark.size;
      while (size > mark.size * 0.6 && richHeight(model, size, w * mark.w - 6) > h * mark.h - 5) size -= 0.25;
      bodyShown = richHeight(model, size, w * mark.w - 6) <= h * mark.h - 5;
      if (bodyShown) boxes.push({ ...mark, size, rich: true, html: toHtml(model) });
      else put(mark, '본문이 길어 뒤쪽 확인표에 적었습니다.');
    } else if (mark.type === 'facts') {
      const { cut, html } = factsSvg(doc, mark.rows);
      cut.forEach((item) => { if (!overflow.some((row) => row.key === item.key)) overflow.push(item); });
      boxes.push({ ...mark, table: true, html });
    } else if (mark.type === 'copy') {
      const field = doc.formFields.find((item) => item.id === mark.field);
      if (field) put(mark, fieldText(field, mark), {}, field.label, 'field:' + field.id);
    } else if (mark.type === 'signTable') boxes.push({ ...mark, table: true, html: signTableSvg(doc, image).replace('xMaxYMin', { left: 'xMinYMin', center: 'xMidYMin' }[mark.align] || 'xMaxYMin') });
    else if (mark.type === 'authorSign') { if (submitted) picture(mark, doc.author, doc.author_sign, []); }
    else if (['sign', 'signName', 'signDate'].includes(mark.type)) {
      const step = signerOf(doc, mark);
      if (!step || step.decision === 'skip') continue;
      const signed = step.decision === 'approve';
      if (mark.type === 'sign') { if (submitted) picture(mark, signed ? step.actor_name || step.name : step.name, step.sign_id, [...(step.kind === 'agree' ? ['협조'] : []), ...labels(step)], !signed); }
      else if (mark.type === 'signName') put(mark, step.actor_name || step.name, {}, step.seq + '번째 결재자');
      else if (signed) put(mark, formatDate(step.acted, mark.format), {}, step.seq + '번째 결재한 날');
    } else {
      const value = { author: doc.author, department: doc.department, job: doc.author_position, drafter: drafterOf(doc), title: doc.title, org: office.org, number: doc.number, retention: retentionLabel(doc.retention || ''), disclosure: doc.disclosure,
        draftDate: formatDate(doc.submitted || doc.created, mark.format), doneDate: formatDate(doc.approved, mark.format) }[mark.type];
      const label = { department: '기안자 부서', author: '기안자 이름', job: '기안자 직위', org: '기관명' }[mark.type] || factTypes[mark.type] || '';
      // 서식에 항목 이름이 인쇄되어 있지 않으면 이름까지 함께 적는다.
      put(mark, mark.named && value ? label + '  ' + value : value, {}, label, 'doc:' + mark.type);
    }
  }
  if (footer && doc.number) {
    const page = sizes.length;
    boxes.push({ page, x: 0.05, y: 1 - 16 / sizes[page - 1].h, w: 0.9, h: 11 / sizes[page - 1].h, size: 6.5, align: 'center', footer: true,
      html: esc(office.org) + ' · ' + esc(doc.number) + (doc.seal ? ' · 무결성 확인값 ' + esc(doc.seal.slice(0, 32)) : '') });
  }
  return { boxes, overflow, bodyShown };
}

const markImage = (name, sign, image) => mark(name, sign, image);

// PDF에 자리가 없는 내용(자리가 없는 결재자, 의견, 추가 설명 등)은 버리지 않고 뒤에 확인표로 붙인다.
export function appendixHtml(doc, office, image) {
  const placed = new Set(doc.pdf.marks.filter((item) => item.type === 'sign').map((item) => signerOf(doc, item)?.seq));
  const signed = shown(doc).filter((step) => step.decision === 'approve');
  const homeless = doc.pdf.marks.some((item) => item.type === 'signTable') ? [] : signed.filter((step) => !placed.has(step.seq));
  const copied = new Set(doc.pdf.marks.filter((item) => item.type === 'copy').map((item) => item.field));
  const extra = doc.formFields.filter((field) => !field.box && !copied.has(field.id) && fieldValue(field, doc.fields) !== '');
  const { overflow, bodyShown } = layoutPdf(doc, office, image);
  const body = doc.pdf.marks.some((item) => item.type === 'body') && bodyShown ? '' : (doc.body || '').trim();
  const has = (...types) => doc.pdf.marks.some((item) => types.includes(item.type));
  // 문서번호나 기안자를 PDF에서 알 수 없으면 확인표가 꼭 있어야 한다.
  const listed = (key) => doc.pdf.marks.some((item) => item.type === 'facts' && item.rows.includes(key));
  const nameless = !(doc.pdf.stamp || has('number') || listed('number')) || !(has('author', 'drafter', 'authorSign', 'signTable') || listed('drafter'));
  const files = doc.attachments || [];
  const links = (doc.links || []).filter((link) => link.open !== false);
  if (!homeless.length && !extra.length && !overflow.length && !files.length && !links.length && !body && !nameless && !doc.urgent && !doc.steps.some((step) => step.comment)) return '';
  const rows = [...extra.map((field) => [field.label, fieldValue(field, doc.fields)]), ...overflow.filter((item) => !['doc:title', 'doc:number', 'doc:drafter'].includes(item.key)).map((item) => [item.label, item.text])];
  return `<article class="paper paper-appendix"><header class="paper-top"><div class="paper-name"><small>${esc(doc.formName)}</small><h2>결재 확인</h2></div>${homeless.length ? signTable(doc, image) : ''}</header>
    <table class="paper-facts"><tbody><tr><th>문서번호</th><td>${esc(doc.number || '결재 완료 시 부여')}</td><th>기안자</th><td>${esc([doc.department, doc.author_position, doc.author].filter(Boolean).join(' '))}</td></tr>
    <tr class="paper-title"><th>제목</th><td colspan="3">${doc.urgent ? '<b class="urgent">긴급</b> ' : ''}${esc(doc.title)}</td></tr>${rows.map(([label, text]) => `<tr><th>${esc(label)}</th><td colspan="3">${esc(text).replaceAll('\n', '<br>')}</td></tr>`).join('')}</tbody></table>
    ${body ? '<div class="paper-body rich">' + bodyOf(doc, '') + '</div>' : ''}${attached(doc, '')}${links.length ? '<dl class="paper-attached"><dt>관련</dt><dd>' + links.map((link) => '<div>' + esc((link.number || '') + ' ' + link.title) + '</div>').join('') + '</dd></dl>' : ''}${opinions(doc)}${seal(doc)}</article>`;
}

export const stepLabel = (step) => stepKinds[step.kind];
