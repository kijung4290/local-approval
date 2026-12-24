import { retentionLabel, sendMethods, stepKinds } from '../catalog.js';
import { actionForm, api, ask, clock, day, empty, err, esc, field, fileSize, formName, heading, href, modal, notify, panel, personOptions, qs, refresh, select, state, status, user, when } from '../core.js';
import { appendixHtml, paperHtml, pdfBoxes } from '../paper.js';
import { drawBoxes, openPdf, pdfError } from '../pdf-view.js';
import { peoplePicker } from './compose.js';
import { passwordField } from './lists.js';

const previewable = /\.(pdf|png|jpe?g|webp|gif)$/i;

function lineView(doc) {
  if (!doc.steps.length) return empty('결재자를 지정하지 않았습니다.');
  const names = { approve: '승인', reject: '반려', skip: '전결로 생략' };
  return `<ol class="approval-line">${doc.steps.map((step) => {
    const current = doc.status === 'pending' && doc.stage === step.stage && !step.decision;
    const label = step.decision === 'approve' && step.kind === 'agree' ? '협조' : step.decision === 'approve' && step.delegated ? '전결' : names[step.decision] || (current ? '처리할 차례' : '예정');
    const proxy = step.actor_id && step.actor_id !== step.id ? '<small class="proxy">대결 ' + esc(step.actor_job + ' ' + step.actor_name) + (step.confirmed ? ' · 사후 확인 ' + clock(step.confirmed) : ' · 사후 확인 전') + '</small>' : '';
    const away = step.away ? '<small class="proxy">부재 중 (' + day(step.away.until) + '까지) · ' + (step.away.deputy ? esc(step.away.deputy) + ' 님이 대결할 수 있습니다' : '대결할 수 있는 직원이 없습니다. 급하면 관리자에게 결재자 변경을 요청하세요') + '</small>' : '';
    return `<li class="${step.decision || (current ? 'active' : '')}"><span class="step-num">${step.stage}</span><div><strong>${esc(step.name)}</strong> <span class="step-kind">${stepKinds[step.kind]}</span><small>${esc(step.department)} · ${esc(step.job)}</small>${proxy}${away}
      ${when(step.acted && step.decision !== 'skip', '<small>' + clock(step.acted) + '</small>')}${when(step.comment, '<p>' + esc(step.comment) + '</p>')}</div><span class="step-state">${label}${when(doc.canReassign && !step.decision, ' <button type="button" class="text-button" data-reassign="' + step.seq + '">변경</button>')}</span></li>`;
  }).join('')}</ol>`;
}

const readerView = (doc) => doc.readers.length ? '<ul class="reader-list">' + doc.readers.map((person) => `<li>${esc(person.name)} <small>${esc(person.department)}${person.kind === 'circulate' ? ' · 공람' : ''} · ${person.read_at ? '확인 ' + clock(person.read_at) : '확인 전'}</small></li>`).join('') + '</ul>'
  : '<p class="panel-note muted">참조·공람 대상이 없습니다.</p>';

function filesView(doc, base) {
  if (!doc.attachments.length) return '';
  const query = doc.via ? { via: doc.via } : {};
  return panel('첨부파일', '<div class="paper-files">' + doc.attachments.map((file) => `<div class="file-row"><span>${esc(file.filename)} <small>${fileSize(file.bytes)}</small></span><span class="file-actions">
    ${when(previewable.test(file.filename), `<button type="button" class="text-button" data-preview="${esc(base + '/files/' + file.id + '?' + qs({ ...query, preview: 1 }))}" data-name="${esc(file.filename)}">미리보기</button>`)}<a class="text-button" href="${esc(base + '/files/' + file.id + (doc.via ? '?' + qs(query) : ''))}" download>내려받기</a></span></div>`).join('') + '</div>');
}

