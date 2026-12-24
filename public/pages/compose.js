import { bandBoxes, crosses, findBlank } from '../auto-place.js';
import { accesses, categories, defaultAccess, disclosures, factTypes, retentionLabel, retentions, stepKinds } from '../catalog.js';
import { actionForm, api, ask, bigStage, categoryClay, check, clay, departments, err, esc, field, fileBytes, fileSize, forms, formName, heading, href, kind, money, notify, option, panel, personOptions, qs, select, state, upload, user, when } from '../core.js';
import { kindLabels, showFile, viewKind, viewable } from '../file-view.js';
import { factsSize, factsSvg, pdfBoxes, signTableSize, signTableSvg } from '../paper.js';
import { drawBoxes, openPdf, pdfError, place } from '../pdf-view.js';
import { fromDom, fromHtml, fromPlain, toHtml } from '../rich.js';

const move = (list, from, to) => list.splice(to, 0, ...list.splice(from, 1));

// 결재선 만들기: 순서대로 결재하되, 나란히 놓인 협조자는 동시에 검토한다.
export function linePicker(target, people, starting = []) {
  let values = starting.filter((step) => people.some((person) => person.id === step.id)).map(({ id, kind: type }) => ({ id, kind: type }));
  target.innerHTML = `<div class="picker-input"><label><span class="sr-only">직원 선택</span><select data-person></select></label><label class="picker-kind"><span class="sr-only">결재 구분</span><select data-kind>${Object.entries(stepKinds).map(([key, name]) => option(key, name)).join('')}</select></label><button class="button" type="button">추가</button></div><ol class="picker-list"></ol>`;
  const person = target.querySelector('[data-person]');
  const list = target.querySelector('ol');
  const paint = () => {
    target.dispatchEvent(new Event('lines', { bubbles: true }));
    person.innerHTML = personOptions(people.filter((item) => !values.some((step) => step.id === item.id)));
    let stage = 0;
    list.innerHTML = values.map((step, index) => {
      const item = people.find((row) => row.id === step.id);
      const together = step.kind === 'agree' && values[index - 1]?.kind === 'agree';
      if (!together) stage += 1;
      return `<li class="${step.kind}"><span class="picker-name"><b>${stage}</b>${esc(item.name)}<small>${esc(item.position + ' · ' + item.department)}${together ? ' · 동시 협조' : ''}</small></span>
        <span class="picker-actions"><button type="button" data-at="${index}" data-do="kind" aria-label="${esc(item.name)} 결재 구분 바꾸기">${stepKinds[step.kind]}</button><button type="button" data-at="${index}" data-do="up" aria-label="${esc(item.name)} 위로" ${index ? '' : 'disabled'}>↑</button><button type="button" data-at="${index}" data-do="down" aria-label="${esc(item.name)} 아래로" ${index < values.length - 1 ? '' : 'disabled'}>↓</button><button type="button" data-at="${index}" data-do="remove" aria-label="${esc(item.name)} 빼기">빼기</button></span></li>`;
    }).join('');
  };
  target.querySelector('.picker-input button').addEventListener('click', () => {
    if (!person.value) return;
    if (values.length >= 15) { notify('결재선은 15명까지 지정할 수 있습니다.'); return; }
    values.push({ id: Number(person.value), kind: target.querySelector('[data-kind]').value });
    paint();
    person.focus();
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const at = Number(button.dataset.at);
    const act = button.dataset.do;
    if (act === 'remove') values.splice(at, 1);
    if (act === 'up') move(values, at, at - 1);
    if (act === 'down') move(values, at, at + 1);
    if (act === 'kind') values[at].kind = values[at].kind === 'approve' ? 'agree' : 'approve';
    paint();
  });
  paint();
  return { get: () => values.map((step) => ({ ...step })), set(next) { values = next.filter((step) => people.some((item) => item.id === step.id)).map(({ id, kind: type }) => ({ id, kind: type })); paint(); } };
}

// 참조·공람 대상 고르기: 한 명씩 또는 부서 전체를 넣는다.
export function peoplePicker(target, people, starting = []) {
  const values = starting.filter((id) => people.some((person) => person.id === id));
  target.innerHTML = '<div class="picker-input"><label><span class="sr-only">직원 또는 부서 선택</span><select></select></label><button class="button" type="button">추가</button></div><ul class="chip-list"></ul>';
  const box = target.querySelector('select');
  const paint = () => {
    const rest = people.filter((person) => !values.includes(person.id));
    box.innerHTML = personOptions(rest, '', '직원·부서 선택') + (rest.length ? '<optgroup label="부서 전체">' + option('all', '전 직원') + departments(rest).map((name) => option('d:' + name, name + ' 전체')).join('') + '</optgroup>' : '');
    target.querySelector('ul').innerHTML = values.map((id) => { const person = people.find((row) => row.id === id); return `<li>${esc(person.name)} <small>${esc(person.department)}</small><button type="button" data-id="${id}" aria-label="${esc(person.name)} 빼기">×</button></li>`; }).join('');
  };
  target.querySelector('.picker-input button').addEventListener('click', () => {
    const { value } = box;
    if (!value) return;
    const added = value === 'all' ? people : value.startsWith('d:') ? people.filter((person) => person.department === value.slice(2)) : [people.find((person) => person.id === Number(value))];
    added.forEach((person) => { if (!values.includes(person.id)) values.push(person.id); });
    paint();
  });
  target.querySelector('ul').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button) { values.splice(values.indexOf(Number(button.dataset.id)), 1); paint(); }
  });
  paint();
  return () => [...values];
}

