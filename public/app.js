import { roles } from './catalog.js';
import { actionForm, api, buttons, clay, clock, day, dialog, empty, err, esc, events, field, heading, href, icon, isRole, modal, notify, pathList, root, shell as desktop, state, user, when } from './core.js';
import { sweep } from './keep.js';
import { compose } from './pages/compose.js';
import { details } from './pages/document.js';
import { financePage, calendarPage, hrPage, registerPage } from './pages/ledgers.js';
import { boxes, home, list } from './pages/lists.js';
import { adminPage } from './pages/admin.js';
import { myPage } from './pages/my.js';

const mark = '<img src="/icon.svg" alt="">';
const brand = () => `${mark}<div><strong>전자결재</strong><small>${esc(state.session.org)}</small></div>`;

function authLayout(form) {
  root.innerHTML = `<main class="auth-layout">
    <aside class="auth-aside"><div class="brand">${brand()}</div><div class="auth-caption"><p>기관 업무 포털</p><h1>기안부터<br>결재까지 한곳에서</h1><div class="auth-icons">${['document', 'approve', 'calendar', 'budget'].map((name) => '<span>' + clay(name) + '</span>').join('')}</div></div><div class="local-line"><span></span> 우리 기관 보관 PC에 저장</div></aside>
    <div class="auth-main"><form class="auth-form">${form}</form></div></main>`;
  return root.querySelector('form');
}

