import { factTypes, roomScale } from './catalog.js';
import { factsSize, signTableSize } from './paper.js';

// 올린 PDF를 읽어 결재란·문서번호·제목 같은 기본 칸을 알아서 놓는다. 좌표는 모두 쪽에 대한 비율(0~1)이다.
const dot = 2; // 1pt를 몇 점으로 그려 볼지
const names = {
  number: /문서번호|등록번호/g, draftDate: /기안일자|기안일|기안날짜|작성일시|작성일자|작성일|신청일자|신청일/g, drafter: /기안자|작성자|신청자|신청인/g, doneDate: /결재완료일|결재일자|결재일|완료일/g,
  retention: /보존기간|보존연한/g, disclosure: /공개구분|공개여부/g, title: /문서제목|제목|건명/g, body: /본문내용|주요내용|본문|내용/g
};

// 쪽을 작게 그려 어디에 글자나 선이 있는지 본다.
const sheets = new WeakMap();
export function inkOf(page) {
  if (!sheets.has(page)) sheets.set(page, (async () => {
    const canvas = document.createElement('canvas');
    await page.render(canvas, dot).promise;
    const [width, height] = [canvas.width, canvas.height];
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const ink = new Uint8Array(width * height);
    for (let at = 0; at < ink.length; at += 1) if (data[at * 4 + 3] > 40 && data[at * 4] + data[at * 4 + 1] + data[at * 4 + 2] < 640) ink[at] = 1;
    // 넓은 자리를 빨리 살피도록 왼쪽 위부터의 합계를 만들어 둔다.
    const sums = new Uint32Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y += 1) { let row = 0; for (let x = 0; x < width; x += 1) { row += ink[y * width + x]; sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row; } }
    const count = (x1, y1, x2, y2) => {
      const [l, t, r, b] = [Math.max(0, Math.round(x1)), Math.max(0, Math.round(y1)), Math.min(width, Math.round(x2)), Math.min(height, Math.round(y2))];
      return r <= l || b <= t ? 0 : sums[b * (width + 1) + r] - sums[t * (width + 1) + r] - sums[b * (width + 1) + l] + sums[t * (width + 1) + l];
    };
    return { width, height, ink, count };
  })());
  return sheets.get(page);
}

export const crosses = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** 글자나 그림이 없는 자리를 찾는다. 위쪽부터 보고, 없으면 null. avoid에는 이미 놓은 칸을 넘긴다. */
export async function findBlank(page, w, h, { avoid = [], sides = ['right', 'left'] } = {}) {
  const { width, height, count } = await inkOf(page);
  const gap = 4 * dot;
  const clear = (x, y) => !count(x * width - gap, y * height - gap, (x + w) * width + gap, (y + h) * height + gap) && !avoid.some((box) => crosses({ x, y, w, h }, box, 0.008));
  const spots = sides.map((side) => side === 'right' ? 0.95 - w : 0.05).filter((x) => x > 0);
  for (let y = 0.02; y < 0.3; y += 0.006) for (const x of spots) if (clear(x, y)) return { x, y };
  for (let y = 0.97 - h; y > 0.7; y -= 0.006) for (const x of spots) if (clear(x, y)) return { x, y };
  return null;
}

// 쪽의 글자를 한 자씩 자리와 함께 줄로 묶는다. '제   목'처럼 벌려 쓴 이름도 붙여서 찾는다.
async function linesOf(page) {
  const view = page.page.getViewport({ scale: 1 });
  const { items } = await page.page.getTextContent();
  const chars = items.flatMap((item) => {
    const text = [...item.str];
    if (!item.str.trim()) return [];
    const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5]);
    const size = Math.hypot(item.transform[2], item.transform[3]) || item.height || 10;
    const parts = text.map((char) => char.charCodeAt(0) > 0x2e7f ? 1 : 0.55);
    const whole = parts.reduce((sum, part) => sum + part, 0);
    let at = 0;
    return text.map((char, index) => { const from = x + item.width * at / whole; at += parts[index]; return { char, x: from, end: x + item.width * at / whole, y: y - size * 0.35, size }; }).filter(({ char }) => char.trim());
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const item of chars) {
    const line = lines.findLast((row) => Math.abs(row.y - item.y) < Math.min(row.size, item.size) * 0.45);
    if (line) line.chars.push(item);
    else lines.push({ y: item.y, size: item.size, chars: [item] });
  }
  return lines.map(({ chars: list }) => { list.sort((a, b) => a.x - b.x); return { chars: list, text: list.map((item) => item.char).join('') }; });
}

