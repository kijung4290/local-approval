// 뷰어가 쥐고 있는 것(PDF 작업자, 한글 문서, 그림 주소)을 화면에서 사라진 뒤 놓아 준다.
const held = new Map();
export const whenGone = (node, close) => { sweep(); held.set(node, close); };
export function sweep() {
  for (const [node, close] of held) if (!node.isConnected) { held.delete(node); try { close(); } catch (error) { console.error(error); } }
}
