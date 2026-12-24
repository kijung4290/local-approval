// 엑셀(.xlsx) 파일을 읽는다. 압축을 풀고 XML에서 값·서식·병합·그림만 꺼낸다. 화면이 없는 곳(시험)에서도 돌아간다.
const limits = { entry: 60e6, rows: 20000, cols: 256, merges: 5000, nodes: 400000 };

// 정해진 이름의 묶음을 앞에서부터 차례로 꺼낸다. 닫히지 않은 묶음을 만나면 멈추므로, 일부러 망가뜨린 파일도 길이만큼만 읽는다.
function* elements(text, name) {
  const [open, close] = ['<' + name, '</' + name + '>'];
  for (let at = 0; (at = text.indexOf(open, at)) >= 0;) {
    if (!/[\s/>]/.test(text[at + open.length] || '')) { at += open.length; continue; }
    const end = text.indexOf('>', at);
    if (end < 0) return;
    const single = text[end - 1] === '/';
    const stop = single ? end : text.indexOf(close, end);
    if (stop < 0) return;
    yield [text.slice(at + open.length, single ? end - 1 : end), single ? '' : text.slice(end + 1, stop)];
    at = single ? end + 1 : stop + close.length;
  }
}
const inside = (text, name) => { for (const [, inner] of elements(text, name)) return inner; return undefined; };

/** 압축 파일의 목록을 읽어 이름 → 내용을 푸는 함수로 돌려준다. */
export function unzip(bytes, limit = limits.entry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('압축 형식이 아닙니다.');
  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let count = view.getUint16(end + 10, true); count > 0; count -= 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('압축 목록이 깨졌습니다.');
    const [method, packed, size, name, extra, note, offset] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    files.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)).replace(/^\/+/, ''), { method, packed, size, offset });
    at += 46 + name + extra + note;
  }
  const read = async (name) => {
    const file = files.get(name);
    if (!file) return null;
    // 아주 작은 파일이 수 GB로 풀리는 압축 폭탄을 막는다.
    if (file.size > limit) throw new Error('너무 큰 시트입니다.');
    const start = file.offset + 30 + view.getUint16(file.offset + 26, true) + view.getUint16(file.offset + 28, true);
    const body = bytes.subarray(start, start + file.packed);
    if (file.method === 0) return body.slice();
    const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { await reader.cancel(); throw new Error('너무 큰 시트입니다.'); }
      parts.push(value);
    }
    const whole = new Uint8Array(total);
    let filled = 0;
    for (const part of parts) { whole.set(part, filled); filled += part.length; }
    return whole;
  };
  return { names: [...files.keys()], read, text: async (name) => { const data = await read(name); return data ? new TextDecoder().decode(data) : ''; } };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, key) => key[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1)))) : entities[key] ?? whole)
  // 엑셀은 보이지 않는 글자를 _x000D_ 모양으로 적는다.
  .replace(/_x([\dA-F]{4})_/gi, (_, code) => { const char = String.fromCharCode(parseInt(code, 16)); return char === '\r' ? '' : char; });
const attributes = (text) => { const found = {}; for (const [, name, a, b] of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[name.replace(/^(?!r:|xml:)\w+:/, '')] = decode(a ?? b); return found; };

/** 필요한 만큼만 읽는 작은 XML 해석기. 이름 앞의 구분(x: 등)은 뗀다. */
export function parseXml(text) {
  const root = { name: '', attrs: {}, items: [], text: '' };
  const stack = [root];
  let count = 0;
  for (const [whole, close, name, attrs, single, cdata, plain] of text.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)|<[!?][^>]*>/g)) {
    const top = stack.at(-1);
    if (name && !close) {
      if ((count += 1) > limits.nodes) throw new Error('너무 큰 시트입니다.');
      const node = { name: name.replace(/^\w+:/, ''), attrs: attributes(attrs), items: [], text: '' };
      top.items.push(node);
      if (!single) stack.push(node);
    } else if (close) { if (stack.length > 1) stack.pop(); } else if (cdata != null) top.text += cdata;
    else if (plain && whole) top.text += decode(plain);
  }
  return root;
}
export const child = (node, ...path) => path.reduce((now, name) => now?.items.find((item) => item.name === name), node);
const children = (node, name) => node?.items.filter((item) => item.name === name) || [];
const richText = (node) => node.items.map((item) => item.name === 't' ? item.text : item.name === 'r' ? child(item, 't')?.text || '' : '').join('');

