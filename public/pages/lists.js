import { categories, statuses } from '../catalog.js';
import { api, ask, categoryClay, clay, clock, day, documentTable, empty, esc, field, formData, formName, forms, heading, href, isRole, knowForms, money, newLink, notify, option, pager, panel, pathList, qs, refresh, state, user, when } from '../core.js';

// 이름, 아이콘, 설명, 숫자 표시에 쓸 항목
export const boxes = {
  inbox: ['결재 대기함', 'inbox', '지금 내가 처리할 차례인 문서입니다. 대결로 맡은 문서도 함께 보입니다.', 'inbox'],
  upcoming: ['결재 예정함', 'clock', '앞 결재자가 처리하면 내 차례가 되는 문서입니다.', 'upcoming'],
  review: ['대결 확인함', 'done', '내가 부재 중일 때 다른 직원이 대신 결재한 문서입니다. 내용을 확인해 주세요.', 'review'],
  done: ['내가 결재한 문서', 'check', '내가 승인하거나 협조한 문서입니다.'],
  progress: ['진행 중인 기안', 'send', '내가 올려서 결재가 진행 중인 문서입니다.', 'progress'],
  drafts: ['임시저장·반려', 'edit', '작성 중이거나 고쳐서 다시 올릴 문서입니다.', 'drafts'],
  mine: ['내 문서 전체', 'user', '내가 작성한 모든 문서입니다.'],
  reference: ['참조·공람함', 'ref', '참조자나 공람 대상으로 지정된 문서입니다. 열어 보면 확인 시각이 남습니다.', 'unread'],
  department: ['부서 문서함', 'team', '우리 부서에서 결재가 끝난 문서 가운데 볼 수 있는 문서입니다.'],
  archive: ['완료 문서함', 'archive', '결재가 끝난 문서 가운데 볼 수 있는 문서입니다.'],
  all: ['전체 문서', 'file', '볼 수 있는 모든 문서입니다. 제목·본문·첨부파일 이름으로 찾을 수 있습니다.']
};

export async function home(content) {
  const data = await api('/home');
  await knowForms([...data.inbox, ...data.progress, ...data.recent]);
  Object.assign(state, { counts: data.counts });
  const cards = [['inbox', '결재 대기', '내 처리가 필요한 문서', 'inbox', 'approve'], ['progress', '진행 중', '올린 뒤 결재 중인 문서', 'progress', 'clock'], ['drafts', '임시저장·반려', '마저 쓰거나 고칠 문서', 'drafts', 'document'], ['reference', '참조·공람', '아직 열어 보지 않은 문서', 'unread', 'chat']];
  const row = (doc) => `<a class="inbox-row" href="${href(doc.id)}">${clay(categoryClay[doc.category])}
    <div class="inbox-copy"><strong>${when(doc.urgent, '<b class="urgent-mark">긴급</b> ')}${esc(doc.title)}</strong><small>${esc([doc.author, formName(doc.form), doc.amount ? money(doc.amount) : ''].filter(Boolean).join(' · '))}</small></div><time>${clock(doc.updated)}</time></a>`;
  const waiting = (doc) => `<a class="inbox-row" href="${href(doc.id)}"><div class="inbox-copy"><strong>${esc(doc.title)}</strong><small>${doc.held ? '보류 · ' + esc(doc.held) : esc(doc.waiting) + ' 차례'}</small></div><time>${clock(doc.updated)}</time></a>`;
  const shortcuts = ['internal', 'pdfdoc', 'expense', 'leave', 'trip', 'memo'].filter((key) => forms()[key].active !== false || forms()[key].next);
  const { tips = {} } = data;
  const guide = [tips.alone && ['#admin/users', '직원 등록', '함께 결재할 직원 계정을 만듭니다. 엑셀에서 붙여 넣을 수 있습니다.'], tips.noFinal && ['#admin/office', '마지막 결재자 직위 정하기', '정하지 않으면 기안자가 짠 결재선 그대로 결재가 끝납니다. 예: 관장'],
    tips.noInfo && ['#admin/office', '기관 정보 입력', '주소·전화·발신명의를 적으면 공문 아래쪽에 들어갑니다.']].filter(Boolean);
  const extra = [data.counts.review ? '<a class="notice" href="#list/review">부재 중 대결로 처리된 문서 <b>' + data.counts.review + '건</b>을 확인해 주세요.</a>' : '',
    data.counts.dispatch && isRole('admin', 'clerk') ? '<a class="notice" href="#registers/outgoing">발송 처리할 공문이 <b>' + data.counts.dispatch + '건</b> 있습니다.</a>' : ''].join('');
  content.innerHTML = `${heading('업무 대시보드', '기안과 결재 현황을 확인하세요.', newLink(), day(state.session.today))}
    <section class="hero"><div class="hero-content"><span class="hero-label"><span></span> 내 결재함</span>
      <h2>${data.counts.inbox ? '검토할 문서가 <em>' + data.counts.inbox + '건</em> 있습니다' : '검토할 문서가 없습니다'}</h2>
      <a class="button primary" href="#list/inbox">결재 대기함 열기</a></div>${clay(data.counts.inbox ? 'list' : 'approve')}</section>
    ${when(guide.length, panel('시작 전에 확인해 주세요', '<div class="shortcut-list">' + guide.map(([link, name, text]) => `<a href="${link}">${clay('idea')}<span><strong>${name}</strong><small>${text}</small></span><span class="shortcut-add" aria-hidden="true">›</span></a>`).join('') + '</div>'))}
    ${when(extra, '<div class="notice-row">' + extra + '</div>')}
    <div class="stat-grid">${cards.map(([key, label, sub, count, image]) => `<a href="#list/${key}" class="stat"><span class="stat-title">${label}</span>${clay(image)}<strong>${data.counts[count]}<small>건</small></strong><span class="stat-note">${sub}</span></a>`).join('')}</div>
    <div class="overview-grid">
      ${panel('나의 결재 대기', data.inbox.length ? '<div class="inbox-list">' + data.inbox.map(row).join('') + '</div>' : empty('지금 결재할 문서가 없습니다.'), '<a class="quiet-link" href="#list/inbox">전체 보기</a>')}
      <div>${when(data.progress.length, panel('내 문서 진행 상황', '<div class="inbox-list">' + data.progress.map(waiting).join('') + '</div>'))}
      ${panel('빠른 기안', '<div class="shortcut-list">' + shortcuts.map((key) => `<a href="#new/${key}">${clay(key === 'pdfdoc' ? 'approve' : categoryClay[forms()[key].category])}<span><strong>${formName(key)}</strong><small>${key === 'pdfdoc' ? '가진 서류에 결재란 붙이기' : categories[forms()[key].category].name}</small></span><span class="shortcut-add" aria-hidden="true">+</span></a>`).join('') + '</div>')}</div>
    </div>
    ${panel('최근 문서', documentTable(data.recent), '<a class="quiet-link" href="#list/all">전체 문서</a>')}`;
}

