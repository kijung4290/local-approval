'use strict';
const view = document.querySelector('#view');
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const call = async (name, value) => { const result = await window.setup[name](value); if (result.error) throw new Error(result.error); return result.value; };
const find = (selector) => view.querySelector(selector);
const head = (title, text) => `<div class="setup-head"><img src="../../public/icon.svg" alt=""><div><h1>${title}</h1><p class="muted">${text}</p></div></div>`;
const check = (id, label, on, hint) => `<label class="check"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span>${label}${hint ? '<small>' + hint + '</small>' : ''}</span></label>`;
const panel = (title, body) => `<section class="panel"><div class="panel-head"><h2>${title}</h2></div><div class="panel-fields">${body}</div></section>`;

// 버튼 하나를 누르면 끝날 때까지 다시 누를 수 없게 하고, 문제는 화면에 바로 보여 준다.
function on(selector, callback) {
  view.querySelectorAll(selector).forEach((button) => button.addEventListener('click', async () => {
    const message = find('.form-error');
    if (message) message.textContent = '';
    button.disabled = true;
    try { await callback(button); } catch (error) { if (message) { message.textContent = error.message; message.scrollIntoView({ block: 'nearest' }); } } finally { button.disabled = false; }
  }));
}

function start(info) {
  view.innerHTML = head('전자결재 시작하기', '이 PC를 어떻게 쓸지 골라 주세요. 나중에 바꿀 수 있습니다.') + `<div class="choices">
    <button class="choice" data-go="new-host"><img src="../../public/img/icon-folder.svg" alt=""><em>기관에 한 대</em><b>결재 자료를 보관하는 PC</b><span>직원 계정과 결재 문서를 이 PC에 저장합니다. 업무 시간에 계속 켜 두는 PC가 좋습니다. 혼자 쓸 때도 이것을 고르세요.</span></button>
    <button class="choice" data-go="join"><img src="../../public/img/icon-people.svg" alt=""><em>직원 PC</em><b>보관 PC에 접속하는 PC</b><span>같은 인터넷망에 있는 보관 PC에 연결해 기안하고 결재합니다. 이 PC에는 문서가 저장되지 않습니다.</span></button></div>
    <p class="form-error" role="alert"></p><div class="more"><button class="text-button" id="demo">가상 자료로 먼저 둘러보기</button><span class="muted">버전 ${esc(info.version)}</span></div>`;
  on('[data-go]', (button) => { location.hash = button.dataset.go; });
  on('#demo', () => call('demo'));
}

function newHost(info) {
  let folder = info.folder;
  let backup = '';
  const paint = () => { find('#folder').textContent = folder; find('#backup').textContent = backup || '사용 안 함'; };
  view.innerHTML = head('보관 PC 만들기', '결재 문서, 첨부파일, 직원 계정을 이 PC에 저장합니다.') + panel('저장할 곳', `<div class="address" id="folder"></div><div class="heading-actions"><button class="button" id="pick-folder">다른 폴더 고르기</button></div><p class="muted">네트워크 드라이브나 클라우드 동기화 폴더는 자료가 깨질 수 있어 쓸 수 없습니다.</p>`) +
    panel('사용 방식', check('lan', '다른 직원 PC에서도 접속하게 하기', true, '같은 인터넷망(공유기)에 있는 PC만 접속할 수 있습니다. 주고받는 내용은 암호화됩니다.') + check('auto', '윈도우를 켤 때 자동으로 실행', true, '보관 PC가 꺼져 있으면 다른 직원이 결재할 수 없습니다.')) +
    panel('쓰던 자료가 있나요?', `<p class="muted">PC를 바꾸는 경우, 이전 보관 PC의 백업 파일을 고르면 그대로 이어서 쓸 수 있습니다.</p><div class="heading-actions"><button class="button" id="pick-backup">백업 파일로 시작</button><span id="backup" class="muted"></span></div>`) +
    '<p class="form-error" role="alert"></p><div class="more"><button class="button" data-back>뒤로</button><button class="button primary" id="make">이 PC를 보관 PC로 쓰기</button></div>';
  paint();
  on('[data-back]', () => { location.hash = 'start'; });
  on('#pick-folder', async () => { folder = await call('folder') || folder; paint(); });
  on('#pick-backup', async () => { backup = await call('backupFile') || ''; paint(); });
  on('#make', () => call('host', { folder, backup, lan: find('#lan').checked, autoStart: find('#auto').checked }));
}

