// 뷰어 부품의 위치. 버전을 주소에 넣어 브라우저가 한 번만 받게 한다. 서버(src/http.mjs)도 이 목록으로 파일을 내보낸다.
export const versions = { rhwp: '0.9.3', docx: '0.4.1', zip: '3.10.2', numfmt: '4.2.0' };
export const libs = {
  pdfjs: '/pdfjs/',
  rhwp: '/lib/rhwp-' + versions.rhwp + '/',
  docx: '/lib/docx-preview-' + versions.docx + '.js',
  zip: '/lib/jszip-' + versions.zip + '.js',
  numfmt: '/lib/numfmt-' + versions.numfmt + '.js'
};