function auth() {
  const { needsSetup: setup, demo } = state.session;
  if (setup && !['127.0.0.1', 'localhost'].includes(location.hostname)) {
    authLayout('<p class="eyebrow">전자결재</p><h2>준비 중입니다</h2><p class="muted">보관 PC에서 첫 관리자를 등록하면 이 화면에서 로그인할 수 있습니다.</p><button class="button" type="submit">다시 확인</button>' + err)
      .addEventListener('submit', (event) => { event.preventDefault(); renderSession(); });
    return;
  }
  const form = authLayout(`<p class="eyebrow">${demo ? '가상 데이터 체험' : '전자결재'}</p>
    <h2>${setup ? '관리자 시작하기' : '로그인'}</h2>
    ${when(setup, '<p class="muted">기관명과 첫 관리자 계정을 등록해 주세요. 다른 직원 계정은 로그인한 뒤 등록합니다.</p>')}
    ${when(demo, '<div class="notice"><b>체험 계정</b><br>직원 <code>staff</code> · 팀장 <code>leader</code> · 부장 <code>manager</code> · 관장 <code>director</code><br>관리자 <code>admin</code> · 회계 <code>finance</code> · 인사 <code>hr01</code> · 문서 <code>clerk</code><br>공통 비밀번호 <code>welfare-demo</code></div>')}
    ${setup ? field('org', '기관명', '', { required: true, max: 80, placeholder: '예: ○○종합사회복지관' }) : ''}
    <div class="${setup ? 'field-grid' : 'stack'}">
      <label>아이디<input name="username" autocomplete="username" required maxlength="40" ${demo ? 'value="staff"' : ''}></label>
      <label>비밀번호<input name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" ${setup ? 'minlength="10" placeholder="10자 이상"' : ''} maxlength="128" required ${demo ? 'value="welfare-demo"' : ''}></label>
      ${setup ? field('name', '관리자 이름', '', { required: true, max: 50 }) + field('department', '부서', '', { required: true, max: 60, placeholder: '예: 운영지원팀' }) + field('position', '직위', '', { required: true, max: 40, placeholder: '예: 팀장' }) : ''}
    </div>${err}<button class="button primary" type="submit">${setup ? '관리자 계정 만들기' : '로그인'}</button>`);
  actionForm(form, async (data) => {
    state.session = await api(setup ? '/setup' : '/login', 'POST', data);
    state.catalog = null;
    if (location.hash && !/^#(home|document)/.test(location.hash)) location.hash = '#home';
    await render();
  });
}

const passwordFields = `<label>현재 비밀번호<input name="current" type="password" autocomplete="current-password" required maxlength="128"></label>
  <label>새 비밀번호<input name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="128" placeholder="10자 이상"></label>
  <label>새 비밀번호 확인<input name="confirm" type="password" autocomplete="new-password" required minlength="10" maxlength="128"></label>`;
async function changePassword(data) {
  if (data.confirm !== data.password) throw new Error('새 비밀번호가 일치하지 않습니다.');
  await api('/password', 'POST', data);
  notify('비밀번호를 변경했습니다.');
}

function firstPassword() {
  actionForm(authLayout(`<p class="eyebrow">${esc(user().name)} 님</p><h2>비밀번호 바꾸기</h2><p class="muted">관리자가 정해 준 비밀번호입니다. 본인만 아는 비밀번호로 바꿔 주세요.</p>${passwordFields}${err}<button class="button primary" type="submit">바꾸고 시작하기</button>`), async (data) => {
    await changePassword(data);
    await renderSession();
  });
}

function getRoute() {
  const [fragment, query] = (location.hash.slice(1) || 'home').split('?');
  const [page, id, revision] = fragment.split('/');
  return { page, id, revision, query: Object.fromEntries(new URLSearchParams(query)) };
}

const nav = (name, link, glyph, current, badge = '') => `<a class="nav-item${current ? ' current' : ''}" href="${esc(link)}" ${current ? 'aria-current="page"' : ''} ${badge ? 'data-badge="' + badge + '"' : ''}>${icon(glyph)}<span>${name}</span></a>`;

function frame(route, title) {
  const active = (page) => route.page === page;
  const box = (key) => nav(boxes[key][0], pathList(key), boxes[key][1], active('list') && route.id === key, boxes[key][3]);
  root.innerHTML = `<div class="shell">
    <aside class="sidebar" id="sidebar">
      <a href="#home" class="brand" aria-label="업무 대시보드">${brand()}</a>
      <a href="#new" class="side-new">${icon('plus')} 새 기안</a>
      <nav aria-label="주 메뉴">
        ${nav('업무 대시보드', '#home', 'home', active('home'))}
        <p class="nav-label">결재할 문서</p>${['inbox', 'upcoming', 'review', 'done'].map(box).join('')}
        <p class="nav-label">내 문서</p>${['progress', 'drafts', 'mine'].map(box).join('')}
        <p class="nav-label">문서함</p>${['reference', 'department', 'archive', 'all'].map(box).join('')}
        ${nav('문서대장', '#registers', 'book', active('registers'), isRole('admin', 'clerk') ? 'dispatch' : '')}
        <p class="nav-label">업무 관리</p>${nav('회계', '#finance', 'wallet', active('finance'))}${nav('인사·휴가', '#hr', 'people', active('hr'))}${nav('부재 달력', '#calendar', 'calendar', active('calendar'))}
        <p class="nav-label">설정</p>${nav('내 설정', '#my', 'user', active('my'))}${when(isRole('admin'), nav('관리자 설정', '#admin', 'gear', active('admin')))}
      </nav>
      <div class="local-line"><span></span> ${state.session.demo ? '가상 데이터 체험' : '보관 PC에 연결됨'}${when(state.session.version, ' · v' + esc(state.session.version))}</div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb"><button type="button" class="icon-button mobile-menu" aria-label="메뉴" aria-controls="sidebar" aria-expanded="false">${icon('menu')}</button><span>전자결재</span><span class="crumb-sep">/</span><strong>${esc(title)}</strong></div>
        <div class="top-actions"><span class="top-date">${day(state.session.today)}</span>
          <button class="icon-button bell" type="button" aria-label="알림" aria-expanded="false">${icon('bell')}<b hidden></b></button>
          <button class="account" type="button" aria-expanded="false"><span class="avatar">${esc([...user().name][0])}</span><span><b>${esc(user().name)}</b><small>${esc(user().position)}</small></span><span aria-hidden="true">▾</span></button>
          <div class="account-menu" hidden><small>${esc(user().department)} · ${roles[user().role]}</small><button type="button" data-my>내 설정</button><button type="button" data-password>비밀번호 변경</button><button type="button" data-logout>로그아웃</button></div>
          <div class="notice-menu" hidden></div></div>
      </header>
      <main id="content" class="workspace-content" aria-busy="true"><div class="loading">불러오는 중입니다.</div></main>
    </div></div>`;
  const menuButton = root.querySelector('.mobile-menu');
  menuButton.addEventListener('click', () => menuButton.setAttribute('aria-expanded', root.querySelector('.shell').classList.toggle('show-menu')));
  const [account, menu, bell, noticeMenu] = ['.account', '.account-menu', '.bell', '.notice-menu'].map((name) => root.querySelector(name));
  const toggle = (button, target, other) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    other.hidden = true;
    target.hidden = !target.hidden;
    button.setAttribute('aria-expanded', !target.hidden);
  });
  toggle(account, menu, noticeMenu);
  toggle(bell, noticeMenu, menu);
  root.querySelector('.shell').addEventListener('click', (event) => { if (!event.target.closest('.top-actions')) { menu.hidden = true; noticeMenu.hidden = true; } });
  menu.querySelector('[data-my]').addEventListener('click', () => { location.hash = '#my'; });
  menu.querySelector('[data-password]').addEventListener('click', () => {
    const active = modal('비밀번호 변경', `<form class="dialog-form">${passwordFields}${err}${buttons('변경')}</form>`);
    actionForm(active.querySelector('form'), async (data) => { await changePassword(data); active.close(); });
  });
  menu.querySelector('[data-logout]').addEventListener('click', async () => {
    try {
      await api('/logout', 'POST', {});
      await renderSession();
    } catch (error) { notify(error.message); }
  });
  paintBadges();
  return root.querySelector('#content');
}