// 본문 편집기. 한글·워드·엑셀에서 표를 복사해 붙여 넣을 수 있다.
export function editor(target, model) {
  const tools = [['bold', '<b>가</b>', '굵게'], ['underline', '<u>가</u>', '밑줄'], ['heading', '제목', '소제목'], ['insertUnorderedList', '• 목록', '글머리 목록'], ['insertOrderedList', '1. 목록', '번호 목록'],
    ['justifyLeft', '왼쪽', '왼쪽 맞춤'], ['justifyCenter', '가운데', '가운데 맞춤'], ['justifyRight', '오른쪽', '오른쪽 맞춤'], ['table', '표', '표 넣기'], ['row', '+줄', '아래에 줄 추가'], ['col', '+칸', '오른쪽에 칸 추가'], ['delrow', '−줄', '이 줄 지우기'], ['delcol', '−칸', '이 칸 지우기'], ['undo', '↶', '되돌리기']];
  target.innerHTML = `<div class="editor"><div class="editor-tools" role="toolbar" aria-label="본문 꾸미기">${tools.map(([key, label, title]) => `<button type="button" data-tool="${key}" title="${title}" aria-label="${title}">${label}</button>`).join('')}</div>
    <div class="editor-body rich" contenteditable="true" role="textbox" aria-multiline="true" aria-label="본문" spellcheck="false"></div></div>`;
  const area = target.querySelector('.editor-body');
  area.innerHTML = toHtml(model?.length ? model : fromPlain(''));
  const run = (command, value) => { area.focus(); document.execCommand(command, false, value); };
  document.execCommand('defaultParagraphSeparator', false, 'p');
  // 화면 보안 정책이 정렬용 style을 막으므로, 고른 문단과 칸에 정렬 클래스를 직접 붙인다.
  const align = (value) => {
    area.focus();
    if (!area.querySelector('p,h3,td,th')) document.execCommand('formatBlock', false, 'p');
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    [...area.querySelectorAll('p,h3,td,th,div')].filter((node) => range.intersectsNode(node) && !node.querySelector('p,h3,div,table')).forEach((node) => {
      node.classList.remove('align-center', 'align-right');
      node.removeAttribute('align');
      if (value) node.classList.add('align-' + value);
    });
  };
  const cellNow = () => { const node = window.getSelection()?.anchorNode; const element = node?.nodeType === 1 ? node : node?.parentElement; const cell = element?.closest('td,th'); return cell && area.contains(cell) ? cell : null; };
  const changed = () => { state.dirty = true; };
  const tableTools = {
    row(cell) { const from = cell.parentElement; const row = from.cloneNode(true); [...row.cells].forEach((item) => { item.innerHTML = '<br>'; item.removeAttribute('rowspan'); }); from.after(row); },
    col(cell) { const at = cell.cellIndex; [...cell.closest('table').rows].forEach((row) => { const base = row.cells[Math.min(at, row.cells.length - 1)]; const made = document.createElement(base.tagName); made.innerHTML = '<br>'; base.after(made); }); },
    delrow(cell) { const table = cell.closest('table'); cell.parentElement.remove(); if (!table.rows.length) table.remove(); },
    delcol(cell) { const table = cell.closest('table'); const at = cell.cellIndex; [...table.rows].forEach((row) => row.cells[at]?.remove()); if (![...table.rows].some((row) => row.cells.length)) table.remove(); }
  };
  target.querySelector('.editor-tools').addEventListener('mousedown', (event) => event.preventDefault());
  target.querySelector('.editor-tools').addEventListener('click', (event) => {
    const tool = event.target.closest('button')?.dataset.tool;
    if (!tool) return;
    if (tool === 'heading') run('formatBlock', document.queryCommandValue('formatBlock') === 'h3' ? 'p' : 'h3');
    else if (tool === 'table') run('insertHTML', '<table><tbody><tr>' + '<th><br></th>'.repeat(3) + '</tr>' + ('<tr>' + '<td><br></td>'.repeat(3) + '</tr>').repeat(2) + '</tbody></table><p><br></p>');
    else if (tool.startsWith('justify')) align({ justifyCenter: 'center', justifyRight: 'right' }[tool]);
    else if (Object.hasOwn(tableTools, tool)) {
      const cell = cellNow();
      if (cell) tableTools[tool](cell);
      else notify('표 안의 칸을 먼저 눌러 주세요.');
    } else run(tool);
    changed();
  });
  area.addEventListener('input', changed);
  area.addEventListener('paste', (event) => {
    event.preventDefault();
    const html = event.clipboardData.getData('text/html');
    const text = event.clipboardData.getData('text/plain');
    if (html && !cellNow()) {
      const pasted = fromHtml(html);
      if (pasted.length) { run('insertHTML', toHtml(pasted)); return; }
    }
    run('insertText', text);
  });
  area.addEventListener('drop', (event) => event.preventDefault());
  return { get: () => fromDom(area, true), set: (next) => { area.innerHTML = toHtml(next); } };
}

// 품목 내역표. 엑셀에서 여러 줄을 복사해 적요 칸에 붙여 넣으면 줄이 나뉘어 들어간다.
function itemsEditor(target, starting, onTotal) {
  let rows = (starting || []).map((row) => ({ ...row }));
  const blank = () => ({ name: '', spec: '', qty: 1, price: '' });
  const number = (value) => Number(String(value ?? '').replace(/[,\s원]/g, '')) || 0;
  const total = () => rows.reduce((sum, row) => sum + Math.round((number(row.qty) || 1) * number(row.price)), 0);
  const sums = () => {
    target.querySelectorAll('[data-sum]').forEach((cell) => { const row = rows[cell.dataset.sum]; cell.textContent = money(Math.round((number(row.qty) || 1) * number(row.price))); });
    if (rows.length) target.querySelector('tfoot td').textContent = money(total());
    onTotal(rows.length ? total() : null);
  };
  const paint = () => {
    const input = (row, index, key, label, extra = '') => `<td><input data-row="${index}" data-key="${key}" value="${esc(row[key])}" aria-label="${index + 1}번째 줄 ${label}" ${extra}></td>`;
    target.innerHTML = (rows.length ? `<div class="table-scroll"><table class="items-table"><thead><tr><th>적요</th><th>규격</th><th>수량</th><th>단가</th><th>금액</th><th><span class="sr-only">삭제</span></th></tr></thead><tbody>${rows.map((row, index) => '<tr>' + input(row, index, 'name', '적요', 'maxlength="100"') + input(row, index, 'spec', '규격', 'maxlength="100"') + input(row, index, 'qty', '수량', 'inputmode="decimal"') + input(row, index, 'price', '단가', 'inputmode="numeric"') +
      `<td class="align-right" data-sum="${index}"></td><td><button type="button" class="text-button" data-remove="${index}" aria-label="${index + 1}번째 줄 삭제">×</button></td></tr>`).join('')}</tbody><tfoot><tr><th colspan="4">합계</th><td class="align-right"></td><td></td></tr></tfoot></table></div>` : '') +
      `<button type="button" class="button" data-add>${rows.length ? '줄 추가' : '내역표 작성'}</button>`;
    sums();
  };
  target.addEventListener('input', (event) => { const { row, key } = event.target.dataset; if (key) { rows[row][key] = event.target.value; state.dirty = true; sums(); } });
  target.addEventListener('paste', (event) => {
    const text = event.clipboardData.getData('text/plain');
    if (event.target.dataset.key !== 'name' || !/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    const pasted = text.trim().split(/\r?\n/).map((line) => line.split('\t').map((cell) => cell.trim())).filter((cells) => cells[0]).slice(0, 60);
    const made = pasted.map(([name, ...cells]) => cells.length >= 3 ? { name, spec: cells[0], qty: number(cells[1]) || 1, price: number(cells[2]) } : cells.length === 2 ? { name, spec: '', qty: number(cells[0]) || 1, price: number(cells[1]) } : { name, spec: '', qty: 1, price: number(cells[0]) });
    rows.splice(Number(event.target.dataset.row), 1, ...made);
    state.dirty = true;
    paint();
  });
  target.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if ('add' in button.dataset) rows.push(blank());
    else rows.splice(Number(button.dataset.remove), 1);
    state.dirty = true;
    paint();
    if ('add' in button.dataset) target.querySelector(`[data-row="${rows.length - 1}"]`)?.focus();
  });
  paint();
  return () => rows.filter((row) => String(row.name).trim() || number(row.price)).map((row) => ({ name: String(row.name), spec: String(row.spec || ''), qty: number(row.qty) || 1, price: number(row.price) }));
}