// 문장 속의 낱말이 아니라 혼자 떨어져 있는 항목 이름만 고른다.
function labelsIn(lines, pattern) {
  return lines.flatMap(({ chars, text }) => [...text.matchAll(pattern)].flatMap((match) => {
    const [first, last] = [chars[match.index], chars[match.index + match[0].length - 1]];
    const [before, after] = [chars[match.index - 1], chars[match.index + match[0].length]];
    const word = /[가-힣A-Za-z0-9]/;
    if (before && word.test(before.char) && first.x - before.end < first.size * 0.8) return [];
    if (after && !/[:：]/.test(after.char) && after.x - last.end < last.size * 0.8) return [];
    const colon = after && /[:：]/.test(after.char) && after.x - last.end < last.size ? after : null;
    return [{ x: first.x, end: (colon || last).end, y: first.y, size: first.size, colon: Boolean(colon) }];
  }));
}

// 표의 선을 따라 한 칸을 잰다. 시작점(점 단위)에서 네 방향으로 선을 만날 때까지 간다.
function cellAt({ width, height, ink }, x, y, reach = 5) {
  const dark = (px, py) => px >= 0 && py >= 0 && px < width && py < height && (ink[py * width + px] || ink[py * width + Math.min(width - 1, px + 1)] || ink[Math.min(height - 1, py + 1) * width + px]);
  const upright = (px) => { for (let step = -reach; step <= reach; step += 1) if (!dark(px, y + step)) return false; return true; };
  const level = (py, from, to) => { for (let px = from; px <= to; px += 1) if (!dark(px, py)) return false; return true; };
  let [left, right] = [x, x];
  while (left > 0 && !upright(left)) left -= 1;
  while (right < width - 1 && !upright(right)) right += 1;
  const [from, to] = [Math.max(left + 4, x - 24), Math.min(right - 4, x + 24)];
  if (to - from < 6) return null;
  let [top, bottom] = [y, y];
  while (top > 0 && !level(top, from, to)) top -= 1;
  while (bottom < height - 1 && !level(bottom, from, to)) bottom += 1;
  return { left, right, top, bottom, closed: left > 0 && right < width - 1 && top > 0 && bottom < height - 1 };
}

const boxOf = ({ width, height }, { left, right, top, bottom }, inset = 3) => ({ x: (left + inset) / width, y: (top + inset) / height, w: (right - left - inset * 2) / width, h: (bottom - top - inset * 2) / height });

// 항목 이름의 오른쪽 칸. 표가 아니면 이름 뒤의 빈 줄을 쓴다.
function valueBox(sheet, label) {
  const [end, y, size] = [Math.round(label.end * dot), Math.round(label.y * dot), label.size * dot];
  const own = cellAt(sheet, Math.min(sheet.width - 1, end + 3), y, Math.round(size * 0.45));
  if (own?.closed && !label.colon && own.right - end < Math.max(size * 5, 60 * dot)) {
    const next = cellAt(sheet, own.right + 8, y, Math.round(size * 0.45));
    if (next?.closed && next.right - next.left > 22 * dot && next.bottom - next.top > 9 * dot) return { ...boxOf(sheet, next), blank: !sheet.count(next.left + 5, next.top + 5, next.right - 4, next.bottom - 4) };
  }
  const start = end + 5 * dot;
  let stop = start;
  const limit = Math.min(sheet.width * 0.95, start + 260 * dot);
  while (stop < limit && !sheet.count(stop, y - size * 0.5, stop + 2, y + size * 0.6)) stop += 2;
  if (stop - start < 26 * dot) return null;
  const tall = Math.max(16 * dot, size * 1.6);
  return { x: start / sheet.width, y: (y - tall / 2) / sheet.height, w: (stop - start - 2) / sheet.width, h: tall / sheet.height, blank: true };
}

// 본문 칸: '내용' 오른쪽 또는 아래의 넓은 칸.
function bodyBox(sheet, label) {
  const y = Math.round(label.y * dot);
  const own = cellAt(sheet, Math.min(sheet.width - 1, Math.round(label.end * dot) + 3), y, Math.round(label.size * dot * 0.45));
  if (!own?.closed) return null;
  const near = [cellAt(sheet, own.right + 8, y), cellAt(sheet, Math.round((own.left + own.right) / 2), own.bottom + 12)].filter((cell) => cell?.closed && cell.right - cell.left > 150 * dot && cell.bottom - cell.top > 55 * dot && !sheet.count(cell.left + 5, cell.top + 5, cell.right - 4, cell.bottom - 4));
  const [best] = near.sort((a, b) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));
  return best ? boxOf(sheet, best, 5) : null;
}