function paintBadges() {
  root.querySelectorAll('[data-badge]').forEach((link) => {
    const count = state.counts[link.dataset.badge];
    link.querySelector('.nav-count')?.remove();
    if (count) link.insertAdjacentHTML('beforeend', '<b class="nav-count">' + count + '</b>');
  });
  const { unread, items } = state.notices;
  const badge = root.querySelector('.bell b');
  if (!badge) return;
  badge.hidden = !unread;
  badge.textContent = unread > 99 ? '99+' : unread;
  const menu = root.querySelector('.notice-menu');
  menu.innerHTML = `<div class="notice-head"><strong>알림</strong>${when(unread, '<button type="button" class="text-button">모두 읽음</button>')}</div>` + (items.length ? '<ul>' + items.map((item) =>
    `<li class="${item.read_at ? '' : 'unread'}">${item.document_id ? '<a href="' + href(item.document_id) + '">' : '<span>'}${esc(item.message)}<small>${clock(item.created)}</small>${item.document_id ? '</a>' : '</span>'}</li>`).join('') + '</ul>' : empty('새 알림이 없습니다.'));
  menu.querySelector('.text-button')?.addEventListener('click', async () => {
    try { await api('/notices/read', 'POST', {}); await updateBadges(); } catch (error) { notify(error.message); }
  });
  desktop?.badge?.(state.counts.inbox || 0);
}

async function updateBadges() {
  const [counts, notices] = await Promise.all([api('/counts'), api('/notices')]);
  if (!user()) return;
  Object.assign(state, { counts, notices });
  paintBadges();
}

// 보관 PC가 알려 주는 새 소식을 받는다. 끊기면 브라우저가 알아서 다시 잇는다.
let stream;
let lastNotice = 0;
function listen() {
  if (stream || !user()) return;
  lastNotice = state.notices.items[0]?.id || 0;
  stream = new EventSource('/api/stream');
  stream.onmessage = async () => {
    try {
      const before = lastNotice;
      await updateBadges();
      const fresh = state.notices.items.filter((item) => item.id > before && !item.read_at);
      lastNotice = Math.max(lastNotice, state.notices.items[0]?.id || 0);
      if (fresh.length) announce(fresh);
      if (['home', 'list'].includes(getRoute().page) && !dialog.open && !document.activeElement?.closest('.filters') && !root.querySelector('[data-pick]:checked')) await render(true);
    } catch { /* 다음 알림이나 화면 이동 때 다시 불러온다. */ }
  };
  // 연결이 거절되면 로그인이 끝난 것인지 확인한다. 화면은 그대로 두어 작성 중인 글을 지킨다.
  stream.onerror = () => {
    if (stream?.readyState !== EventSource.CLOSED) return;
    stopListening();
    setTimeout(() => { if (user()) updateBadges().then(listen).catch(() => { if (!relogin.open) setTimeout(listen, 15000); }); }, 3000);
  };
}
function stopListening() { stream?.close(); stream = null; }

// 로그인이 끝나면 지금 화면을 지우지 않고 위에 로그인 창을 띄운다.
const relogin = document.querySelector('#relogin');
function expired() {
  if (relogin.open || !user()) return;
  stopListening();
  const { username, name, id } = user();
  relogin.innerHTML = `<div class="modal-head"><h2>다시 로그인해 주세요</h2></div><form class="dialog-form"><p class="muted">로그인 시간이 지났습니다. 지금 화면과 작성한 내용은 그대로 있습니다.</p><p><b>${esc(name)}</b> (${esc(username)})</p>
    <input type="text" name="username" autocomplete="username" value="${esc(username)}" hidden><label>비밀번호<input name="password" type="password" autocomplete="current-password" required maxlength="128"></label>${err}<div class="form-actions"><button type="button" class="button" data-other>다른 계정으로 로그인</button><button type="submit" class="button primary">로그인</button></div></form>`;
  relogin.querySelector('[data-other]').addEventListener('click', () => { relogin.close(); state.dirty = false; renderSession(); });
  actionForm(relogin.querySelector('form'), async (data) => {
    const session = await api('/login', 'POST', data);
    if (session.actor.id !== id) { location.reload(); return; }
    state.session = session;
    relogin.close();
    if (state.dirty || root.querySelector('#compose')) await updateBadges().then(listen);
    else await render();
  });
  relogin.showModal();
  if ('Notification' in window && Notification.permission === 'granted' && !document.hasFocus()) {
    new Notification('전자결재', { body: '로그인 시간이 지나 결재 알림이 멈췄습니다. 다시 로그인해 주세요.', tag: 'approval-login' }).onclick = () => { window.focus(); desktop?.show?.(); };
  }
}
relogin.addEventListener('cancel', (event) => event.preventDefault());