const budgetKind = (form, id) => { const task = forms()[form].base || form; return task === 'income' ? 'income' : task === 'budgetChange' && id === 'budgetId' ? null : 'expense'; };
function dataField(item, previous, form, sources) {
  const name = 'data_' + item.id;
  const value = previous[item.id] ?? '';
  const label = esc(item.label) + (item.required ? ' <span class="required" title="상신할 때 꼭 필요합니다">*</span>' : '');
  if (item.type === 'items') return `<div class="labelled wide"><span class="label">${label}</span><div data-items="${item.id}"></div></div>`;
  if (item.type === 'check') return `<label class="check"><input type="checkbox" name="${name}" value="1" ${value ? 'checked' : ''}><span>${label}</span></label>`;
  if (item.type === 'textarea') return `<label class="wide"><span>${label}</span><textarea name="${name}" rows="4" maxlength="3000">${esc(value)}</textarea></label>`;
  const choices = {
    select: () => item.options.map((row) => [row, row]),
    budget: () => sources.budgets.filter((row) => !budgetKind(form, item.id) || row.kind === budgetKind(form, item.id)).map((row) => [row.id, `${row.year} · ${row.code} ${row.name} (잔액 ${money(row.initial + row.adjustment - row.used)})`]),
    leave: () => sources.leaves.map((row) => [row.id, `${row.kind} ${row.start} ~ ${row.end} (${row.days}일)`])
  }[item.type];
  if (choices) return `<label><span>${label}</span><select name="${name}">${option('', '선택해 주세요', value)}${choices().map(([key, title]) => option(key, title, value)).join('')}</select></label>`;
  if (item.type === 'person') return `<label><span>${label}</span><select name="${name}">${personOptions(sources.people, value, '지정 안 함')}</select></label>`;
  const types = { money: 'number', number: 'number', days: 'number', date: 'date', time: 'time' };
  return field(name, label, value, { type: types[item.type], step: item.type === 'days' ? '0.5' : undefined, min: { days: 0.5, money: 1, number: 0 }[item.type], max: item.type === 'text' ? 400 : undefined });
}

