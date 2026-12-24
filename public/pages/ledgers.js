import { api, ask, csv, csvButton, day, documentTable, empty, esc, field, formName, forms, heading, href, isRole, knowForms, money, newLink, notify, option, pager, panel, pathList, qs, refresh, select, state, status, table, tabs, useFilters, user, when, year, yearFilters } from '../core.js';
import { fieldValue } from '../paper.js';

const ledgerNames = { expense: '지출', income: '수입', budget: '예산변경' };
const nameOf = (row) => row.kind === 'expense' && row.amount < 0 ? '여입' : ledgerNames[row.kind];

// 엑셀에서 복사한 여러 줄을 표로 읽는다.
export const parseRows = (text) => text.trim().split(/\r?\n/).map((line) => line.split('\t').map((cell) => cell.trim())).filter((cells) => cells.some(Boolean));

function budgetPage(content, budgets, activeYear, manager) {
  const rows = budgets.filter((item) => item.year === activeYear);
  const [out, inc] = ['expense', 'income'].map((kind) => rows.filter((item) => item.kind === kind));
  const sum = (list, ...keys) => list.reduce((total, item) => total + keys.reduce((part, key) => part + item[key], 0), 0);
  const total = sum(out, 'initial', 'adjustment');
  const used = sum(out, 'used');
  const rate = (item) => item.initial + item.adjustment ? Math.round(item.used / (item.initial + item.adjustment) * 100) : 0;
  content.insertAdjacentHTML('beforeend', `<div class="summary-strip"><div><span>지출 예산</span><b>${money(total)}</b></div><div><span>승인 지출</span><b>${money(used)}</b></div><div><span>지출 잔액</span><b>${money(total - used)}</b></div><div><span>승인 수입</span><b>${money(sum(inc, 'used'))}</b></div></div>` +
    panel('예산 현황', table(rows, ['구분', '계정과목', '본예산', '조정액', '현 예산', '승인 누계', '결재 중', '잔액', '집행률', ...(manager ? ['관리'] : [])], (item) => [
      ledgerNames[item.kind], '<strong>' + esc(item.name) + '</strong><small class="table-sub">' + esc(item.code) + '</small>', money(item.initial), money(item.adjustment), money(item.initial + item.adjustment), money(item.used),
      item.pending ? money(item.pending) : '—', money(item.initial + item.adjustment - item.used), `<span class="meter"><meter min="0" max="100" high="90" value="${rate(item)}"></meter>${rate(item)}%</span>`,
      ...(manager ? [`<button class="text-button" type="button" data-budget="${item.id}">정정</button>`] : [])
    ], '해당 연도에 등록된 예산이 없습니다.'), `<div class="heading-actions">${when(rows.length, csvButton('budget-csv'))}${when(manager, '<button class="button" id="budget-import" type="button">엑셀에서 붙여 넣기</button><button class="button primary" id="budget-add" type="button">예산 등록</button>')}</div>`));
  const on = (selector, callback) => content.querySelector(selector)?.addEventListener('click', callback);
  on('#budget-csv', () => csv(activeYear + '-예산현황', ['연도', '구분', '계정코드', '계정과목', '본예산', '조정액', '현 예산', '승인 누계', '결재 중', '잔액'],
    rows.map((item) => [item.year, ledgerNames[item.kind], item.code, item.name, item.initial, item.adjustment, item.initial + item.adjustment, item.used, item.pending, item.initial + item.adjustment - item.used])));
  on('#budget-add', () => ask('예산 등록', '등록', `<div class="field-grid">${field('year', '예산연도', activeYear, { type: 'number', required: true, min: 2000 })}${select('kind', '구분', [['expense', '지출'], ['income', '수입']])}
    ${field('code', '계정 코드', '', { required: true, max: 40 })}${field('name', '계정과목', '', { required: true, max: 80 })}${field('initial', '본예산 (원)', '', { type: 'number', required: true, min: 0 })}</div>`, async (data) => {
    await api('/budgets', 'POST', data);
    notify('예산을 등록했습니다.');
    if (Number(data.year) !== activeYear) location.hash = '#finance/budget?year=' + data.year;
    else refresh();
  }));
  on('#budget-import', () => ask('예산 한꺼번에 등록', '등록', `<p class="muted">엑셀에서 <b>구분(지출/수입), 계정 코드, 계정과목, 본예산</b> 네 칸을 복사해 붙여 넣으세요. 제목 줄은 빼 주세요.</p>${field('year', '예산연도', activeYear, { type: 'number', required: true, min: 2000 })}<label>붙여 넣을 내용<textarea name="rows" rows="8" required placeholder="지출&#9;211&#9;사업비&#9;4000000"></textarea></label>`, async (data) => {
    const list = parseRows(data.rows).map(([kind, code, name, initial]) => ({ kind: kind === '수입' ? 'income' : kind === '지출' ? 'expense' : kind, code, name, initial: String(initial ?? '').replace(/[,\s원]/g, '') }));
    const { count } = await api('/budgets/import', 'POST', { year: data.year, rows: list });
    notify(count + '개 예산을 등록했습니다.');
    refresh();
  }));
  content.querySelectorAll('[data-budget]').forEach((button) => button.addEventListener('click', () => {
    const item = rows.find((row) => row.id === Number(button.dataset.budget));
    ask('예산 정정', '저장', `<p class="muted">잘못 입력한 내용을 바로잡을 때만 쓰세요. 추경이나 전용은 예산변경·과목전용 문서로 결재를 받습니다.</p>${field('name', '계정과목', item.name, { required: true, max: 80 })}${field('initial', '본예산 (원)', item.initial, { type: 'number', required: true, min: 0 })}`, async (data) => {
      await api('/budgets/' + item.id, 'PUT', data);
      notify('예산을 정정했습니다.');
      refresh();
    });
  }));
}