function announce(fresh) {
  const [first] = fresh;
  const text = first.message + (fresh.length > 1 ? ' 외 ' + (fresh.length - 1) + '건' : '');
  notify(text);
  if (!('Notification' in window) || Notification.permission !== 'granted' || document.hasFocus()) return;
  const notice = new Notification('전자결재', { body: text, tag: 'approval-' + first.id });
  notice.onclick = () => {
    window.focus();
    desktop?.show?.();
    if (first.document_id) location.hash = href(first.document_id);
  };
}

const routes = { home, list, new: compose, edit: compose, document: details, revision: details, finance: financePage, hr: hrPage, registers: registerPage, calendar: calendarPage, my: myPage, admin: adminPage };
const titles = { home: '업무 대시보드', new: '새 기안', edit: '기안 수정', document: '문서 상세', revision: '상신 원본', finance: '회계', hr: '인사·휴가', registers: '문서대장', calendar: '부재 달력', my: '내 설정', admin: '관리자 설정' };

async function render(quiet = false) {
  const sequence = ++state.sequence;
  if (!user()) { stopListening(); state.dirty = false; if (relogin.open) relogin.close(); return auth(); }
  if (user().must_change) return firstPassword();
  if (!quiet && dialog.open) dialog.close();
  const route = getRoute();
  if (!Object.hasOwn(routes, route.page)) { location.hash = '#home'; return undefined; }
  state.dirty = false;
  const title = titles[route.page] || boxes[route.id]?.[0] || '문서함';
  document.title = title + ' · 전자결재';
  try {
    if (!state.catalog) state.catalog = await api('/catalog');
  } catch (error) {
    root.innerHTML = '<main class="initial">' + esc(error.message) + '</main>';
    return undefined;
  }
  if (state.sequence !== sequence) return undefined;
  const scroll = window.scrollY;
  const current = quiet ? root.querySelector('#content') : null;
  const content = current || frame(route, title);
  if (!quiet) window.scrollTo(0, 0);
  updateBadges().then(listen).catch(() => {});
  try {
    await routes[route.page](content, route);
    if (quiet) window.scrollTo(0, scroll);
  } catch (error) {
    if (state.sequence !== sequence) return undefined;
    content.innerHTML = heading('문제를 확인해 주세요', error.message, '<a class="button" href="#home">대시보드로</a>');
  }
  content.setAttribute('aria-busy', 'false');
  sweep();
  return undefined;
}

async function renderSession(quiet = false) {
  try {
    state.session = await api('/session');
    state.catalog = null;
    await render(quiet && Boolean(root.querySelector('#content')));
  } catch (error) {
    root.innerHTML = '<main class="initial"><p>' + esc(error.message) + '</p><p><button class="button" type="button">다시 연결</button></p></main>';
    root.querySelector('button').addEventListener('click', () => renderSession());
  }
}

// 정해진 칸이 아닌 곳에 파일을 떨어뜨려도 화면이 그 파일로 바뀌지 않게 한다.
['dragover', 'drop'].forEach((name) => window.addEventListener(name, (event) => event.preventDefault()));
window.addEventListener('beforeunload', (event) => { if (state.dirty) event.preventDefault(); });
// 메뉴, 알림, 뒤로 가기 가운데 무엇으로 옮기든 쓰던 글이 있으면 한 번 물어본다.
let staying = false;
state.hash = location.hash;
window.addEventListener('hashchange', () => {
  if (staying) { staying = false; return; }
  if (state.dirty && !window.confirm('저장하지 않은 내용이 있습니다. 화면을 옮길까요?')) {
    staying = true;
    location.hash = state.hash;
    return;
  }
  state.dirty = false;
  state.hash = location.hash;
  if (state.session) render();
});
events.addEventListener('expired', expired);
events.addEventListener('refresh', () => render());
events.addEventListener('session', () => renderSession());
renderSession();