export async function list(content, route) {
  const box = Object.hasOwn(boxes, route.id) ? route.id : 'all';
  const { query } = route;
  const data = await api('/documents?' + qs({ ...query, box }));
  await knowForms(data.items);
  const bulk = box === 'inbox' && data.items.length > 0;
  // 고치기 전 판은 지금 양식과 함께 찾아지므로 따로 보여 주지 않는다.
  const formOptions = Object.entries(forms()).filter(([, form]) => form.active !== false || !form.custom || !form.next);
  content.innerHTML = `${heading(boxes[box][0], boxes[box][2], newLink())}
    <form class="filters"><label class="search-label">검색어<input name="q" value="${esc(query.q)}" placeholder="제목, 본문, 문서번호, 기안자, 첨부파일 이름" maxlength="150"></label>
      <label>업무 구분<select name="category">${option('', '전체', query.category)}${Object.entries(categories).map(([key, item]) => option(key, item.name, query.category)).join('')}</select></label>
      <label>양식<select name="form">${option('', '전체', query.form)}${formOptions.map(([key, form]) => option(key, form.name + (form.active === false ? ' (숨김)' : ''), query.form)).join('')}</select></label>
      ${when(['all', 'mine', 'archive'].includes(box), `<label>상태<select name="status">${option('', '전체', query.status)}${Object.entries(statuses).map(([key, item]) => option(key, item, query.status)).join('')}</select></label>`)}
      ${when(state.catalog.folders.length, `<label>문서철<select name="folder">${option('', '전체', query.folder)}${state.catalog.folders.map((item) => option(item.id, item.year + ' ' + item.name, query.folder)).join('')}</select></label>`)}
      ${field('from', '작성 시작일', query.from, { type: 'date' })}${field('to', '작성 종료일', query.to, { type: 'date' })}
      <div class="filter-actions"><button class="button primary" type="submit">검색</button><a class="button" href="${pathList(box)}">초기화</a></div>
    </form>
    ${panel('문서 목록', documentTable(data.items, bulk) + pager(data, (page) => pathList(box, { ...query, page })), '<span class="heading-actions"><span class="muted">' + data.total + '건</span>' + when(bulk, '<button class="button primary" type="button" id="bulk" disabled>선택 승인</button>') + '</span>')}`;
  content.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    location.hash = pathList(box, formData(event.currentTarget));
  });
  if (!bulk) return;
  const picks = [...content.querySelectorAll('[data-pick]')];
  const button = content.querySelector('#bulk');
  const paint = () => {
    const count = picks.filter((item) => item.checked).length;
    button.disabled = !count;
    button.textContent = count ? '선택 승인 (' + count + ')' : '선택 승인';
  };
  content.querySelector('[data-all]').addEventListener('change', (event) => { picks.forEach((item) => { item.checked = event.target.checked; }); paint(); });
  picks.forEach((item) => item.addEventListener('change', paint));
  button.addEventListener('click', () => {
    const items = picks.filter((item) => item.checked).map((item) => ({ id: Number(item.dataset.pick), revision: Number(item.dataset.revision), stage: Number(item.dataset.stage) }));
    ask('선택한 문서 승인', '승인', `<p class="muted">${items.length}건을 한 번에 승인합니다. 내용을 확인한 문서만 선택해 주세요.</p><label>공통 의견 (선택)<textarea name="comment" rows="2" maxlength="2000"></textarea></label>${passwordField()}`, async (data) => {
      const { results } = await api('/documents/bulk', 'POST', { items, comment: data.comment, password: data.password });
      const failed = results.filter((item) => !item.ok);
      notify(results.length - failed.length + '건을 승인했습니다.' + (failed.length ? ' ' + failed.length + '건은 처리하지 못했습니다: ' + failed[0].error : ''));
      refresh();
    });
  });
}

export const passwordField = () => when(state.session.options.approvalPassword, `<label>결재 비밀번호<input name="password" type="password" autocomplete="current-password" required maxlength="128"><input type="text" name="account" autocomplete="username" value="${esc(user().username)}" hidden></label>`);