function ledgerPage(content, rows, activeYear, manager) {
  const verb = (row) => row.kind === 'income' ? '수납' : row.amount < 0 ? '여입' : '지급';
  content.insertAdjacentHTML('beforeend', panel('회계 원장', table(rows, ['거래일', '구분', '문서·거래처', '계정과목', '금액', '처리 상태'], (item) => [
    day(item.date), nameOf(item), '<a class="doc-link" href="' + href(item.document_id) + '">' + esc(item.title) + '</a><small class="table-sub">' + esc([item.number, item.party].filter(Boolean).join(' · ')) + '</small>',
    esc(item.code + ' ' + item.budget), money(item.amount),
    item.kind === 'budget' ? '예산 반영' : '<span>' + (item.settled ? verb(item) + ' 완료 · ' + day(item.settled) : verb(item) + ' 대기') + '</span>' + when(manager, ' <button class="text-button" type="button" data-settle="' + item.id + '">' + (item.settled ? '취소' : '처리') + '</button>')
  ], '승인되어 원장에 반영된 문서가 없습니다.'), when(rows.length, csvButton('ledger-csv'))));
  content.querySelector('#ledger-csv')?.addEventListener('click', () => csv(activeYear + '-회계원장', ['거래일', '구분', '문서번호', '제목', '거래처', '계정코드', '계정과목', '금액', '지급·수납일', '처리 메모'],
    rows.map((row) => [row.date, nameOf(row), row.number, row.title, row.party, row.code, row.budget, row.amount, row.settled, row.settled_note])));
  content.querySelectorAll('[data-settle]').forEach((button) => button.addEventListener('click', () => {
    const row = rows.find((item) => item.id === Number(button.dataset.settle));
    const cancel = Boolean(row.settled);
    const label = verb(row) + (cancel ? ' 취소' : ' 처리');
    ask(label, label, `<p class="muted">${esc(row.title)} · ${money(row.amount)}</p>${when(!cancel, field('date', '처리일', state.session.today, { type: 'date', required: true }))}${field('note', cancel ? '취소 사유' : '메모', '', { required: cancel, max: 500 })}`, async (input) => {
      await api('/ledger/' + row.id, 'POST', { ...input, cancel });
      notify(label + '했습니다.');
      refresh();
    });
  }));
}