function decisionDialog(doc, action) {
  const { turn } = doc;
  const names = { approve: turn?.kind === 'agree' ? '협조' : '승인', finalize: '전결', reject: '반려', return: '이전 단계로 반려', hold: '보류', recall: '회수' };
  const notes = {
    finalize: '위임전결 규정에 따라 여기서 결재를 마칩니다. 남은 결재자는 생략됩니다.', reject: '기안자에게 돌려보냅니다. 기안자가 고쳐서 다시 올릴 수 있습니다.',
    return: '바로 앞 단계의 결재자에게 돌려보냅니다.', hold: '결재 차례를 그대로 두고, 기안자에게 보류 사유를 알립니다.', recall: '결재를 멈추고 문서를 거둬들입니다. 고쳐서 다시 올릴 수 있습니다.'
  };
  const required = ['reject', 'return', 'hold'].includes(action);
  ask('문서 ' + names[action], names[action], `<p class="muted">${esc(doc.title)}</p>${when(turn?.proxyFor && action !== 'recall', '<div class="notice">' + esc(turn?.proxyFor) + ' 님을 대신해 결재합니다. 문서에 "대결"로 표시됩니다.</div>')}${when(notes[action], '<p>' + notes[action] + '</p>')}
    <label>${required ? '사유' : '의견 (선택)'}<textarea name="comment" rows="4" maxlength="2000" ${required ? 'required' : ''}></textarea></label>${action === 'recall' ? '' : passwordField()}`, async ({ comment, password }) => {
    await api('/documents/' + doc.id + '/action', 'POST', { action, comment, password, revision: doc.revision, stage: doc.stage });
    notify(names[action] + ' 처리했습니다.');
    if (['reject', 'return'].includes(action)) location.hash = '#list/inbox';
    else refresh();
  });
}