/** 가장 넓은 빈 자리. 본문을 놓을 곳을 찾을 때 쓴다. */
async function widestBlank(page, avoid) {
  const sheet = await inkOf(page);
  const [columns, rows] = [44, Math.round(44 * page.height / page.width)];
  const free = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, col) => {
    const box = { x: col / columns, y: row / rows, w: 1 / columns, h: 1 / rows };
    return box.x >= 0.06 && box.x + box.w <= 0.94 && box.y >= 0.05 && box.y + box.h <= 0.95 && !sheet.count(box.x * sheet.width, box.y * sheet.height, (box.x + box.w) * sheet.width, (box.y + box.h) * sheet.height) && !avoid.some((item) => crosses(box, item));
  }));
  const high = Array(columns).fill(0);
  let best = { area: 0 };
  for (let row = 0; row < rows; row += 1) for (let col = 0; col < columns; col += 1) {
    high[col] = free[row][col] ? high[col] + 1 : 0;
    let low = Infinity;
    for (let from = col; from >= 0 && high[from]; from -= 1) {
      low = Math.min(low, high[from]);
      const area = low * (col - from + 1);
      if (area > best.area) best = { area, x: from / columns, y: (row - low + 1) / rows, w: (col - from + 1) / columns, h: low / rows };
    }
  }
  return best.area && best.w > 0.55 && best.h * page.height > 110 ? { x: best.x, y: best.y, w: best.w, h: best.h } : null;
}

// 서식에 이미 인쇄된 결재란('결재' 옆에 담당·팀장·부장 칸)을 찾아, 칸마다 누구의 서명인지 정한다.
function printedLine(sheet, lines, jobs) {
  const all = lines.flatMap((line) => line.chars);
  const pairs = all.filter((item) => item.char === '결').flatMap((first) => all.filter((next) => next.char === '재' && ((Math.abs(next.x - first.x) < first.size * 0.7 && next.y > first.y && next.y - first.y < 70) || (Math.abs(next.y - first.y) < 2 && next.x > first.x && next.x - first.x < first.size * 2.5))).map((next) => ({ first, next })));
  for (const { first, next } of pairs) {
    const middle = Math.round((first.y + next.y) / 2 * dot);
    const title = cellAt(sheet, Math.round((first.x + first.end) / 2 * dot), Math.round(((first.y + next.y) / 2 + (first.y === next.y ? first.size : 0)) * dot)) || cellAt(sheet, Math.round(first.end * dot) + 4, middle);
    if (!title?.closed || title.right - title.left > 70 * dot || title.bottom - title.top < 24 * dot) continue;
    const found = [];
    let from = title.right;
    while (found.length < 8) {
      // 글자의 세로획을 선으로 잘못 보지 않도록, 글자가 없는 서명 줄에서 칸을 잰다. 맨 아래가 날짜 줄이면 그 위를 본다.
      let cell = cellAt(sheet, from + 14, title.bottom - 7 * dot, 9);
      if (cell?.closed && cell.bottom - cell.top < 17 * dot && cell.top - title.top > 24 * dot) cell = cellAt(sheet, from + 14, cell.top - 10 * dot, 12);
      if (!cell?.closed || cell.bottom > title.bottom + 6 || cell.top < title.top + 5 * dot || cell.right - cell.left < 16 * dot || cell.bottom - cell.top < 14 * dot || sheet.count(cell.left + 5, cell.top + 5, cell.right - 4, cell.bottom - 4)) break;
      const label = all.filter((item) => { const [x, y] = [(item.x + item.end) / 2 * dot, item.y * dot]; return x > cell.left && x < cell.right && y > title.top && y < cell.top; }).sort((a, b) => a.x - b.x).map((item) => item.char).join('');
      found.push({ label, box: boxOf(sheet, cell, 4) });
      from = cell.right;
    }
    if (found.length < 2) continue;
    let order = 0;
    return found.map(({ label, box }, index) => {
      if (index === 0 && (/담당|기안|작성|신청/.test(label) || !label)) return { mark: 'authorSign', box };
      order += 1;
      const job = jobs.find((item) => item === label) || jobs.find((item) => label && (item.endsWith(label) || label.endsWith(item)));
      return job ? { mark: 'sign', job, box } : { mark: 'sign', order, box };
    });
  }
  return null;
}

const looks = { title: { size: 11, align: 'left' }, body: { size: 10, align: 'left' }, signTable: { size: 10, align: 'right' }, facts: { size: 10, align: 'left' } };
export const shrink = (box) => ({ ...box, x: (1 - roomScale) / 2 + box.x * roomScale, y: 1 - roomScale + box.y * roomScale, w: box.w * roomScale, h: box.h * roomScale });
export const unshrink = (box) => ({ ...box, x: (box.x - (1 - roomScale) / 2) / roomScale, y: (box.y - 1 + roomScale) / roomScale, w: box.w / roomScale, h: box.h / roomScale });

