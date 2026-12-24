import { roomScale } from '../public/catalog.js';
import { Problem } from './util.mjs';

export const pdfLimit = { bytes: 20 * 1024 * 1024, pages: 20 };
export const paperLimit = { bytes: 30 * 1024 * 1024, pages: 200 };

let library;
// 설치판에는 들어 있다. 명령줄 실행에서 npm ci를 하지 않았으면 PDF 양식만 쓸 수 없다.
async function load() {
  try { return library ||= await import('pdf-lib'); } catch { throw new Problem('PDF 기능을 쓰려면 프로그램 폴더에서 npm ci를 먼저 실행해 주세요.', 501); }
}

// 화면에 보이는 쪽 크기(pt). 자르기 영역과 돌린 각도까지 반영해, 화면 뷰어의 좌표와 같게 만든다.
function shape(page) {
  const [cut, sheet] = [page.getCropBox(), page.getMediaBox()];
  // 자르기 영역이 용지보다 크게 적힌 파일도 있어, 뷰어와 똑같이 겹치는 부분만 쓴다.
  const [x, y] = [Math.max(cut.x, sheet.x), Math.max(cut.y, sheet.y)];
  const crop = { x, y, width: Math.min(cut.x + cut.width, sheet.x + sheet.width) - x, height: Math.min(cut.y + cut.height, sheet.y + sheet.height) - y };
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

export async function pageSizes(bytes, limit = pdfLimit) {
  if (!bytes.length || bytes.length > limit.bytes) throw new Problem('PDF는 ' + limit.bytes / 1048576 + 'MB 이하로 올려 주세요.');
  if (bytes.toString('latin1', 0, 5) !== '%PDF-') throw new Problem('PDF 파일을 올려 주세요. 한글 문서는 [파일 → PDF로 저장하기]로 바꿀 수 있습니다.');
  const pages = (await open(bytes)).getPages();
  if (pages.length > limit.pages) throw new Problem('PDF는 ' + limit.pages + '쪽까지 올릴 수 있습니다.');
  return pages.map((page) => { const { w, h } = shape(page); return { w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 }; });
}

// 적어 넣을 수 있는 칸(PDF 양식 필드)을 그냥 그림으로 굳힌다. 두면 겹친 글자를 가리고, 결재가 끝난 뒤에도 값을 바꿀 수 있다.
function flatten(file) {
  const form = file.getForm();
  if (form.getFields().length) form.flatten({ updateFieldAppearances: false });
}

/** 양식으로 쓸 PDF를 굳혀서 돌려준다. */
export async function solidPdf(bytes) {
  const file = await open(bytes);
  if (!file.getForm().getFields().length) return bytes;
  try { flatten(file); } catch { throw new Problem('적어 넣는 칸이 들어 있는 PDF입니다. PDF 프로그램에서 [인쇄 → PDF로 저장]으로 다시 저장한 파일을 올려 주세요.'); }
  return Buffer.from(await file.save());
}

// 쪽 내용을 줄여 아래로 내리고 위쪽에 결재란 자리를 만든다. 돌려 저장된 쪽도 '보이는 위쪽'이 비도록 계산한다.
function makeRoom(page) {
  const { crop, turn, w } = shape(page);
  const [W, H] = [crop.width, crop.height];
  const toPage = { 0: (x, y) => [x, y], 90: (x, y) => [W - y, x], 180: (x, y) => [W - x, H - y], 270: (x, y) => [y, H - x] }[turn] || ((x, y) => [x, y]);
  const [cx, cy] = toPage(w * (1 - roomScale) / 2, 0);
  const [ox, oy] = toPage(0, 0);
  page.scaleContent(roomScale, roomScale);
  page.translateContent(cx - roomScale * ox + crop.x * (1 - roomScale), cy - roomScale * oy + crop.y * (1 - roomScale));
  // pdf-lib는 이어서 그리는 내용을 방금 줄인 묶음 안에 넣는다. 결재란은 줄이지 않은 새 묶음에 그리도록 끊어 준다.
  page.contentStream = undefined;
}

/** 원본 PDF 위에 글자층 PDF(쪽마다 한 장)를 겹치고, 뒤에 결재 확인표를 붙인다. */
export async function composePdf(original, layers, appendix, title = '', room = 0) {
  const { PDFDocument, degrees } = await load();
  const target = await open(original);
  // 올린 서류는 원본을 그대로 보관하고, 내보내는 사본에서만 굳힌다. 굳히지 못하는 파일은 있는 그대로 내보낸다.
  try { flatten(target); } catch { /* 모양 정보가 없는 칸 */ }
  const pages = target.getPages();
  if (room && pages[room - 1]) makeRoom(pages[room - 1]);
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