export const columnName = (index) => { let name = ''; for (let now = index + 1; now; now = Math.floor((now - 1) / 26)) name = String.fromCharCode(65 + (now - 1) % 26) + name; return name; };
function position(ref) {
  const [, letters, digits] = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref) || [];
  return letters ? [Number(digits) - 1, [...letters].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1] : null;
}

// 옛 엑셀의 번호로 적는 색 64가지
const basic = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF';
const indexed = (basic + ' ' + basic + ' 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF' +
  ' 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333').split(' ');

function shade(hex, tint) {
  if (!tint) return hex;
  // 엑셀의 '더 밝게·더 어둡게'. 밝기만 바꾼다.
  const mix = (value) => Math.round(tint < 0 ? value * (1 + tint) : value + (255 - value) * tint);
  return hex.match(/../g).map((part) => Math.min(255, Math.max(0, mix(parseInt(part, 16)))).toString(16).padStart(2, '0')).join('');
}

function colorOf(node, theme) {
  if (!node) return '';
  const { rgb, theme: slot, indexed: number, tint } = node.attrs;
  const hex = rgb ? rgb.slice(-6) : slot != null ? theme[Number(slot)] : number != null ? indexed[Number(number)] : '';
  return /^[\da-f]{6}$/i.test(hex || '') ? '#' + shade(hex, Number(tint) || 0) : '';
}

// 파일에 모양이 적혀 있지 않은 기본 표시 형식. 14번과 27~58번은 한국어 엑셀의 모양이다.
const builtin = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '"₩"#,##0;-"₩"#,##0', 6: '"₩"#,##0;[Red]-"₩"#,##0', 7: '"₩"#,##0.00;-"₩"#,##0.00', 8: '"₩"#,##0.00;[Red]-"₩"#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm',
  27: 'yyyy"年" mm"月" dd"日"', 28: 'mm-dd', 29: 'mm-dd', 30: 'mm-dd-yy', 31: 'yyyy"년" mm"월" dd"일"', 32: 'h"시" mm"분"', 33: 'h"시" mm"분" ss"초"', 34: 'yyyy-mm-dd', 35: 'yyyy-mm-dd', 36: 'yyyy"年" mm"月" dd"日"', 37: '#,##0;-#,##0', 38: '#,##0;[Red]-#,##0', 39: '#,##0.00;-#,##0.00', 40: '#,##0.00;[Red]-#,##0.00', 41: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-', 42: '_-"₩"* #,##0_-;-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-', 43: '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', 44: '_-"₩"* #,##0.00_-;-"₩"* #,##0.00_-;_-"₩"* "-"??_-;_-@_-', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@',
  50: 'yyyy"年" mm"月" dd"日"', 51: 'mm-dd', 52: 'yyyy-mm-dd', 53: 'yyyy-mm-dd', 54: 'mm-dd', 55: 'yyyy-mm-dd', 56: 'yyyy-mm-dd', 57: 'yyyy"年" mm"月" dd"日"', 58: 'mm-dd' };

function readStyles(text, theme) {
  const root = child(parseXml(text), 'styleSheet');
  const formats = { ...builtin, ...Object.fromEntries(children(child(root, 'numFmts'), 'numFmt').map((node) => [node.attrs.numFmtId, node.attrs.formatCode])) };
  const on = (node, name) => { const item = child(node, name); return Boolean(item) && item.attrs.val !== '0' && item.attrs.val !== 'none'; };
  const fonts = children(child(root, 'fonts'), 'font').map((node) => ({ bold: on(node, 'b'), italic: on(node, 'i'), underline: on(node, 'u'), strike: on(node, 'strike'), size: Number(child(node, 'sz')?.attrs.val) || 11, color: colorOf(child(node, 'color'), theme), name: (child(node, 'name') || child(node, 'rFont'))?.attrs.val || '' }));
  const fills = children(child(root, 'fills'), 'fill').map((node) => { const pattern = child(node, 'patternFill'); if (pattern) return pattern.attrs.patternType === 'none' || !pattern.attrs.patternType ? '' : pattern.attrs.patternType === 'solid' ? colorOf(child(pattern, 'fgColor'), theme) : colorOf(child(pattern, 'bgColor'), theme) || '#e8e8e8'; return colorOf(child(node, 'gradientFill', 'stop', 'color'), theme); });
  const borders = children(child(root, 'borders'), 'border').map((node) => Object.fromEntries(['left', 'right', 'top', 'bottom'].map((side) => { const item = child(node, side) || child(node, { left: 'start', right: 'end' }[side]); return [side, item?.attrs.style && item.attrs.style !== 'none' ? { style: item.attrs.style, color: colorOf(child(item, 'color'), theme) || '#000' } : null]; })));
  return children(child(root, 'cellXfs'), 'xf').map((node) => {
    const place = child(node, 'alignment')?.attrs || {};
    return { format: formats[node.attrs.numFmtId || 0] || 'General', font: fonts[node.attrs.fontId || 0] || { size: 11 }, fill: fills[node.attrs.fillId || 0] || '', border: borders[node.attrs.borderId || 0] || {},
      align: place.horizontal || '', valign: place.vertical || 'bottom', wrap: place.wrapText === '1' || place.wrapText === 'true', indent: Number(place.indent) || 0, turn: Number(place.textRotation) || 0 };
  });
}

