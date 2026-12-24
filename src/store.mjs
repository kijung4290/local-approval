import { DatabaseSync } from 'node:sqlite';
import { documents } from './documents.mjs';
import { ledgers } from './ledgers.mjs';
import { office } from './office.mjs';
import { people } from './people.mjs';
import { migrate } from './schema.mjs';
import { Problem, now } from './util.mjs';

export { Problem, today } from './util.mjs';

export function makeStore(path) {
  const db = new DatabaseSync(path);
  let migrated;
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
    migrated = migrate(db);
    db.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    db.close();
    throw error;
  }
  const cache = new Map();
  const statement = (sql) => {
    if (!cache.has(sql)) {
      if (cache.size > 400) cache.clear();
      cache.set(sql, db.prepare(sql));
    }
    return cache.get(sql);
  };
  const ctx = {
    db,
    get: (sql, ...args) => statement(sql).get(...args),
    all: (sql, ...args) => statement(sql).all(...args),
    run: (sql, ...args) => statement(sql).run(...args)
  };
  const { get, all, run } = ctx;

  // 알림과 보관 신호는 저장이 확정된 뒤에만 내보낸다. 되돌린 작업의 알림이 나가지 않게 하려는 것이다.
  const listeners = new Set();
  const doneListeners = new Set();
  let depth = 0;
  let pinged = new Set();
  let changed = false;
  ctx.atomic = (fn) => {
    if (depth) return fn();
    db.exec('BEGIN IMMEDIATE');
    depth = 1;
    let result;
    try {
      result = fn();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      pinged = new Set();
      changed = false;
      throw error;
    } finally {
      depth = 0;
    }
    const people = pinged;
    const touched = changed;
    pinged = new Set();
    changed = false;
    if (people.size) listeners.forEach((listener) => listener([...people]));
    if (touched) doneListeners.forEach((listener) => listener());
    return result;
  };
  ctx.touched = () => { changed = true; };
  ctx.ping = (ids) => ids.forEach((id) => pinged.add(id));
  ctx.notify = (ids, doc, kind, message) => {
    // 알림은 다른 사람 눈에도 띄기 쉬우므로 인사 문서는 제목 대신 구분만 적는다.
    const label = doc ? message + ': ' + (doc.category === 'hr' ? '인사 문서' : doc.title) : message;
    for (const id of new Set(ids)) {
      run('INSERT INTO notices(user_id, document_id, kind, message, created) VALUES(?, ?, ?, ?, ?)', id, doc?.id ?? null, kind, label, now());
      pinged.add(id);
    }
  };
  ctx.event = (actor, action, detail = '', id = null) => run('INSERT INTO events(document_id, actor_id, actor_name, action, detail, created) VALUES(?, ?, ?, ?, ?, ?)',
    id, actor?.id ?? null, actor?.name ?? '시스템', action, detail, now());
  ctx.rights = (actor, allowed) => {
    if (!allowed.includes(actor.role)) throw new Problem('이 작업을 할 권한이 없습니다.', 403);
  };

  for (const part of [people, office, documents, ledgers]) {
    const made = part(ctx);
    for (const key of Object.keys(made)) if (Object.hasOwn(ctx, key)) throw new Error('같은 이름의 기능이 두 번 있습니다: ' + key);
    Object.assign(ctx, made);
  }

  return Object.assign(ctx, {
    migrated,
    onNotice(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    onCompleted(listener) { doneListeners.add(listener); return () => doneListeners.delete(listener); },
    notices(actor) {
      return {
        unread: get('SELECT count(*) AS n FROM notices WHERE user_id = ? AND read_at IS NULL', actor.id).n,
        items: all('SELECT id, document_id, kind, message, created, read_at FROM notices WHERE user_id = ? ORDER BY id DESC LIMIT 40', actor.id)
      };
    },
    readNotices(actor) {
      run('UPDATE notices SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), actor.id);
      return { ok: true };
    },
    // 오래된 알림은 정리한다. 문서 처리 이력은 events 표에 따로 남아 있다.
    tidy() {
      run('DELETE FROM notices WHERE created < ?', new Date(Date.now() - 120 * 86400000).toISOString());
      // 양식으로 저장하지 않고 올려 보기만 한 PDF
      run('DELETE FROM form_files WHERE created < ? AND id NOT IN (SELECT file_id FROM custom_forms WHERE file_id IS NOT NULL)', new Date(Date.now() - 86400000).toISOString());
    },
    archiveQueue() {
      const { archive, archiveHr } = ctx.options();
      return archive ? all(`SELECT id FROM documents WHERE status = 'approved' AND archived = ''${archiveHr ? '' : " AND category <> 'hr'"} ORDER BY id LIMIT 200`).map((row) => row.id) : [];
    },
    markArchived: (id, path) => run('UPDATE documents SET archived = ? WHERE id = ?', path, id),
    // PDF를 만들 때 필요한 것을 한데 모은다. actor가 없으면 보관 PC의 자동 보관용이고, 있으면 그 사람이 볼 수 있는 문서만 준다.
    forPdf(id, actor, via) {
      const viewer = actor || ctx.user(get('SELECT author_id FROM documents WHERE id = ?', id).author_id);
      const doc = ctx.getDocument(viewer, id, via);
      const image = (key) => key ? get('SELECT mime, data FROM images WHERE id = ?', key) : null;
      return {
        doc, org: ctx.org(), info: ctx.orgInfo(), paper: doc.paper_id ? get('SELECT data FROM attachments WHERE id = ?', doc.paper_id).data : doc.pdf ? ctx.formFile(doc.pdf.file).data : null,
        images: Object.fromEntries([doc.author_sign, doc.dispatch?.seal_id, ...doc.steps.map((step) => step.sign_id)].filter(Boolean).map((key) => {
          const row = image(key);
          return [key, 'data:' + row.mime + ';base64,' + Buffer.from(row.data).toString('base64')];
        })),
        files: actor ? [] : all('SELECT filename, data FROM attachments WHERE document_id = ? AND id NOT IN (SELECT attachment_id FROM removed_files) AND id IS NOT ? ORDER BY id', id, doc.paper_id)
      };
    }
  });
}
