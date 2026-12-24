import { categories, customTypes, retentionLabel, retentions, roles } from '../catalog.js';
import { actionForm, api, ask, buttons, check, clock, csv, day, departments, err, esc, field, fileSize, formName, forms, heading, isRole, modal, money, notify, option, pager, panel, personOptions, qs, refresh, reload, select, state, table, tabs, upload, useFilters, user, when, year, yearFilters } from '../core.js';
import { linePicker } from './compose.js';
import { pdfFormPage } from './form-editor.js';
import { parseRows } from './ledgers.js';

// 지금 쓰는 양식의 규칙만 보여 준다. 고치기 전 양식의 규칙은 그 양식으로 쓴 문서를 위해 남아 있다.
const formEntries = () => Object.entries(forms()).filter(([, form]) => form.active !== false);
const formSelect = (current, id = '') => `<label>문서 양식<select name="form" ${id ? 'id="' + id + '"' : ''}>${formEntries().map(([key, form]) => option(key, categories[form.category].name + ' · ' + form.name, current)).join('')}</select></label>`;
const click = (content, selector, callback) => content.querySelectorAll(selector).forEach((button) => button.addEventListener('click', async () => { try { await callback(button); } catch (error) { notify(error.message); } }));

// 첫 비밀번호는 서버에도 원문이 남지 않으므로 이 창에서만 볼 수 있다.
function showPasswords(rows) {
  const active = modal('첫 비밀번호 전달', `<div class="dialog-form"><p>각자에게만 전달해 주세요. <b>이 창을 닫으면 다시 볼 수 없습니다.</b> 직원은 14일 안에 로그인해 비밀번호를 바꿔야 합니다.</p>${table(rows, ['이름', '아이디', '첫 비밀번호'], (row) => [esc(row.name), esc(row.username), '<code class="secret">' + esc(row.password) + '</code>'])}<div class="form-actions"><button type="button" class="button" id="password-csv">CSV 저장</button><button type="button" class="button primary" data-close>전달했습니다</button></div></div>`);
  active.querySelector('#password-csv').addEventListener('click', () => csv('첫비밀번호', ['이름', '부서', '아이디', '첫 비밀번호'], rows.map((row) => [row.name, row.department, row.username, row.password])));
}

function employeeDialog(person, people) {
  const self = person?.id === user().id;
  ask(person ? '직원 계정 수정' : '직원 계정 등록', '저장', `${when(self, '<p class="muted">내 비밀번호는 화면 위쪽 계정 메뉴에서 변경할 수 있습니다.</p>')}
    <datalist id="departments">${departments(people).map((name) => '<option value="' + esc(name) + '">').join('')}</datalist><datalist id="positions">${[...new Set(people.map((row) => row.position))].map((name) => '<option value="' + esc(name) + '">').join('')}</datalist>
    <div class="field-grid">${field('name', '이름', person?.name, { required: true, max: 50 })}${field('username', '아이디', person?.username, { required: true, max: 40, placeholder: '영문 소문자·숫자' })}
    ${field('department', '부서', person?.department, { required: true, max: 60, list: 'departments' })}${field('position', '직위', person?.position, { required: true, max: 40, list: 'positions' })}
    ${select('role', '권한', Object.entries(roles), person?.role || 'staff')}${select('active', '계정 상태', [['1', '사용 중'], ['0', '사용 중지']], person?.active ?? 1)}
    ${field('hired', '입사일', person?.hired, { type: 'date' })}${field('annual', '기본 연차 일수', person ? person.annual_units / 2 : 15, { type: 'number', min: 0, step: 0.5, required: true })}
    </div>${person ? when(!self, check('reset', '첫 비밀번호 새로 만들기', false, '비밀번호를 잊었을 때 고르세요. 지금 비밀번호는 바로 쓸 수 없게 됩니다.')) : '<p class="muted">첫 비밀번호는 자동으로 만들어 저장한 뒤 한 번만 보여 줍니다.</p>'}`, async (data) => {
    const saved = await api('/admin/users' + (person ? '/' + person.id : ''), person ? 'PUT' : 'POST', { ...data, active: data.active === '1', reset: data.reset === '1' });
    notify('직원 계정을 저장했습니다.');
    if (self) reload(); else refresh();
    if (saved.first_password) setTimeout(() => showPasswords([{ ...saved, password: saved.first_password }]), 300);
  });
}

