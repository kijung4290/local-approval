// 본문은 HTML이 아니라 정해진 블록 목록으로 저장한다. 붙여 넣은 한글·엑셀 표도 이 틀로 옮기고 나머지 태그는 버린다.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const aligns = ['center', 'right'];
const limits = { blocks: 1500, chars: 100000, cells: 6000 };

export function cleanModel(input) {
  if (!Array.isArray(input) || input.length > limits.blocks) return null;
  let chars = 0;
  let cells = 0;
  const runs = (list) => {
    if (!Array.isArray(list) || list.length > 2000) throw new Error('본문');
    return list.flatMap((run) => {
      if (!run || typeof run.s !== 'string') throw new Error('본문');
      chars += run.s.length;
      if (!run.s) return [];
      return [{ s: run.s, ...(run.b ? { b: 1 } : {}), ...(run.i ? { i: 1 } : {}), ...(run.u ? { u: 1 } : {}) }];
    });
  };
  const span = (value) => Number.isInteger(value) && value > 1 && value <= 50 ? value : 0;
  const align = (value) => aligns.includes(value) ? { a: value } : {};
  try {
    const model = input.map((block) => {
      if (block?.t === 'p' || block?.t === 'h') return { t: block.t, ...align(block.a), r: runs(block.r) };
      if ((block?.t === 'ul' || block?.t === 'ol') && Array.isArray(block.items)) return { t: block.t, items: block.items.map(runs) };
      if (block?.t === 'table' && Array.isArray(block.rows)) {
        return { t: 'table', rows: block.rows.map((row) => row.map((cell) => {
          cells += 1;
          const cs = span(cell.cs);
          const rs = span(cell.rs);
          return { r: runs(cell.r), ...(cell.h ? { h: 1 } : {}), ...align(cell.a), ...(cs ? { cs } : {}), ...(rs ? { rs } : {}) };
        })) };
      }
      throw new Error('본문');
    });
    return chars > limits.chars || cells > limits.cells ? null : model;
  } catch {
    return null;
  }
}

const runText = (list) => list.map((run) => run.s).join('');
export const plain = (model) => model.map((block) => block.t === 'table' ? block.rows.map((row) => row.map((cell) => runText(cell.r).replaceAll('\n', ' ')).join('\t')).join('\n')
  : block.items ? block.items.map((item, index) => (block.t === 'ol' ? index + 1 + '. ' : '- ') + runText(item)).join('\n') : runText(block.r)).join('\n').trim();

export const fromPlain = (value) => String(value ?? '').split(/\r?\n/).map((line) => ({ t: 'p', r: line ? [{ s: line }] : [] }));

const runHtml = (list) => list.map((run) => {
  let html = esc(run.s).replaceAll('\n', '<br>');
  if (run.u) html = '<u>' + html + '</u>';
  if (run.i) html = '<em>' + html + '</em>';
  if (run.b) html = '<strong>' + html + '</strong>';
  return html;
}).join('');
const alignClass = (value) => value ? ' class="align-' + value + '"' : '';

// ending은 공문 끝에 붙이는 "끝." 표시. 마지막 글 뒤에 이어 쓰고, 표로 끝나면 다음 줄에 쓴다.
export function toHtml(model, ending = '') {
  const last = model.findLastIndex((block) => block.t === 'table' || (block.items ? block.items.length : runText(block.r).trim()));
  const tail = ending ? '&nbsp;&nbsp;' + esc(ending) : '';
  return model.map((block, index) => {
    const end = index === last && block.t !== 'table' ? tail : '';
    if (block.t === 'table') {
      return '<div class="rich-table"><table><tbody>' + block.rows.map((row) => '<tr>' + row.map((cell) => {
        const tag = cell.h ? 'th' : 'td';
        return '<' + tag + alignClass(cell.a) + (cell.cs ? ' colspan="' + cell.cs + '"' : '') + (cell.rs ? ' rowspan="' + cell.rs + '"' : '') + '>' + runHtml(cell.r) + '</' + tag + '>';
      }).join('') + '</tr>').join('') + '</tbody></table></div>' + (index === last && tail ? '<p>' + tail + '</p>' : '');
    }
    if (block.items) return '<' + block.t + '>' + block.items.map((item, at) => '<li>' + runHtml(item) + (at === block.items.length - 1 ? end : '') + '</li>').join('') + '</' + block.t + '>';
    const tag = block.t === 'h' ? 'h3' : 'p';
    return '<' + tag + alignClass(block.a) + '>' + (runHtml(block.r) + end || '<br>') + '</' + tag + '>';
  }).join('') + (last < 0 && tail ? '<p>' + tail + '</p>' : '');
}

// 아래는 화면(편집기)에서만 쓴다.
const blockTags = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'PRE', 'FORM', 'CENTER']);
const skipTags = new Set(['STYLE', 'SCRIPT', 'META', 'LINK', 'TITLE', 'HEAD', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'OBJECT', 'IFRAME', 'XML']);

