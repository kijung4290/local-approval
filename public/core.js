import { categories, retentionLabel, statuses } from './catalog.js';
import { day, esc, money } from './paper.js';

export { day, esc, money, retentionLabel };
export const root = document.querySelector('#app');
export const dialog = document.querySelector('#modal');
const toast = document.querySelector('#toast');
export const state = { session: null, catalog: null, counts: {}, notices: { unread: 0, items: [] }, sequence: 0, dirty: false, hash: '' };
// 설치형 앱에서 열었을 때만 있는 연결(PDF 저장, 창 띄우기). 브라우저에서는 없다.
export const shell = window.approvalShell || null;

const glyphs = { home: '⌂', inbox: '⊡', send: '▱', edit: '✎', archive: '▤', file: '▧', wallet: '₩', people: '♙', gear: '⚙', plus: '+', check: '✓', ref: '◎', menu: '☰', paper: '▤', clock: '◷', book: '▥', calendar: '▦', user: '☺', done: '☑', bell: '\u{1F514}\uFE0E', team: '⚇' };
export const icon = (key) => '<span class="icon" aria-hidden="true">' + (glyphs[key] || glyphs.file) + '</span>';
export const user = () => state.session.actor;
export const forms = () => state.catalog.forms;
export const formName = (key) => forms()[key]?.name || key;
export const year = () => Number(state.session.today.slice(0, 4));
export const isRole = (...list) => list.includes(user().role);
export const formData = (form) => Object.fromEntries(new FormData(form));
export const clock = (value) => value ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value)) : '—';
export const qs = (params = {}) => new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== '')).toString();
export const pathList = (box = 'all', params = {}) => '#list/' + box + (qs(params) ? '?' + qs(params) : '');
export const href = (id) => '#document/' + id;
export const option = (value, label, current) => '<option value="' + esc(value) + '"' + (String(current ?? '') === String(value) ? ' selected' : '') + '>' + esc(label) + '</option>';
export const status = (name) => '<span class="status status-' + name + '">' + esc(statuses[name]) + '</span>';
export const kind = (name) => '<span class="kind kind-' + name + '">' + categories[name].name + '</span>';
export const when = (condition, html) => condition ? html : '';
export const empty = (message, action = '') => '<div class="empty">' + icon('paper') + '<p>' + esc(message) + '</p>' + action + '</div>';
export const newLink = (form = '', label = '새 기안') => '<a class="button primary" href="#new' + (form ? '/' + form : '') + '">' + icon('plus') + esc(label) + '</a>';
export const fileSize = (bytes) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.ceil(bytes / 1024)) + 'KB';

export class HttpError extends Error {
  constructor(statusCode, message) { super(message); this.status = statusCode; }
}

export async function api(path, method = 'GET', data) {
  const raw = data instanceof Blob;
  let response;
  try {
    response = await fetch('/api' + path, { method, headers: data === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: data === undefined ? undefined : raw ? data : JSON.stringify(data) });
  } catch {
    throw new HttpError(0, '보관 PC에 연결할 수 없습니다. 보관 PC가 켜져 있는지, 같은 인터넷망인지 확인해 주세요.');
  }
  const json = await response.json();
  if (response.status === 401 && state.session?.actor && path !== '/login') {
    events.dispatchEvent(new Event('expired'));
    throw new HttpError(401, '로그인 시간이 지났습니다. 다시 로그인한 뒤 한 번 더 눌러 주세요. 작성한 내용은 그대로 있습니다.');
  }
  if (!response.ok) throw new HttpError(response.status, json.error || '요청을 처리할 수 없습니다.');
  return json;
}
export const upload = (path, file, name) => api(path + (name ? '?' + qs({ name }) : ''), 'POST', file.slice(0, file.size, 'application/octet-stream'));

let toastTimer;
export function notify(message) {
  toast.textContent = message;
  toast.classList.add('shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('shown'), 3800);
}

export const events = new EventTarget();
export const refresh = () => events.dispatchEvent(new Event('refresh'));
export const reload = () => events.dispatchEvent(new Event('session'));

export function actionForm(form, callback) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = 'true';
    const message = form.querySelector('.form-error');
    message.textContent = '';
    const buttons = [...form.querySelectorAll('button[type=submit]')];
    try {
      const data = formData(form);
      buttons.forEach((button) => { button.disabled = true; });
      await callback(data, event.submitter);
    } catch (error) {
      message.textContent = error.message;
      message.scrollIntoView({ block: 'nearest' });
    } finally {
      delete form.dataset.busy;
      buttons.forEach((button) => { button.disabled = false; });
    }
  });
}

export const err = '<p class="form-error" role="alert"></p>';
export const buttons = (label, secondary = '취소') => `<div class="form-actions"><button class="button" type="button" data-close>${secondary}</button><button class="button primary" type="submit">${label}</button></div>`;

export function modal(title, html, wide = false) {
  if (dialog.open) dialog.close();
  dialog.classList.toggle('wide', wide);
  dialog.innerHTML = `<div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button class="icon-button" data-close type="button" aria-label="닫기">×</button></div>${html}`;
  dialog.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => dialog.close()));
  dialog.showModal();
  return dialog;
}

// 한 번 더 확인하거나 의견·날짜 등을 받는 작은 창.
export function ask(title, label, body, callback) {
  const active = modal(title, `<form class="dialog-form">${body}${err}${buttons(label)}</form>`);
  actionForm(active.querySelector('form'), async (data) => {
    await callback(data);
    active.close();
  });
  return active;
}

