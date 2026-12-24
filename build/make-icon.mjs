// 앱 아이콘 만들기: npx electron build/make-icon.mjs
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(here, '..', 'public', 'icon.svg'), 'utf8').replace('<svg ', '<svg width="256" height="256" ');
const dot = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#c8322b"/><path d="M10 17l4 4 8-9" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const draw = async (source, size) => Buffer.from(await win.webContents.executeJavaScript(`new Promise((done, fail) => { const image = new Image(); image.onload = () => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = ${size}; canvas.getContext('2d').drawImage(image, 0, 0, ${size}, ${size}); done(canvas.toDataURL('image/png').split(',')[1]); }; image.onerror = fail; image.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(source)}); })`), 'base64');
  const sizes = [16, 24, 32, 48, 64, 256];
  const images = [];
  for (const size of sizes) images.push(await draw(svg, size));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, index) => {
    const at = 6 + index * 16;
    head[at] = head[at + 1] = size % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(images[index].length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += images[index].length;
  });
  writeFileSync(join(here, 'icon.ico'), Buffer.concat([head, ...images]));
  writeFileSync(join(here, 'icon.png'), await draw(svg, 512));
  writeFileSync(join(here, 'dot.png'), await draw(dot, 32));
  app.quit();
});
