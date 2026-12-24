import { Problem } from './util.mjs';

export const pdfLimit = { bytes: 20 * 1024 * 1024, pages: 20 };

let library;
// 설치판에는 들어 있다. 명령줄 실행에서 npm ci를 하지 않았으면 PDF 양식만 쓸 수 없다.
async function load() {
  try { return library ||= await import('pdf-lib'); } catch { throw new Problem('PDF 기능을 쓰려면 프로그램 폴더에서 npm ci를 먼저 실행해 주세요.', 501); }
}

// 화면에 보이는 쪽 크기(pt). 자르기 영역과 돌린 각도까지 반영해, 화면 뷰어의 좌표와 같게 만든다.
function shape(page) {
  const crop = page.getCropBox();
  const turn = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = turn === 90 || turn === 270;
  return { crop, turn, w: sideways ? crop.height : crop.width, h: sideways ? crop.width : crop.height };
}

async function open(bytes) {
  const { PDFDocument } = await load();
  try {
    const file = await PDFDocument.load(bytes, { updateMetadata: false });
    // 깨진 파일도 여는 데까지는 성공할 때가 있어, 쪽을 실제로 읽어 본다.
    file.getPages().forEach(shape);
    return file;
  } catch (error) {
    throw new Problem(/encrypt/i.test(error.message) ? '암호나 편집 제한이 걸린 PDF입니다. 제한을 풀고 다시 저장한 파일을 올려 주세요.' : 'PDF를 읽지 못했습니다. 한글이나 워드에서 PDF로 다시 저장해 올려 주세요.');
  }
}

export async function pageSizes(bytes) {
  if (!bytes.length || bytes.length > pdfLimit.bytes) throw new Problem('PDF는 20MB 이하로 올려 주세요.');
  if (bytes.toString('latin1', 0, 5) !== '%PDF-') throw new Problem('PDF 파일을 올려 주세요. 한글 문서는 [파일 → PDF로 저장하기]로 바꿀 수 있습니다.');
  const pages = (await open(bytes)).getPages();
  if (pages.length > pdfLimit.pages) throw new Problem('양식 PDF는 ' + pdfLimit.pages + '쪽까지 올릴 수 있습니다.');
  return pages.map((page) => { const { w, h } = shape(page); return { w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 }; });
}

/** 원본 PDF 위에 글자층 PDF(쪽마다 한 장)를 겹치고, 뒤에 결재 확인표를 붙인다. */
export async function composePdf(original, layers, appendix, title = '') {
  const { PDFDocument, degrees } = await load();
  const target = await open(original);
  const pages = target.getPages();
  for (const [index, bytes] of layers.entries()) {
    if (!bytes) continue;
    const [layer] = await target.embedPdf(bytes, [0]);
    const { crop, turn } = shape(pages[index]);
    // 돌려서 저장된 쪽(가로 스캔 등)은 글자층도 같은 방향으로 돌려 앉힌다.
    const [x, y] = { 0: [0, 0], 90: [crop.width, 0], 180: [crop.width, crop.height], 270: [0, crop.height] }[turn] || [0, 0];
    pages[index].drawPage(layer, { x: crop.x + x, y: crop.y + y, rotate: degrees(turn) });
  }
  if (appendix) {
    const extra = await PDFDocument.load(appendix);
    for (const page of await target.copyPages(extra, extra.getPageIndices())) target.addPage(page);
  }
  if (title) target.setTitle(title, { showInWindowTitleBar: true });
  return Buffer.from(await target.save());
}
