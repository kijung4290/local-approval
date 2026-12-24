import { findDefaults, shrink, unshrink } from '../auto-place.js';
import { categories, customTypes, dateFormats, factTypes, fixedForms, markTypes, retentionLabel, retentions } from '../catalog.js';
import { api, check, err, esc, field, forms, heading, icon, notify, panel, select, state, upload, when } from '../core.js';
import { drawBoxes, openPdf, pdfError, place } from '../pdf-view.js';
import { factSplit, factsSize, pdfBoxes } from '../paper.js';

// 처음 놓을 때의 크기(pt). 온앤쿨서명처럼 한 번 누르면 이 크기로, 끌면 끈 크기로 만든다.
const defaults = { signTable: [198, 62], facts: [268, 62], body: [440, 260], drafter: [150, 18], retention: [70, 18], disclosure: [70, 18], title: [300, 18], textarea: [220, 60], check: [14, 14], sign: [46, 46], authorSign: [46, 46], date: [92, 18], time: [60, 18], number: [60, 18], days: [50, 18], money: [96, 18], signDate: [70, 14], number_mark: [110, 16] };
const inputTypes = ['text', 'textarea', 'date', 'time', 'number', 'money', 'days', 'select', 'check'];
const autoTypes = ['facts', 'number', 'draftDate', 'drafter', 'doneDate', 'retention', 'disclosure', 'title', 'body', 'author', 'department', 'job', 'org', 'copy'];
const signTypes = ['signTable', 'authorSign', 'sign', 'signName', 'signDate'];
const clamp = (value, max) => Math.min(max, Math.max(0, value));
const dated = (item) => item.type === 'date' || ['draftDate', 'doneDate', 'signDate'].includes(item.mark);

let serial = 0;
const makeKey = () => 'k' + (serial += 1);

export async function pdfFormPage(content, route) {
  const source = route.query.id ? forms()[route.query.id] : null;
  if (route.query.id && !source?.pdf) throw new Error('PDF 양식을 찾을 수 없습니다.');
  const back = '<a class="button" href="#admin/forms">양식 목록</a>';
  if (!source && !route.query.file) return uploadStep(content, back);
  return design(content, source, source ? { id: source.pdf.file, sizes: source.pdf.sizes } : state.pdfDraft, back);
}

function uploadStep(content, back) {
  content.innerHTML = heading('PDF로 양식 만들기', '기관에서 쓰던 신청서나 결의서를 PDF로 올리면, 그 모양 그대로 기안하고 결재할 수 있습니다.', back) +
    `<div class="upload-steps"><label class="drop big"><img src="/img/icon-document.svg" alt=""><strong>양식 PDF를 끌어다 놓으세요</strong><span>눌러서 고를 수도 있습니다. 20MB, 20쪽까지</span><input type="file" accept="application/pdf,.pdf"></label>
    ${panel('이렇게 만듭니다', `<ol class="how"><li><b>PDF 올리기</b> 한글·워드 문서는 [PDF로 저장]한 파일을 올립니다.</li><li><b>기본 칸 확인</b> 결재란, 문서번호, 기안일, 기안자, 결재 완료일, 보존기간, 공개 구분, 제목, 본문이 알맞은 자리에 저절로 놓입니다.</li><li><b>칸 고치기</b> 뷰어에서 칸을 옮기거나 지우고, 필요한 입력 칸을 더 놓습니다.</li><li><b>쓰기</b> 직원은 PDF 위에 바로 적고, 결재하면 서명이 제자리에 들어갑니다.</li></ol>`)}</div>${err}`;
  const drop = content.querySelector('.drop');
  const message = content.querySelector('.form-error');
  const send = async (file) => {
    if (!file) return;
    message.textContent = '';
    drop.classList.add('busy');
    try {
      state.pdfDraft = await upload('/admin/forms/file', file, file.name);
      location.hash = '#admin/pdf-form?file=' + state.pdfDraft.id;
    } catch (error) { message.textContent = error.message; } finally { drop.classList.remove('busy'); }
  };
  drop.querySelector('input').addEventListener('change', (event) => send(event.target.files[0]));
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); send(event.dataTransfer.files[0]); });
}