function join() {
  view.innerHTML = head('보관 PC에 연결하기', '같은 인터넷망에 있는 보관 PC를 찾습니다.') + panel('찾은 보관 PC', '<div id="hosts" class="host-list"><p class="muted">찾는 중입니다.</p></div><div><button class="button" id="again">다시 찾기</button></div>') +
    panel('찾지 못할 때', '<p class="muted">보관 PC의 트레이 아이콘 → <b>보관 PC 정보</b>에 나오는 주소를 입력해 주세요. 보관 PC의 방화벽 허용이 필요할 수 있습니다.</p><div class="inline-form"><label>주소<input id="address" placeholder="192.168.0.10"></label><label>포트<input id="port" value="8787" inputmode="numeric"></label><button class="button" id="probe">확인</button></div>') +
    '<div id="confirm"></div><p class="form-error" role="alert"></p><div class="more"><button class="button" data-back>뒤로</button></div>';
  const confirm = (host) => {
    find('#confirm').innerHTML = panel('확인 코드 견주기', `<p><b>${esc(host.org || '보관 PC')}</b> (${esc(host.address)}:${host.port})</p><p>보관 PC의 <b>보관 PC 정보</b> 화면에 나온 코드와 아래 코드가 같은지 확인해 주세요. 다르면 연결하지 마세요.</p><div class="code">${esc(host.code)}</div>${check('auto', '윈도우를 켤 때 자동으로 실행', true, '결재 요청이 오면 바로 알림을 받습니다.')}<div><button class="button primary" id="connect">코드가 같습니다. 연결하기</button></div>`);
    find('#confirm').scrollIntoView({ block: 'nearest' });
    on('#connect', () => call('client', { address: host.address, port: host.port, fingerprint: host.fingerprint, autoStart: find('#auto').checked }));
  };
  const search = async () => {
    find('#hosts').innerHTML = '<p class="muted">찾는 중입니다.</p>';
    const hosts = await call('find');
    find('#hosts').innerHTML = hosts.length ? hosts.map((host, index) => `<button data-host="${index}"><b>${esc(host.org)}</b><small>${esc(host.host)} · ${esc(host.address)}:${host.port}</small><span class="code">${esc(host.code)}</span></button>`).join('') : '<p class="muted">찾은 보관 PC가 없습니다. 보관 PC가 켜져 있는지 확인하고 다시 찾아 주세요.</p>';
    on('[data-host]', (button) => confirm(hosts[Number(button.dataset.host)]));
  };
  on('#again', search);
  on('[data-back]', () => { location.hash = 'start'; });
  on('#probe', async () => confirm(await call('probe', { address: find('#address').value.trim(), port: Number(find('#port').value) })));
  search().catch((error) => { find('.form-error').textContent = error.message; });
}

async function hostInfo(info) {
  const running = info.running;
  if (!running) { view.innerHTML = head('보관 PC 정보', '전자결재가 실행 중이 아닙니다.'); return; }
  const update = { ready: `새 버전 ${info.update.version}이 준비됐습니다. 자리를 비운 사이 자동으로 설치되며, 지금 설치할 수도 있습니다.`, downloading: `새 버전을 내려받고 있습니다. ${info.update.percent}%`, checking: '새 버전을 확인하고 있습니다.', latest: '최신 버전입니다.', error: '업데이트를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.', idle: '새 버전을 자동으로 확인합니다.', off: '설치판에서만 자동 업데이트됩니다.' }[info.update.phase];
  view.innerHTML = head('보관 PC 정보', esc(running.org)) + '<p class="form-error" role="alert"></p>' + (info.lan ? panel('직원 PC 연결 안내', `<ol class="steps"><li>직원 PC에 같은 프로그램을 설치합니다.</li><li><b>보관 PC에 접속하는 PC</b>를 고릅니다.</li><li>목록에서 이 PC를 고르고, 아래 코드와 같은지 확인합니다.</li></ol>
      <div><span class="label">확인 코드</span><div class="code">${esc(running.code)}</div></div><div><span class="label">주소</span>${running.addresses.map((address) => '<div class="address">' + esc(address) + '</div>').join('') || '<div class="muted">연결된 네트워크가 없습니다.</div>'}</div><p class="muted">결재하는 직원은 설치형 앱을 쓰는 것이 안전합니다. 앱은 확인한 보관 PC에만 연결합니다. 지금 다른 PC에서 열어 둔 화면: ${running.watching}개</p><details><summary>설치하지 않은 PC나 휴대폰에서 브라우저로 접속하기</summary><p class="muted">위 주소를 열면 보안 경고가 나옵니다. 경고 화면에서 인증서의 SHA-256 지문이 아래와 같은지 확인한 뒤 계속하세요. 다르면 접속하지 마세요.</p><div class="address">${esc(running.hex)}</div></details>`) +
      panel('방화벽', '<p class="state" id="firewall-state">확인하는 중입니다.</p><p class="muted">다른 PC에서 연결하려면 윈도우 방화벽이 이 프로그램을 허용해야 합니다. 같은 망에서 오는 연결만 허용합니다.</p><div><button class="button" id="firewall">방화벽 허용하기</button></div>') : '') +
    panel('사용 방식', check('lan', '다른 직원 PC에서도 접속하게 하기', info.lan, '바꾸면 전자결재가 잠깐 다시 연결됩니다.') + check('autoStart', '윈도우를 켤 때 자동으로 실행', info.autoStart, info.packaged ? '' : '설치판에서만 바꿀 수 있습니다.') + check('keepAwake', '실행 중에는 PC가 절전에 들어가지 않게 하기', info.keepAwake, '화면은 꺼져도 다른 직원이 계속 결재할 수 있습니다.')) +
    panel('보관과 백업', `<div class="address">${esc(info.folder)}</div><div class="heading-actions"><button class="button" data-open="archive">PDF 보관함</button><button class="button" data-open="backups">백업 폴더</button><button class="button" id="backup-now">지금 백업</button></div><p class="muted">하루 한 번 자동으로 백업해 14일치를 남깁니다. PC 고장에 대비해 외장 디스크 같은 다른 곳에도 백업을 두세요.</p>
      <div class="heading-actions"><button class="button" id="extra">백업을 하나 더 둘 폴더</button><span class="muted">${esc(info.extraBackup) || '지정 안 함'}</span>${info.extraBackup ? '<button class="text-button" id="extra-off">해제</button>' : ''}</div><p class="state good" id="done"></p>`) +
    panel('업데이트', `<p>${esc(update)}</p><p class="muted">지금 버전 ${esc(info.version)}</p>${['ready', 'latest', 'idle', 'error'].includes(info.update.phase) ? '<div><button class="button" id="update">' + (info.update.phase === 'ready' ? '지금 설치하고 다시 시작' : '업데이트 확인') + '</button></div>' : ''}`);
  const firewall = (ready) => { const state = find('#firewall-state'); if (!state) return; state.textContent = ready ? '허용되어 있습니다.' : '아직 허용되지 않았습니다. 직원 PC에서 연결하지 못할 수 있습니다.'; state.className = 'state ' + (ready ? 'good' : 'bad'); find('#firewall').hidden = ready; };
  on('#firewall', async () => firewall(await call('firewall', true)));
  on('[data-open]', (button) => call('open', button.dataset.open));
  on('#backup-now', async () => { find('#done').textContent = await call('backupNow'); });
  on('#extra', async () => { await call('extraBackup'); await paint(); });
  on('#extra-off', async () => { await call('extraBackup', true); await paint(); });
  on('#update', () => call('update'));
  view.querySelectorAll('input[type=checkbox]').forEach((box) => box.addEventListener('change', () => call('option', { name: box.id, value: box.checked }).catch((error) => { box.checked = !box.checked; find('.form-error').textContent = error.message; })));
  if (info.lan) call('firewall').then(firewall).catch(() => {});
}

