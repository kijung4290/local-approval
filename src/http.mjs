import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { hostname } from 'node:os';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { libs } from '../public/libs.js';
import { application, isLoopback, isPrivate, localAddresses } from './network.mjs';
import { fileLimit } from './documents.mjs';
import { pageSizes, paperLimit, pdfLimit, solidPdf } from './pdf.mjs';
import { Problem, safeName, sha256, sniffPreview, today } from './util.mjs';

const mimes = { '.mjs': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' };
const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; worker-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export async function createWeb({ store, port, publicFolder, tls = null, demo = false, version = '', backup, renderPdf = null, onProblem = console.error }) {
  const cookie = 'approval_' + port;
  const assets = new Map();
  const share = async (folder, prefix, wanted = () => true) => {
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name);
      if (entry.isFile() && mimes[extname(entry.name)] && wanted(file)) assets.set(prefix + relative(folder, file).replaceAll('\\', '/'), [file, mimes[extname(entry.name)]]);
    }
  };
  await share(publicFolder, '/');
  // PDF 뷰어(pdf.js). 외부 주소에서 받지 않고 프로그램에 든 것을 쓴다.
  try {
    const viewer = join(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')), '..');
    for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) assets.set('/pdfjs/' + name, [join(viewer, 'legacy', 'build', name), mimes['.mjs']]);
    for (const name of ['cmaps', 'standard_fonts', 'wasm']) await share(join(viewer, name), '/pdfjs/' + name + '/', (file) => !/\.wasm$|quickjs/.test(file));
  } catch { /* 명령줄 실행에서 npm ci를 하지 않은 경우. PDF 양식만 쓸 수 없다. */ }
  // 첨부파일 뷰어의 부품(한글·워드·엑셀 표시 형식). 주소에 버전이 있어 브라우저가 오래 갖고 있어도 된다.
  const part = (name, path, inside) => { try { assets.set(path, [join(fileURLToPath(import.meta.resolve(name)), '..', ...inside), mimes[extname(path)], true]); } catch { /* npm ci를 하지 않은 실행 */ } };
  part('@rhwp/core', libs.rhwp + 'rhwp.js', ['rhwp.js']);
  part('@rhwp/core', libs.rhwp + 'rhwp_bg.wasm', ['rhwp_bg.wasm']);
  part('docx-preview', libs.docx, ['docx-preview.min.js']);
  part('jszip', libs.zip, ['..', 'dist', 'jszip.min.js']);
  part('numfmt', libs.numfmt, ['index.js']);
  assets.set('/', assets.get('/index.html'));
  // 한글 엔진은 30MB라서 다른 PC에는 줄여서 보낸다. 한 번 줄인 것은 갖고 있다가 다시 쓴다.
  const packed = new Map();
  const pack = (file) => { if (!packed.has(file)) packed.set(file, readFile(file).then(promisify(gzip)).catch((error) => { packed.delete(file); throw error; })); return packed.get(file); };

  let hosts = { until: 0 };
  // 주소창에 이 PC의 이름이나 주소를 적은 요청만 받는다(다른 사이트가 주소를 속여 접근하는 것을 막는다).
  function knownHost(value = '') {
    if (hosts.until < Date.now()) {
      const name = hostname().toLowerCase();
      hosts = { until: Date.now() + 10000, names: new Set(['localhost', '127.0.0.1', name, name + '.local', ...localAddresses().map((item) => item.address)].map((item) => item + ':' + port)) };
    }
    return hosts.names.has(value.toLowerCase());
  }

  const send = (res, status, payload, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(JSON.stringify(payload));
  };
  const sessionCookie = (token) => cookie + '=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + (token ? 43200 : 0) + (tls ? '; Secure' : '');

  async function body(req, limit) {
    const tooBig = () => new Problem('전송 크기가 제한을 넘었습니다.', 413);
    if (Number(req.headers['content-length'] ?? 0) > limit) throw tooBig();
    let length = 0;
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > limit) { req.resume(); throw tooBig(); }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function input(req, limit = 2 * 1024 * 1024) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new Problem('요청 형식을 확인해 주세요.', 415);
    const bytes = await body(req, limit);
    let data;
    try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new Problem('입력값을 읽을 수 없습니다.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Problem('입력값을 확인해 주세요.');
    return data;
  }

  async function rawFile(req, limit) {
    if (req.headers['content-type'] !== 'application/octet-stream') throw new Problem('파일 전송 형식을 확인해 주세요.', 415);
    return body(req, limit);
  }

  const attachmentName = (value) => "attachment; filename=\"download\"; filename*=UTF-8''" + encodeURIComponent(value).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16));

  function sendFile(res, file, preview) {
    const data = Buffer.from(file.data);
    const mime = preview ? sniffPreview(data) : null;
    if (preview && !mime) throw new Problem('미리 볼 수 없는 파일입니다. 내려받아 확인해 주세요.', 415);
    // PDF는 크롬 내장 뷰어가 따로 가둬서 열므로, 뷰어까지 막는 정책은 걸지 않는다. 미리보기는 PDF와 그림만 허용한다.
    res.setHeader('Content-Security-Policy', (mime === 'application/pdf' ? '' : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; ") + "frame-ancestors 'self'");
    res.writeHead(200, { 'Content-Type': mime || 'application/octet-stream', 'Content-Length': data.length, 'Content-Disposition': mime ? 'inline' : attachmentName(file.filename) });
    res.end(data);
  }

  // 같은 PC에서 틀린 비밀번호가 이어지면 1분 동안 막는다. 아이디만으로 막으면 남의 계정을 일부러 잠글 수 있어, 주소와 함께 센다.
  const failures = new Map();
  function login(req, credentials) {
    const address = req.socket.remoteAddress;
    const username = String(credentials.username || '').trim().toLowerCase().slice(0, 40);
    const keys = [[address, 30], [address + ' ' + username, 10]];
    const states = keys.map(([key, max]) => {
      const before = failures.get(key);
      return { key, max, state: before?.until > Date.now() ? before : { count: 0, until: Date.now() + 60000 } };
    });
    if (states.some(({ max, state }) => state.count >= max)) throw new Problem('로그인 시도가 많습니다. 1분 뒤 다시 시도해 주세요.', 429);
    try {
      const actor = store.login(credentials.username, credentials.password);
      // 자기 계정으로 한 번 로그인해 주소별 횟수를 지우는 우회를 막으려고, 이 아이디의 횟수만 지운다.
      failures.delete(address + ' ' + username);
      store.event(actor, '로그인', address.replace('::ffff:', ''));
      return actor;
    } catch (error) {
      if (failures.size > 2000) failures.clear();
      states.forEach(({ key, state }) => failures.set(key, { ...state, count: state.count + 1 }));
      store.event(null, '로그인 실패', username + ' · ' + address.replace('::ffff:', ''));
      throw error;
    }
  }

  // 결재 요청이 오면 열려 있는 화면에 바로 알린다.
  const streams = new Map();
  const stopNotices = store.onNotice((people) => people.forEach((id) => streams.get(id)?.forEach((res) => res.write('data: notice\n\n'))));
  const heartbeat = setInterval(() => streams.forEach((set) => set.forEach((res) => res.write(': \n\n'))), 25000);
  heartbeat.unref();
  function stream(req, res, actor) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    res.write('retry: 4000\n\n');
    if (!streams.has(actor.id)) streams.set(actor.id, new Set());
    const mine = streams.get(actor.id);
    if (mine.size >= 8) mine.values().next().value.end();
    mine.add(res);
    res.fromOther = !isLoopback(req.socket.remoteAddress);
    res.on('close', () => { mine.delete(res); if (!mine.size) streams.delete(actor.id); });
  }

  const sessionInfo = (actor) => ({
    application, version, actor, org: store.org(), needsSetup: store.needsSetup(), demo, today: today(),
    ...(actor ? { options: { approvalPassword: store.options().approvalPassword, numberAt: store.options().numberAt }, fileLimit, canPdf: Boolean(renderPdf) } : {})
  });

  // 방금 만든 PDF는 잠깐 갖고 있다가, 이어지는 보기와 내려받기에 그대로 쓴다. 문서가 조금이라도 바뀌면 새로 만든다.
  const madePdfs = new Map();
  function pdfOf(data) {
    const key = sha256(JSON.stringify([data.doc, data.org, data.info]));
    if (!madePdfs.has(key)) {
      if (madePdfs.size >= 12) madePdfs.delete(madePdfs.keys().next().value);
      const made = renderPdf(data);
      madePdfs.set(key, made);
      made.catch(() => madePdfs.delete(key));
      setTimeout(() => madePdfs.delete(key), 120000).unref();
    }
    return madePdfs.get(key);
  }

  const id = '(\\d+)';
  const routes = [
    ['GET', '/home', ({ actor }) => store.dashboard(actor)],
    ['GET', '/counts', ({ actor }) => store.counts(actor)],
    ['GET', '/people', () => store.employees()],
    ['GET', '/catalog', () => store.catalog()],
    ['GET', '/notices', ({ actor }) => store.notices(actor)],
    ['POST', '/notices/read', ({ actor }) => store.readNotices(actor)],
    ['GET', '/office', () => ({ org: store.org(), info: store.orgInfo(), seal: store.sealImage() })],
    ['GET', '/lines', ({ actor }) => store.listLines(actor)],
    ['POST', '/lines', async ({ actor, req }) => store.saveLine(actor, await input(req))],
    ['DELETE', '/lines/' + id, ({ actor, ids }) => store.removeLine(actor, ids[0])],
    ['GET', '/absences', ({ actor }) => store.listAbsences(actor)],
    ['POST', '/absences', async ({ actor, req }) => store.addAbsence(actor, await input(req))],
    ['DELETE', '/absences/' + id, ({ actor, ids }) => store.cancelAbsence(actor, ids[0])],
    ['POST', '/sign', async ({ actor, req }) => store.saveImage(actor, 'sign', await rawFile(req, 600 * 1024))],
    ['DELETE', '/sign', ({ actor }) => store.clearSign(actor)],
    ['GET', '/documents', ({ actor, query }) => store.listing(actor, query)],
    ['POST', '/documents', async ({ actor, req }) => store.saveDocument(actor, await input(req))],
    ['POST', '/documents/bulk', async ({ actor, req }) => store.decideMany(actor, await input(req))],
    ['GET', '/linkable', ({ actor, query }) => store.linkable(actor, query.q)],
    ['GET', '/documents/' + id, ({ actor, ids, query }) => store.openDocument(actor, ids[0], Number(query.via) || undefined)],
    ['PUT', '/documents/' + id, async ({ actor, req, ids }) => store.saveDocument(actor, await input(req), ids[0])],
    ['DELETE', '/documents/' + id, ({ actor, ids }) => store.removeDraft(actor, ids[0])],
    ['POST', `/documents/${id}/submit`, async ({ actor, req, ids }) => store.submit(actor, ids[0], (await input(req)).updated)],
    ['POST', `/documents/${id}/action`, async ({ actor, req, ids }) => store.decide(actor, ids[0], await input(req))],
    ['POST', `/documents/${id}/confirm`, ({ actor, ids }) => store.confirmReview(actor, ids[0])],
    ['POST', `/documents/${id}/circulate`, async ({ actor, req, ids }) => store.circulate(actor, ids[0], await input(req))],
    ['POST', `/documents/${id}/comments`, async ({ actor, req, ids }) => store.comment(actor, ids[0], await input(req))],
    ['POST', `/documents/${id}/reassign`, async ({ actor, req, ids }) => store.reassign(actor, ids[0], await input(req))],
    ['POST', `/documents/${id}/seal`, ({ actor, ids }) => store.sealDocument(actor, ids[0])],
    ['POST', `/documents/${id}/send`, async ({ actor, req, ids }) => store.sendDocument(actor, ids[0], await input(req))],
    ['GET', `/documents/${id}/verify`, ({ actor, ids }) => store.verify(actor, ids[0])],
    ['GET', `/documents/${id}/revisions/${id}`, ({ actor, ids }) => store.getRevision(actor, ids[0], ids[1])],
    ['DELETE', `/documents/${id}/files/${id}`, ({ actor, ids }) => store.removeAttachment(actor, ids[0], ids[1])],
    ['GET', '/budgets', () => store.budgets()],
    ['POST', '/budgets', async ({ actor, req }) => store.saveBudget(actor, await input(req))],
    ['POST', '/budgets/import', async ({ actor, req }) => store.importBudgets(actor, await input(req))],
    ['PUT', '/budgets/' + id, async ({ actor, req, ids }) => store.saveBudget(actor, await input(req), ids[0])],
    ['GET', '/ledger', ({ actor, query }) => store.listLedger(actor, query)],
    ['POST', '/ledger/' + id, async ({ actor, req, ids }) => store.settle(actor, ids[0], await input(req))],
    ['GET', '/leave', ({ actor, query }) => store.listLeave(actor, query)],
    ['GET', '/leave/mine', ({ actor }) => store.myLeaves(actor)],
    ['POST', '/leave', async ({ actor, req }) => store.setGrant(actor, await input(req))],
    ['GET', '/calendar', ({ query }) => store.calendar(query)],
    ['GET', '/register', ({ actor, query }) => store.register(actor, query)],
    ['GET', '/rules', () => store.rules()],
    ['POST', '/rules', async ({ actor, req }) => store.setRule(actor, await input(req))],
    ['POST', '/folders', async ({ actor, req }) => store.saveFolder(actor, await input(req))],
    ['GET', '/admin/users', ({ actor }) => store.adminUsers(actor)],
    ['POST', '/admin/users', async ({ actor, req }) => store.adminSave(actor, await input(req))],
    ['POST', '/admin/users/import', async ({ actor, req }) => store.importUsers(actor, await input(req))],
    ['PUT', '/admin/users/' + id, async ({ actor, req, ids }) => store.adminSave(actor, await input(req), ids[0])],
    ['POST', '/admin/transfer', async ({ actor, req }) => store.transferSteps(actor, await input(req))],
    ['POST', '/admin/office', async ({ actor, req }) => store.saveOffice(actor, await input(req))],
    ['GET', '/admin/options', ({ actor }) => { store.rights(actor, ['admin']); return store.options(); }],
    ['POST', '/admin/options', async ({ actor, req }) => store.saveOptions(actor, await input(req))],
    ['POST', '/admin/seal', async ({ actor, req }) => store.saveImage(actor, 'seal', await rawFile(req, 600 * 1024))],
    ['GET', '/admin/delegations', () => store.listDelegations()],
    ['POST', '/admin/delegations', async ({ actor, req }) => store.saveDelegation(actor, await input(req))],
    ['DELETE', '/admin/delegations/' + id, ({ actor, ids }) => store.removeDelegation(actor, ids[0])],
    ['POST', '/admin/forms', async ({ actor, req }) => store.saveForm(actor, await input(req))],
    ['POST', '/admin/forms/builtin', async ({ actor, req }) => store.toggleBuiltin(actor, await input(req))],
    ['POST', '/admin/forms/file', async ({ actor, req, query }) => {
      store.rights(actor, ['admin']);
      const raw = await rawFile(req, pdfLimit.bytes);
      await pageSizes(raw);
      const bytes = await solidPdf(raw);
      return store.saveFormFile(actor, query.name || '양식.pdf', bytes, await pageSizes(bytes));
    }],
    ['DELETE', '/admin/forms/' + id, ({ actor, ids }) => store.hideForm(actor, ids[0])],
    ['GET', '/admin/audit', ({ actor, query }) => store.audit(actor, query.page)],
    ['GET', '/admin/stats', ({ actor, query }) => store.stats(actor, query)],
    // 아래는 응답을 직접 쓰는 주소
    ['GET', '/stream', ({ req, res, actor }) => { stream(req, res, actor); }],
    ['GET', '/backup', async ({ res, actor }) => { store.rights(actor, ['admin']); await backup(res, attachmentName); store.event(actor, '백업 다운로드'); }],
    ['GET', '/forms/file/' + id, ({ res, ids }) => {
      const data = Buffer.from(store.formFile(ids[0]).data);
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': data.length, 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=86400' });
      res.end(data);
    }],
    // 결재문서를 PDF 한 부로 만든다. 만드는 일은 보관 PC 앱이 맡는다.
    ['GET', `/documents/${id}/pdf`, async ({ res, actor, ids, query }) => {
      if (!renderPdf) throw new Problem('설치형 앱으로 실행한 보관 PC에서만 PDF를 만들 수 있습니다.', 501);
      const data = store.forPdf(ids[0], actor, Number(query.via) || undefined);
      const pdf = await pdfOf(data);
      if (query.prepare === '1') { send(res, 200, { ok: true }); return; }
      const name = safeName([data.doc.number, data.doc.title].filter(Boolean).join(' '), 80) + '.pdf';
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Content-Disposition': query.save === '1' ? attachmentName(name) : 'inline' });
      res.end(pdf);
    }],
    ['GET', '/images/' + id, ({ res, actor, ids }) => {
      const image = store.getImage(actor, ids[0]);
      res.writeHead(200, { 'Content-Type': image.mime, 'Content-Length': image.data.length, 'Cache-Control': 'private, max-age=3600' });
      res.end(Buffer.from(image.data));
    }],
    ['POST', `/documents/${id}/files`, async ({ req, res, actor, ids, query }) => {
      if (!query.name) throw new Problem('파일명을 확인해 주세요.');
      send(res, 201, store.addAttachment(actor, ids[0], query.name, await rawFile(req, fileLimit.bytes)));
    }],
    ['POST', `/documents/${id}/paper`, async ({ req, actor, ids, query }) => {
      if (!query.name) throw new Problem('파일명을 확인해 주세요.');
      const bytes = await rawFile(req, paperLimit.bytes);
      return store.setPaper(actor, ids[0], query.name, bytes, await pageSizes(bytes, paperLimit));
    }],
    ['GET', `/documents/${id}/files/${id}`, ({ res, actor, ids, query }) => { sendFile(res, store.attachment(actor, ids[0], ids[1], Number(query.via) || undefined), query.preview === '1'); }],
    ['GET', `/documents/${id}/revisions/${id}/files/${id}`, ({ res, actor, ids, query }) => { sendFile(res, store.getRevision(actor, ids[0], ids[1], ids[2]), query.preview === '1'); }]
  ].map(([method, path, handler]) => ({ method, pattern: new RegExp('^/api' + path + '$'), handler }));

  async function route(req, res, url) {
    const path = url.pathname;
    const key = req.method + ' ' + path;
    const token = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
    const actor = store.actorFor(token);
    // 알림이 저절로 다시 불러오는 요청은 '사용 중'으로 치지 않는다.
    if (actor && !['/api/counts', '/api/notices', '/api/stream', '/api/session'].includes(path) && store.touchSession(token)) res.setHeader('Set-Cookie', sessionCookie(token));
    if (key === 'GET /api/session') return send(res, 200, sessionInfo(actor));
    if (key === 'POST /api/setup') {
      // 첫 관리자는 보관 PC 앞에 있는 사람만 만들 수 있다.
      if (!isLoopback(req.socket.remoteAddress)) throw new Problem('첫 관리자는 보관 PC에서 등록해 주세요.', 403);
      const admin = store.setup(await input(req, 8192));
      return send(res, 200, sessionInfo(admin), { 'Set-Cookie': sessionCookie(store.issueSession(admin)) });
    }
    if (key === 'POST /api/login') {
      const loggedIn = login(req, await input(req, 8192));
      return send(res, 200, sessionInfo(loggedIn), { 'Set-Cookie': sessionCookie(store.issueSession(loggedIn)) });
    }
    if (!actor) throw new Problem('로그인해 주세요.', 401);
    if (key === 'POST /api/logout') {
      store.signOut(token);
      streams.get(actor.id)?.forEach((open) => open.end());
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('') });
    }
    if (key === 'POST /api/password') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(store.changePassword(actor, await input(req))) });
    if (actor.must_change) throw new Problem('비밀번호를 먼저 변경해 주세요.', 403);
    for (const item of routes) {
      if (item.method !== req.method) continue;
      const match = item.pattern.exec(path);
      if (!match) continue;
      const result = await item.handler({ req, res, actor, ids: match.slice(1).map(Number), query: Object.fromEntries(url.searchParams) });
      if (result !== undefined) send(res, 200, result);
      return undefined;
    }
    throw new Problem('주소를 찾을 수 없습니다.', 404);
  }

  const secured = tls ? (handler) => createHttps({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, handler) : createHttp;
  const server = secured(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', policy);
    try {
      if (!isPrivate(req.socket.remoteAddress)) throw new Problem('같은 인터넷망에서만 접속할 수 있습니다.', 403);
      if (!knownHost(req.headers.host)) throw new Problem('접속 주소를 확인해 주세요.', 403);
      const origin = req.headers.origin;
      if ((origin && origin !== (tls ? 'https://' : 'http://') + req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') throw new Problem('접속 경로를 확인해 주세요.', 403);
      const url = new URL(req.url, 'http://' + req.headers.host);
      if (url.pathname.startsWith('/api/')) return await route(req, res, url);
      if (req.method !== 'GET' || !assets.has(url.pathname)) throw new Problem('주소를 찾을 수 없습니다.', 404);
      const [file, mime, lasting] = assets.get(url.pathname);
      const small = lasting && !isLoopback(req.socket.remoteAddress) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      const contents = small ? await pack(file) : await readFile(file);
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': contents.length, ...(small ? { 'Content-Encoding': 'gzip' } : {}), ...(lasting ? { 'Cache-Control': 'private, max-age=31536000, immutable' } : {}) });
      res.end(contents);
    } catch (error) {
      if (!(error instanceof Problem) && !res.destroyed) onProblem(error);
      if (!res.headersSent) send(res, error instanceof Problem ? error.status : 500, { error: error instanceof Problem ? error.message : '처리 중 오류가 발생했습니다. 잠시 뒤 다시 시도해 주세요.' });
      else if (!res.destroyed) res.end();
    }
    return undefined;
  });
  // 로그인하지 않은 연결이 자리를 차지하고 버티지 못하게 한다.
  Object.assign(server, { maxConnections: 500, headersTimeout: 15000, requestTimeout: 180000 });
  return {
    server,
    // 자동 업데이트나 종료가 다른 직원을 끊지 않도록, 다른 PC에서 열어 둔 화면 수를 센다.
    watching: () => [...streams.values()].reduce((sum, set) => sum + [...set].filter((res) => res.fromOther).length, 0),
    close() {
      clearInterval(heartbeat);
      stopNotices();
      streams.forEach((set) => set.forEach((res) => res.end()));
      server.close();
      server.closeAllConnections();
    }
  };
}
