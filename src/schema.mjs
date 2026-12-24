import { Problem } from './util.mjs';

// 1.0 이전 판(표 번호 0)의 구조. 이미 쓰던 자료를 그대로 열 수 있도록 남겨 두고, 아래 단계로 차례차례 올린다.
export const base = `
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL,
    name TEXT NOT NULL, department TEXT NOT NULL, position TEXT NOT NULL, role TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, hired TEXT NOT NULL DEFAULT '', annual_units INTEGER NOT NULL DEFAULT 30
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY, year INTEGER NOT NULL, kind TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
    initial INTEGER NOT NULL, UNIQUE(year, kind, code)
  );
  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY, number TEXT UNIQUE, author_id INTEGER NOT NULL REFERENCES users(id), form TEXT NOT NULL,
    category TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, fields TEXT NOT NULL,
    status TEXT NOT NULL, stage INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
    created TEXT NOT NULL, updated TEXT NOT NULL, submitted TEXT, approved TEXT
  );
  CREATE INDEX IF NOT EXISTS documents_status ON documents(status, updated);
  CREATE TABLE IF NOT EXISTS approvers (
    document_id INTEGER NOT NULL REFERENCES documents(id), position INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id), decision TEXT, comment TEXT, acted TEXT,
    PRIMARY KEY(document_id, position), UNIQUE(document_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS readers (
    document_id INTEGER NOT NULL REFERENCES documents(id), user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY(document_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS readers_user ON readers(user_id, document_id);
  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), filename TEXT NOT NULL, data BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS revisions (
    document_id INTEGER NOT NULL REFERENCES documents(id), revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
    created TEXT NOT NULL, PRIMARY KEY(document_id, revision)
  );
  CREATE TABLE IF NOT EXISTS revision_files (
    document_id INTEGER NOT NULL, revision INTEGER NOT NULL, attachment_id INTEGER NOT NULL REFERENCES attachments(id),
    PRIMARY KEY(document_id, revision, attachment_id),
    FOREIGN KEY(document_id, revision) REFERENCES revisions(document_id, revision)
  );
  CREATE TABLE IF NOT EXISTS removed_files (attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id));
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, document_id INTEGER REFERENCES documents(id), actor_id INTEGER REFERENCES users(id),
    actor_name TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_document ON events(document_id, id);
  CREATE TABLE IF NOT EXISTS counters (year INTEGER NOT NULL, category TEXT NOT NULL, value INTEGER NOT NULL, PRIMARY KEY(year, category));
  CREATE TABLE IF NOT EXISTS ledger (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id), budget_id INTEGER NOT NULL REFERENCES budgets(id),
    kind TEXT NOT NULL, amount INTEGER NOT NULL, date TEXT NOT NULL, party TEXT NOT NULL,
    settled TEXT, settled_note TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS leaves (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id), user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, units INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS leaves_user ON leaves(user_id, start);
  CREATE TABLE IF NOT EXISTS leave_grants (
    user_id INTEGER NOT NULL REFERENCES users(id), year INTEGER NOT NULL, units INTEGER NOT NULL,
    PRIMARY KEY(user_id, year)
  );
  CREATE TABLE IF NOT EXISTS rules (form TEXT PRIMARY KEY, instruction TEXT NOT NULL, approvers TEXT NOT NULL);
`;