/** 위쪽에 만든 자리(쪽 높이의 10%)에 문서 정보표와 결재란을 나란히 앉힌다. */
export function bandBoxes(page, { signers = 3, rows = null, sign = true }) {
  const [room, right] = [page.height * (1 - roomScale) - 13, 0.95];
  const table = signTableSize(signers);
  const signScale = sign ? Math.min(1.15, room / table.h, page.width * (rows ? 0.5 : 0.9) / table.w) : 0;
  const signBox = sign ? { w: table.w * signScale / page.width, h: table.h * signScale / page.height, x: right - table.w * signScale / page.width, y: 7 / page.height } : null;
  if (!rows) return { sign: signBox, facts: null };
  const info = factsSize(rows);
  const scale = Math.min(1.25, room / info.h, page.width * ((signBox ? signBox.x - 0.015 : right) - 0.05) / info.w);
  return { sign: signBox, facts: { x: 0.05, y: 7 / page.height, w: info.w * scale / page.width, h: info.h * scale / page.height } };
}

/** 기본 칸을 놓을 자리를 정한다. taken은 이미 놓여 있어 피해야 할 칸. { items: [{ mark, box, … }], room } */
export async function findDefaults(viewer, jobs = [], taken = []) {
  const items = [];
  const first = viewer.pages[0];
  const put = (mark, page, box, extra = {}) => items.push({ mark, ...extra, box: { size: 10, align: 'left', format: 'dot', ...looks[mark], page, x: box.x, y: box.y, w: box.w, h: box.h } });
  const onFirst = () => [...taken, ...items.map((item) => item.box)].filter((box) => box.page === 1);
  let signed = null;
  // 글자가 없는 스캔 문서에서는 이름을 찾지 못하고, 아래의 빈 자리 찾기만 한다.
  for (const page of viewer.pages.slice(0, 5)) {
    const lines = await linesOf(page).catch(() => []);
    if (!lines.length) continue;
    const sheet = await inkOf(page);
    for (const [key, pattern] of Object.entries(names)) {
      if (items.some((item) => item.mark === key)) continue;
      const spots = labelsIn(lines, pattern).map((label) => key === 'body' ? bodyBox(sheet, label) : valueBox(sheet, label)).filter((box) => box && box.blank !== false && ![...taken, ...items.map((item) => item.box)].some((other) => other.page === page.number && crosses(other, box, -0.004)));
      // 이미 글이 적힌 칸에는 겹쳐 놓지 않는다. 그런 항목은 문서 정보표에 들어간다.
      if (spots.length) put(key, page.number, spots[0]);
    }
    signed ||= printedLine(sheet, lines, jobs)?.map((item) => ({ ...item, page: page.number })) || null;
  }
  signed?.forEach(({ mark, page, box, ...who }) => put(mark, page, box, who));

  const rows = Object.keys(factTypes).filter((key) => !items.some((item) => item.mark === key));
  // 이름이 하나도 없는 서식이면 정보표 전체를, 일부만 없으면 없는 항목만 넣는다.
  const ratio = ({ w, h }, scale) => [w * scale / first.width, h * scale / first.height];
  const table = signTableSize(3);
  const [signW, signH] = ratio(table, Math.min(1, first.width * 0.6 / table.w));
  const signSpot = signed ? null : await findBlank(first, signW, signH, { avoid: onFirst() });
  const info = rows.length ? factsSize(rows) : null;
  const [factsW, factsH] = info ? ratio(info, Math.min(1, first.width * 0.8 / info.w)) : [];
  const factsSpot = info ? await findBlank(first, factsW, factsH, { avoid: [...onFirst(), ...(signSpot ? [{ ...signSpot, w: signW, h: signH }] : [])], sides: ['left', 'right'] }) : null;
  const room = (!signed && !signSpot) || (info && !factsSpot) ? 1 : 0;
  if (!room) {
    if (signSpot) put('signTable', 1, { ...signSpot, w: signW, h: signH });
    if (factsSpot) put('facts', 1, { ...factsSpot, w: factsW, h: factsH }, { rows });
  }
  if (!items.some((item) => item.mark === 'body')) {
    const wide = await widestBlank(first, onFirst());
    if (wide) put('body', 1, wide);
  }
  if (room) {
    items.forEach((item) => { if (item.box.page === 1) item.box = shrink(item.box); });
    const band = bandBoxes(first, { rows: info ? rows : null, sign: !signed });
    // stay: 위쪽 띠에 놓은 칸. 쪽을 줄이거나 되돌려도 따라 움직이지 않는다.
    if (band.sign) put('signTable', 1, band.sign, { stay: true });
    if (band.facts) put('facts', 1, band.facts, { rows, stay: true });
  }
  return { items, room };
}