// keep: 편집기에서 읽을 때는 사용자가 넣은 빈칸(들여쓰기)을 그대로 지킨다. 붙여 넣은 HTML은 줄바꿈 공백을 정리한다.
function inline(node, marks, out, keep = false) {
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      const value = (keep ? child.data.replaceAll('\u00a0', ' ') : child.data.replace(/[\r\n\t ]+/g, ' ')).replaceAll('\u200b', '');
      if (value) out.push({ s: value, ...marks });
    } else if (child.nodeType === 1 && !skipTags.has(child.tagName.toUpperCase()) && !(node.tagName === 'LI' && /^(UL|OL)$/.test(child.tagName))) {
      if (child.tagName === 'BR') { out.push({ s: '\n' }); continue; }
      const css = child.getAttribute?.('data-css') || '';
      const next = { ...marks };
      if (/^(B|STRONG|H[1-6])$/.test(child.tagName) || /font-weight\s*:\s*(bold|[6-9]00)/i.test(css)) next.b = 1;
      if (/^(I|EM)$/.test(child.tagName) || /font-style\s*:\s*italic/i.test(css)) next.i = 1;
      if (child.tagName === 'U' || /text-decoration[^;]*underline/i.test(css)) next.u = 1;
      const breaks = blockTags.has(child.tagName) && out.length && !out.at(-1).s.endsWith('\n');
      if (breaks) out.push({ s: '\n' });
      inline(child, next, out, keep);
    }
  }
  return out;
}

function tidy(list, keep = false) {
  const merged = [];
  for (const run of list) {
    const before = merged.at(-1);
    if (before && before.b === run.b && before.i === run.i && before.u === run.u) before.s += run.s;
    else merged.push({ ...run });
  }
  if (merged.length) {
    merged[0].s = merged[0].s.replace(keep ? /^\n+/ : /^[ \n]+/, '');
    merged.at(-1).s = merged.at(-1).s.replace(keep ? /\n+$/ : /[ \n]+$/, '');
  }
  return merged.filter((run) => run.s);
}

const alignOf = (node) => {
  const value = /text-align\s*:\s*(center|right)/i.exec(node.getAttribute?.('data-css') || '')?.[1].toLowerCase() || node.style?.textAlign || node.getAttribute?.('align') || (node.classList?.contains('align-center') ? 'center' : node.classList?.contains('align-right') ? 'right' : '');
  return aligns.includes(value) ? { a: value } : {};
};

// 화면 보안 정책이 style 속성을 막으므로, 꾸밈 정보만 읽을 수 있게 다른 이름으로 바꿔 읽는다.
export const fromHtml = (html) => fromDom(new DOMParser().parseFromString(html.replace(/<[^>]+>/g, (tag) => tag.replace(/\sstyle\s*=/gi, ' data-css=')), 'text/html').body);

export function fromDom(root, keep = false) {
  const model = [];
  const read = (node) => tidy(inline(node, {}, [], keep), keep);
  let loose = [];
  const flush = () => {
    const joined = tidy(loose, keep);
    if (joined.length) model.push({ t: 'p', r: joined });
    loose = [];
  };
  const visit = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3 || (child.nodeType === 1 && !blockTags.has(child.tagName.toUpperCase()) && !child.querySelector?.('table,p,ul,ol,div'))) {
        if (child.nodeType === 1 && skipTags.has(child.tagName.toUpperCase())) continue;
        inline({ childNodes: [child] }, {}, loose, keep);
        continue;
      }
      if (child.nodeType !== 1 || skipTags.has(child.tagName.toUpperCase())) continue;
      flush();
      const tag = child.tagName;
      if (tag === 'TABLE') {
        const rows = [...child.rows].map((row) => [...row.cells].map((cell) => ({
          r: read(cell), ...(cell.tagName === 'TH' ? { h: 1 } : {}), ...alignOf(cell),
          ...(cell.colSpan > 1 ? { cs: cell.colSpan } : {}), ...(cell.rowSpan > 1 ? { rs: cell.rowSpan } : {})
        }))).filter((row) => row.length);
        if (rows.length) model.push({ t: 'table', rows });
      } else if (tag === 'UL' || tag === 'OL') {
        const list = [...child.querySelectorAll('li')].map(read);
        if (list.length) model.push({ t: tag.toLowerCase(), items: list });
      } else if (child.querySelector('table,ul,ol,p,div,h1,h2,h3,h4')) visit(child);
      else model.push({ t: /^H[1-6]$/.test(tag) ? 'h' : 'p', ...alignOf(child), r: read(child).map((run) => /^H/.test(tag) ? { ...run, b: undefined } : run) });
    }
    flush();
  };
  visit(root);
  while (model.length && model.at(-1).t === 'p' && !model.at(-1).r.length) model.pop();
  return model;
}