const pages = {
  async users(content) {
    const people = await api('/admin/users');
    content.innerHTML += panel('직원 계정', table(people, ['이름·아이디', '부서·직위', '권한', '입사일', '상태', '관리'], (person) => [
      '<strong>' + esc(person.name) + '</strong><small class="table-sub">' + esc(person.username) + '</small>', esc(person.department + ' · ' + person.position), roles[person.role], day(person.hired) || '—',
      (person.active ? '사용 중' : '사용 중지') + when(person.active && person.must_change, '<small class="table-sub">첫 로그인 전</small>'), '<button class="button" type="button" data-person="' + person.id + '">수정</button>' + when(person.waiting, ' <button class="text-button" type="button" data-transfer="' + person.id + '">결재 넘기기 (' + person.waiting + ')</button>')
    ]), '<div class="heading-actions"><button class="button" id="person-import" type="button">엑셀에서 붙여 넣기</button><button class="button primary" id="person-add" type="button">직원 추가</button></div>') +
      '<div class="notice"><b>권한 안내</b><br>회계 담당은 예산·원장을, 인사 담당은 휴가대장과 인사 문서를, 문서 담당은 접수·직인·발송을 관리합니다. 인사 문서는 관리자에게도 보이지 않습니다. 다만 백업 파일에는 모든 문서가 들어 있으니, 관리자 권한은 꼭 필요한 사람에게만 주세요. 백업·권한 변경·결재 넘기기는 운영 기록에 남습니다.</div>';
    click(content, '#person-add', () => employeeDialog(null, people));
    click(content, '[data-person]', (button) => employeeDialog(people.find((person) => person.id === Number(button.dataset.person)), people));
    click(content, '[data-transfer]', (button) => {
      const person = people.find((row) => row.id === Number(button.dataset.transfer));
      ask('결재 넘기기', '넘기기', `<p class="muted">${esc(person.name)} 님에게 남은 결재 ${person.waiting}건을 다른 직원에게 넘깁니다. 문서마다 처리 이력에 남습니다. 받는 직원이 기안했거나 이미 결재선에 있는 문서는 넘어가지 않습니다.</p>
        <label>받는 직원<select name="to" required>${personOptions(people.filter((row) => row.active && row.id !== person.id))}</select></label>${field('reason', '사유', '', { required: true, max: 300, placeholder: '예: 퇴직, 휴직, 인사이동' })}`, async (data) => {
        const { moved, skipped } = await api('/admin/transfer', 'POST', { ...data, from: person.id });
        notify(moved + '건을 넘겼습니다.' + (skipped ? ' ' + skipped + '건은 넘기지 못했습니다. 문서에서 결재자를 직접 바꿔 주세요.' : ''));
        refresh();
      });
    });
    click(content, '#person-import', () => ask('직원 한꺼번에 등록', '등록', `<p class="muted">엑셀에서 <b>아이디, 이름, 부서, 직위, 권한(선택), 입사일(선택)</b> 순서로 복사해 붙여 넣으세요. 제목 줄은 빼 주세요. 권한은 직원·회계 담당·인사 담당·문서 담당·관리자 중 하나입니다.</p>
      <label>붙여 넣을 내용<textarea name="rows" rows="8" required placeholder="hong01&#9;홍길동&#9;지역조직팀&#9;사회복지사&#9;직원&#9;2024-03-01"></textarea></label><p class="muted">첫 비밀번호는 사람마다 다르게 만들어, 등록한 뒤 한 번만 보여 줍니다.</p>`, async (data) => {
      const rows = parseRows(data.rows).map(([username, name, department, position, role, hired]) => ({ username, name, department, position, role, hired: (hired || '').replace(/[./]/g, '-').replace(/-$/, '') }));
      const { count, made } = await api('/admin/users/import', 'POST', { rows });
      notify(count + '명을 등록했습니다.');
      refresh();
      setTimeout(() => showPasswords(made), 300);
    }));
  },

  async rules(content, route) {
    const [people, rules, delegations] = await Promise.all([api('/people'), api('/rules'), api('/admin/delegations')]);
    const key = formEntries().some(([id]) => id === route.query.form) ? route.query.form : forms().memo.active === false ? formEntries()[0][0] : 'memo';
    // PDF 양식에 따로 정한 것이 없으면 연결한 업무의 규칙이 그대로 적용된다. 그 사실을 화면에도 보여 준다.
    const parent = rules[key] ? '' : forms()[key].base || '';
    const rule = rules[key] || (rules[parent] && { ...rules[parent], instruction: '' }) || { steps: [], missing: [], instruction: '', final: '' };
    // 이 업무의 전결 규정을 함께 쓰는 PDF 양식
    const heirs = (id) => { const names = formEntries().filter(([, form]) => form.base === id).map(([, form]) => form.name); return names.length ? '<small class="table-sub">' + esc(names.join(', ')) + '에도 적용</small>' : ''; };
    content.innerHTML += panel('양식별 기본 결재선', `<form class="panel-fields admin-form">${formSelect(key, 'rule-form')}
      <div class="labelled"><label for="rule-instruction">기본 본문</label><textarea id="rule-instruction" name="instruction" rows="5" maxlength="30000">${esc(rule.instruction)}</textarea></div>
      ${when(parent && rules[parent], '<div class="notice"><b>' + esc(formName(parent)) + '</b>의 결재선을 물려받고 있습니다. 여기서 저장하면 이 양식만의 결재선이 됩니다.</div>')}<div><h3>기본 결재선</h3><p class="muted">새 기안에서 이 순서로 불러옵니다. 기안자가 들어 있으면 자동으로 빠집니다.</p>${when(rule.missing.length, '<div class="notice rejected"><b>' + esc(rule.missing.join(', ')) + '</b> 님은 사용 중지되어 빠졌습니다. 새 결재자를 넣고 저장해 주세요.</div>')}<div id="rule-line"></div></div>${field('final', '마지막 결재자 직위 (이 양식만 다르게 할 때)', rule.final, { max: 40, list: 'positions', placeholder: '비우면 기관·결재 설정을 따름' })}${err}<div><button class="button primary" type="submit">저장</button></div></form>`) +
      panel('위임전결 규정', `<form class="panel-fields admin-form" id="delegation"><p class="muted">여기에 적은 직위의 결재자는 <b>전결</b> 버튼으로 결재를 끝낼 수 있습니다. 금액 칸이 있는 양식은 한도까지만 전결됩니다. 0이면 한도가 없습니다.</p>
        <datalist id="positions">${[...new Set(people.map((row) => row.position))].map((name) => '<option value="' + esc(name) + '">').join('')}</datalist>
        <div class="field-grid">${formSelect(key)}${field('position', '전결권자 직위', '', { required: true, max: 40, list: 'positions', placeholder: '예: 부장' })}${field('max_amount', '전결 한도 (원, 0은 제한 없음)', 0, { type: 'number', min: 0, required: true })}</div>${err}<div><button class="button primary" type="submit">규정 추가·변경</button></div></form>` +
        table(delegations.filter((row) => forms()[row.form]?.active !== false || !forms()[row.form]?.custom), ['양식', '전결권자', '한도', ''], (row) => [esc(formName(row.form)) + heirs(row.form), esc(row.position), row.max_amount ? money(row.max_amount) + ' 이하' : '제한 없음', `<button type="button" class="text-button" data-delegation="${row.id}">삭제</button>`], '등록된 전결 규정이 없습니다. 모든 문서가 결재선 끝까지 올라갑니다.'));
    content.querySelector('#rule-form').addEventListener('change', (event) => { location.hash = '#admin/rules?form=' + event.target.value; });
    const picker = linePicker(content.querySelector('#rule-line'), people, rule.steps);
    actionForm(content.querySelector('form'), async ({ instruction, final }) => { await api('/rules', 'POST', { form: key, instruction, final, steps: picker.get() }); notify('기본 결재선을 저장했습니다.'); });
    actionForm(content.querySelector('#delegation'), async (data) => { await api('/admin/delegations', 'POST', data); notify('전결 규정을 저장했습니다.'); refresh(); });
    click(content, '[data-delegation]', async (button) => { await api('/admin/delegations/' + button.dataset.delegation, 'DELETE'); refresh(); });
  },

  async forms(content) {
    const custom = Object.entries(forms()).filter(([, form]) => form.custom && form.active);
    const builtins = Object.entries(forms()).filter(([, form]) => !form.custom);
    content.innerHTML += `<div class="make-cards"><a class="make-card" href="#admin/pdf-form"><img src="/img/icon-document.svg" alt=""><span><strong>PDF로 만들기</strong><small>쓰던 서식을 PDF로 올리고, 뷰어에서 적을 자리와 서명 자리를 정합니다.</small></span></a><button type="button" class="make-card" id="form-add"><img src="/img/icon-list.svg" alt=""><span><strong>칸으로 만들기</strong><small>입력 칸만 고르면 결재문서 모양은 자동으로 만들어집니다.</small></span></button></div>` +
      panel('우리 기관 양식', table(custom, ['이름', '업무', '입력 칸', '보존기간', '관리'], ([key, form]) => ['<strong>' + esc(form.name) + '</strong>' + when(form.pdf, ' <span class="tag">PDF</span>'), categories[form.category].name + when(form.base, '<small class="table-sub">' + esc(forms()[form.base]?.name) + ' 업무로 처리</small>'), esc(form.fields.map((item) => item.label).join(', ')), retentionLabel(form.retention),
      (form.pdf ? `<button type="button" class="button" data-view="${key}">보기</button> <a class="button" href="#admin/pdf-form?id=${key}">고치기</a>` : `<button type="button" class="button" data-form="${key}">고치기</button>`) + ` <button type="button" class="text-button" data-hide="${form.custom}">숨기기</button>`], '아직 만든 양식이 없습니다. 위에서 만들기 방법을 골라 보세요.')) +
      panel('기본 양식', '<div class="toggle-list">' + builtins.map(([key, form]) => `<label class="check"><input type="checkbox" data-builtin="${key}" ${form.active === false ? '' : 'checked'}><span>${esc(form.name)}${when(form.active === false && form.next, '<small>' + esc(forms()[form.next]?.name) + ' 양식을 대신 사용</small>')}</span></label>`).join('') + '</div>', '<span class="muted">쓰지 않는 양식은 끄세요</span>') + '<div class="notice">양식을 고치면 새 양식으로 저장되고, 이미 작성한 문서는 예전 칸을 그대로 유지합니다.</div>';
    const edit = (key) => {
      const form = key ? forms()[key] : { name: '', category: 'general', retention: '5', fields: [{ label: '', type: 'text', required: true }] };
      let fields = form.fields.map((item) => ({ ...item, options: item.options?.join(', ') || '' }));
      const active = modal(key ? '양식 수정' : '양식 만들기', `<form class="dialog-form"><div class="field-grid">${field('name', '양식 이름', form.name, { required: true, max: 40 })}${select('category', '업무 구분', Object.entries(categories).map(([id, item]) => [id, item.name]), form.category)}${select('retention', '보존기간', retentions.map((value) => [value, retentionLabel(value)]), form.retention)}</div>
        <div class="labelled"><span class="label">입력 칸 (제목·본문·첨부파일은 모든 양식에 있습니다)</span><div id="form-fields" class="form-fields"></div><div><button type="button" class="button" id="field-add">칸 추가</button></div></div>${err}${buttons('저장')}</form>`, true);
      const box = active.querySelector('#form-fields');
      const paint = () => { box.innerHTML = fields.map((item, index) => `<div class="form-field-row"><input data-at="${index}" data-key="label" value="${esc(item.label)}" placeholder="칸 이름" maxlength="40" required aria-label="${index + 1}번째 칸 이름"><select data-at="${index}" data-key="type" aria-label="${index + 1}번째 칸 종류">${Object.entries(customTypes).map(([id, name]) => option(id, name, item.type)).join('')}</select>
        ${item.type === 'select' ? `<input data-at="${index}" data-key="options" value="${esc(item.options)}" placeholder="고를 항목을 쉼표로 구분" aria-label="${index + 1}번째 칸의 고를 항목">` : ''}<label class="check"><input type="checkbox" data-at="${index}" data-key="required" ${item.required ? 'checked' : ''}><span>필수</span></label><button type="button" class="text-button" data-remove="${index}">빼기</button></div>`).join(''); };
      box.addEventListener('input', (event) => { const { at, key: name } = event.target.dataset; if (!name) return; fields[at][name] = name === 'required' ? event.target.checked : event.target.value; if (name === 'type') paint(); });
      box.addEventListener('click', (event) => { const at = event.target.dataset.remove; if (at != null) { fields = fields.filter((_, index) => index !== Number(at)); paint(); } });
      active.querySelector('#field-add').addEventListener('click', () => { fields.push({ label: '', type: 'text', required: false, options: '' }); paint(); });
      paint();
      actionForm(active.querySelector('form'), async (data) => { await api('/admin/forms', 'POST', { name: data.name, category: data.category, retention: data.retention, id: form.custom, fields }); active.close(); state.catalog = null; notify('양식을 저장했습니다.'); refresh(); });
    };
    content.querySelectorAll('[data-builtin]').forEach((box) => box.addEventListener('change', async () => { try { await api('/admin/forms/builtin', 'POST', { form: box.dataset.builtin, hidden: !box.checked }); state.catalog = null; refresh(); } catch (error) { box.checked = !box.checked; notify(error.message); } }));
    click(content, '[data-view]', async (button) => {
      const form = forms()[button.dataset.view];
      const active = modal(form.name, '<div id="viewer"></div>', true);
      const { openPdf } = await import('../pdf-view.js');
      await openPdf(active.querySelector('#viewer'), '/api/forms/file/' + form.pdf.file);
    });
    click(content, '#form-add', () => edit());
    click(content, '[data-form]', (button) => edit(button.dataset.form));
    click(content, '[data-hide]', (button) => ask('양식 숨기기', '숨기기', '<p>새 기안에서 이 양식이 보이지 않습니다. 이미 작성한 문서는 그대로 남습니다.</p>', async () => { await api('/admin/forms/' + button.dataset.hide, 'DELETE'); state.catalog = null; refresh(); }));
  },

  async folders(content) {
    const { folders } = state.catalog;
    content.innerHTML += panel('문서철', `<form class="panel-fields"><p class="muted">사업이나 업무별로 문서를 묶어 두는 철입니다. 기안할 때 고르고, 문서함에서 철별로 볼 수 있습니다.</p><div class="inline-form">${field('year', '연도', year(), { type: 'number', min: 2000, required: true })}${field('name', '문서철 이름', '', { required: true, max: 80 })}<button class="button primary" type="submit">추가</button></div>${err}</form>` +
      table(folders, ['연도', '이름', '문서 수', '상태', ''], (row) => [row.year, '<a class="doc-link" href="#list/all?folder=' + row.id + '">' + esc(row.name) + '</a>', row.used + '건', row.active ? '사용 중' : '닫음', `<button type="button" class="text-button" data-folder="${row.id}">${row.active ? '닫기' : '다시 열기'}</button>`], '등록된 문서철이 없습니다.'));
    actionForm(content.querySelector('form'), async (data) => { await api('/folders', 'POST', data); state.catalog = null; refresh(); });
    click(content, '[data-folder]', async (button) => { const row = folders.find((item) => item.id === Number(button.dataset.folder)); await api('/folders', 'POST', { ...row, active: !row.active }); state.catalog = null; refresh(); });
  },

  async office(content) {
    const [{ org, info, seal }, options] = await Promise.all([api('/office'), api('/admin/options')]);
    content.innerHTML += panel('기관 정보', `<form class="panel-fields" id="office"><p class="muted">시행문(공문) 아래쪽과 문서 머리에 들어갑니다.</p><div class="field-grid">${field('org', '기관명', org, { required: true, max: 80 })}${field('signer', '발신명의', info.signer, { max: 80, placeholder: '예: ○○종합사회복지관장' })}${field('postcode', '우편번호', info.postcode, { max: 10 })}${field('address', '주소', info.address, { max: 150 })}
      ${field('phone', '전화', info.phone, { max: 40 })}${field('fax', '팩스', info.fax, { max: 40 })}${field('email', '이메일', info.email, { max: 100 })}${field('homepage', '홈페이지', info.homepage, { max: 100 })}</div>${err}<div><button class="button primary" type="submit">저장</button></div></form>`) +
      panel('직인', `<div class="panel-fields"><div class="sign-now">${seal ? `<img src="/api/images/${seal.id}" alt="등록한 직인">` : '<span class="muted">등록한 직인이 없습니다.</span>'}<p class="muted">결재가 끝난 시행문에 관리자나 문서 담당이 찍습니다. 새로 올려도 이미 찍은 문서는 바뀌지 않습니다.</p></div><label>직인 그림 올리기<input type="file" id="seal-file" accept="image/png,image/jpeg,image/webp"></label></div>`) +
      panel('결재 설정', `<form class="panel-fields" id="options"><div class="field-grid">${select('numbering', '문서번호 방식', [['category', '업무 구분별 (회계-2026-0001)'], ['org', '기관 약칭 (약칭 2026-001)'], ['department', '부서별 (지역조직팀-2026-0001)']], options.numbering)}${field('shortName', '기관 약칭 (기관 약칭 방식일 때)', options.shortName, { max: 20 })}
        ${select('numberAt', '번호를 붙이는 때', [['final', '결재가 끝날 때 (권장)'], ['submit', '상신할 때']], options.numberAt)}${field('finalPosition', '마지막 결재자 직위', options.finalPosition, { max: 40, placeholder: '예: 관장' })}</div>
        <p class="muted">마지막 결재자 직위를 적으면, 결재선이 그 직위나 위임전결 규정에 있는 직위로 끝나야 상신할 수 있습니다. 비워 두면 기안자가 정한 결재선 그대로 끝납니다.</p>
        ${check('approvalPassword', '결재할 때 비밀번호 다시 확인', options.approvalPassword, '자리를 비운 사이 다른 사람이 결재하는 일을 막습니다.')}
        ${check('archive', '결재가 끝난 문서를 보관 PC에 PDF로 저장', options.archive, '첨부파일도 함께 저장합니다. 프로그램 없이도 열어 볼 수 있습니다.')}
        ${check('archiveHr', '인사 문서도 PDF로 저장', options.archiveHr, '보관 PC를 쓰는 사람은 이 폴더를 열어 볼 수 있으니, 접근을 제한한 PC에서만 켜세요.')}${err}<div><button class="button primary" type="submit">저장</button></div></form>`);
    actionForm(content.querySelector('#office'), async (data) => { await api('/admin/office', 'POST', data); notify('기관 정보를 저장했습니다.'); reload(); });
    actionForm(content.querySelector('#options'), async (data) => { await api('/admin/options', 'POST', { ...data, approvalPassword: data.approvalPassword === '1', archive: data.archive === '1', archiveHr: data.archiveHr === '1' }); notify('결재 설정을 저장했습니다.'); reload(); });
    content.querySelector('#seal-file').addEventListener('change', async (event) => { const [file] = event.target.files; if (!file) return; try { await upload('/admin/seal', file); notify('직인을 등록했습니다.'); refresh(); } catch (error) { notify(error.message); } });
  },

  async stats(content, route) {
    const data = await api('/admin/stats?' + qs({ year: route.query.year }));
    const bars = (rows, format) => {
      const top = Math.max(1, ...rows.map((row) => row.n));
      return '<div class="bars">' + Array.from({ length: 12 }, (_, index) => rows.find((row) => Number(row.month) === index + 1)?.n || 0).map((value, index) => `<div title="${index + 1}월 ${format(value)}"><span>${index + 1}월</span><meter min="0" max="${top}" value="${Math.max(0, value)}"></meter><b>${value ? format(value) : '—'}</b></div>`).join('') + '</div>';
    };
    const hours = (value) => value < 1 ? Math.max(1, Math.round(value * 60)) + '분' : value < 48 ? value.toFixed(1) + '시간' : (value / 24).toFixed(1) + '일';
    content.innerHTML += yearFilters(data.year) + `<div class="overview-grid">${panel('월별 결재 완료', bars(data.months, (value) => value + '건'))}${panel('월별 지출', bars(data.spending, money))}</div>` +
      `<div class="overview-grid">${panel('양식별 건수와 걸린 시간', table(data.forms, ['양식', '완료', '상신부터 완료까지 평균'], (row) => [esc(row.name), row.n + '건', hours(row.hours)], '결재가 끝난 문서가 없습니다.'))}
      ${panel('지금 기다리는 결재', table(data.waiting, ['결재자', '건수', '가장 오래된 문서'], (row) => [esc(row.name) + '<small class="table-sub">' + esc(row.department) + '</small>', row.n + '건', day(row.since)], '밀린 결재가 없습니다.'))}</div>` +
      `<p class="muted">첨부파일 ${data.storage.files}개, ${fileSize(data.storage.bytes)}를 보관하고 있습니다.</p>`;
    useFilters(content, '#admin/stats');
  },

  async audit(content, route) {
    const data = await api('/admin/audit?' + qs({ page: route.query.page }));
    content.innerHTML += panel('운영 기록', table(data.items, ['시각', '직원', '작업', '세부 내용'], (item) => [clock(item.created), esc(item.actor_name), esc(item.action), esc(item.detail)]) + pager(data, (page) => '#admin/audit?page=' + page), '<button type="button" class="button" id="audit-csv">CSV 저장</button>');
    click(content, '#audit-csv', () => csv('운영기록-' + data.page, ['시각', '직원', '작업', '세부 내용'], data.items.map((item) => [item.created, item.actor_name, item.action, item.detail])));
  },

  async backup(content) {
    content.innerHTML += panel('백업', `<div class="panel-fields"><p>보관 PC는 하루에 한 번 결재 자료 전체를 복사해 14일치를 남깁니다. PC가 고장 날 때를 대비해 아래 파일을 외장 디스크 같은 다른 곳에도 보관해 주세요.</p><p class="muted">문서, 첨부파일, 원장, 직원 계정이 모두 들어 있는 파일입니다. 아무나 열 수 없는 곳에 두세요. 새 PC에서는 처음 설정할 때 <b>백업 파일로 시작</b>을 골라 되살릴 수 있습니다.</p><div><a class="button primary" href="/api/backup" download>백업 파일 내려받기</a></div></div>`);
  }
};

export async function adminPage(content, route) {
  if (!isRole('admin')) throw new Error('관리자 권한이 필요합니다.');
  const menus = { users: '직원 계정', rules: '결재선·전결', forms: '양식', folders: '문서철', office: '기관·결재 설정', stats: '통계', audit: '운영 기록', backup: '백업' };
  if (route.id === 'pdf-form') return pdfFormPage(content, route);
  const active = Object.hasOwn(menus, route.id) ? route.id : 'users';
  content.innerHTML = heading('관리자 설정', '직원 계정과 결재 규칙, 기관 정보를 관리하세요.') + tabs('admin', menus, active);
  return pages[active](content, route);
}