export async function financePage(content, route) {
  const menus = { budget: '예산 현황', ledger: '회계 원장', documents: '회계 문서' };
  const active = Object.hasOwn(menus, route.id) ? route.id : 'budget';
  const activeYear = Number(route.query.year) || year();
  const manager = isRole('admin', 'finance');
  const data = await api(active === 'budget' ? '/budgets' : active === 'ledger' ? '/ledger?' + qs({ year: activeYear, kind: route.query.kind }) : '/documents?' + qs({ category: 'finance', page: route.query.page }));
  content.innerHTML = heading('회계', '예산과 승인된 수입·지출을 확인하세요.', '<div class="heading-actions"><a class="button" href="#new/purchase">품의</a><a class="button" href="#new/income">수입결의</a>' + newLink('expense', '지출결의') + '</div>') + tabs('finance', menus, active, { year: activeYear }) +
    when(active !== 'documents', yearFilters(activeYear, active === 'ledger' ? '<label>거래 구분<select name="kind">' + option('', '전체', route.query.kind) + Object.entries(ledgerNames).map(([key, text]) => option(key, text, route.query.kind)).join('') + '</select></label>' : ''));
  if (active === 'budget') budgetPage(content, data, activeYear, manager);
  if (active === 'ledger') ledgerPage(content, data, activeYear, manager);
  if (active === 'documents') await knowForms(data.items);
  if (active === 'documents') content.innerHTML += panel('회계 문서', documentTable(data.items) + pager(data, (page) => '#finance/documents?page=' + page), '<a class="quiet-link" href="' + pathList('all', { category: 'finance' }) + '">상세 검색</a>');
  useFilters(content, '#finance/' + active);
}

export async function hrPage(content, route) {
  const menus = { leave: '휴가대장', documents: '인사 문서' };
  const active = Object.hasOwn(menus, route.id) ? route.id : 'leave';
  const activeYear = Number(route.query.year) || year();
  const manager = isRole('admin', 'hr');
  const data = await api(active === 'documents' ? '/documents?' + qs({ category: 'hr', page: route.query.page, form: route.query.form }) : '/leave?' + qs({ year: activeYear }));
  content.innerHTML = heading('인사·휴가', '휴가 현황과 인사 결재 문서를 확인하세요.', '<div class="heading-actions"><a class="button" href="#new/trip">출장신청</a>' + newLink('leave', '휴가신청') + '</div>') + tabs('hr', menus, active, { year: activeYear });
  if (active === 'documents') {
    await knowForms(data.items);
    content.innerHTML += '<div class="toolbar"><a class="button" href="#hr/documents">전체 양식</a>' + Object.entries(forms()).filter(([, form]) => form.category === 'hr' && form.active !== false).map(([key, form]) => '<a class="button" href="#hr/documents?form=' + key + '">' + esc(form.name) + '</a>').join('') + '</div>' +
      panel(route.query.form ? esc(formName(route.query.form)) : '인사 문서', documentTable(data.items) + pager(data, (page) => '#hr/documents?' + qs({ page, form: route.query.form })), '<a class="quiet-link" href="' + pathList('all', { category: 'hr' }) + '">상세 검색</a>');
    return;
  }
  content.innerHTML += yearFilters(activeYear) + panel('연차 현황', table(data.balances, ['직원', '부서', '부여', '사용', '잔여', ...(manager ? ['입사일 기준 참고', '관리'] : [])], (person) => [
    esc(person.name) + (person.active ? '' : '<small class="table-sub">사용 중지</small>'), esc(person.department), person.grant + '일', person.used + '일', '<strong>' + (person.grant - person.used) + '일</strong>',
    ...(manager ? [person.suggested == null ? '<span class="muted">입사일 없음</span>' : person.suggested + '일', '<button class="button" type="button" data-grant="' + person.id + '">연차 부여</button>'] : [])
  ])) + panel('승인된 휴가', table(data.ledger, ['직원', '휴가 종류', '기간', '사용 일수', '문서번호', ''], (row) => [
    esc(row.name), esc(row.kind), day(row.start) + (row.end !== row.start ? ' ~ ' + day(row.end) : ''), row.days + '일' + (row.canceled_by ? ' <span class="status status-recalled">취소됨</span>' : ''),
    (user().id === row.user_id || isRole('hr')) ? '<a class="doc-link" href="' + href(row.document_id) + '">' + esc(row.number) + '</a>' : esc(row.number),
    user().id === row.user_id && !row.canceled_by ? '<a class="text-button" href="#new/leaveCancel?leave=' + row.document_id + '">취소 신청</a>' : ''
  ], '해당 연도의 승인된 휴가가 없습니다.'), when(data.ledger.length, csvButton('leave-csv')));
  useFilters(content, '#hr/leave');
  content.querySelector('#leave-csv')?.addEventListener('click', () => csv(activeYear + '-휴가대장', ['직원', '부서', '휴가 종류', '시작일', '종료일', '사용 일수', '문서번호', '취소'], data.ledger.map((row) => [row.name, row.department, row.kind, row.start, row.end, row.days, row.number, row.canceled_by ? '취소' : ''])));
  content.querySelectorAll('[data-grant]').forEach((button) => button.addEventListener('click', () => {
    const person = data.balances.find((row) => row.id === Number(button.dataset.grant));
    ask('연차 부여', '저장', `<p class="muted">${esc(person.name)} · ${activeYear}년</p>${field('days', '부여 일수', person.grant, { type: 'number', min: 0, step: 0.5, required: true })}
      ${when(person.suggested != null, '<p class="muted">입사일(' + day(person.hired) + ') 기준 참고 일수는 ' + person.suggested + '일입니다. 출근율과 기관 규정(회계연도 기준 등)에 따라 달라질 수 있으니 확인 후 정해 주세요.</p>')}`, async (input) => {
      await api('/leave', 'POST', { id: person.id, year: activeYear, days: input.days });
      notify('연차 부여 일수를 저장했습니다.');
      refresh();
    });
  }));
}