function offline(info) {
  const host = info.mode === 'host';
  view.innerHTML = head(host ? '결재 자료를 열지 못했습니다' : '보관 PC에 연결할 수 없습니다', esc(host ? info.error : info.saved?.org || '')) + panel(host ? '확인해 주세요' : '자동으로 다시 연결하고 있습니다', host ? `<div class="address">${esc(info.folder)}</div><p class="muted">자료 파일은 지우지 마세요. 폴더를 옮겼다면 원래 자리로 돌려놓고 다시 연결해 주세요. 문제가 계속되면 하루 한 번 만든 백업으로 되살릴 수 있습니다.</p>`
    : `<ol class="steps"><li>보관 PC가 켜져 있고 전자결재가 실행 중인지 확인해 주세요.</li><li>이 PC와 보관 PC가 같은 공유기·인터넷망에 있는지 확인해 주세요.</li><li>보관 PC의 <b>보관 PC 정보</b>에서 방화벽이 허용되어 있는지 확인해 주세요.</li></ol><p class="muted">마지막 주소 ${esc(info.saved?.address)}:${esc(info.saved?.port)}. 주소가 바뀌면 자동으로 찾습니다.</p>`) +
    `<p class="form-error" role="alert"></p><div class="more"><button class="button primary" id="retry">지금 다시 연결</button>${host ? '<button class="button" id="restore">백업으로 되살리기</button><button class="text-button" id="reset">처음 설정으로 돌아가기</button>' : '<button class="button" id="reset">다른 보관 PC 고르기</button>'}</div>`;
  on('#restore', () => call('restore'));
  on('#retry', async () => { if (!await call('retry')) throw new Error(host ? '아직 열지 못했습니다.' : '아직 보관 PC를 찾지 못했습니다.'); });
  on('#reset', () => call('reset'));
}

const views = { start, 'new-host': newHost, join, host: hostInfo, offline };
async function paint() {
  try { await (views[location.hash.slice(1)] || start)(await call('info')); } catch (error) { view.textContent = error.message; }
}
window.addEventListener('hashchange', paint);
window.addEventListener('focus', () => { if (location.hash === '#host') paint(); });
let paintTimer;
window.setup.onChange(() => { if (location.hash === '#host') { clearTimeout(paintTimer); paintTimer = setTimeout(paint, 300); } });
paint();
