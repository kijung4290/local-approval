import { stepKinds } from '../catalog.js';
import { actionForm, api, day, err, field, heading, isRole, notify, panel, personOptions, refresh, reload, shell, state, table, upload, user, when, esc } from '../core.js';
import { stamp } from '../paper.js';

// 마우스나 펜으로 서명을 그려 투명한 그림으로 저장한다.
function signaturePad(canvas) {
  const pen = canvas.getContext('2d');
  pen.lineWidth = 4;
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.strokeStyle = '#13212b';
  let drawn = false;
  const at = (event) => { const box = canvas.getBoundingClientRect(); return [(event.clientX - box.left) * canvas.width / box.width, (event.clientY - box.top) * canvas.height / box.height]; };
  canvas.addEventListener('pointerdown', (event) => { canvas.setPointerCapture(event.pointerId); pen.beginPath(); pen.moveTo(...at(event)); drawn = true; });
  canvas.addEventListener('pointermove', (event) => { if (event.buttons) { pen.lineTo(...at(event)); pen.stroke(); } });
  return { clear() { pen.clearRect(0, 0, canvas.width, canvas.height); drawn = false; }, save: () => drawn ? new Promise((resolve) => canvas.toBlob(resolve, 'image/png')) : null };
}

export async function myPage(content) {
  const [people, absences, lines] = await Promise.all([api('/people'), api('/absences'), api('/lines')]);
  const me = user();
  const wide = isRole('admin', 'hr');
  const others = people.filter((person) => person.id !== me.id);
  content.innerHTML = heading('내 설정', '서명, 부재 중 대결자, 자주 쓰는 결재선을 관리하세요.') + `<div class="overview-grid"><div>
    ${panel('부재·대결자', `<form class="panel-fields" id="absence"><p class="muted">기간 동안 내게 온 결재를 대결자가 대신 처리합니다. 돌아온 뒤 <b>대결 확인함</b>에서 내용을 확인할 수 있습니다. 휴가·출장 신청서에 업무 대행자를 적으면 승인과 함께 자동으로 등록됩니다.</p>
      ${when(wide, `<label>부재 직원<select name="user_id">${personOptions(people, me.id)}</select></label>`)}
      <div class="field-grid">${field('start', '시작일', state.session.today, { type: 'date', required: true })}${field('end', '종료일', state.session.today, { type: 'date', required: true })}</div>
      <label>대결자<select name="deputy_id" required>${personOptions(wide ? people : others)}</select></label>${field('reason', '사유 (선택)', '', { max: 100 })}${err}<div><button class="button primary" type="submit">등록</button></div></form>` +
      table(absences, ['부재 직원', '기간', '대결자', '사유', ''], (row) => [esc(row.name), day(row.start) + ' ~ ' + day(row.end), esc(row.deputy), esc(row.reason), row.user_id === me.id || wide ? `<button type="button" class="text-button" data-absence="${row.id}">해제</button>` : ''], '등록된 부재가 없습니다.'))}
    ${panel('저장한 결재선', table(lines, ['이름', '순서', ''], (row) => ['<strong>' + esc(row.name) + '</strong>', row.steps.map((step) => esc(people.find((person) => person.id === step.id)?.name) + (step.kind === 'agree' ? ' <small class="muted">' + stepKinds.agree + '</small>' : '')).join(' → '), `<button type="button" class="text-button" data-line="${row.id}">삭제</button>`], '기안 화면의 결재선 아래에서 저장할 수 있습니다.'))}
    </div><div>
    ${panel('내 서명', `<div class="panel-fields"><div class="sign-now">${me.sign_id ? `<img src="/api/images/${me.sign_id}" alt="등록한 서명">` : stamp(me.name)}<p class="muted">${me.sign_id ? '결재칸에 이 그림이 들어갑니다.' : '서명을 올리지 않으면 이름 도장이 들어갑니다.'}</p></div>
      <div class="labelled"><span class="label">직접 그리기</span><canvas width="560" height="220" class="sign-pad" aria-label="서명 그리는 곳"></canvas></div>
      <div class="heading-actions"><button type="button" class="button primary" id="pad-save">그린 서명 저장</button><button type="button" class="button" id="pad-clear">지우기</button>${when(me.sign_id, '<button type="button" class="button" id="sign-remove">이름 도장으로 되돌리기</button>')}</div>
      <label>서명·도장 그림 올리기<input type="file" id="sign-file" accept="image/png,image/jpeg,image/webp"></label><small class="muted">배경이 투명한 PNG가 가장 깔끔합니다. 512KB 이하.</small></div>`)}
    ${panel('알림', `<div class="panel-fields"><p class="muted">${shell ? '창을 닫아도 작업 표시줄 오른쪽(트레이)에서 계속 실행되며, 결재 요청이 오면 윈도우 알림으로 알려 줍니다.' : '이 브라우저 창을 열어 두면 결재 요청이 올 때 알려 줍니다.'}</p>${when(!shell && 'Notification' in window && Notification.permission === 'default', '<div><button type="button" class="button" id="allow">알림 허용하기</button></div>')}</div>`)}
    </div></div>`;
  const on = (selector, callback) => content.querySelector(selector)?.addEventListener('click', async () => { try { await callback(); } catch (error) { notify(error.message); } });
  actionForm(content.querySelector('#absence'), async (data) => { await api('/absences', 'POST', data); notify('대결자를 등록했습니다.'); refresh(); });
  content.querySelectorAll('[data-absence]').forEach((button) => button.addEventListener('click', async () => { try { await api('/absences/' + button.dataset.absence, 'DELETE'); notify('부재를 해제했습니다.'); refresh(); } catch (error) { notify(error.message); } }));
  content.querySelectorAll('[data-line]').forEach((button) => button.addEventListener('click', async () => { try { await api('/lines/' + button.dataset.line, 'DELETE'); refresh(); } catch (error) { notify(error.message); } }));
  const pad = signaturePad(content.querySelector('canvas'));
  const saved = () => { notify('서명을 저장했습니다.'); reload(); };
  on('#pad-clear', () => pad.clear());
  on('#pad-save', async () => { const image = await pad.save(); if (!image) throw new Error('서명을 먼저 그려 주세요.'); await upload('/sign', image); saved(); });
  on('#sign-remove', async () => { await api('/sign', 'DELETE'); reload(); });
  on('#allow', async () => { await Notification.requestPermission(); refresh(); });
  content.querySelector('#sign-file').addEventListener('change', async (event) => { const [file] = event.target.files; if (!file) return; try { await upload('/sign', file); saved(); } catch (error) { notify(error.message); } });
}