// PDF 서류 결재: 올린 서류를 바로 뷰어로 보여 주고, 결재선에 맞춘 결재란과 문서 정보표를 빈 자리에 붙인다.
function paperStage(stage, form$, doc, line) {
  const rows = Object.keys(factTypes);
  let file = null;
  let has = Boolean(doc?.pdf);
  let viewer = null;
  let sizes = [];
  // 결재란의 자리는 오른쪽 끝(right)과 위(top)를 기준으로 기억한다. 결재자가 늘면 왼쪽으로 넓어진다.
  let spot = null;
  // 문서 정보표의 자리는 왼쪽 위(x, y)를 기준으로 기억한다. null이면 붙이지 않는다.
  let info = null;
  let room = Boolean(doc?.pdf?.room);
  // 손으로 옮기기 전에는 결재선이 바뀔 때마다 알맞은 자리를 다시 찾는다.
  let auto = false;
  // [위쪽에 자리 만들기]를 직접 켰으면 결재자가 바뀌어도 그 뜻을 따른다.
  let wantRoom = false;
  let [slot, factSlot] = [null, null];
  const pageOf = () => viewer.pages[spot.page - 1];
  const boxOf = () => {
    const { width, height } = pageOf();
    const natural = signTableSize(line().length);
    // 결재자가 많아도 쪽 너비의 90%를 넘지 않게 줄인다. 위쪽 띠에 정보표와 나란히 있으면 그 옆에 들어갈 만큼만 쓴다.
    const beside = info && auto && room ? 0.5 : 0.9;
    const scale = Math.min(spot.scale, width * beside / natural.w);
    const [w, h] = [natural.w * scale / width, natural.h * scale / height];
    return { page: spot.page, w, h, x: Math.min(Math.max(0, spot.right - w), 1 - w), y: Math.min(Math.max(0, spot.top), 1 - h) };
  };
  const factBox = () => {
    const { width, height } = pageOf();
    const natural = factsSize(rows);
    const [w, h] = [Math.min(0.95, natural.w * info.scale / width), natural.h * info.scale / height];
    return { page: spot.page, w, h, x: Math.min(Math.max(0, info.x), 1 - w), y: Math.min(Math.max(0, info.y), 1 - h) };
  };
  const layout = () => {
    if (viewer && spot) return { box: { ...boxOf(), size: 10, align: 'right' }, room, ...(info ? { facts: { ...factBox(), size: 10, align: 'left' } } : {}) };
    if (!doc?.pdf) return undefined;
    const [box, facts] = ['signTable', 'facts'].map((type) => doc.pdf.marks.find((item) => item.type === type));
    return { box, room: Boolean(doc.pdf.room), ...(facts ? { facts } : {}) };
  };

  const makeSlot = (className, label) => {
    const node = document.createElement('div');
    node.className = 'sign-slot ' + className;
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', label + '. 끌거나 화살표 키로 옮깁니다.');
    return node;
  };
  function paint() {
    if (!viewer || !spot) return;
    viewer.setRoom(room ? spot.page : 0);
    const { layer } = pageOf();
    const me = user();
    const values = form$.elements;
    const sample = { author_position: me.position, author: me.name, department: me.department, author_sign: me.sign_id, created: state.session.today, submitted: state.session.today + 'T00:00:00.000Z', status: 'draft', number: doc?.number || '', title: values.title?.value || '', retention: values.retention?.value, disclosure: values.disclosure?.value,
      steps: line().map((step) => ({ id: step.id, kind: step.kind, name: step.person?.name, job: step.person?.position })) };
    if (slot.parentElement !== layer) layer.append(slot);
    slot.innerHTML = signTableSvg(sample, (id) => '/api/images/' + id) + '<i class="grip"></i>';
    place(slot, boxOf());
    if (info) {
      if (factSlot.parentElement !== layer) layer.append(factSlot);
      factSlot.innerHTML = factsSvg(sample, rows).html + '<i class="grip"></i>';
      place(factSlot, factBox());
    } else factSlot.remove();
    stage.querySelector('[data-room]').checked = room;
    stage.querySelector('[data-facts]').checked = Boolean(info);
  }

  // 결재란을 피해 정보표를 놓을 자리. 빈 자리가 없으면 결재란 아래 왼쪽에 둔다.
  async function freeFacts() {
    const page = pageOf();
    const size = factsSize(rows);
    const scale = Math.min(1, page.width * 0.8 / size.w);
    const [w, h] = [size.w * scale / page.width, size.h * scale / page.height];
    const sign = boxOf();
    const spare = await findBlank(page, w, h, { avoid: [sign], sides: ['left', 'right'] });
    return { ...(spare || { x: 0.05, y: Math.min(1 - h, sign.y + sign.h + 0.01) }), scale };
  }

  // 고른 쪽의 빈 자리를 찾고, 없으면 서류를 조금 줄여 위쪽에 자리를 만든다.
  let search = 0;
  async function settle(options = {}) {
    const mine = search += 1;
    const page = viewer.pages[(options.page || spot?.page || 1) - 1];
    const facts = options.facts ?? Boolean(info);
    const count = Math.max(3, line().length);
    const natural = signTableSize(count);
    const scale = Math.min(1, page.width * 0.6 / natural.w);
    const [w, h] = [natural.w * scale / page.width, natural.h * scale / page.height];
    const size = factsSize(rows);
    const factScale = Math.min(1, page.width * 0.8 / size.w);
    const [fw, fh] = [size.w * factScale / page.width, size.h * factScale / page.height];
    const blank = wantRoom ? null : await findBlank(page, w, h);
    const side = blank && facts ? await findBlank(page, fw, fh, { avoid: [{ ...blank, w, h }], sides: ['left', 'right'] }) : null;
    if (mine !== search || !viewer) return;
    auto = true;
    room = !blank || (facts && !side);
    if (room) {
      const band = bandBoxes(page, { signers: count, rows: facts ? rows : null });
      spot = { page: page.number, scale: band.sign.w * page.width / natural.w, right: 0.95, top: band.sign.y };
      info = facts ? { x: band.facts.x, y: band.facts.y, scale: band.facts.w * page.width / size.w } : null;
    } else {
      spot = { page: page.number, scale, right: blank.x + w, top: blank.y };
      info = facts ? { x: side.x, y: side.y, scale: factScale } : null;
    }
    paint();
    const what = facts ? '문서 정보표와 결재란을' : '결재란을';
    stage.querySelector('.paper-note').textContent = wantRoom ? '서류를 조금 줄이고 위쪽에 ' + what + ' 붙였습니다.' : room ? '빈 자리가 없어 ' + page.number + '쪽을 조금 줄이고 위쪽에 ' + what + ' 붙였습니다.' : '빈 자리에 ' + what + ' 붙였습니다. 끌어서 옮길 수 있습니다.';
  }

  async function show(source) {
    [slot, factSlot] = [makeSlot('', '결재란'), makeSlot('fact-slot', '문서 정보표')];
    stage.innerHTML = '<div id="paper-view"></div>';
    try {
      viewer = await openPdf(stage.firstElementChild, source, { note: '<span class="paper-note muted"></span><button type="button" class="button small" data-change>다른 PDF로 바꾸기</button>' });
    } catch (error) { viewer = null; has = false; file = null; empty(error.message); return; }
    sizes = viewer.pages.map(({ width, height }) => ({ w: width, h: height }));
    stage.querySelector('.pdf-bar').insertAdjacentHTML('afterend', `<div class="paper-options">${sizes.length > 1 ? '<label class="check"><span>결재란을 붙일 쪽</span><select data-page>' + sizes.map((_, index) => option(index + 1, index + 1 + '쪽')).join('') + '</select></label>' : ''}<label class="check"><input type="checkbox" data-facts><span>문서 정보표 붙이기 (문서번호·기안일·기안자 등)</span></label><label class="check"><input type="checkbox" data-room><span>서류를 조금 줄여 위쪽에 자리 만들기</span></label><button type="button" class="button small" data-find>빈 자리 다시 찾기</button></div>`);
    stage.querySelector('[data-change]').addEventListener('click', () => { empty(); });
    stage.querySelector('[data-find]').addEventListener('click', () => { state.dirty = true; wantRoom = false; settle(); });
    stage.querySelector('[data-facts]').addEventListener('change', async (event) => {
      state.dirty = true;
      const on = event.target.checked;
      if (auto) { settle({ facts: on }); return; }
      // 결재란을 손으로 옮긴 뒤에는 결재란을 건드리지 않고 정보표만 넣거나 뺀다.
      info = on ? await freeFacts() : null;
      paint();
    });
    stage.querySelector('[data-room]').addEventListener('change', (event) => {
      state.dirty = true;
      wantRoom = event.target.checked;
      if (wantRoom) { settle(); return; }
      room = false;
      auto = false;
      paint();
    });
    stage.querySelector('[data-page]')?.addEventListener('change', async (event) => { await settle({ page: Number(event.target.value) }); pageOf().node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    const saved = !file && doc?.pdf?.marks.find((item) => item.type === 'signTable');
    drag(slot, boxOf, (from, box, dx, dy, sizing) => {
      if (sizing) spot.scale = Math.min(2.2, Math.max(0.5, from.spot.scale * (box.w - dx) / box.w));
      else Object.assign(spot, { right: Math.min(1, Math.max(box.w, from.spot.right + dx)), top: Math.min(1 - box.h, Math.max(0, from.spot.top + dy)) });
    });
    drag(factSlot, factBox, (from, box, dx, dy, sizing) => {
      if (sizing) info.scale = Math.min(2.2, Math.max(0.5, from.info.scale * (box.w + dx) / box.w));
      else Object.assign(info, { x: Math.min(1 - box.w, Math.max(0, from.info.x + dx)), y: Math.min(1 - box.h, Math.max(0, from.info.y + dy)) });
    });
    if (saved) {
      const { width } = viewer.pages[saved.page - 1];
      const facts = doc.pdf.marks.find((item) => item.type === 'facts');
      spot = { page: saved.page, right: saved.x + saved.w, top: saved.y, scale: saved.w * width / signTableSize(doc.steps.length).w };
      info = facts ? { x: facts.x, y: facts.y, scale: facts.w * width / factsSize(rows).w } : null;
      if (stage.querySelector('[data-page]')) stage.querySelector('[data-page]').value = saved.page;
      paint();
    } else { spot = null; await settle({ facts: true }); }
  }

  function drag(node, box, change) {
    const apply = (from, start, dx, dy, sizing) => {
      // 자동 배치에서 벗어나는 순간, 지금 보이는 크기를 그대로 이어받는다.
      if (auto) { spot.scale = boxOf().w * pageOf().width / signTableSize(line().length).w; from.spot.scale = spot.scale; auto = false; }
      change(from, start, dx, dy, sizing);
      place(node, box());
      state.dirty = true;
    };
    const now = () => ({ spot: { ...spot }, info: { ...info } });
    node.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      event.preventDefault();
      node.focus({ preventScroll: true });
      node.setPointerCapture(event.pointerId);
      const area = pageOf().layer.getBoundingClientRect();
      const [from, start, sizing] = [now(), box(), event.target.classList.contains('grip')];
      const move = (next) => apply(from, start, (next.clientX - event.clientX) / area.width, (next.clientY - event.clientY) / area.height, sizing);
      const stop = () => { node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', stop); node.removeEventListener('pointercancel', stop); };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', stop);
      node.addEventListener('pointercancel', stop);
    });
    node.addEventListener('keydown', (event) => {
      const by = event.shiftKey ? 0.02 : 0.003;
      const shift = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[event.key];
      if (!shift) return;
      event.preventDefault();
      apply(now(), box(), ...shift, false);
    });
  }

  function empty(message = '') {
    const limit = state.session.fileLimit.bytes / 1048576;
    stage.innerHTML = `<div class="panel-head"><h2>결재받을 서류</h2>${has ? '<button type="button" class="text-button" data-keep>원래 서류로 돌아가기</button>' : ''}</div><div class="panel-fields"><label class="drop big"><img src="/img/icon-document.svg" alt=""><strong>결재받을 PDF 서류를 끌어다 놓으세요</strong><span>${limit}MB, 200쪽까지. 한글·워드 문서는 PDF로 저장해 올려 주세요.</span><input type="file" accept="application/pdf,.pdf"></label><p class="form-error" role="alert">${esc(message)}</p></div>`;
    const take = async (picked) => {
      if (!picked) return;
      if (picked.size > state.session.fileLimit.bytes) { stage.querySelector('.form-error').textContent = 'PDF는 ' + limit + 'MB 이하로 올려 주세요.'; return; }
      file = picked;
      has = true;
      state.dirty = true;
      if (!form$.elements.title.value.trim()) form$.elements.title.value = picked.name.replace(/\.pdf$/i, '').slice(0, 150);
      await show(new Uint8Array(await picked.arrayBuffer()));
    };
    const drop = stage.querySelector('.drop');
    drop.querySelector('input').addEventListener('change', (event) => { event.stopPropagation(); take(event.target.files[0]); });
    drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); take(event.dataTransfer.files[0]); });
    stage.querySelector('[data-keep]')?.addEventListener('click', async () => show(file ? new Uint8Array(await file.arrayBuffer()) : doc.pdf.url));
  }

  form$.addEventListener('lines', async () => {
    if (viewer && spot && auto) { settle(); return; }
    // 손으로 놓은 결재란이 결재자가 늘어 정보표를 덮게 되면, 정보표를 빈 자리로 옮긴다.
    if (viewer && spot && info && crosses(boxOf(), factBox())) { info = await freeFacts(); if (!stage.querySelector('.paper-note')) return; stage.querySelector('.paper-note').textContent = '결재란이 넓어져 문서 정보표를 옮겼습니다. 자리를 확인해 주세요.'; }
    paint();
  });
  form$.addEventListener('input', (event) => { if (info && ['title', 'retention', 'disclosure'].includes(event.target.name)) paint(); });
  if (has) show(doc.pdf.url); else empty();
  return { layout, pending: () => file, saved: () => { file = null; }, ready: () => Boolean(viewer && spot) };
}