export async function calendarPage(content, route) {
  const data = await api('/calendar?' + qs({ month: route.query.month }));
  const [calYear, month] = data.month.split('-').map(Number);
  const shift = (by) => new Date(Date.UTC(calYear, month - 1 + by, 1)).toISOString().slice(0, 7);
  const first = new Date(Date.UTC(calYear, month - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(calYear, month, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((first + count) / 7) * 7 }, (_, index) => index - first + 1).map((date) => {
    if (date < 1 || date > count) return '<td class="out"></td>';
    const key = data.month + '-' + String(date).padStart(2, '0');
    const people = data.items.filter((item) => item.start <= key && item.end >= key);
    return `<td class="${key === state.session.today ? 'today' : ''}"><b>${date}</b>${people.map((item) => `<span class="away away-${item.kind === '출장' || item.kind === '교육' ? 'trip' : 'leave'}" title="${esc(item.department)}">${esc(item.name)} <small>${item.kind}</small></span>`).join('')}</td>`;
  });
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => '<tr>' + cells.slice(index * 7, index * 7 + 7).join('') + '</tr>').join('');
  content.innerHTML = heading('부재 달력', '승인된 휴가·출장·교육을 모아 보여 줍니다. 휴가 종류는 표시하지 않습니다.', `<div class="heading-actions"><a class="button" href="#calendar?month=${shift(-1)}">이전 달</a><a class="button" href="#calendar">이번 달</a><a class="button" href="#calendar?month=${shift(1)}">다음 달</a></div>`) +
    panel(calYear + '년 ' + month + '월', '<div class="table-scroll"><table class="calendar"><thead><tr>' + [...'일월화수목금토'].map((name) => '<th>' + name + '</th>').join('') + '</tr></thead><tbody>' + weeks + '</tbody></table></div>');
}