export const steps = [
  // 1단계: 협조·전결·대결·공람·직인·부재 등 기관 결재 방식
  `
  ALTER TABLE users ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN first_until TEXT NOT NULL DEFAULT '';
  ALTER TABLE users ADD COLUMN sign_id INTEGER;
  ALTER TABLE rules ADD COLUMN final TEXT NOT NULL DEFAULT '';
  ALTER TABLE documents ADD COLUMN rich TEXT NOT NULL DEFAULT '';
  ALTER TABLE documents ADD COLUMN retention TEXT NOT NULL DEFAULT '5';
  ALTER TABLE documents ADD COLUMN access TEXT NOT NULL DEFAULT 'line';
  ALTER TABLE documents ADD COLUMN disclosure TEXT NOT NULL DEFAULT '비공개';
  ALTER TABLE documents ADD COLUMN folder_id INTEGER;
  ALTER TABLE documents ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE documents ADD COLUMN held TEXT NOT NULL DEFAULT '';
  ALTER TABLE documents ADD COLUMN author_name TEXT;
  ALTER TABLE documents ADD COLUMN author_department TEXT;
  ALTER TABLE documents ADD COLUMN author_job TEXT;
  ALTER TABLE documents ADD COLUMN sign_id INTEGER;
  UPDATE documents SET retention = CASE WHEN form IN ('plan', 'report', 'settlement', 'budgetChange') THEN '10' WHEN form = 'personnel' THEN '영구' ELSE '5' END;
  ALTER TABLE documents ADD COLUMN seal TEXT NOT NULL DEFAULT '';
  ALTER TABLE documents ADD COLUMN archived TEXT NOT NULL DEFAULT '';
  UPDATE documents SET (author_name, author_department, author_job) =
    (SELECT name, department, position FROM users WHERE users.id = documents.author_id) WHERE submitted IS NOT NULL;

  CREATE TABLE steps (
    document_id INTEGER NOT NULL REFERENCES documents(id), seq INTEGER NOT NULL, stage INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '', job TEXT NOT NULL DEFAULT '',
    decision TEXT, comment TEXT NOT NULL DEFAULT '', acted TEXT, delegated INTEGER NOT NULL DEFAULT 0,
    actor_id INTEGER REFERENCES users(id), actor_name TEXT, actor_job TEXT, sign_id INTEGER, confirmed TEXT,
    PRIMARY KEY(document_id, seq), UNIQUE(document_id, user_id)
  );
  INSERT INTO steps(document_id, seq, stage, user_id, kind, name, department, job, decision, comment, acted, actor_id, actor_name, actor_job)
    SELECT a.document_id, a.position, a.position, a.user_id, 'approve', u.name, u.department, u.position, a.decision, COALESCE(a.comment, ''), a.acted,
      CASE WHEN a.decision IS NULL THEN NULL ELSE a.user_id END, CASE WHEN a.decision IS NULL THEN NULL ELSE u.name END,
      CASE WHEN a.decision IS NULL THEN NULL ELSE u.position END
    FROM approvers a JOIN users u ON u.id = a.user_id;
  DROP TABLE approvers;
  CREATE INDEX steps_user ON steps(user_id, document_id);
  CREATE INDEX steps_actor ON steps(actor_id, document_id);

  ALTER TABLE readers ADD COLUMN kind TEXT NOT NULL DEFAULT 'ref';
  ALTER TABLE readers ADD COLUMN added TEXT NOT NULL DEFAULT '';
  ALTER TABLE readers ADD COLUMN read_at TEXT;

  CREATE TABLE ledger_new (
    id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), budget_id INTEGER NOT NULL REFERENCES budgets(id),
    kind TEXT NOT NULL, amount INTEGER NOT NULL, date TEXT NOT NULL, party TEXT NOT NULL,
    settled TEXT, settled_note TEXT NOT NULL DEFAULT ''
  );
  INSERT INTO ledger_new(document_id, budget_id, kind, amount, date, party, settled, settled_note)
    SELECT document_id, budget_id, kind, amount, date, party, settled, settled_note FROM ledger;
  DROP TABLE ledger;
  ALTER TABLE ledger_new RENAME TO ledger;
  CREATE INDEX ledger_budget ON ledger(budget_id);
  CREATE INDEX ledger_document ON ledger(document_id);
  ALTER TABLE leaves ADD COLUMN canceled_by INTEGER REFERENCES documents(id);

  CREATE TABLE links (
    document_id INTEGER NOT NULL REFERENCES documents(id), linked_id INTEGER NOT NULL REFERENCES documents(id),
    PRIMARY KEY(document_id, linked_id)
  );
  CREATE INDEX links_back ON links(linked_id);
  CREATE TABLE comments (
    id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), user_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, created TEXT NOT NULL
  );
  CREATE INDEX comments_document ON comments(document_id, id);
  CREATE TABLE images (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER REFERENCES users(id), mime TEXT NOT NULL, data BLOB NOT NULL, created TEXT NOT NULL
  );
  CREATE TABLE absences (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), start TEXT NOT NULL, end TEXT NOT NULL,
    deputy_id INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL DEFAULT '', document_id INTEGER REFERENCES documents(id),
    canceled TEXT, created TEXT NOT NULL
  );
  CREATE INDEX absences_deputy ON absences(deputy_id, start, end);
  CREATE TABLE delegations (
    id INTEGER PRIMARY KEY, form TEXT NOT NULL, position TEXT NOT NULL, max_amount INTEGER NOT NULL DEFAULT 0, UNIQUE(form, position)
  );
  CREATE TABLE lines (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, steps TEXT NOT NULL
  );
  CREATE TABLE folders (id INTEGER PRIMARY KEY, year INTEGER NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, UNIQUE(year, name));
  CREATE TABLE custom_forms (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, fields TEXT NOT NULL, retention TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, next_id INTEGER, created TEXT NOT NULL
  );
  CREATE TABLE notices (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), document_id INTEGER REFERENCES documents(id),
    kind TEXT NOT NULL, message TEXT NOT NULL, created TEXT NOT NULL, read_at TEXT
  );
  CREATE INDEX notices_user ON notices(user_id, read_at, id);
  CREATE TABLE dispatches (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id), seal_id INTEGER REFERENCES images(id), sealed TEXT, sealed_by TEXT,
    sent TEXT, method TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', sent_by TEXT
  );
  `,
  // 2단계: PDF 양식. base는 어떤 업무로 처리할지(휴가대장·원장 등)를 뜻하고, 기본 양식에서는 form과 같다.
  `
  ALTER TABLE documents ADD COLUMN base TEXT NOT NULL DEFAULT '';
  UPDATE documents SET base = form;
  ALTER TABLE documents ADD COLUMN paper_id INTEGER;
  ALTER TABLE documents ADD COLUMN paper_sizes TEXT NOT NULL DEFAULT '';
  ALTER TABLE documents ADD COLUMN paper_layout TEXT NOT NULL DEFAULT '';
  CREATE TABLE form_files (id INTEGER PRIMARY KEY, filename TEXT NOT NULL, data BLOB NOT NULL, sizes TEXT NOT NULL, created TEXT NOT NULL);
  ALTER TABLE custom_forms ADD COLUMN file_id INTEGER REFERENCES form_files(id);
  ALTER TABLE custom_forms ADD COLUMN base TEXT NOT NULL DEFAULT '';
  ALTER TABLE custom_forms ADD COLUMN layout TEXT NOT NULL DEFAULT '';
  `
];

export const schemaVersion = steps.length;

export function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > schemaVersion) throw new Problem('더 새로운 버전의 전자결재에서 만든 자료입니다. 프로그램을 업데이트해 주세요.', 409);
  if (version === schemaVersion) return false;
  // 표를 다시 만드는 동안에는 외래 키 검사를 끄고, 끝나면 전체를 다시 확인한다.
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
  try {
    if (version === 0) db.exec(base);
    for (let index = version; index < steps.length; index += 1) db.exec(steps[index]);
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('자료를 새 구조로 옮기지 못했습니다.');
    db.exec('PRAGMA user_version = ' + schemaVersion + '; COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  return true;
}