async function design(content, source, file, back) {
  if (!file?.sizes) { location.hash = '#admin/pdf-form'; return; }
  const people = await api('/people');
  const jobs = [...new Set(people.map((person) => person.position))];
  const linkable = Object.entries(forms()).filter(([key, form]) => !form.custom && !fixedForms.includes(key));
  const info = { name: source?.name || (file.filename || '').replace(/\.pdf$/i, ''), base: source?.base || '', category: source?.category || 'general', retention: source?.retention || '5', stamp: source?.pdf.stamp ?? true, room: source?.pdf.room || 0, replace: source?.base ? forms()[source.base].active === false : true };
  const baseFields = () => info.base ? forms()[info.base].fields.filter((item) => item.type !== 'items') : [];
  // 화면에서 다루는 칸 목록. ref가 있으면 연결한 업무의 칸, mark가 있으면 자동·서명 칸이다.
  let items = [];
  if (source) {
    const refs = new Set(baseFields().map((item) => item.id));
    const keys = {};
    items = source.fields.filter((item) => item.box).map((item) => { const key = keys[item.id] = makeKey(); return { ...item, key, ref: refs.has(item.id) ? item.id : '', options: item.options?.join(', ') || '' }; });
    for (const { type, field: from, order, job, rows, named, ...box } of source.pdf.marks) items.push({ key: makeKey(), mark: type, box, field: refs.has(from) ? 'ref:' + from : keys[from], order, job, rows, named, stay: Boolean(source.pdf.room) && box.page === 1 && box.y < 0.1 && ['signTable', 'facts'].includes(type) });
  }
  // '다른 칸 값 다시 쓰기'가 가리키는 칸. 연결한 업무의 칸은 PDF에 놓지 않았어도 쓸 수 있다.
  const sources = () => [...baseFields().map((item) => ({ ...item, value: 'ref:' + item.id })), ...items.filter((item) => !item.mark && !item.ref).map((item) => ({ ...item, value: item.key }))];
  const sourceOf = (value) => sources().find((item) => item.value === value);
  let tool = { type: 'text' };
  let selected = '';
  let sample = false;
  content.innerHTML = heading(source ? 'PDF 양식 고치기' : 'PDF 양식 만들기', '칸 종류를 고르고 PDF 위를 끌어 자리를 정하세요. 놓은 칸은 끌어서 옮기고, 모서리를 끌어 크기를 바꿉니다.', back) +
    `<div class="designer"><div class="designer-main"><div class="panel palette" role="toolbar" aria-label="놓을 칸 고르기"></div><div class="panel" id="stage"></div></div>
    <aside class="designer-side"><section class="panel" id="props"></section>
      <section class="panel"><div class="panel-head"><h2>양식 정보</h2></div><div class="panel-fields" id="info">${field('name', '양식 이름', info.name, { required: true, max: 40 })}
        ${select('base', '처리할 업무', [['', '문서로만 보관'], ...linkable.map(([key, form]) => [key, categories[form.category].name + ' · ' + form.name])], info.base)}<p class="muted" id="base-note"></p>
        <div class="field-grid">${select('category', '업무 구분', Object.entries(categories).map(([key, item]) => [key, item.name]), info.category)}${select('retention', '보존기간', retentions.map((value) => [value, retentionLabel(value)]), info.retention)}</div>
        <div id="replace">${check('replace', '기본 양식 대신 사용', info.replace, '새 기안에서 기본 양식을 숨기고 이 PDF 양식을 보여 줍니다.')}</div>${check('stamp', '맨 아래에 문서번호와 확인값 넣기', info.stamp)}${check('room', '첫 쪽을 조금 줄여 위쪽에 자리 만들기', info.room, '결재란이나 문서 정보표를 놓을 빈 자리가 없을 때 씁니다.')}
        ${err}<button type="button" class="button primary" id="save">양식 저장</button></div></section>
      <section class="panel"><div class="panel-head"><h2>놓은 칸</h2><span class="muted" id="count"></span></div><ol class="placed"></ol></section></aside></div>`;
  const find = (selector) => content.querySelector(selector);
  const stage = find('#stage');
  let viewer;
  try { viewer = await openPdf(stage, '/api/forms/file/' + file.id, { note: '<button type="button" class="button small" id="sample" aria-pressed="false">예시 값으로 보기</button><button type="button" class="button small" id="basics">기본 칸 다시 놓기</button><span class="muted" id="basics-note" role="status"></span>' }); } catch (error) { pdfError(stage, error); return; }
  const now = () => items.find((item) => item.key === selected);
  const nameOf = (item) => item.mark ? markTypes[item.mark] + (['sign', 'signName', 'signDate'].includes(item.mark) ? ' · ' + (item.job || (item.order || 1) + '번째 결재자') : item.mark === 'copy' ? ' · ' + (sourceOf(item.field)?.label || '선택 안 함') : '') : item.label || customTypes[item.type];

  function paintPalette() {
    const chip = (attributes, label, on, done) => `<button type="button" class="chip${on ? ' active' : ''}${done ? ' done' : ''}" ${attributes} aria-pressed="${on}">${done ? icon('check') : ''}${esc(label)}</button>`;
    const group = (title, html) => `<div class="palette-group"><b>${title}</b><div class="chips">${html}</div></div>`;
    find('.palette').innerHTML = (baseFields().length ? group(esc(forms()[info.base].name) + ' 칸', baseFields().map((item) => chip('data-ref="' + item.id + '"', item.label + (item.required ? ' *' : ''), tool.ref === item.id, items.some((row) => row.ref === item.id))).join('')) : '') +
      group('적는 칸', inputTypes.map((type) => chip('data-type="' + type + '"', customTypes[type], !tool.mark && !tool.ref && tool.type === type)).join('')) +
      group('자동으로 채워지는 칸', autoTypes.map((mark) => chip('data-mark="' + mark + '"', markTypes[mark], tool.mark === mark)).join('')) +
      group('서명 칸', signTypes.map((mark) => chip('data-mark="' + mark + '"', markTypes[mark], tool.mark === mark)).join(''));
  }

  function paintBoxes() {
    viewer.pages.forEach(({ layer }) => { layer.querySelectorAll('.slot').forEach((node) => node.remove()); layer.classList.toggle('drawing', !sample); });
    if (sample) { drawBoxes(viewer, pdfBoxes(sampleDoc(), { org: state.session.org, info: {} }, () => '')); return; }
    drawBoxes(viewer, []);
    items.forEach((item) => {
      if (!item.box) return;
      const node = document.createElement('div');
      node.className = 'slot ' + (item.mark ? signTypes.includes(item.mark) ? 'slot-sign' : 'slot-auto' : 'slot-input') + (item.key === selected ? ' selected' : '');
      node.dataset.key = item.key;
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.setAttribute('aria-label', nameOf(item) + ' 칸. 화살표로 옮기고 Delete로 지웁니다.');
      node.innerHTML = '<span>' + esc(nameOf(item)) + '</span><i class="grip" aria-hidden="true"></i>';
      viewer.layer(item.box.page).append(place(node, { ...item.box, size: undefined }));
    });
  }

  function paintList() {
    find('#count').textContent = items.length + '개';
    find('.placed').innerHTML = items.map((item) => `<li class="${item.key === selected ? 'selected' : ''}"><button type="button" data-key="${item.key}">${esc(nameOf(item))}<small>${item.mark ? (signTypes.includes(item.mark) ? '서명' : '자동') : customTypes[item.type] || '업무 칸'} · ${item.box.page}쪽</small></button><button type="button" class="text-button" data-remove="${item.key}" aria-label="${esc(nameOf(item))} 칸 지우기">×</button></li>`).join('') || '<li class="muted">PDF 위를 끌어 첫 칸을 놓아 보세요.</li>';
    find('#base-note').textContent = info.base ? '이 양식으로 결재하면 ' + forms()[info.base].name + '과 똑같이 처리됩니다. PDF에 놓지 않은 칸은 기안할 때 PDF 위쪽에 따로 나옵니다.' : '휴가신청·지출결의처럼 대장이나 예산에 반영할 양식이면 업무를 골라 주세요.';
    find('#replace').hidden = !info.base;
    content.querySelector('[name=category]').disabled = Boolean(info.base);
  }

  function paintProps() {
    const item = now();
    const box = find('#props');
    if (!item) { box.innerHTML = '<div class="panel-head"><h2>고른 칸</h2></div><p class="panel-note muted">놓은 칸을 누르면 여기에서 이름, 글자 크기, 맞춤을 정할 수 있습니다.</p>'; return; }
    const who = item.job ? 'job:' + item.job : 'order:' + (item.order || 1);
    box.innerHTML = `<div class="panel-head"><h2>고른 칸</h2><button type="button" class="text-button" data-remove="${item.key}">지우기</button></div><div class="panel-fields">
      ${item.mark ? '<strong>' + markTypes[item.mark] + '</strong>' : item.ref ? '<strong>' + esc(item.label) + '</strong>' : field('label', '칸 이름', item.label, { required: true, max: 40 })}
      ${when(!item.mark && !item.ref, select('type', '종류', inputTypes.map((type) => [type, customTypes[type]]), item.type))}
      ${when(item.type === 'select' && !item.ref, field('options', '고를 항목 (쉼표로 구분)', item.options, { placeholder: '예: 방문, 우편' }))}
      ${when(!item.mark && !item.ref && item.type !== 'check', check('required', '꼭 적어야 하는 칸', item.required))}
      ${when(['sign', 'signName', 'signDate'].includes(item.mark), select('who', '누구의 칸인가요', [...jobs.map((job) => ['job:' + job, job]), ...[1, 2, 3, 4, 5, 6].map((order) => ['order:' + order, order + '번째 결재자'])], who) + '<p class="muted">직위로 정하면 결재선에서 그 직위인 사람의 서명이 들어갑니다. 전결로 생략된 칸은 비워 둡니다.</p>')}
      ${when(item.mark === 'facts', '<div class="fact-rows"><span class="label">표에 넣을 항목</span>' + Object.entries(factTypes).map(([key, label]) => check('row-' + key, label, item.rows?.includes(key))).join('') + '</div><button type="button" class="button small" id="split">항목을 낱개 칸으로 나누기</button>')}
      ${when(item.mark === 'body', '<p class="muted">기안할 때 쓴 본문이 들어갑니다. 칸보다 길면 뒤쪽 확인표에 싣습니다.</p>')}
      ${when(item.mark && Object.hasOwn(factTypes, item.mark), check('named', '항목 이름도 함께 적기', item.named, '서식에 이름이 인쇄되어 있지 않을 때 씁니다.'))}
      ${when(item.mark === 'copy', select('field', '어떤 칸의 값을 쓸까요', [['', '선택해 주세요'], ...sources().map((row) => [row.value, row.label])], item.field))}
      ${when(dated(item) || (item.mark === 'copy' && sourceOf(item.field)?.type === 'date'), select('format', '날짜 모양', Object.entries(dateFormats), item.box.format || 'dot'))}
      ${when(item.mark === 'signTable', '<p class="muted">결재선에 맞춰 칸 수가 정해지고, 결재할 때마다 도장과 날짜가 들어갑니다.</p>')}
      ${when(item.mark === 'signTable', select('align', '맞춤', [['right', '오른쪽'], ['center', '가운데'], ['left', '왼쪽']], item.box.align))}
      ${when(!['sign', 'authorSign', 'signTable', 'facts'].includes(item.mark), '<div class="field-grid">' + select('size', '글자 크기', [7, 8, 9, 10, 11, 12, 14, 16, 18, 20].map((size) => [size, size + 'pt']), item.box.size) + select('align', '맞춤', [['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']], item.box.align) + '</div>')}</div>`;
  }
  const paint = () => { paintPalette(); paintBoxes(); paintList(); paintProps(); };
  const pick = (key) => { selected = key; paintBoxes(); paintList(); paintProps(); };
  const touch = () => { state.dirty = true; };
  function remove(key) {
    items = items.filter((item) => item.key !== key && item.field !== key);
    if (selected === key) selected = '';
    touch();
    paint();
  }

  function add(page, box) {
    const base = tool.ref && baseFields().find((item) => item.id === tool.ref);
    const size = { size: 10, align: tool.mark === 'signTable' ? 'right' : ['title', 'body', 'facts'].includes(tool.mark) || base || !tool.mark ? 'left' : 'center', format: 'dot' };
    const key = makeKey();
    if (tool.mark) items.push({ key, mark: tool.mark, order: tool.mark.startsWith('sign') ? 1 + items.filter((item) => item.mark === tool.mark).length : undefined, field: '', rows: tool.mark === 'facts' ? Object.keys(factTypes) : undefined, box: { page, ...box, ...size } });
    else if (base) {
      items = items.filter((item) => item.ref !== base.id);
      items.push({ ...base, options: '', key, ref: base.id, box: { page, ...box, ...size } });
      // 업무 칸은 아직 놓지 않은 다음 칸으로 넘어가 이어서 놓기 쉽게 한다.
      const next = baseFields().find((item) => !items.some((row) => row.ref === item.id));
      tool = next ? { ref: next.id, type: next.type } : { type: 'text' };
    } else items.push({ key, label: customTypes[tool.type] + ' ' + (1 + items.filter((item) => item.type === tool.type && !item.ref).length), type: tool.type, required: false, options: '', box: { page, ...box, ...size } });
    selected = key;
    touch();
    paint();
  }

  // 놓기·옮기기·크기 바꾸기. 마우스·펜·손가락을 한 가지 방식으로 다룬다.
  viewer.pages.forEach(({ layer, number, width, height }) => layer.addEventListener('pointerdown', (event) => {
    if (sample || event.button) return;
    const area = layer.getBoundingClientRect();
    const at = (move) => [clamp((move.clientX - area.left) / area.width, 1), clamp((move.clientY - area.top) / area.height, 1)];
    const slot = event.target.closest('.slot');
    const start = at(event);
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    let finish;
    let follow;
    if (slot) {
      pick(slot.dataset.key);
      const item = now();
      const node = layer.querySelector('.slot.selected');
      node.focus({ preventScroll: true });
      const from = { ...item.box };
      const sizing = event.target.classList.contains('grip');
      follow = (move) => {
        const [x, y] = at(move);
        if (sizing) Object.assign(item.box, { w: Math.max(6 / width, Math.min(1 - from.x, from.w + x - start[0])), h: Math.max(6 / height, Math.min(1 - from.y, from.h + y - start[1])) });
        else Object.assign(item.box, { x: clamp(from.x + x - start[0], 1 - from.w), y: clamp(from.y + y - start[1], 1 - from.h) });
        place(node, { ...item.box, size: undefined });
        touch();
      };
      finish = () => {};
    } else {
      const ghost = document.createElement('div');
      ghost.className = 'ghost';
      layer.append(ghost);
      let end = start;
      const rect = () => ({ x: Math.min(start[0], end[0]), y: Math.min(start[1], end[1]), w: Math.abs(end[0] - start[0]), h: Math.abs(end[1] - start[1]) });
      follow = (move) => { end = at(move); place(ghost, rect()); };
      finish = () => {
        ghost.remove();
        let box = rect();
        if (box.w * width < 9 && box.h * height < 9) {
          const [w, h] = defaults[tool.mark === 'number' ? 'number_mark' : tool.mark || tool.type] || [130, 18];
          box = { w: Math.min(1, w / width), h: Math.min(1, h / height) };
          Object.assign(box, { x: clamp(start[0] - box.w / 2, 1 - box.w), y: clamp(start[1] - box.h / 2, 1 - box.h) });
        }
        add(number, { ...box, w: Math.max(box.w, 6 / width), h: Math.max(box.h, 6 / height) });
      };
    }
    const stop = () => {
      layer.removeEventListener('pointermove', follow);
      layer.removeEventListener('pointerup', stop);
      layer.removeEventListener('pointercancel', stop);
      finish();
    };
    layer.addEventListener('pointermove', follow);
    layer.addEventListener('pointerup', stop);
    layer.addEventListener('pointercancel', stop);
  }));
  stage.addEventListener('keydown', (event) => {
    const slot = event.target.closest('.slot');
    if (!slot) return;
    const item = items.find((row) => row.key === slot.dataset.key);
    const { width, height } = viewer.pages[item.box.page - 1];
    const step = event.shiftKey ? 8 : 1;
    const shift = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (shift) Object.assign(item.box, { x: clamp(item.box.x + shift[0] / width, 1 - item.box.w), y: clamp(item.box.y + shift[1] / height, 1 - item.box.h) });
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(item.key); return; } else if (event.key === 'Enter') { pick(item.key); return; } else return;
    event.preventDefault();
    touch();
    pick(item.key);
    stage.querySelector('.slot.selected').focus({ preventScroll: true });
  });

  find('.palette').addEventListener('click', (event) => {
    const chosen = event.target.closest('.chip')?.dataset;
    if (!chosen) return;
    tool = chosen.ref ? { ref: chosen.ref, type: baseFields().find((item) => item.id === chosen.ref).type } : chosen.mark ? { mark: chosen.mark } : { type: chosen.type };
    paintPalette();
  });
  content.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove], .placed [data-key]');
    if (!button) return;
    if (button.dataset.remove) { remove(button.dataset.remove); return; }
    pick(button.dataset.key);
    stage.querySelector('.slot.selected')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  find('#props').addEventListener('input', (event) => {
    const item = now();
    const { name, value, checked } = event.target;
    if (!item || !name) return;
    if (name.startsWith('row-')) {
      // 줄 수가 바뀌면 칸의 높이도 표에 맞춘다.
      const before = factsSize(item.rows).h;
      const next = Object.keys(factTypes).filter((key) => key === name.slice(4) ? checked : item.rows.includes(key));
      if (!next.length) { event.target.checked = true; notify('항목을 하나 이상 남겨 주세요. 표가 필요 없으면 칸을 지우세요.'); return; }
      item.box.h = Math.min(1 - item.box.y, item.box.h * factsSize(next).h / before);
      item.rows = next;
    } else if (['size', 'align', 'format'].includes(name)) item.box[name] = name === 'size' ? Number(value) : value;
    else if (name === 'who') { const [kind, who] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)]; Object.assign(item, kind === 'job' ? { job: who, order: undefined } : { order: Number(who), job: undefined }); } else item[name] = ['required', 'named'].includes(name) ? checked : value;
    touch();
    paintBoxes();
    paintList();
    if (['type', 'field'].includes(name)) paintProps();
  });
  find('#info').addEventListener('input', (event) => {
    const { name, value, type, checked } = event.target;
    if (!name) return;
    if (name === 'room') { moveRoom(checked); touch(); paint(); return; }
    info[name] = type === 'checkbox' ? checked : value;
    touch();
    if (name !== 'base') return;
    items = items.filter((item) => !item.ref && !String(item.field || '').startsWith('ref:'));
    if (info.base) {
      Object.assign(info, { category: forms()[info.base].category, retention: forms()[info.base].retention });
      content.querySelector('[name=category]').value = info.category;
      content.querySelector('[name=retention]').value = info.retention;
      const [first] = baseFields();
      tool = { ref: first.id, type: first.type };
    } else tool = { type: 'text' };
    selected = '';
    paint();
  });
  // 첫 쪽을 줄이거나 되돌리면, 서식에 맞춰 놓은 칸도 함께 옮긴다. 위쪽 빈 띠에 있는 칸은 그대로 둔다.
  function moveRoom(on) {
    info.room = on ? 1 : 0;
    viewer.setRoom(info.room);
    const fix = (value, size) => Math.min(Math.max(0, value), 1 - size);
    items.filter((item) => item.box?.page === 1).forEach((item) => {
      if (on) item.stay = ['signTable', 'facts'].includes(item.mark) && item.box.y < 0.1;
      if (item.stay) { if (!on) item.stay = false; return; }
      const box = on ? shrink(item.box) : unshrink(item.box);
      Object.assign(item.box, { w: Math.min(1, box.w), h: Math.min(1, box.h) });
      Object.assign(item.box, { x: fix(box.x, item.box.w), y: fix(box.y, item.box.h) });
    });
    content.querySelector('[name=room]').checked = on;
  }

  // 결재란·문서번호·기안일·기안자·결재 완료일·보존기간·공개 구분·제목·본문을 알맞은 자리에 놓는다.
  async function placeBasics() {
    const note = find('#basics-note');
    note.textContent = 'PDF를 읽고 있습니다.';
    try {
      if (info.room) moveRoom(false);
      const basic = new Set([...Object.keys(factTypes), 'facts', 'body', 'signTable', 'sign', 'authorSign']);
      const others = items.filter((item) => !basic.has(item.mark));
      const made = await findDefaults(viewer, jobs, others.map((item) => item.box).filter(Boolean));
      if (!stage.isConnected) return;
      items = items.filter((item) => !basic.has(item.mark));
      if (made.room) moveRoom(true);
      items.push(...made.items.map((item) => ({ key: makeKey(), field: '', ...item })));
      selected = '';
      note.textContent = '기본 칸 ' + made.items.length + '개를 놓았습니다. 옮기거나 지우고, 더 필요한 칸을 놓으세요.';
      paint();
    } catch (error) { console.error(error); note.textContent = '기본 칸을 놓지 못했습니다. 아래에서 골라 직접 놓아 주세요.'; }
  }
  find('#basics').addEventListener('click', () => { touch(); placeBasics(); });
  find('#props').addEventListener('click', (event) => {
    if (event.target.id !== 'split') return;
    const item = now();
    const { page, x, y, w, h } = item.box;
    const short = item.rows.filter((key) => key !== 'title');
    const lines = Math.ceil(short.length / 2) + (item.rows.includes('title') ? 1 : 0);
    const cell = (key, at) => key === 'title' ? { x, y: y + h * (lines - 1) / lines, w, h: h / lines } : { x: x + (at % 2) * w * factSplit, y: y + Math.floor(at / 2) * h / lines, w: w * (at % 2 ? 1 - factSplit : factSplit), h: h / lines };
    items = items.filter((row) => row !== item).concat([...short, ...item.rows.filter((key) => key === 'title')].map((key, at) => ({ key: makeKey(), mark: key, field: '', named: true, box: { page, ...cell(key, at), size: 9, align: 'left', format: 'dot' } })));
    selected = '';
    touch();
    paint();
  });
  find('#sample').addEventListener('click', (event) => { sample = !sample; event.currentTarget.setAttribute('aria-pressed', sample); event.currentTarget.textContent = sample ? '칸 고치기' : '예시 값으로 보기'; paintBoxes(); });

  const payload = () => ({
    id: source?.custom, file_id: file.id, name: info.name, base: info.base, category: info.category, retention: info.retention, stamp: info.stamp, room: info.room, replace: info.replace,
    fields: items.filter((item) => !item.mark).map(({ key, ref, label, type, required, options, box }) => ({ key, ref, label, type, required, options, box })),
    marks: items.filter((item) => item.mark).map(({ mark, field: from, order, job, rows, named, box }) => ({ type: mark, field: from, order, job, rows, named, box }))
  });
  // 저장할 때와 같은 규칙으로 예시 문서를 만들어, 실제로 어떻게 찍히는지 미리 본다.
  function sampleDoc() {
    const today = state.session.today;
    const example = { text: '예시 글', textarea: '여러 줄 예시입니다.\n둘째 줄입니다.', date: today, time: '09:00', number: 12, money: 1234000, days: 1, check: 1, budget: 1, person: 1, leave: 1 };
    const placed = new Map(items.filter((item) => item.ref).map((item) => [item.ref, item.box]));
    const shownItems = sources().map((item) => ({ ...item, box: item.value.startsWith('ref:') ? placed.get(item.id) : item.box }));
    const signers = items.filter((item) => item.mark === 'sign');
    return {
      pdf: { sizes: file.sizes, stamp: info.stamp, marks: items.filter((item) => item.mark).map((item) => ({ ...item.box, type: item.mark, field: item.field, order: item.order, job: item.job, rows: item.rows, named: item.named })) },
      formFields: shownItems.map((item) => ({ ...item, id: item.value })), formName: info.name, title: '예시 제목', number: '예시-0001', seal: '', retention: info.retention, disclosure: '비공개', body: '1. 예시 본문입니다.\n2. 기안할 때 쓴 내용이 이 자리에 들어갑니다.',
      fields: Object.assign({ budgetName: '2026 · 211 사업비', targetName: '2026 · 122 관리비', deputyName: '홍길동', leaveName: '연차' }, ...shownItems.map((item) => ({ [item.value]: item.type === 'select' ? (Array.isArray(item.options) ? item.options : String(item.options || '').split(','))[0].trim() : example[item.type] }))),
      author: '김예시', department: '지역팀', author_position: '사원', created: today, submitted: today + 'T01:00:00.000Z', approved: today + 'T02:00:00.000Z', status: 'approved',
      steps: [...(signers.length ? signers : [{ job: '팀장' }, { job: '부장' }, { job: '관장' }]).map((item, index) => ({ seq: index + 1, kind: 'approve', id: index, actor_id: index, job: item.job || '결재자', name: ['이팀장', '박부장', '최관장', '정국장'][index % 4], decision: 'approve', acted: today + 'T02:00:00.000Z', comment: '' }))]
    };
  }
  find('#save').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const message = find('#info .form-error');
    message.textContent = '';
    if (!items.length) { message.textContent = 'PDF 위에 칸을 하나 이상 놓아 주세요.'; return; }
    const lost = items.find((item) => item.mark === 'copy' && !item.field);
    if (lost) { pick(lost.key); message.textContent = '"다른 칸 값 다시 쓰기"에서 어떤 칸을 쓸지 골라 주세요.'; return; }
    button.disabled = true;
    try {
      await api('/admin/forms', 'POST', payload());
      Object.assign(state, { dirty: false, catalog: null, pdfDraft: null });
      notify('PDF 양식을 저장했습니다. 새 기안에서 쓸 수 있습니다.');
      location.hash = '#admin/forms';
    } catch (error) { message.textContent = error.message; message.scrollIntoView({ block: 'nearest' }); } finally { button.disabled = false; }
  });
  viewer.setRoom(info.room);
  paint();
  state.dirty = false;
  // 새로 올린 PDF에는 기본 칸을 먼저 놓아 두고, 고쳐 쓰게 한다.
  if (!source) placeBasics();
}