export async function registerPage(content, route) {
  const menus = { documents: '문서등록대장', incoming: '접수대장', outgoing: '발송·직인대장', form: '양식별 대장', expired: '보존기간 만료' };
  const active = Object.hasOwn(menus, route.id) ? route.id : 'documents';
  const activeYear = Number(route.query.year) || year();
  const form = Object.hasOwn(forms(), route.query.form || '') ? route.query.form : 'trip';
  const rows = await api('/register?' + qs({ kind: active, year: activeYear, form: active === 'form' ? form : '' }));
  const link = (row) => !['pending', 'approved'].includes(row.status) ? esc(row.title) : '<a class="doc-link" href="' + href(row.id) + '">' + esc(row.title) + '</a>';
  const writer = (row) => esc(row.department + ' ' + row.author);
  // 머리글, 화면 칸, CSV 칸을 한 줄에 모아 화면과 파일이 늘 같은 순서가 되게 한다.
  const columns = {
    documents: [['등록번호', (row) => esc(row.number), (row) => row.number], ['등록일', (row) => day(row.approved), (row) => day(row.approved)], ['제목', link, (row) => row.title], ['양식', (row) => esc(row.formName), (row) => row.formName], ['기안자', writer, (row) => row.department + ' ' + row.author],
      ['결재권자', (row) => esc(row.signer), (row) => row.signer], ['보존기간', (row) => row.retentionLabel, (row) => row.retentionLabel], ['공개', (row) => row.disclosure, (row) => row.disclosure], ['문서철', (row) => esc(row.folder), (row) => row.folder]],
    incoming: [['접수번호', (row) => esc(row.number), (row) => row.number], ['접수일', (row) => day(row.submitted), (row) => day(row.submitted)], ['발신처', (row) => esc(row.fields.sender), (row) => row.fields.sender], ['원문 번호', (row) => esc(row.fields.reference), (row) => row.fields.reference], ['제목', link, (row) => row.title],
      ['처리 담당', (row) => esc(row.fields.handler), (row) => row.fields.handler], ['처리 기한', (row) => day(row.fields.due), (row) => row.fields.due], ['상태', (row) => status(row.status), (row) => ({ approved: '완료', pending: '진행', rejected: '반려', recalled: '회수' })[row.status] || row.status]],
    outgoing: [['시행번호', (row) => esc(row.number), (row) => row.number], ['결재일', (row) => day(row.approved), (row) => day(row.approved)], ['수신', (row) => esc(row.fields.recipient), (row) => row.fields.recipient], ['제목', link, (row) => row.title], ['기안자', writer, (row) => row.department + ' ' + row.author],
      ['직인', (row) => row.sealed ? day(row.sealed) + ' ' + esc(row.sealed_by) : '—', (row) => row.sealed ? day(row.sealed) + ' ' + row.sealed_by : ''], ['발송', (row) => row.sent ? day(row.sent) + ' ' + esc(row.method) : '<b class="urgent-mark">발송 전</b>', (row) => row.sent ? row.sent + ' ' + row.method : ''], ['메모', (row) => esc(row.note), (row) => row.note]],
    form: [['문서번호', (row) => esc(row.number), (row) => row.number], ['결재일', (row) => day(row.approved), (row) => day(row.approved)], ['제목', link, (row) => row.title], ['기안자', writer, (row) => row.department + ' ' + row.author],
      ...forms()[form].fields.map((item) => [esc(item.label), (row) => esc(fieldValue(item, row.fields)), (row) => item.type === 'money' ? row.fields[item.id] : fieldValue(item, row.fields)])]
  };
  columns.expired = [...columns.documents.slice(0, 5), ['보존기간', (row) => row.retentionLabel, (row) => row.retentionLabel], ['만료일', (row) => day(row.until), (row) => row.until]];
  const shown = columns[active];
  const formPicker = '<label>양식<select name="form">' + Object.entries(forms()).filter(([, item]) => item.active !== false || !item.custom || !item.next).map(([key, item]) => option(key, item.name + (item.active === false ? ' (숨김)' : ''), form)).join('') + '</select></label>';
  const notes = { expired: '보존기간이 지난 문서입니다. 폐기 여부는 기관의 기록물 규정에 따라 결정하세요. 이 프로그램은 문서를 자동으로 지우지 않습니다.' };
  content.innerHTML = heading('문서대장', '결재가 끝나 등록된 문서를 대장으로 모아 봅니다. 볼 수 있는 문서만 나옵니다.', isRole('admin', 'clerk') ? newLink('incoming', '문서 접수') : '') + tabs('registers', menus, active, { year: activeYear }) +
    when(active !== 'expired', yearFilters(activeYear, active === 'form' ? formPicker : '')) + when(notes[active], '<div class="notice">' + notes[active] + '</div>') +
    panel(menus[active], rows.length ? table(rows, shown.map(([label]) => label), (row) => shown.map(([, cell]) => cell(row))) : empty('등록된 문서가 없습니다.'), '<span class="heading-actions"><span class="muted">' + rows.length + '건</span>' + when(rows.length, csvButton('register-csv')) + '</span>');
  useFilters(content, '#registers/' + active);
  content.querySelector('#register-csv')?.addEventListener('click', () => csv((active === 'expired' ? '' : activeYear + '-') + (active === 'form' ? formName(form) + '-대장' : menus[active]), shown.map(([label]) => label), rows.map((row) => shown.map(([, , cell]) => cell(row)))));
}
