import { makeStore, today } from '../src/store.mjs';

export const year = Number(today().slice(0, 4));
export const password = 'local-test-password';

export function office(t, path = ':memory:') {
  const store = makeStore(path);
  t.after(() => { if (store.db.isOpen) store.db.close(); });
  const common = { department: '운영팀', position: '직원', password };
  const admin = store.setup({ ...common, org: '시험 기관', name: '관리자', username: 'admin' });
  const add = (name, username, role = 'staff', extra = {}) => store.adminSave(admin, { ...common, name, username, role, ...extra });
  return { store, admin, add, staff: add('기안자', 'staff'), finance: add('회계', 'finance', 'finance'), hr: add('인사', 'personnel', 'hr'), other: add('참조자', 'reader'),
    manager: add('부장', 'manager', 'staff', { position: '부장' }), director: add('관장', 'director', 'staff', { position: '관장', department: '기관장' }) };
}

export const line = (...people) => people.map((item) => Array.isArray(item) ? { id: item[0].id, kind: 'agree' } : { id: item.id, kind: 'approve' });

export function draft(store, actor, form, fields, steps, extra = {}) {
  const input = { title: '시험 문서', body: '첫 내용', form, fields, steps, readers: [], ...extra };
  return { ...store.saveDocument(actor, input), input };
}
export const send = (store, actor, ...rest) => store.submit(actor, draft(store, actor, ...rest).id);
export function act(store, actor, doc, action = 'approve', comment = '', extra = {}) {
  const now = store.getDocument(actor, doc.id);
  return store.decide(actor, doc.id, { action, comment, revision: now.revision, stage: now.stage, ...extra });
}
