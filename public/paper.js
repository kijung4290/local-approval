import { retentionLabel, stepKinds } from './catalog.js';
import { fromPlain, toHtml } from './rich.js';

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

// 칸에 다 들어가는 글자 크기를 찾는다(최대 40%까지 줄임). 그래도 넘치면 0을 돌려주고, 전문은 뒤쪽 확인표에 싣는다.
// 한글은 글자 크기만큼, 영문·숫자는 절반쯤 차지한다고 보고 여유를 조금 둔다.
function fitSize(text, size, width, height, multiline) {
  const lines = String(text).split('\n').map((line) => [...line].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 1 : 0.6), 0));
  for (let now = size; now >= size * 0.6 - 0.01; now -= 0.25) {
    const need = lines.reduce((sum, length) => sum + Math.max(1, Math.ceil(length * now * 1.04 / width)), 0);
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
export const boxClass = (box) => ['pdf-box', 'align-' + box.align, box.multiline ? 'multi' : '', box.sign ? 'pdf-sign' : '', box.table ? 'pdf-table' : '', box.bold ? 'strong' : '', box.footer ? 'pdf-footer' : ''].filter(Boolean).join(' ');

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
  const put = (box, text, extra = {}, label = '') => {
    if (text === '' || text == null) return;
    const { w, h } = sizes[box.page - 1];
    const fit = (value) => fitSize(value, box.size, Math.max(1, w * box.w - 4), h * box.h, extra.multiline);
    let size = fit(text);
    let shownText = text;
    if (!size) {
      if (label && !overflow.some((item) => item.label === label)) overflow.push({ label, text });
      shownText = '뒤쪽 확인표에 적음';
      size = fit(shownText) || box.size * 0.6;
    }
    boxes.push({ ...box, size, html: esc(shownText).replaceAll('\n', '<br>'), ...extra });
  };
  const fieldText = (field, box) => field.type === 'date' ? formatDate(doc.fields[field.id], box.format) : fieldValue(field, doc.fields);
  for (const field of doc.formFields) {
    if (!field.box || fieldValue(field, doc.fields) === '') continue;
    if (field.type === 'textarea') put(field.box, fieldText(field, field.box), { multiline: true }, field.label);
    else if (field.type === 'check') put({ ...field.box, align: 'center', size: Math.max(field.box.size, 11) }, '✓', { bold: true });
    else put(field.box, fieldText(field, field.box), {}, field.label);
  }
  const picture = (mark, name, sign, tags, faded) => boxes.push({ ...mark, align: 'center', sign: true, html: faded ? '<span class="sign-empty">' + esc(name) + '</span>' : (tags.length ? '<small>' + tags.join('·') + '</small>' : '') + markImage(name, sign, image) });
  const submitted = Boolean(doc.submitted);
  for (const mark of marks) {
    if (mark.type === 'copy') {
      const field = doc.formFields.find((item) => item.id === mark.field);
      if (field) put(mark, fieldText(field, mark), {}, field.label);
    } else if (mark.type === 'signTable') boxes.push({ ...mark, table: true, html: signTableSvg(doc, image).replace('xMaxYMin', { left: 'xMinYMin', center: 'xMidYMin' }[mark.align] || 'xMaxYMin') });
    else if (mark.type === 'authorSign') { if (submitted) picture(mark, doc.author, doc.author_sign, []); }
    else if (['sign', 'signName', 'signDate'].includes(mark.type)) {
      const step = signerOf(doc, mark);
      if (!step || step.decision === 'skip') continue;
      const signed = step.decision === 'approve';
      if (mark.type === 'sign') { if (submitted) picture(mark, signed ? step.actor_name || step.name : step.name, step.sign_id, [...(step.kind === 'agree' ? ['협조'] : []), ...labels(step)], !signed); }
      else if (mark.type === 'signName') put(mark, step.actor_name || step.name);
      else if (signed) put(mark, formatDate(step.acted, mark.format));
    } else {
      put(mark, { author: doc.author, department: doc.department, job: doc.author_position, title: doc.title, org: office.org, number: doc.number,
        draftDate: formatDate(doc.submitted || doc.created, mark.format), doneDate: formatDate(doc.approved, mark.format) }[mark.type], {}, { title: '제목', department: '기안자 부서', org: '기관명' }[mark.type]);
    }
  }
  if (footer && doc.number) {
    const page = sizes.length;
    boxes.push({ page, x: 0.05, y: 1 - 16 / sizes[page - 1].h, w: 0.9, h: 11 / sizes[page - 1].h, size: 6.5, align: 'center', footer: true,
      html: esc(office.org) + ' · ' + esc(doc.number) + (doc.seal ? ' · 무결성 확인값 ' + esc(doc.seal.slice(0, 32)) : '') });
  }
  return { boxes, overflow };
}

