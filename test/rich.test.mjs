import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanModel, fromPlain, plain, toHtml } from '../public/rich.js';

test('본문은 정해진 블록만 받고, 태그는 글자로 바꿔 보여 준다', () => {
  const model = cleanModel([
    { t: 'p', a: 'center', r: [{ s: '<script>alert(1)</script>', b: 1, onclick: 'x' }] },
    { t: 'table', rows: [[{ r: [{ s: '품목' }], h: 1, cs: 2 }], [{ r: [{ s: '연필' }] }, { r: [{ s: '10' }], a: 'right" onload="x' }]] },
    { t: 'ol', items: [[{ s: '하나' }], [{ s: '둘' }]] }
  ]);
  const html = toHtml(model, '끝.');
  assert.ok(!html.includes('<script>') && !html.includes('onload') && !html.includes('onclick'));
  assert.ok(html.includes('colspan="2"') && html.includes('둘&nbsp;&nbsp;끝.</li>'));
  assert.equal(plain(model), '<script>alert(1)</script>\n품목\n연필\t10\n1. 하나\n2. 둘');
  assert.equal(cleanModel([{ t: 'iframe' }]), null);
  assert.equal(cleanModel('글자'), null);
  assert.equal(cleanModel([{ t: 'p', r: [{ s: 'x'.repeat(100001) }] }]), null);
  assert.ok(toHtml(fromPlain('첫 줄\n\n셋째 줄'), '끝.').endsWith('<p>셋째 줄&nbsp;&nbsp;끝.</p>'));
});
