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
  if (field.type === 'budget') return fields[field.id === 'budgetId' ? 'budgetName' : 'targetName'] || '';
  if (field.type === 'date') return day(value);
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
  return doc.form === 'outgoing' ? letterPaper(doc, office, image) : internalPaper(doc, office, image);
}

export const stepLabel = (step) => stepKinds[step.kind];