const markImage = (name, sign, image) => mark(name, sign, image);

// PDF에 자리가 없는 내용(자리가 없는 결재자, 의견, 추가 설명 등)은 버리지 않고 뒤에 확인표로 붙인다.
export function appendixHtml(doc, office, image) {
  const placed = new Set(doc.pdf.marks.filter((item) => item.type === 'sign').map((item) => signerOf(doc, item)?.seq));
  const signed = shown(doc).filter((step) => step.decision === 'approve');
  const homeless = doc.pdf.marks.some((item) => item.type === 'signTable') ? [] : signed.filter((step) => !placed.has(step.seq));
  const copied = new Set(doc.pdf.marks.filter((item) => item.type === 'copy').map((item) => item.field));
  const extra = doc.formFields.filter((field) => !field.box && !copied.has(field.id) && fieldValue(field, doc.fields) !== '');
  const body = (doc.body || '').trim();
  const { overflow } = layoutPdf(doc, office, image);
  const has = (...types) => doc.pdf.marks.some((item) => types.includes(item.type));
  // 문서번호나 기안자를 PDF에서 알 수 없으면 확인표가 꼭 있어야 한다.
  const nameless = !(doc.pdf.stamp || has('number')) || !has('author', 'authorSign', 'signTable');
  const files = doc.attachments || [];
  const links = (doc.links || []).filter((link) => link.open !== false);
  if (!homeless.length && !extra.length && !overflow.length && !files.length && !links.length && !body && !nameless && !doc.urgent && !doc.steps.some((step) => step.comment)) return '';
  const rows = [...extra.map((field) => [field.label, fieldValue(field, doc.fields)]), ...overflow.filter((item) => item.label !== '제목').map((item) => [item.label, item.text])];
  return `<article class="paper paper-appendix"><header class="paper-top"><div class="paper-name"><small>${esc(doc.formName)}</small><h2>결재 확인</h2></div>${homeless.length ? signTable(doc, image) : ''}</header>
    <table class="paper-facts"><tbody><tr><th>문서번호</th><td>${esc(doc.number || '결재 완료 시 부여')}</td><th>기안자</th><td>${esc([doc.department, doc.author_position, doc.author].filter(Boolean).join(' '))}</td></tr>
    <tr class="paper-title"><th>제목</th><td colspan="3">${doc.urgent ? '<b class="urgent">긴급</b> ' : ''}${esc(doc.title)}</td></tr>${rows.map(([label, text]) => `<tr><th>${esc(label)}</th><td colspan="3">${esc(text).replaceAll('\n', '<br>')}</td></tr>`).join('')}</tbody></table>
    ${body ? '<div class="paper-body rich">' + bodyOf(doc, '') + '</div>' : ''}${attached(doc, '')}${links.length ? '<dl class="paper-attached"><dt>관련</dt><dd>' + links.map((link) => '<div>' + esc((link.number || '') + ' ' + link.title) + '</div>').join('') + '</dd></dl>' : ''}${opinions(doc)}${seal(doc)}</article>`;
}

export const stepLabel = (step) => stepKinds[step.kind];
