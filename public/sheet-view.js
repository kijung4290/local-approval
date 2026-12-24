import { libs } from './libs.js';
import { whenGone } from './keep.js';
import { esc } from './paper.js';
import { columnName, openWorkbook } from './xlsx.js';

const step = 400;
const lines = { thin: '1px solid', hair: '1px dotted', dotted: '1px dotted', dashed: '1px dashed', dashDot: '1px dashed', dashDotDot: '1px dashed', medium: '2px solid', mediumDashed: '2px dashed', mediumDashDot: '2px dashed', mediumDashDotDot: '2px dashed', slantDashDot: '2px dashed', thick: '3px solid', double: '3px double' };
// 엑셀은 칸 너비를 '기본 글꼴 숫자 몇 자'로 적는다. 맑은 고딕 11은 8점, 다른 글꼴은 7점쯤이다.
const pen = () => document.createElement('canvas').getContext('2d');
function digitOf({ name, size }) { const ink = pen(); ink.font = size * 4 / 3 + 'px "' + safeFont(name) + '", "Malgun Gothic", sans-serif'; return Math.min(30, Math.max(5, Math.round(ink.measureText('0').width))); }
const pixels = (width, digit) => Math.min(2000, Math.max(0, Math.trunc((256 * width + Math.trunc(128 / digit)) / 256 * digit)));
const safeFont = (name) => name.replace(/["\\;{}<>]/g, '');

const base = `:host{display:block}table{border-collapse:collapse;table-layout:fixed;background:#fff;color:#000;font:11pt/1.25 "Malgun Gothic","맑은 고딕",sans-serif;word-break:break-all}
td,th{padding:0 3px;overflow:hidden;white-space:pre}td.spill{overflow:visible}td.spill span{display:block;overflow:hidden}td.wrap{white-space:pre-wrap}:where(table.grid) td{border:1px inset #e4e7ec}
th{font:500 11px/1.4 Pretendard,"Malgun Gothic",sans-serif;color:#59636f;background:#f1f3f6;border:1px solid #d5dae1;text-align:center;position:sticky;z-index:2}thead th{top:0}tbody th{left:0}thead th:first-child{left:0;z-index:3}
.sheet{position:relative;width:max-content}.sheet img{position:absolute;pointer-events:none}.formula{color:#7a8591;font-style:italic}`;

// 칸 서식을 서식 번호마다 한 번씩만 스타일 규칙으로 만든다. 칸이 수만 개여도 빠르다.
const rule = (style, index) => {
  const { font, border } = style;
  const decoration = [font.underline && 'underline', font.strike && 'line-through'].filter(Boolean).join(' ');
  return `.s${index}{` + [font.bold && 'font-weight:700', font.italic && 'font-style:italic', decoration && 'text-decoration:' + decoration, font.size !== 11 && 'font-size:' + font.size + 'pt', font.color && 'color:' + font.color,
    font.name && `font-family:"${safeFont(font.name)}","Malgun Gothic",sans-serif`, style.fill && 'background:' + style.fill, 'vertical-align:' + ({ top: 'top', center: 'middle', distributed: 'middle', justify: 'top' }[style.valign] || 'bottom'),
    { left: 'text-align:left', right: 'text-align:right', center: 'text-align:center', centerContinuous: 'text-align:center', distributed: 'text-align:center', justify: 'text-align:justify' }[style.align], style.indent && `padding-${style.align === 'right' ? 'right' : 'left'}:${3 + style.indent * 9}px`,
    style.turn === 255 && 'writing-mode:vertical-rl;text-orientation:upright;letter-spacing:-1px', style.turn && style.turn <= 90 && style.turn > 45 && 'writing-mode:sideways-lr', style.turn > 135 && style.turn <= 180 && 'writing-mode:vertical-rl'].filter(Boolean).join(';') + '}' +
    ['left', 'right', 'top', 'bottom'].filter((side) => border[side]).map((side) => `table .s${index}{border-${side}:${lines[border[side].style] || '1px solid'} ${border[side].color}}`).join('');
};

const sheetOf = (text) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(text); return sheet; };

/** 엑셀 파일을 시트 이름표와 표로 보여 준다. */
export async function showSheets(target, bytes) {
  target.innerHTML = '<p class="panel-note muted">엑셀 문서를 여는 중입니다.</p>';
  let book;
  let numbers;
  try { [book, numbers] = await Promise.all([openWorkbook(bytes), import(libs.numfmt)]); } catch (error) {
    console.error(error);
    // 암호를 건 엑셀은 압축 형식이 아니라 옛 형식의 껍데기에 싸여 있다.
    throw new Error(bytes[0] === 0xd0 && bytes[1] === 0xcf ? '암호가 걸렸거나 옛 형식인 엑셀 문서입니다. 내려받아 확인해 주세요.' : '이 엑셀 문서는 화면에서 열 수 없습니다. 내려받아 확인해 주세요.');
  }
  if (!book.sheets.length) throw new Error('보여 줄 시트가 없습니다.');
  const styles = [sheetOf(base), sheetOf(book.styles.map(rule).join(''))];
  const digit = digitOf(book.font);
  target.innerHTML = `<div class="pdf-bar"><div class="sheet-tabs" role="tablist" aria-label="시트">${book.sheets.map((sheet, index) => `<button type="button" role="tab" data-sheet="${index}">${esc(sheet.name)}</button>`).join('')}</div><span class="pdf-tools"><button type="button" class="button small" data-zoom="-0.1" aria-label="축소">−</button><b data-percent aria-live="polite">100%</b><button type="button" class="button small" data-zoom="0.1" aria-label="확대">+</button></span></div><p class="sheet-note muted" hidden></p><div class="file-scroll sheet-scroll" tabindex="0" aria-label="시트 내용"></div>`;
  const scroll = target.querySelector('.sheet-scroll');
  let zoom = 1;
  let turn = 0;
  const urls = [];
  const clear = () => { urls.splice(0).forEach((url) => URL.revokeObjectURL(url)); };
  whenGone(scroll, clear);
  const show = async (index) => {
    const mine = turn += 1;
    target.querySelectorAll('[data-sheet]').forEach((tab, at) => tab.setAttribute('aria-selected', at === index));
    let sheet;
    try { sheet = await book.sheets[index].read(); } catch (error) { console.error(error); scroll.innerHTML = '<div class="notice rejected">' + (/너무 큰/.test(error.message) ? '너무 큰 시트입니다. 내려받아 확인해 주세요.' : '이 시트는 화면에서 열 수 없습니다. 내려받아 확인해 주세요.') + '</div>'; return; }
    if (mine !== turn) return;
    clear();
    const note = target.querySelector('.sheet-note');
    note.textContent = [book.hidden && '숨긴 시트 ' + book.hidden + '개', sheet.hiddenParts && '숨긴 줄이나 칸이 있음', sheet.charts && '차트 ' + sheet.charts + '개는 표시되지 않음', sheet.shapes && '글상자·도형 ' + sheet.shapes + '개는 표시되지 않음', sheet.more && '뒷부분은 내려받아 확인'].filter(Boolean).join(' · ');
    note.hidden = !note.textContent;
    scroll.replaceChildren(drawSheet(sheet, book.styles, styles, numbers, urls, digit));
    scroll.scrollTo(0, 0);
    scroll.firstElementChild.style.zoom = zoom;
  };
  target.querySelector('.sheet-tabs').addEventListener('click', (event) => { const tab = event.target.closest('[data-sheet]'); if (tab) show(Number(tab.dataset.sheet)); });
  target.querySelectorAll('[data-zoom]').forEach((button) => button.addEventListener('click', () => {
    zoom = Math.min(2, Math.max(0.4, Math.round((zoom + Number(button.dataset.zoom)) * 10) / 10));
    target.querySelector('[data-percent]').textContent = Math.round(zoom * 100) + '%';
    if (scroll.firstElementChild) scroll.firstElementChild.style.zoom = zoom;
  }));
  await show(0);
}

function drawSheet(sheet, looks, styles, numbers, urls, digit) {
  const holder = document.createElement('div');
  const shadow = holder.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = styles;
  const plainLook = { font: {}, border: {}, format: 'General', align: '' };
  const lookOf = (cell) => looks[cell?.style] || plainLook;
  // 값도 테두리도 색도 없는 끝쪽 칸은 그리지 않는다.
  const seen = (cell) => cell && ((cell.value != null && cell.value !== '') || lookOf(cell).fill || Object.values(lookOf(cell).border).some(Boolean));
  let [height, width] = [0, 0];
  sheet.rows.forEach((row, at) => row.cells.forEach((cell, col) => { if (seen(cell)) { height = Math.max(height, at + 1); width = Math.max(width, col + 1); } }));
  for (const [r1, c1, r2, c2] of sheet.merges) if (seen(sheet.rows[r1]?.cells[c1])) { height = Math.max(height, Math.min(r2 + 1, r1 + 2000)); width = Math.max(width, Math.min(256, c2 + 1)); }
  for (const { from, to } of sheet.pictures) { height = Math.max(height, Math.min(2000, (to?.row ?? from.row) + 1)); width = Math.max(width, Math.min(256, (to?.col ?? from.col) + 1)); }
  const box = document.createElement('div');
  box.className = 'sheet';
  shadow.append(box);
  if (!height) { box.innerHTML = '<p>내용이 없는 시트입니다.</p>'; return holder; }
  const wide = Array.from({ length: width }, (_, at) => sheet.cols[at]?.hidden ? 0 : pixels(sheet.cols[at]?.width ?? sheet.width, digit));
  const covered = new Set();
  const spans = new Map();
  for (const [r1, c1, r2, c2] of sheet.merges) {
    // 서로 겹치는 병합은 엑셀에 없다. 앞의 것만 쓴다.
    if (r1 >= height || c1 >= width || covered.has(r1 + ':' + c1) || covered.size > 500000) continue;
    const [bottom, right] = [Math.min(r2, height - 1), Math.min(c2, width - 1)];
    spans.set(r1 + ':' + c1, [bottom - r1 + 1, right - c1 + 1]);
    for (let row = r1; row <= bottom; row += 1) for (let col = c1; col <= right; col += 1) if (row !== r1 || col !== c1) covered.add(row + ':' + col);
  }
  const table = document.createElement('table');
  if (sheet.grid) table.className = 'grid';
  const cols = document.createElement('colgroup');
  [38, ...wide].forEach((size) => { const col = document.createElement('col'); col.style.width = size + 'px'; cols.append(col); });
  table.style.width = 38 + wide.reduce((sum, size) => sum + size, 0) + 'px';
  const head = document.createElement('thead');
  head.innerHTML = '<tr><th></th>' + wide.map((size, at) => '<th>' + (size ? columnName(at) : '') + '</th>').join('') + '</tr>';
  const body = document.createElement('tbody');
  table.append(cols, head, body);
  box.append(table);

  const write = (value, look) => {
    if (value == null || value === '') return ['', ''];
    if (typeof value === 'boolean') return [value ? 'TRUE' : 'FALSE', 'center'];
    if (value.error) return [value.error, 'center'];
    if (value.formula) return [value.formula, 'formula'];
    if (typeof value === 'string') return [value, ''];
    try {
      // 1904년 기준 파일의 날짜를 맞춘다. 걸린 시간([h]:mm)은 날짜가 아니므로 그대로 둔다.
      const shifted = sheet.date1904 && numbers.isDateFormat(look.format) && !/\[[hms]+\]/i.test(look.format) ? value + 1462 : value;
      return [numbers.format(look.format, shifted, { locale: 'ko', nbsp: false, skipColor: true }), 'right', numbers.formatColor(look.format, shifted) || ''];
    } catch { return [String(value), 'right']; }
  };
  const ink = pen();
  const widthOf = (text, look) => { ink.font = (look.font.italic ? 'italic ' : '') + (look.font.bold ? '700 ' : '') + (look.font.size || 11) * 4 / 3 + 'px ' + (look.font.name ? '"' + safeFont(look.font.name) + '",' : '') + '"Malgun Gothic",sans-serif'; return ink.measureText(text).width; };
  let drawn = 0;
  const more = document.createElement('button');
  more.type = 'button';
  const draw = () => {
    const upto = Math.min(height, drawn + step);
    const html = [];
    for (let at = drawn; at < upto; at += 1) {
      const row = sheet.rows[at] || { cells: [] };
      const cells = [];
      for (let col = 0; col < width; col += 1) {
        const key = at + ':' + col;
        if (covered.has(key)) continue;
        const cell = row.cells[col];
        const look = lookOf(cell);
        const [text, side, color = ''] = write(cell?.value, look);
        const [down, across] = spans.get(key) || [1, 1];
        // 옆 칸이 비어 있으면 엑셀처럼 글이 이어져 보이게 하되, 다음 값이 있는 칸 앞에서 멈춘다. 숨긴 칸의 글은 내보내지 않는다.
        let run = 0;
        if (text && !side && !look.wrap && across === 1 && wide[col] && !['right', 'center', 'justify'].includes(look.align)) {
          for (let next = col; next < width; next += 1) {
            if (next > col && (covered.has(at + ':' + next) || spans.has(at + ':' + next) || (row.cells[next]?.value != null && row.cells[next].value !== ''))) break;
            run += wide[next];
          }
        }
        const spill = run > wide[col];
        // 칸보다 긴 숫자는 잘리면 다른 금액으로 보인다. 글자를 줄여 모두 보여 주고, 그래도 안 되면 엑셀처럼 ###로 적는다.
        const room = wide.slice(col, col + across).reduce((sum, size) => sum + size, 0) - 7;
        const fit = side === 'right' && text && room > 0 && !look.wrap ? Math.min(1, room / Math.max(1, widthOf(text, look))) : 1;
        cells.push(`<td class="s${cell?.style ?? 'x'}${look.wrap ? ' wrap' : ''}${spill ? ' spill' : ''}${side === 'formula' ? ' formula' : ''}"${down > 1 ? ' rowspan="' + down + '"' : ''}${across > 1 ? ' colspan="' + across + '"' : ''}${side && side !== 'formula' && (!look.align || look.align === 'general') ? ' align="' + side + '"' : ''}${color ? ' data-color="' + esc(color) + '"' : ''}${fit < 1 ? ' data-fit="' + Math.max(0.45, fit * 0.98) + '" data-size="' + (look.font.size || 11) + '" title="' + esc(text) + '"' : ''}>${spill ? '<span data-run="' + (run - 4) + '">' + esc(text) + '</span>' : fit < 0.45 ? '###' : esc(text)}</td>`);
      }
      html.push(`<tr data-row="${at}"${row.hidden ? ' hidden' : ''}><th>${at + 1}</th>${cells.join('')}</tr>`);
    }
    body.insertAdjacentHTML('beforeend', html.join(''));
    [...body.rows].slice(drawn).forEach((line) => {
      line.style.height = (sheet.rows[line.dataset.row]?.height || sheet.height) * 4 / 3 + 'px';
      // 화면 보안 정책이 style 속성을 막으므로 스크립트로 입힌다.
      line.querySelectorAll('[data-color]').forEach((cell) => { cell.style.color = cell.dataset.color; });
      line.querySelectorAll('[data-fit]').forEach((cell) => { cell.style.fontSize = cell.dataset.size * cell.dataset.fit + 'pt'; });
      line.querySelectorAll('[data-run]').forEach((run) => { run.style.width = run.dataset.run + 'px'; });
    });
    drawn = upto;
    more.hidden = drawn >= height;
    more.textContent = '이어서 보기 (' + drawn + ' / ' + height + '줄)';
    hang();
  };
  more.addEventListener('click', draw);

  // 그림은 놓인 칸의 위치를 재서 얹는다. 아직 그리지 않은 줄의 그림은 그 줄을 그린 뒤에 얹는다.
  const left = (spot) => 38 + wide.slice(0, spot.col).reduce((sum, size) => sum + size, 0) + spot.x;
  const top = (spot) => { const line = body.querySelector(`[data-row="${spot.row}"]`); return line ? line.offsetTop + spot.y : null; };
  const hung = new Set();
  const hang = () => requestAnimationFrame(() => sheet.pictures.filter((picture) => !hung.has(picture) && picture.from.row < drawn).forEach(async (picture) => {
    hung.add(picture);
    const data = await picture.data().catch(() => null);
    if (!data || !holder.isConnected) return;
    const [x, y] = [left(picture.from), top(picture.from)];
    if (y == null) return;
    const url = URL.createObjectURL(new Blob([data], { type: data[0] === 0x89 ? 'image/png' : data[0] === 0xff ? 'image/jpeg' : 'image/gif' }));
    urls.push(url);
    const image = document.createElement('img');
    image.alt = '';
    image.src = url;
    const [endX, endY] = picture.to ? [left(picture.to), top(picture.to)] : [];
    Object.assign(image.style, { left: x + 'px', top: y + 'px', width: (endX > x ? endX - x : picture.width) + 'px', height: (endY > y ? endY - y : picture.height) + 'px' });
    box.append(image);
  }));
  draw();
  shadow.append(more);
  return holder;
}

/** 쉼표나 탭으로 나눈 글(CSV)을 표로 보여 준다. */
export function showTable(target, text) {
  const cut = (text.slice(0, 2000).match(/\t/g) || []).length > (text.slice(0, 2000).match(/,/g) || []).length ? '\t' : ',';
  const rows = [[]];
  let value = '';
  let quoted = false;
  for (let at = 0; at < text.length && rows.length <= 5000; at += 1) {
    const char = text[at];
    if (quoted) { if (char !== '"') value += char; else if (text[at + 1] === '"') { value += '"'; at += 1; } else quoted = false; } else if (char === '"' && !value) quoted = true;
    else if (char === cut) { rows.at(-1).push(value); value = ''; } else if (char === '\n') { rows.at(-1).push(value.replace(/\r$/, '')); value = ''; rows.push([]); } else value += char;
  }
  if (value || rows.at(-1).length) rows.at(-1).push(value);
  const cutOff = rows.length > 5000 || rows.some((row) => row.length > 200);
  target.innerHTML = (cutOff ? '<p class="sheet-note muted">앞의 5,000줄, 200칸까지만 보여 줍니다. 나머지는 내려받아 확인해 주세요.</p>' : '') + '<div class="file-scroll table-scroll"><table class="csv-table"><tbody>' + rows.filter((row) => row.length).slice(0, 5000).map((row) => '<tr>' + row.slice(0, 200).map((cell) => '<td>' + esc(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