export async function details(content, route) {
  if (!/^\d+$/.test(route.id || '')) throw new Error('문서 주소를 확인해 주세요.');
  const snapshot = route.page === 'revision';
  const base = '/api/documents/' + route.id + (snapshot ? '/revisions/' + Number(route.revision) : '');
  const [doc, office] = await Promise.all([api(base.slice(4) + (route.query.via ? '?' + qs({ via: route.query.via }) : '')), api('/office')]);
  const { turn } = doc;
  const action = (name, label, className = '') => `<button class="button ${className}" type="button" data-action="${name}">${label}</button>`;
  const more = [doc.canCopy && !doc.via && `<a class="button" href="#new/${doc.form}?copy=${doc.id}">복사해서 새 기안</a>`, doc.status === 'approved' && doc.base === 'purchase' && !doc.via && `<a class="button" href="#new/expense?from=${doc.id}">지출결의 작성</a>`,
    doc.status === 'approved' && doc.base === 'trip' && doc.author_id === user().id && `<a class="button" href="#new/tripReport?from=${doc.id}">출장복명 작성</a>`].filter(Boolean).join('');
  const controls = `<div class="heading-actions">
    ${when(doc.canEdit, '<a class="button primary" href="#edit/' + doc.id + '">편집·상신</a>')}
    ${when(doc.canRecall, action('recall', '회수'))}
    ${when(turn, action('reject', '반려', 'danger') + when(turn?.canReturn, action('return', '이전 단계로')) + action('hold', '보류') + when(turn?.canFinalize, action('finalize', '전결', 'accent')) + action('approve', turn?.kind === 'agree' ? '협조' : '승인', 'primary'))}
    ${when(doc.canConfirm, '<button class="button primary" type="button" id="confirm">대결 내용 확인</button>')}
    ${when(doc.canCirculate, '<button class="button" type="button" id="circulate">공람</button>')}
    ${when(snapshot, '<a class="button" href="' + href(doc.id) + '">현재 문서</a>')}${when(!snapshot, more)}
    ${state.session.canPdf && !snapshot ? '<button class="button" type="button" id="pdf">인쇄·PDF</button>' : '<button class="button" type="button" id="print">인쇄</button>'}</div>`;
  const dispatch = doc.canSeal ? panel('발송 관리', `<div class="panel-fields"><dl class="plain-list"><div><dt>직인</dt><dd>${doc.dispatch?.sealed ? '날인 ' + clock(doc.dispatch.sealed) + ' · ' + esc(doc.dispatch.sealed_by) : '찍지 않음'}</dd></div><div><dt>발송</dt><dd>${doc.dispatch?.sent ? day(doc.dispatch.sent) + ' · ' + esc(doc.dispatch.method) + (doc.dispatch.note ? ' · ' + esc(doc.dispatch.note) : '') : '발송 전'}</dd></div></dl>
    <div class="heading-actions">${when(!doc.dispatch?.sealed, '<button type="button" class="button" id="seal">직인 찍기</button>')}<button type="button" class="button ${doc.dispatch?.sent ? '' : 'primary'}" id="send">${doc.dispatch?.sent ? '발송 기록 수정' : '발송 처리'}</button></div></div>`) : '';
  const linkRow = (link, via) => link.open === false ? `<div class="file-row muted"><span>${esc(link.title)}</span><small>${esc(link.number)}</small></div>` : `<a class="file-row" href="${href(link.id)}${via ? '?via=' + via : ''}"><span>${esc(link.title)}</span><small>${esc([link.number, formName(link.form)].filter(Boolean).join(' · '))}</small></a>`;
  const related = (doc.links?.length || doc.backlinks?.length) ? panel('관련 문서', '<div class="paper-files">' + (doc.links || []).map((link) => linkRow(link, doc.via || snapshot ? '' : doc.id)).join('') + (doc.backlinks || []).map((link) => linkRow(link)).join('') + '</div>') : '';
  const live = !snapshot && !doc.via;
  const image = (id) => '/api/images/' + id;
  const appendix = doc.pdf ? appendixHtml(doc, office, image) : '';
  content.innerHTML = `${heading(doc.title, [doc.formName, doc.number, snapshot ? doc.revision + '차 상신 원본' : '', doc.via ? '관련 문서로 연결되어 읽기 전용' : ''].filter(Boolean).join(' · '), controls)}
    ${when(doc.held, '<div class="notice held-note"><b>보류 중</b> ' + esc(doc.held) + '</div>')}
    <div class="detail-grid"><div class="stack">${doc.pdf ? '<section class="panel document-pdf" id="pdf-paper"></section>' + when(appendix, '<section class="panel document-paper">' + appendix + '</section>') : '<section class="panel document-paper">' + paperHtml(doc, office, image) + '</section>'}
      ${filesView(doc, base)}
      ${when(live && doc.canComment, panel('의견 나누기', `<ul class="timeline comments">${(doc.comments || []).map((row) => `<li><strong>${esc(row.name)}</strong><time>${clock(row.created)}</time><p>${esc(row.body)}</p></li>`).join('') || '<li class="muted">아직 의견이 없습니다.</li>'}</ul>
        <form class="comment-form" id="comment"><label><span class="sr-only">의견</span><textarea name="body" rows="2" maxlength="2000" required placeholder="문서를 볼 수 있는 사람에게 남길 의견"></textarea></label>${err}<button class="button" type="submit">남기기</button></form>`, '', 'no-print'))}
      ${when(live, panel('처리 이력', '<ul class="timeline">' + doc.events.map((event) => `<li><strong>${esc(event.action)}</strong><time>${clock(event.created)}</time><small>${esc(event.actor_name)}</small>${when(event.detail, '<p>' + esc(event.detail) + '</p>')}</li>`).join('') + '</ul>', '', 'no-print'))}
      ${when(doc.versions?.length, panel('상신 원본', '<div class="paper-files">' + (doc.versions || []).map((entry) => `<a class="file-row" href="#revision/${doc.id}/${entry.revision}"><span>${entry.revision}차 상신 원본</span><small>${clock(entry.created)}</small></a>`).join('') + '</div>', '', 'no-print'))}</div>
      <div class="stack side">${panel('결재선', lineView(doc), snapshot ? '' : status(doc.status))}${dispatch}${panel('참조·공람', readerView(doc))}${related}
      ${when(live, panel('보관 정보', `<dl class="plain-list panel-fields"><div><dt>보존기간</dt><dd>${retentionLabel(doc.retention)}</dd></div><div><dt>공개 구분</dt><dd>${esc(doc.disclosure)}</dd></div>${when(doc.folder, '<div><dt>문서철</dt><dd>' + esc(doc.folder) + '</dd></div>')}</dl>${when(doc.status === 'approved', '<div class="panel-note"><button type="button" class="button" id="verify">위변조 확인</button></div>')}`))}</div></div>`;

  const on = (selector, callback) => content.querySelector(selector)?.addEventListener('click', callback);
  const quick = async (path, message) => { try { await api(path, 'POST', {}); notify(message); refresh(); } catch (error) { notify(error.message); } };
  let opened = null;
  on('#print', async () => { await (await opened)?.drawAll(); window.print(); });
  // 보관 PC가 만든 PDF를 보여 준다. 뷰어 위쪽의 단추로 인쇄하거나, 파일로 내려받는다.
  on('#pdf', async () => {
    const link = base + '/pdf' + (doc.via ? '?via=' + doc.via + '&' : '?');
    const waiting = modal('인쇄·PDF', '<p class="panel-note">결재문서 PDF를 만들고 있습니다. 잠시만 기다려 주세요.</p>');
    try { await api(link.slice(4) + 'prepare=1'); } catch (error) { waiting.querySelector('.panel-note').textContent = error.message; return; }
    if (!waiting.open || !waiting.querySelector('.panel-note')) return;
    modal('인쇄·PDF', `<iframe class="preview" src="${esc(link)}" title="결재문서 PDF"></iframe><div class="dialog-foot"><span class="muted">뷰어 위쪽의 인쇄 단추를 누르거나 파일로 저장하세요.</span><a class="button primary" href="${esc(link)}save=1" download>PDF 내려받기</a></div>`, true);
  });
  if (doc.pdf) {
    const target = content.querySelector('#pdf-paper');
    opened = openPdf(target, doc.pdf.url).then((viewer) => { viewer.setRoom(doc.pdf.room); drawBoxes(viewer, pdfBoxes(doc, office, image)); return viewer; }, (error) => { pdfError(target, error); return null; });
  }
  on('#confirm', () => quick('/documents/' + doc.id + '/confirm', '대결 내용을 확인했습니다.'));
  on('#seal', () => ask('직인 찍기', '찍기', '<p>발신명의 옆에 기관 직인을 찍고, 누가 언제 찍었는지 직인 대장에 남깁니다.</p>', async () => { await api('/documents/' + doc.id + '/seal', 'POST', {}); notify('직인을 찍었습니다.'); refresh(); }));
  on('#send', () => ask('발송 처리', '저장', `<div class="field-grid">${field('date', '발송일', doc.dispatch?.sent || state.session.today, { type: 'date', required: true })}${select('method', '발송 방법', sendMethods.map((item) => [item, item]), doc.dispatch?.method)}</div>${field('note', '메모 (등기번호 등)', doc.dispatch?.note || '', { max: 300 })}`, async (data) => {
    await api('/documents/' + doc.id + '/send', 'POST', data);
    notify('발송 대장에 기록했습니다.');
    refresh();
  }));
  on('#verify', async () => {
    try {
      const { ok, seal } = await api('/documents/' + doc.id + '/verify');
      modal('위변조 확인', `<div class="dialog-form"><div class="notice ${ok === false ? 'rejected' : ''}"><b>${ok === null ? '확인값이 없는 문서입니다.' : ok ? '결재가 끝난 뒤 바뀐 내용이 없습니다.' : '결재가 끝난 뒤 내용이 달라졌습니다. 백업과 비교해 주세요.'}</b></div><p class="muted">${ok === null ? '1.0 이전 판에서 결재한 문서입니다.' : '확인값 ' + esc(seal)}</p></div>`);
    } catch (error) { notify(error.message); }
  });
  on('#circulate', async () => {
    try {
      const people = (await api('/people')).filter((person) => person.id !== user().id && !doc.readers.some((reader) => reader.id === person.id));
      const active = modal('공람 지정', `<form class="dialog-form"><p class="muted">지정한 직원은 이 문서를 볼 수 있고, 열어 본 시각이 남습니다.</p><div id="targets"></div>${err}<div class="form-actions"><button class="button" type="button" data-close>취소</button><button class="button primary" type="submit">공람 보내기</button></div></form>`);
      const chosen = peoplePicker(active.querySelector('#targets'), people);
      actionForm(active.querySelector('form'), async () => { await api('/documents/' + doc.id + '/circulate', 'POST', { users: chosen() }); active.close(); notify('공람 문서로 보냈습니다.'); refresh(); });
    } catch (error) { notify(error.message); }
  });
  content.querySelectorAll('[data-reassign]').forEach((button) => button.addEventListener('click', async () => {
    try {
      const step = doc.steps.find((item) => item.seq === Number(button.dataset.reassign));
      const people = (await api('/people')).filter((person) => person.id !== doc.author_id && !doc.steps.some((item) => item.id === person.id));
      ask('결재자 변경', '변경', `<p class="muted">${esc(step.name)} (${esc(step.job)}) 님의 결재 칸을 다른 직원에게 넘깁니다. 처리 이력에 남습니다.</p><label>새 결재자<select name="user_id" required>${personOptions(people)}</select></label>${field('reason', '변경 사유', '', { required: true, max: 300, placeholder: '예: 휴직, 인사이동' })}`, async (data) => {
        await api('/documents/' + doc.id + '/reassign', 'POST', { ...data, seq: step.seq });
        notify('결재자를 변경했습니다.');
        refresh();
      });
    } catch (error) { notify(error.message); }
  }));
  content.querySelectorAll('[data-preview]').forEach((button) => button.addEventListener('click', () => {
    const image = /\.(png|jpe?g|webp|gif)$/i.test(button.dataset.name);
    modal(button.dataset.name, image ? `<div class="preview"><img src="${esc(button.dataset.preview)}" alt="${esc(button.dataset.name)}"></div>` : `<iframe class="preview" src="${esc(button.dataset.preview)}" title="${esc(button.dataset.name)}"></iframe>`, true);
  }));
  content.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => decisionDialog(doc, button.dataset.action)));
  const commentForm = content.querySelector('#comment');
  if (commentForm) actionForm(commentForm, async (data) => { await api('/documents/' + doc.id + '/comments', 'POST', data); refresh(); });
}