const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1);
const join = (base, target) => { if (target.startsWith('/')) return target.slice(1); const parts = (base + target).split('/'); const out = []; for (const part of parts) { if (part === '..') out.pop(); else if (part !== '.') out.push(part); } return out.join('/'); };

export async function openWorkbook(bytes) {
  const zip = unzip(bytes);
  const relations = async (path) => {
    const text = await zip.text(folderOf(path) + '_rels/' + path.slice(folderOf(path).length) + '.rels');
    return Object.fromEntries(children(child(parseXml(text), 'Relationships'), 'Relationship').map(({ attrs }) => [attrs.Id, { target: attrs.TargetMode === 'External' ? '' : join(folderOf(path), attrs.Target || ''), type: (attrs.Type || '').split('/').pop() }]));
  };
  const main = Object.values(await relations('')).find((item) => item.type === 'officeDocument')?.target || 'xl/workbook.xml';
  const book = child(parseXml(await zip.text(main)), 'workbook');
  if (!book) throw new Error('엑셀 문서가 아닙니다.');
  const links = await relations(main);
  const part = (type) => Object.values(links).find((item) => item.type === type)?.target || '';
  const palette = child(parseXml(await zip.text(part('theme'))), 'theme', 'themeElements', 'clrScheme')?.items.map((node) => node.items[0]?.attrs.lastClr || node.items[0]?.attrs.val || '') || [];
  // 테마 색 번호는 파일에 적힌 순서와 달리 밝은 색·어두운 색이 서로 바뀌어 있다.
  const theme = [palette[1], palette[0], palette[3], palette[2], ...palette.slice(4)];
  const styles = readStyles(await zip.text(part('styles')), theme);
  const strings = children(child(parseXml(await zip.text(part('sharedStrings'))), 'sst'), 'si').map(richText);
  const date1904 = ['1', 'true'].includes(child(book, 'workbookPr')?.attrs.date1904);
  const all = children(child(book, 'sheets'), 'sheet').filter(({ attrs }) => links[attrs['r:id']]?.type === 'worksheet');
  const sheets = all.filter(({ attrs }) => !/hidden/i.test(attrs.state || '')).map(({ attrs }) => ({ name: attrs.name, read: () => readSheet(links[attrs['r:id']].target) }));

  async function readSheet(path) {
    const text = await zip.text(path);
    const from = text.search(/<(?:\w+:)?sheetData\b/);
    const to = Math.max(from, text.search(/<\/(?:\w+:)?sheetData>/));
    const head = /^<(\w+:)?/.exec(text.slice(Math.max(0, from), Math.max(0, from) + 40))?.[1] || '';
    // 줄이 많은 시트도 메모리를 덜 쓰도록, 칸 자료는 나무로 만들지 않고 한 줄씩 훑는다.
    const frame = child(parseXml(text.slice(0, Math.max(0, from)) + text.slice(to < 0 ? text.length : to).replace(/^<\/[^>]+>/, '')), 'worksheet');
    const sheet = { rows: [], cols: [], merges: [], pictures: [], charts: 0, shapes: 0, more: false, hiddenParts: false, date1904,
      width: Number(child(frame, 'sheetFormatPr')?.attrs.defaultColWidth) || 9.14, height: Number(child(frame, 'sheetFormatPr')?.attrs.defaultRowHeight) || 16.5, grid: child(frame, 'sheetViews', 'sheetView')?.attrs.showGridLines !== '0' };
    for (const { attrs } of children(child(frame, 'cols'), 'col')) {
      const hidden = attrs.hidden === '1' || attrs.hidden === 'true';
      if (hidden) sheet.hiddenParts = true;
      for (let at = Math.max(0, Number(attrs.min) - 1 || 0); at < Math.min(limits.cols, Number(attrs.max)); at += 1) sheet.cols[at] = { width: Number(attrs.width) || sheet.width, hidden };
    }
    let rowAt = -1;
    for (const [rowAttrs, inner] of elements(text.slice(Math.max(0, from), Math.max(0, to)), head + 'row')) {
      const row = attributes(rowAttrs);
      rowAt = row.r ? Number(row.r) - 1 : rowAt + 1;
      if (!(rowAt >= 0)) continue;
      if (rowAt >= limits.rows) { sheet.more = true; break; }
      const line = { cells: [], height: Number(row.ht) || 0, hidden: row.hidden === '1' || row.hidden === 'true' };
      if (line.hidden) sheet.hiddenParts = true;
      sheet.rows[rowAt] = line;
      let colAt = -1;
      for (const [cellAttrs, body] of elements(inner, head + 'c')) {
        const cell = attributes(cellAttrs);
        colAt = position(cell.r || '')?.[1] ?? colAt + 1;
        if (colAt >= limits.cols) { sheet.more = true; break; }
        const raw = inside(body, head + 'v');
        const made = { style: Number(cell.s) || 0 };
        if (cell.t === 'inlineStr') made.value = richText(child(parseXml(body), 'is') || { items: [] });
        else if (raw != null && (raw !== '' || cell.t === 'str')) {
          const value = decode(raw);
          made.value = cell.t === 's' ? strings[Number(value)] ?? '' : cell.t === 'b' ? value === '1' : cell.t === 'str' ? value : cell.t === 'e' ? { error: value } : cell.t === 'd' ? value.slice(0, 10) : Number(value);
        } else {
          // 계산한 값이 저장되지 않은 수식은 식을 그대로 보여 준다.
          const formula = inside(body, head + 'f');
          if (formula) made.value = { formula: '=' + decode(formula) };
        }
        line.cells[colAt] = made;
      }
    }
    for (const { attrs } of children(child(frame, 'mergeCells'), 'mergeCell')) {
      const [a, b] = (attrs.ref || '').split(':').map(position);
      if (sheet.merges.length >= limits.merges) { sheet.more = true; break; }
      if (a && b && a[0] <= b[0] && a[1] <= b[1]) sheet.merges.push([a[0], a[1], b[0], b[1]]);
    }
    const drawing = child(frame, 'drawing')?.attrs['r:id'];
    if (drawing) {
      const path2 = (await relations(path))[drawing]?.target;
      const media = await relations(path2);
      const spot = (node) => ({ col: Number(child(node, 'col')?.text) || 0, x: (Number(child(node, 'colOff')?.text) || 0) / 9525, row: Number(child(node, 'row')?.text) || 0, y: (Number(child(node, 'rowOff')?.text) || 0) / 9525 });
      for (const anchor of child(parseXml(await zip.text(path2)), 'wsDr')?.items || []) {
        const picture = child(anchor, 'pic');
        if (child(anchor, 'graphicFrame')) sheet.charts += 1;
        if (['sp', 'grpSp', 'cxnSp'].some((name) => child(anchor, name))) sheet.shapes += 1;
        const target = media[child(picture, 'blipFill', 'blip')?.attrs['r:embed']]?.target;
        if (!target || !child(anchor, 'from') || sheet.pictures.length >= 60) continue;
        const size = child(anchor, 'ext')?.attrs || child(picture, 'spPr', 'xfrm', 'ext')?.attrs || {};
        sheet.pictures.push({ from: spot(child(anchor, 'from')), to: child(anchor, 'to') ? spot(child(anchor, 'to')) : null, width: Number(size.cx) / 9525 || 0, height: Number(size.cy) / 9525 || 0, data: () => zip.read(target) });
      }
    }
    return sheet;
  }
  // 칸 너비는 기본 글꼴의 숫자 폭을 단위로 적혀 있다.
  const normal = child(parseXml(await zip.text(part('styles'))), 'styleSheet', 'fonts', 'font');
  return { sheets, styles, hidden: all.length - sheets.length, font: { name: child(normal, 'name')?.attrs.val || '맑은 고딕', size: Number(child(normal, 'sz')?.attrs.val) || 11 } };
}