export const heading = (title, subtitle, action = '', eyebrow = '') =>
  `<div class="page-heading"><div>${when(eyebrow, '<p class="eyebrow">' + eyebrow + '</p>')}<h1>${esc(title)}</h1>${when(subtitle, '<p class="muted">' + esc(subtitle) + '</p>')}</div>${action}</div>`;
export const panel = (title, markup, end = '', className = '') => `<section class="panel ${className}"><div class="panel-head"><h2>${title}</h2>${end}</div>${markup}</section>`;

export function pager(page, url) {
  const last = Math.max(1, Math.ceil(page.total / page.size));
  if (last <= 1) return '';
  const link = (label, target, enabled) => `<a class="button ${enabled ? '' : 'disabled'}" ${enabled ? 'href="' + esc(url(target)) + '"' : 'aria-disabled="true"'}>${label}</a>`;
  return `<div class="pager">${link('이전', page.page - 1, page.page > 1)}<span>${page.page} / ${last}</span>${link('다음', page.page + 1, page.page < last)}</div>`;
}

export function table(items, headers, row, fallback = '표시할 항목이 없습니다.') {
  if (!items.length) return empty(fallback);
  return `<div class="table-scroll"><table><thead><tr>${headers.map((label) => '<th scope="col">' + label + '</th>').join('')}</tr></thead>
    <tbody>${items.map((item) => '<tr>' + row(item).map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('')}</tbody></table></div>`;
}

export function documentTable(items, selectable = false) {
  const wait = (doc) => doc.held ? '<small class="table-sub held">보류 · ' + esc(doc.held) + '</small>' : doc.waiting ? '<small class="table-sub">' + esc(doc.waiting) + ' 차례</small>' : '';
  return '<div class="document-table' + (selectable ? ' selectable' : '') + '">' + table(items, [...(selectable ? ['<input type="checkbox" data-all aria-label="모두 선택">'] : []), '구분', '문서 제목', '기안자', '상태', '변경일'], (doc) => [
    ...(selectable ? [`<input type="checkbox" data-pick="${doc.id}" data-revision="${doc.revision}" data-stage="${doc.stage}" aria-label="${esc(doc.title)} 선택">`] : []),
    kind(doc.category), `${when(doc.urgent, '<b class="urgent-mark">긴급</b> ')}<a class="doc-link" href="${href(doc.id)}">${esc(doc.title)}</a><small class="table-sub">${esc([doc.number, formName(doc.form), doc.amount ? money(doc.amount) : '', doc.files ? '첨부 ' + doc.files : ''].filter(Boolean).join(' · '))}</small>`,
    `<span>${esc(doc.author)}</span><small class="table-sub">${esc(doc.department)}</small>`, status(doc.status) + wait(doc), day(doc.updated)
  ], '조건에 해당하는 문서가 없습니다.') + '</div>';
}

export function field(name, label, value, options = {}) {
  return `<label><span>${label}</span><input name="${name}" value="${esc(value)}" type="${options.type || 'text'}" ${options.required ? 'required' : ''} ${options.max ? 'maxlength="' + options.max + '"' : ''}
    ${options.min != null ? 'min="' + options.min + '"' : ''} ${options.step ? 'step="' + options.step + '"' : ''} ${options.placeholder ? 'placeholder="' + esc(options.placeholder) + '"' : ''} ${options.list ? 'list="' + options.list + '"' : ''}></label>`;
}
export const check = (name, label, on, hint = '') => `<label class="check"><input type="checkbox" name="${name}" value="1" ${on ? 'checked' : ''}><span>${label}${when(hint, '<small>' + hint + '</small>')}</span></label>`;
export const select = (name, label, entries, current) => `<label><span>${label}</span><select name="${name}">${entries.map(([value, text]) => option(value, text, current)).join('')}</select></label>`;

export function csv(filename, labels, rows) {
  // 엑셀이 = + - @ 로 시작하는 글을 수식으로 실행하지 않도록 앞에 작은따옴표를 붙인다.
  const clean = (value) => {
    if (typeof value === 'number') return String(value);
    const text = String(value ?? '');
    return '"' + (/^[\s]*[=+\-@]/u.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  const url = URL.createObjectURL(new Blob(['\ufeff', [labels, ...rows].map((row) => row.map(clean).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const element = document.createElement('a');
  element.href = url;
  element.download = filename + '.csv';
  element.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const csvButton = (id) => `<button class="button" type="button" id="${id}">CSV 저장</button>`;

export const tabs = (group, list, current, params) => '<nav class="tabs" aria-label="하위 메뉴">' + Object.entries(list).map(([key, title]) =>
  `<a class="${key === current ? 'active' : ''}" href="${esc('#' + group + '/' + key + (qs(params) ? '?' + qs(params) : ''))}" ${key === current ? 'aria-current="page"' : ''}>${title}</a>`).join('') + '</nav>';
export const yearFilters = (activeYear, extras = '') => `<form class="filters mini-filters"><label>연도<input name="year" type="number" min="2000" max="2200" value="${activeYear}" required></label>${extras}<button class="button primary" type="submit">조회</button></form>`;
export function useFilters(content, base) {
  content.querySelector('.mini-filters')?.addEventListener('submit', (event) => {
    event.preventDefault();
    location.hash = base + '?' + qs(formData(event.currentTarget));
  });
}

export const departments = (people) => [...new Set(people.map((person) => person.department))];
export const personOptions = (people, current, blank = '직원 선택') => option('', blank, current) + departments(people).map((name) => `<optgroup label="${esc(name)}">` +
  people.filter((person) => person.department === name).map((person) => option(person.id, person.name + ' · ' + person.position + (person.away ? ' (부재: ' + person.away + ' 대결)' : ''), current)).join('') + '</optgroup>').join('');