// PDF 위에 입력 칸을 얹는다. 꼭 채울 칸은 노랗게 보이고, [다음 칸]을 누르면 비어 있는 칸으로 옮겨 간다.
async function fillPdf(stage, form$, form, values, key, sources, line, body) {
  const viewer = await openPdf(stage, '/api/forms/file/' + form.pdf.file, { note: '<span class="pdf-progress"></span><button type="button" class="button small accent" data-next>다음 칸</button>' });
  viewer.setRoom(form.pdf.room);
  const inputs = form.fields.filter((item) => item.box).map((item) => {
    const holder = document.createElement('div');
    holder.innerHTML = dataField(item, values, key, sources);
    const input = holder.querySelector('input,select,textarea');
    const node = document.createElement(item.type === 'check' ? 'label' : 'div');
    node.className = 'pdf-input pdf-input-' + item.type + ' align-' + item.box.align;
    input.setAttribute('aria-label', item.label + (item.required ? ' (꼭 적어야 함)' : ''));
    input.title = item.label;
    if (item.type === 'textarea') input.removeAttribute('rows');
    node.append(input);
    if (item.type === 'check') node.insertAdjacentHTML('beforeend', '<span aria-hidden="true">✓</span>');
    viewer.layer(item.box.page).append(place(node, item.box));
    return { item, input, node };
  });
  const empty = () => inputs.filter(({ item, input }) => item.required && !input.value);
  const now = () => Object.fromEntries(form.fields.map((item) => { const input = form$.elements['data_' + item.id]; return [item.id, !input ? '' : input.type === 'checkbox' ? (input.checked ? 1 : '') : ['money', 'number', 'days'].includes(item.type) ? Number(input.value) || '' : input.value]; }));
  const chosen = (id) => { const input = form$.elements['data_' + id]; return input?.selectedIndex > 0 ? input.selectedOptions[0].textContent.replace(/ \(.*$/, '') : ''; };
  function paint() {
    const left = empty();
    inputs.forEach(({ item, node, input }) => node.classList.toggle('needed', item.required && !input.value));
    stage.querySelector('.pdf-progress').textContent = left.length ? '꼭 채울 칸 ' + left.length + '곳' : 'PDF 칸을 모두 채웠습니다';
    stage.querySelector('[data-next]').hidden = !left.length;
    const me = user();
    // 자동 칸과 서명 자리를 미리 보여 준다. 번호와 완료일은 결재가 끝나야 들어간다.
    drawBoxes(viewer, pdfBoxes({
      pdf: { ...form.pdf, stamp: false }, formFields: form.fields.map(({ box, ...item }) => item), fields: { ...now(), budgetName: chosen('budgetId'), targetName: chosen('targetId'), deputyName: chosen('deputyId'), leaveName: chosen('leaveId') },
      title: form$.elements.title.value, rich: body.get(), retention: form$.elements.retention.value, disclosure: form$.elements.disclosure.value, author: me.name, department: me.department, author_position: me.position, created: state.session.today, submitted: state.session.today, author_sign: me.sign_id, status: 'draft',
      steps: line().map((step, index) => ({ seq: index + 1, id: step.id, kind: step.kind, name: step.person?.name, job: step.person?.position }))
    }, { org: state.session.org, info: {} }, (id) => '/api/images/' + id), 'auto');
  }
  stage.querySelector('[data-next]').addEventListener('click', () => { const [next] = empty(); next?.input.scrollIntoView({ block: 'center', behavior: 'smooth' }); next?.input.focus({ preventScroll: true }); });
  form$.addEventListener('input', paint);
  form$.addEventListener('lines', paint);
  paint();
}

// 첨부해서 결재받는 내부기안의 본문. 기안자가 고치기 전에는 고른 종류와 사업에 맞춰 바꿔 준다.
const coverLetter = (type, project) => {
  const name = project.trim() ? '「' + project.trim() + '」 ' : '';
  const [what, end] = { 계획서: ['추진을 위한 계획서를', '검토 후 승인하여 주시기 바랍니다.'], 결과보고서: ['결과보고서를', '검토하여 주시기 바랍니다.'], 정산서: ['정산서를', '검토하여 주시기 바랍니다.'], 제안서: ['제안서를', '검토 후 승인하여 주시기 바랍니다.'], 회의자료: ['회의자료를', '검토하여 주시기 바랍니다.'] }[type] || ['문서를', '검토하여 주시기 바랍니다.'];
  return `1. ${name}${what} 붙임과 같이 보고합니다.\n2. ${end}`;
};

export const formCards = () => Object.entries(categories).map(([category, item]) => panel(item.name, '<div class="form-cards">' + Object.entries(forms()).filter(([, form]) => form.category === category && form.active !== false && !form.paper && !form.attach).map(([key, form]) =>
  `<a href="#new/${key}">${clay(categoryClay[category])}<strong>${esc(form.name)}</strong>${when(form.pdf, '<span class="tag">PDF</span>')}</a>`).join('') + '</div>')).join('');

export async function compose(content, route) {
  const editing = route.page === 'edit';
  // 화면을 켜 둔 사이 관리자가 양식을 바꿨을 수 있으므로, 쓰기 시작할 때마다 새로 받는다.
  state.catalog = await api('/catalog');
  // 고친 양식의 옛 문서를 복사하면 지금 쓰는 새 양식으로 이어 준다.
  let wanted = route.id || '';
  for (let hop = 0; hop < 50 && forms()[wanted]?.active === false; hop += 1) wanted = forms()[wanted].next || forms()[wanted].base || '';
  if (!editing && (!Object.hasOwn(forms(), wanted) || forms()[wanted].active === false)) {
    content.innerHTML = heading('새 기안', '업무에 맞는 문서 양식을 선택하세요. 필요한 양식은 관리자 설정에서 직접 만들 수 있습니다.') +
      '<div class="make-cards">' + when(forms().internal.active !== false, `<section class="make-card attach-card"><img src="/img/icon-document.svg" alt=""><div><strong>계획서·결과보고서 붙여서 결재받기</strong><small>내부기안에 PDF·한글·엑셀 파일을 붙입니다. 결재자는 내려받지 않고 화면에서 바로 읽습니다.</small><div class="chips">${['계획서', '결과보고서', '정산서', '기타'].map((name) => `<a class="chip" href="#new/internal?type=${encodeURIComponent(name)}">${name}</a>`).join('')}</div></div></section>`) +
      when(forms().pdfdoc.active !== false, `<a class="make-card" href="#new/pdfdoc"><img src="/img/icon-approve.svg" alt=""><span><strong>PDF 서류 위에 결재받기</strong><small>PDF 서류에 결재란과 문서 정보표를 붙입니다. 결재할 때마다 그 서류에 도장이 하나씩 찍힙니다.</small></span></a>`) + '</div>' + formCards();
    return;
  }
  const doc = editing ? await api('/documents/' + Number(route.id)) : null;
  if (doc && !doc.canEdit) throw new Error('현재 편집할 수 없는 문서입니다.');
  // 다른 문서를 바탕으로 쓰기: copy는 내용까지 가져오고, from은 품의 내용을 결의서로 옮기고 관련 문서로 잇는다.
  const sourceId = Number(route.query.copy || route.query.from) || 0;
  const source = !editing && sourceId ? await api('/documents/' + sourceId) : null;
  const key = doc?.form || wanted;
  const form = forms()[key];
  const task = form.base || key;
  const [people, budgets, rules, lines, leaves] = await Promise.all([api('/people'), api('/budgets'), api('/rules'), api('/lines'), task === 'leaveCancel' ? api('/leave/mine') : []]);
  const others = people.filter((person) => person.id !== user().id);
  // PDF 양식에 따로 정한 결재선이 없으면 연결한 업무의 결재선을 쓴다. 기본 본문은 PDF에 이미 있는 내용이라 가져오지 않는다.
  const rule = rules[key] || (rules[task] && { ...rules[task], instruction: '' }) || { steps: [], missing: [], instruction: '' };
  const first = doc || (source ? { ...source, title: route.query.copy ? source.title : source.title.replace(/(품의|신청)(서)?$/, '').trim() + ' ' + form.name, steps: route.query.copy ? source.steps : rule.steps, readers: [], links: route.query.from ? [source] : [] } : null);
  // 다른 양식의 값을 옮길 때, 업무 칸은 그대로 옮기고 기관이 만든 칸(f1, f2…)은 이름과 종류가 같을 때만 옮긴다. 번호만 같으면 전혀 다른 칸일 수 있다.
  const carried = source && source.form !== key ? Object.fromEntries(form.fields.flatMap((item) => {
    if (!/^f\d+$/.test(item.id)) return source.fields[item.id] != null ? [[item.id, source.fields[item.id]]] : [];
    const old = source.formFields.find((entry) => entry.label === item.label && entry.type === item.type);
    return old && source.fields[old.id] != null ? [[item.id, source.fields[old.id]]] : [];
  })) : first?.fields;
  const values = { ...carried, ...(task === 'leaveCancel' && route.query.leave ? { leaveId: route.query.leave } : {}) };
  if (form.attach && !first && form.fields[0].options.includes(route.query.type)) values.docKind = route.query.type;
  if ((!first || (route.query.from && !values.date)) && form.fields.some((item) => item.id === 'date')) values.date = state.session.today;
  let docId = doc?.id;
  let updated = doc?.updated;
  let attachments = doc?.attachments || [];
  const files = [];
  const links = (first?.links || []).map((link) => ({ id: link.id, number: link.number, title: link.title }));
  const limit = state.session.fileLimit;
  const folders = state.catalog.folders.filter((item) => item.active || item.id === first?.folder_id);
  const sources = { budgets, leaves, people: others };
  // PDF 양식에 본문 칸이 있으면 본문을 그 칸에 적는다.
  const inBody = form.pdf?.marks.some((item) => item.type === 'body');
  const filesPanel = panel(form.attach ? '결재받을 파일' : '첨부파일', `<div class="panel-fields"><label id="file-drop" class="drop ${form.attach ? 'big' : ''}">${form.attach ? '<img src="/img/icon-folder.svg" alt=""><strong>계획서·결과보고서 파일을 끌어다 놓으세요</strong><span>PDF로 올리면 누구에게나 같은 모양으로 보입니다. 한글·엑셀·워드·그림도 화면에서 바로 볼 수 있습니다.</span>' : '파일을 끌어다 놓거나 눌러서 고르세요'}<input name="files" type="file" multiple accept="${viewable},*/*"></label><small class="muted">파일당 ${limit.bytes / 1048576}MB, 문서당 ${limit.count}개까지. 파일 이름을 누르면 미리 볼 수 있습니다.</small><div id="files-list"></div></div>`);
  content.innerHTML = `${heading(editing ? '기안 수정' : '새 기안', form.name, '<a class="button" href="' + (doc ? href(doc.id) : '#new') + '">' + (doc ? '문서 보기' : '양식 고르기') + '</a>')}
    <form id="compose" novalidate>
      <div class="compose-grid">
        <div class="stack">
          ${when(doc?.status === 'rejected', '<div class="notice rejected"><b>반려된 문서입니다.</b> ' + esc(doc?.steps.find((step) => step.decision === 'reject')?.comment) + '</div>')}
          ${when(form.attach, filesPanel)}
          ${panel('문서 내용', `<div class="panel-fields"><div class="form-meta">${kind(form.category)} <strong>${esc(form.name)}</strong>${check('urgent', '긴급 문서', first?.urgent)}</div>
            ${field('title', '제목', first?.title || '', { required: true, max: 150, placeholder: '문서 제목을 입력해 주세요' })}
            ${when(form.pdf && form.fields.some((item) => !item.box), '<p class="muted">아래는 PDF에 자리가 없는 칸입니다. 적은 내용은 결재 처리에 쓰이고, 확인표로 뒤에 붙습니다.</p>')}<div class="field-grid">${form.fields.filter((item) => !item.box).map((item) => dataField(item, values, key, sources)).join('')}</div>
            ${when(form.paper, select('category', '업무 구분', Object.entries(categories).map(([id, item]) => [id, item.name]), first?.category || 'general') + '<p class="muted">인사를 고르면 결재선·참조자와 인사 담당만 볼 수 있습니다.</p>')}
            ${(form.pdf && !inBody) || form.paper ? `<details class="more-body" ${first?.body ? 'open' : ''}><summary>추가 설명 쓰기 (PDF 뒤 확인표에 들어갑니다)</summary><div id="editor"></div></details>` : '<div class="labelled"><span class="label">본문</span><div id="editor"></div><small class="muted">' + (inBody ? '아래 PDF의 본문 칸에 들어갑니다. 칸보다 길면 뒤쪽 확인표에 싣습니다.' : '한글·워드·엑셀의 표를 복사해 붙여 넣을 수 있습니다.') + '</small></div>'}</div>`)}
          ${when(form.pdf || form.paper, '<section class="panel" id="pdf-stage"></section>')}
          ${when(!form.attach, filesPanel)}
        </div>
        <div class="stack">
          ${panel('결재선', `<div class="panel-fields"><p class="muted">위에서부터 차례로 처리합니다. 나란히 놓인 협조자는 동시에 검토합니다. 마지막은 결재여야 합니다.</p><div id="line-warning"></div><div id="steps"></div>
            <div class="line-tools"><select id="saved-line" aria-label="저장한 결재선"></select><button type="button" class="button" id="save-line">저장</button></div></div>`)}
          ${panel('참조자', '<div class="panel-fields"><p class="muted">상신하면 바로 문서를 볼 수 있습니다.</p><div id="readers"></div></div>')}
          ${panel('관련 문서', '<div class="panel-fields"><p class="muted">연결한 문서는 이 문서의 결재자도 볼 수 있습니다.</p><div class="picker-input"><label><span class="sr-only">완료 문서 검색</span><input id="link-search" placeholder="완료 문서 제목·번호 검색"></label><button type="button" class="button" id="link-find">찾기</button></div><div id="link-results"></div><ul class="chip-list" id="links"></ul></div>')}
          ${panel('보관 정보', `<div class="panel-fields">${select('retention', '보존기간', retentions.map((value) => [value, retentionLabel(value)]), first?.retention || form.retention)}
            ${select('disclosure', '공개 구분', disclosures.map((value) => [value, value]), first?.disclosure || (key === 'outgoing' ? '공개' : '비공개'))}
            ${form.category === 'hr' ? '<p class="muted">인사 문서는 결재선·참조자와 인사 담당만 볼 수 있습니다.</p>' : select('access', '완료 후 열람 범위', Object.entries(accesses), first?.access || defaultAccess(form.category))}
            ${when(folders.length, select('folder_id', '문서철', [['', '지정 안 함'], ...folders.map((item) => [item.id, item.year + ' ' + item.name])], first?.folder_id))}</div>`)}
        </div>
      </div>
      <div class="compose-footer">${err}<div class="form-actions">${when(doc && !doc.revision, '<button class="button danger" type="button" id="remove">삭제</button>')}<button class="button" type="submit" value="save">임시저장</button><button class="button primary" type="submit" value="submit">상신</button></div></div>
    </form>`;
  const find = (selector) => content.querySelector(selector);
  const form$ = find('#compose');
  const letter = () => coverLetter(form$.elements.data_docKind.value, form$.elements.data_project.value);
  const body = editor(find('#editor'), first ? first.rich || fromPlain(first.body) : fromPlain(rule.instruction || form.template || (form.attach ? letter() : '')));
  if (form.attach && !first && !rule.instruction) {
    let auto = JSON.stringify(body.get());
    ['data_docKind', 'data_project'].forEach((name) => form$.elements[name].addEventListener('input', () => {
      if (JSON.stringify(body.get()) !== auto) return;
      body.set(fromPlain(letter()));
      auto = JSON.stringify(body.get());
    }));
  }
  const steps = linePicker(find('#steps'), others, first ? first.steps : rule.steps);
  // 사용 중지된 직원이 결재선에서 빠졌으면, 확인하기 전에는 상신하지 못하게 한다.
  let missing = first ? first.steps.filter((step) => step.id !== user().id && !others.some((person) => person.id === step.id)).map((step) => step.name) : rule.missing || [];
  const paintMissing = () => {
    find('#line-warning').innerHTML = missing.length ? `<div class="notice rejected"><b>${esc(missing.join(', '))}</b> 님은 사용 중지되어 결재선에서 빠졌습니다. 대신할 결재자를 넣었는지 확인해 주세요. <button type="button" class="text-button">확인했습니다</button></div>` : '';
    find('#line-warning button')?.addEventListener('click', () => { missing = []; paintMissing(); });
  };
  paintMissing();
  const readers = peoplePicker(find('#readers'), others, first?.readers?.map((row) => row.id));
  const amountInput = form$.elements.data_amount;
  const itemReaders = Object.fromEntries([...content.querySelectorAll('[data-items]')].map((box) => [box.dataset.items, itemsEditor(box, values[box.dataset.items], (sum) => {
    if (!amountInput) return;
    amountInput.readOnly = sum != null;
    if (sum != null) amountInput.value = sum || '';
  })]));
  form$.addEventListener('input', () => { state.dirty = true; });
  const linePeople = () => steps.get().map((step) => ({ ...step, person: people.find((item) => item.id === step.id) }));
  const paper = form.paper ? paperStage(find('#pdf-stage'), form$, doc, linePeople) : null;
  // PDF를 여는 동안에도 저장 단추가 바로 작동해야 하므로 기다리지 않고 진행한다. 칸이 놓이기 전에는 저장을 막아 적어 둔 값을 지킨다.
  let pdfState = form.pdf ? 'opening' : 'ready';
  if (form.pdf) fillPdf(find('#pdf-stage'), form$, form, values, key, sources, linePeople, body).then(() => { pdfState = 'ready'; }, (error) => { pdfState = 'failed'; if (find('#pdf-stage')) pdfError(find('#pdf-stage'), error); });

  let saved = lines;
  const saveLine = find('#saved-line');
  const paintLines = () => { saveLine.innerHTML = option('', '저장한 결재선 불러오기') + (rule.steps.length ? option('rule', '이 양식의 기본 결재선') : '') + saved.map((item) => option(item.id, item.name)).join(''); };
  paintLines();
  saveLine.addEventListener('change', () => {
    const chosen = saveLine.value === 'rule' ? rule : saved.find((item) => item.id === Number(saveLine.value));
    if (chosen) { steps.set(chosen.steps); missing = chosen.missing || []; paintMissing(); state.dirty = true; }
    saveLine.value = '';
  });
  find('#save-line').addEventListener('click', () => {
    if (!steps.get().length) { notify('결재자를 먼저 지정해 주세요.'); return; }
    ask('결재선 저장', '저장', field('name', '결재선 이름', '', { required: true, max: 40, placeholder: '예: 사업팀 지출' }), async ({ name }) => { saved = await api('/lines', 'POST', { name, steps: steps.get() }); paintLines(); notify('결재선을 저장했습니다.'); });
  });

  const paintLinks = () => { find('#links').innerHTML = links.map((link) => `<li>${esc([link.number, link.title].filter(Boolean).join(' '))}<button type="button" data-id="${link.id}" aria-label="${esc(link.title)} 연결 빼기">×</button></li>`).join(''); };
  paintLinks();
  const searchLinks = async () => {
    const q = find('#link-search').value.trim();
    if (!q) return;
    try {
      const found = (await api('/linkable?' + qs({ q }))).filter((item) => !links.some((link) => link.id === item.id));
      find('#link-results').innerHTML = found.length ? '<ul class="result-list">' + found.map((item) => `<li><button type="button" data-id="${item.id}">${esc(item.title)}<small>${esc([item.number, formName(item.form), item.author].join(' · '))}</small></button></li>`).join('') + '</ul>' : '<p class="muted">찾은 문서가 없습니다.</p>';
      find('#link-results').onclick = (event) => {
        const chosen = found.find((item) => item.id === Number(event.target.closest('button')?.dataset.id));
        if (!chosen) return;
        links.push(chosen);
        find('#link-results').textContent = '';
        state.dirty = true;
        paintLinks();
      };
    } catch (error) { notify(error.message); }
  };
  find('#link-find').addEventListener('click', searchLinks);
  find('#link-search').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); searchLinks(); } });
  find('#links').addEventListener('click', (event) => { const id = Number(event.target.closest('button')?.dataset.id); if (id) { links.splice(links.findIndex((link) => link.id === id), 1); state.dirty = true; paintLinks(); } });

  const fileInput = form$.elements.files;
  const fileList = find('#files-list');
  const paintFiles = () => {
    fileList.innerHTML = [...attachments.map((file) => ({ ...file, saved: true })), ...files.map((file, index) => ({ filename: file.name, bytes: file.size, id: index }))].map((file) =>
      `<div class="file-row"><button type="button" class="file-name" data-look="${file.saved ? 's' : 'q'}${file.id}" aria-label="${esc(file.filename)} 미리 보기"><b class="file-kind kind-${viewKind(file.filename) || 'none'}">${kindLabels[viewKind(file.filename)] || '파일'}</b><span>${esc(file.filename)}</span><small>${fileSize(file.bytes)}${file.saved ? '' : ' · 저장 전'}</small></button><button type="button" class="text-button" data-${file.saved ? 'saved' : 'queued'}="${file.id}">삭제</button></div>`).join('');
  };
  const addFiles = (added) => {
    if (attachments.length + files.length + added.length > limit.count) return notify('첨부파일은 최대 ' + limit.count + '개입니다.');
    if (added.some((file) => !file.size || file.size > limit.bytes)) return notify('파일은 1바이트 이상 ' + limit.bytes / 1048576 + 'MB 이하여야 합니다.');
    files.push(...added);
    form$.querySelector('.compose-footer .form-error').textContent = '';
    state.dirty = true;
    if (form.attach && !form$.elements.title.value.trim() && added.length) form$.elements.title.value = added[0].name.replace(/\.[^.]+$/, '').slice(0, 150);
    return paintFiles();
  };
  fileInput.addEventListener('change', () => { const added = [...fileInput.files]; fileInput.value = ''; addFiles(added); });
  const drop = find('#file-drop');
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); addFiles([...event.dataTransfer.files]); });
  fileList.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || form$.dataset.busy || button.disabled) return;
    if (button.dataset.look) {
      const at = Number(button.dataset.look.slice(1));
      const saved = button.dataset.look[0] === 's' && attachments.find((file) => file.id === at);
      const picked = files[at];
      showFile(bigStage(saved ? saved.filename : picked.name), saved ? saved.filename : picked.name, async () => saved ? fileBytes('/api/documents/' + docId + '/files/' + saved.id) : new Uint8Array(await picked.arrayBuffer()));
      return;
    }
    button.disabled = true;
    try {
      if ('queued' in button.dataset) files.splice(Number(button.dataset.queued), 1);
      else {
        await api('/documents/' + docId + '/files/' + button.dataset.saved, 'DELETE');
        attachments = attachments.filter((file) => file.id !== Number(button.dataset.saved));
      }
      paintFiles();
    } catch (error) { notify(error.message); button.disabled = false; }
  });
  paintFiles();
  find('#remove')?.addEventListener('click', () => ask('임시저장 문서 삭제', '삭제', '<p>이 문서와 첨부파일을 지웁니다. 되돌릴 수 없습니다.</p>', async () => {
    await api('/documents/' + docId, 'DELETE');
    state.dirty = false;
    notify('문서를 삭제했습니다.');
    location.hash = '#list/drafts';
  }));

  state.dirty = false;
  actionForm(form$, async (data, submitter) => {
    if (pdfState === 'opening') throw new Error('PDF 양식을 여는 중입니다. 잠시 뒤 다시 눌러 주세요.');
    if (pdfState === 'failed') throw new Error('PDF 양식을 열지 못해 저장할 수 없습니다. 보관 PC 연결을 확인하고 이 화면을 다시 열어 주세요.');
    if (!data.title.trim()) { form$.elements.title.focus(); throw new Error('제목을 입력해 주세요.'); }
    if (submitter?.value === 'submit' && missing.length) { find('#line-warning').scrollIntoView({ block: 'center' }); throw new Error('사용 중지된 결재자가 빠졌습니다. 결재선을 확인해 주세요.'); }
    if (submitter?.value === 'submit' && paper && !paper.ready()) { find('#pdf-stage').scrollIntoView({ block: 'center' }); throw new Error(paper.pending() ? '서류를 여는 중입니다. 잠시 뒤 다시 눌러 주세요.' : '결재받을 PDF 서류를 올려 주세요.'); }
    if (submitter?.value === 'submit' && form.attach && !attachments.length && !files.length) { find('#file-drop').scrollIntoView({ block: 'center' }); throw new Error('결재받을 파일을 첨부해 주세요.'); }
    const fields = Object.fromEntries(form.fields.map((item) => [item.id, itemReaders[item.id] ? itemReaders[item.id]() : data['data_' + item.id]]));
    const saving = await api('/documents' + (docId ? '/' + docId : ''), docId ? 'PUT' : 'POST', {
      form: key, title: data.title, rich: body.get(), fields, steps: steps.get(), readers: readers(), links: links.map((link) => link.id), updated,
      layout: paper?.layout(), category: data.category, urgent: data.urgent === '1', retention: data.retention, disclosure: data.disclosure, access: data.access, folder_id: data.folder_id || null
    });
    docId = saving.id;
    updated = saving.updated;
    if (!editing) { history.replaceState(null, '', '#edit/' + docId); state.hash = location.hash; }
    if (paper?.pending()) {
      await upload('/documents/' + docId + '/paper', paper.pending(), paper.pending().name);
      paper.saved();
    }
    while (files.length) {
      attachments.push(await upload('/documents/' + docId + '/files', files[0], files[0].name));
      files.shift();
      paintFiles();
    }
    if (submitter?.value === 'submit') {
      await api('/documents/' + docId + '/submit', 'POST', { updated });
      notify('문서를 상신했습니다.');
    } else notify('문서를 저장했습니다.');
    state.dirty = false;
    location.hash = href(docId);
  });
}
