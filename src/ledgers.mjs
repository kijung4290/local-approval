import { retentionLabel } from '../public/catalog.js';
import { Problem, date, halfUnits, integer, now, parse, text, today, yearNow } from './util.mjs';

const budgetView = `SELECT b.*,
  COALESCE(SUM(CASE WHEN l.kind = 'budget' THEN l.amount ELSE 0 END), 0) AS adjustment,
  COALESCE(SUM(CASE WHEN l.kind IN ('expense', 'income') THEN l.amount ELSE 0 END), 0) AS used
  FROM budgets b LEFT JOIN ledger l ON l.budget_id = b.id`;

// 입사일 기준 참고 일수: 1년 미만은 한 달에 1일(최대 11일), 1년부터 15일, 이후 2년마다 1일씩 늘어 최대 25일.
export function suggestAnnual(hired, year) {
  if (!hired) return null;
  const [startYear, month, day] = hired.split('-').map(Number);
  if (year < startYear) return 0;
  const years = year - startYear;
  if (years >= 1) return Math.min(25, 15 + Math.floor((years - 1) / 2));
  return Math.min(11, 12 - month + (day === 1 ? 1 : 0));
}

export function ledgers(ctx) {
  const { get, all, run, atomic, event, rights } = ctx;
  const posting = (form) => ctx.forms()[form]?.posting;

  const grant = (person, year) => get('SELECT units FROM leave_grants WHERE user_id = ? AND year = ?', person.id, year)?.units ?? person.annual_units;
  const usedLeave = (id, year) => get("SELECT COALESCE(sum(units), 0) AS units FROM leaves WHERE user_id = ? AND kind = '연차' AND canceled_by IS NULL AND start >= ? AND start <= ?",
    id, year + '-01-01', year + '-12-31').units;
  const account = (id) => get(budgetView + ' WHERE b.id = ? GROUP BY b.id', id);
  const room = (row) => row.initial + row.adjustment - row.used;

  function checkPosting(doc, fields) {
    const kind = posting(doc.form);
    if (kind === 'expense' && fields.amount > room(account(fields.budgetId))) throw new Problem('예산 잔액이 부족합니다. 예산 또는 문서 금액을 확인해 주세요.', 409);
    if (kind === 'budget' && fields.direction === '감액') {
      const row = account(fields.budgetId);
      if (row.kind === 'expense' ? fields.amount > room(row) : fields.amount > row.initial + row.adjustment) throw new Problem('감액할 수 있는 예산보다 금액이 큽니다.', 409);
    }
    if (kind === 'transfer') {
      if (fields.budgetId === fields.targetId) throw new Problem('서로 다른 예산 항목을 선택해 주세요.');
      const [source, target] = [account(fields.budgetId), account(fields.targetId)];
      if (source.year !== target.year) throw new Problem('같은 연도의 예산끼리만 전용할 수 있습니다.');
      if (fields.amount > room(source)) throw new Problem('줄일 예산 항목의 잔액이 부족합니다.', 409);
    }
    if (kind === 'refund' && fields.amount > account(fields.budgetId).used) throw new Problem('이 과목에서 지출한 금액보다 많이 여입할 수 없습니다.', 409);
    if (kind === 'leaveCancel' && !get('SELECT 1 FROM leaves WHERE document_id = ? AND user_id = ? AND canceled_by IS NULL', fields.leaveId, doc.author_id)) {
      throw new Problem('이미 취소되었거나 찾을 수 없는 휴가입니다.', 409);
    }
    if (kind !== 'leave') return;
    const year = Number(fields.start.slice(0, 4));
    if (get('SELECT 1 FROM leaves WHERE user_id = ? AND canceled_by IS NULL AND start <= ? AND end >= ? LIMIT 1', doc.author_id, fields.end, fields.start)) {
      // 반차 두 번처럼 하루를 나눠 쓰는 경우는 합계가 하루를 넘지 않으면 허용한다.
      const sameDay = fields.start === fields.end && fields.days === 0.5;
      const taken = sameDay ? all('SELECT start, end, units FROM leaves WHERE user_id = ? AND canceled_by IS NULL AND start <= ? AND end >= ?', doc.author_id, fields.end, fields.start) : [];
      if (!sameDay || taken.length !== 1 || taken[0].units !== 1 || taken[0].start !== taken[0].end) throw new Problem('이미 승인된 휴가와 신청 기간이 겹칩니다.', 409);
    }
    if (fields.kind === '연차' && fields.days * 2 > grant(ctx.user(doc.author_id), year) - usedLeave(doc.author_id, year)) throw new Problem('신청 일수가 남은 연차보다 많습니다.', 409);
  }

  function post(actor, doc, fields) {
    const kind = posting(doc.form);
    if (!kind) return;
    checkPosting(doc, fields);
    const write = (budgetId, row, amount) => run('INSERT INTO ledger(document_id, budget_id, kind, amount, date, party) VALUES(?, ?, ?, ?, ?, ?)', doc.id, budgetId, row, amount, fields.date, fields.party || '');
    if (kind === 'expense' || kind === 'income') write(fields.budgetId, kind, fields.amount);
    // 반납금은 지출한 과목으로 되돌린다(재무·회계 규칙 제26조 제2항).
    if (kind === 'refund') write(fields.budgetId, 'expense', -fields.amount);
    if (kind === 'budget') write(fields.budgetId, 'budget', fields.direction === '감액' ? -fields.amount : fields.amount);
    if (kind === 'transfer') {
      write(fields.budgetId, 'budget', -fields.amount);
      write(fields.targetId, 'budget', fields.amount);
    }
    if (kind === 'leave') {
      if (fields.kind === '연차') {
        const year = Number(fields.start.slice(0, 4));
        run('INSERT INTO leave_grants VALUES(?, ?, ?) ON CONFLICT(user_id, year) DO NOTHING', doc.author_id, year, grant(ctx.user(doc.author_id), year));
      }
      run('INSERT INTO leaves(document_id, user_id, kind, start, end, units) VALUES(?, ?, ?, ?, ?, ?)', doc.id, doc.author_id, fields.kind, fields.start, fields.end, fields.days * 2);
    }
    if (kind === 'leaveCancel') {
      run('UPDATE leaves SET canceled_by = ? WHERE document_id = ?', doc.id, fields.leaveId);
      run('UPDATE absences SET canceled = ? WHERE document_id = ? AND canceled IS NULL', now(), fields.leaveId);
      // 같은 날 다른 휴가·출장이 남아 있으면 그 문서의 대행자를 다시 등록한다.
      const old = get('SELECT start, end FROM leaves WHERE document_id = ?', fields.leaveId);
      all(`SELECT d.id, d.base, d.fields FROM documents d LEFT JOIN leaves l ON l.document_id = d.id WHERE d.author_id = ? AND d.status = 'approved' AND d.base IN ('leave', 'trip')
        AND l.canceled_by IS NULL AND json_extract(d.fields, '$.start') <= ? AND json_extract(d.fields, '$.end') >= ? ORDER BY d.id`, doc.author_id, old.end, old.start)
        .forEach((row) => cover(actor, { id: row.id, base: row.base, author_id: doc.author_id }, parse(row.fields, {})));
    }
    // 휴가·출장 문서에 업무 대행자를 적으면, 승인과 함께 그 기간의 대결자로 등록한다.
    if (['leave', 'trip'].includes(kind)) cover(actor, doc, fields);
  }

  function cover(actor, doc, fields) {
    if (!fields.deputyId || !ctx.user(fields.deputyId)?.active || !ctx.user(doc.author_id).active) return;
    ctx.coverAbsence(actor, doc.id, doc.author_id, fields, doc.base === 'leave' ? '휴가' : '출장');
  }

  // 결재 중인 지출 금액도 함께 보여 줘서 이중으로 쓰는 일을 막는다.
  function budgets() {
    const waiting = new Map(all(`SELECT json_extract(fields, '$.budgetId') AS id, SUM(json_extract(fields, '$.amount')) AS amount
      FROM documents WHERE status = 'pending' AND base = 'expense' GROUP BY 1`).map((row) => [row.id, row.amount]));
    return all(budgetView + ' GROUP BY b.id ORDER BY b.year DESC, b.kind, b.code').map((row) => ({ ...row, pending: waiting.get(row.id) || 0 }));
  }

  function saveBudget(actor, input, id) {
    rights(actor, ['admin', 'finance']);
    const name = text(input.name, '계정과목', 80);
    const initial = integer(input.initial, '본예산', 0);
    return atomic(() => {
      if (id) {
        const old = account(id);
        if (!old) throw new Problem('예산 항목을 찾을 수 없습니다.', 404);
        if (old.kind === 'expense' && initial + old.adjustment < old.used) throw new Problem('이미 지출한 금액보다 적은 예산으로 바꿀 수 없습니다.', 409);
        run('UPDATE budgets SET name = ?, initial = ? WHERE id = ?', name, initial, id);
        event(actor, '예산 정정', old.year + ' ' + old.code + ' ' + name + ' · ' + old.initial + '원 → ' + initial + '원');
        return { ok: true };
      }
      const year = integer(input.year, '예산연도', 2000, 2200);
      if (!['expense', 'income'].includes(input.kind)) throw new Problem('예산 구분을 선택해 주세요.');
      const code = text(input.code, '계정 코드', 40);
      if (get('SELECT 1 FROM budgets WHERE year = ? AND kind = ? AND code = ?', year, input.kind, code)) throw new Problem('같은 연도와 구분에 이미 등록된 계정 코드입니다: ' + code, 409);
      run('INSERT INTO budgets(year, kind, code, name, initial) VALUES(?, ?, ?, ?, ?)', year, input.kind, code, name, initial);
      event(actor, '예산 등록', year + ' ' + code + ' ' + name + ' · ' + initial + '원');
      return { ok: true };
    });
  }

  function importBudgets(actor, input) {
    rights(actor, ['admin', 'finance']);
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 500) throw new Problem('등록할 예산을 1~500줄 입력해 주세요.');
    return atomic(() => {
      input.rows.forEach((row, index) => {
        try { saveBudget(actor, { ...row, year: input.year }); } catch (error) {
          if (error instanceof Problem) throw new Problem(index + 1 + '번째 줄: ' + error.message, error.status);
          throw error;
        }
      });
      return { count: input.rows.length };
    });
  }

  function listLedger(actor, input) {
    const year = integer(input.year || yearNow(), '예산연도', 2000, 2200);
    const kind = ['expense', 'income', 'budget'].includes(input.kind) ? input.kind : '';
    const wide = ['admin', 'finance'].includes(actor.role) ? 1 : 0;
    return all(`SELECT l.*, d.title, d.number, b.name AS budget, b.code, COALESCE(d.author_name, u.name) AS author
      FROM ledger l JOIN documents d ON d.id = l.document_id JOIN users u ON u.id = d.author_id
      JOIN budgets b ON b.id = l.budget_id WHERE b.year = ? AND (? = '' OR l.kind = ?)
      AND (? = 1 OR d.author_id = ?) ORDER BY l.date DESC, l.id DESC`, year, kind, kind, wide, actor.id);
  }

  function settle(actor, id, input) {
    rights(actor, ['admin', 'finance']);
    return atomic(() => {
      const row = get('SELECT * FROM ledger WHERE id = ?', id);
      if (!row || row.kind === 'budget') throw new Problem('지급 또는 수납 건을 찾을 수 없습니다.', 404);
      const canceled = input.cancel === true;
      if (Boolean(row.settled) !== canceled) throw new Problem('처리 상태가 바뀌었습니다. 목록을 새로고침해 주세요.', 409);
      const settled = canceled ? null : date(input.date, '처리일');
      const note = text(input.note, '메모', 500, canceled);
      run('UPDATE ledger SET settled = ?, settled_note = ? WHERE id = ?', settled, canceled ? '' : note, id);
      const label = row.kind === 'income' ? '수납' : row.amount < 0 ? '여입' : '지급';
      event(actor, label + (canceled ? ' 취소' : ' 처리'), [settled, note].filter(Boolean).join(' · '), row.document_id);
      return { ok: true };
    });
  }

  function listLeave(actor, input) {
    const year = integer(input.year || yearNow(), '연도', 2000, 2200);
    const wide = ['admin', 'hr'].includes(actor.role);
    const people = wide ? all('SELECT id, name, department, active, annual_units, hired FROM users ORDER BY active DESC, department, name') : [ctx.user(actor.id)];
    const balances = people.map((person) => ({
      id: person.id, name: person.name, department: person.department, active: person.active, hired: person.hired,
      grant: grant(person, year) / 2, used: usedLeave(person.id, year) / 2, suggested: suggestAnnual(person.hired, year)
    }));
    const ledger = all(`SELECT l.document_id, l.user_id, l.kind, l.start, l.end, l.units / 2.0 AS days, l.canceled_by, d.number, u.name, u.department
      FROM leaves l JOIN documents d ON d.id = l.document_id JOIN users u ON u.id = l.user_id
      WHERE l.start >= ? AND l.start <= ? AND (? = 1 OR l.user_id = ?) ORDER BY l.start DESC, l.document_id DESC`, year + '-01-01', year + '-12-31', wide ? 1 : 0, actor.id);
    return { balances, ledger };
  }

  const myLeaves = (actor) => all('SELECT document_id AS id, kind, start, end, units / 2.0 AS days FROM leaves WHERE user_id = ? AND canceled_by IS NULL AND end >= ? ORDER BY start', actor.id, yearNow() - 1 + '-01-01');

  function setGrant(actor, input) {
    rights(actor, ['admin', 'hr']);
    return atomic(() => {
      const person = ctx.user(integer(input.id, '직원'));
      if (!person) throw new Problem('직원을 찾을 수 없습니다.', 404);
      const year = integer(input.year, '연도', 2000, 2200);
      const units = halfUnits(input.days, '부여 일수');
      if (units < usedLeave(person.id, year)) throw new Problem('이미 사용한 연차보다 적게 부여할 수 없습니다.');
      run('INSERT INTO leave_grants VALUES(?, ?, ?) ON CONFLICT(user_id, year) DO UPDATE SET units = excluded.units', person.id, year, units);
      event(actor, '연차 부여 변경', year + '년 ' + person.name + ' · ' + units / 2 + '일');
      return { ok: true };
    });
  }

  // 부재 달력에는 누가 언제 없는지만 보여 주고, 병가 같은 휴가 종류는 드러내지 않는다.
  function calendar(input) {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(input.month || '') ? input.month : today().slice(0, 7);
    const [first, last] = [month + '-01', month + '-31'];
    const leaves = all(`SELECT u.name, u.department, l.start, l.end, l.units FROM leaves l JOIN users u ON u.id = l.user_id WHERE l.canceled_by IS NULL AND l.start <= ? AND l.end >= ?`, last, first)
      .map(({ units, ...row }) => ({ ...row, kind: units === 1 ? '반차' : '휴가' }));
    const trips = all(`SELECT COALESCE(d.author_name, u.name) AS name, u.department, json_extract(d.fields, '$.start') AS start, json_extract(d.fields, '$.end') AS end, d.base
      FROM documents d JOIN users u ON u.id = d.author_id WHERE d.status = 'approved' AND d.base IN ('trip', 'training')
      AND json_extract(d.fields, '$.start') <= ? AND json_extract(d.fields, '$.end') >= ?`, last, first).map(({ base, ...row }) => ({ ...row, kind: base === 'trip' ? '출장' : '교육' }));
    return { month, items: [...leaves, ...trips].sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name)) };
  }

  const registers = {
    documents: "d.status = 'approved' AND d.form <> 'incoming'",
    incoming: "d.form = 'incoming' AND d.number IS NOT NULL",
    outgoing: "d.form = 'outgoing' AND d.status = 'approved'",
    form: "d.form IN (SELECT value FROM json_each($forms)) AND d.status = 'approved'",
    expired: "d.status = 'approved' AND d.retention GLOB '[0-9]*' AND CAST(strftime('%Y', d.approved, '+9 hours') AS INTEGER) + CAST(d.retention AS INTEGER) < $year"
  };

  function register(actor, input) {
    const kind = Object.hasOwn(registers, input.kind) ? input.kind : 'documents';
    const year = integer(input.year || yearNow(), '연도', 2000, 2200);
    const args = { ...ctx.viewer(actor), $year: kind === 'expired' ? yearNow() : year };
    const when = kind === 'incoming' ? 'd.submitted' : 'd.approved';
    if (kind === 'form') {
      if (!Object.hasOwn(ctx.forms(), input.form)) throw new Problem('양식을 선택해 주세요.');
      args.$forms = JSON.stringify(ctx.formFamily(input.form));
    }
    const period = kind === 'expired' ? '' : ` AND CAST(strftime('%Y', ${when}, '+9 hours') AS INTEGER) = $year`;
    const rows = all(`SELECT d.id, d.number, d.title, d.form, d.category, d.status, d.fields, d.submitted, d.approved, d.retention, d.disclosure, ${ctx.authorColumns},
      (SELECT year || ' ' || name FROM folders WHERE id = d.folder_id) AS folder,
      (SELECT COALESCE(s.actor_job, s.job) || ' ' || COALESCE(s.actor_name, s.name) || CASE WHEN s.delegated = 1 THEN ' (전결)' ELSE '' END FROM steps s
        WHERE s.document_id = d.id AND s.decision = 'approve' ORDER BY s.seq DESC LIMIT 1) AS signer,
      p.sealed, p.sealed_by, p.sent, p.method, p.note
      ${ctx.sourceSql} LEFT JOIN dispatches p ON p.document_id = d.id WHERE (${ctx.participant}${kind === 'incoming' ? " OR $role IN ('admin', 'clerk')" : ''}) AND ${registers[kind]}${period} ORDER BY ${when}, d.id LIMIT 5000`, args);
    return rows.map((row) => {
      const until = /^\d+$/.test(row.retention) && row.approved ? Number(new Date(Date.parse(row.approved) + 9 * 3600000).toISOString().slice(0, 4)) + Number(row.retention) + '-12-31' : '';
      let fields = parse(row.fields, {});
      // 고치기 전 양식으로 쓴 문서는 칸 번호가 다를 수 있어, 이름과 종류가 같은 칸에 맞춰 보여 준다.
      if (kind === 'form' && row.form !== input.form && ctx.forms()[input.form].custom) {
        const old = ctx.forms()[row.form].fields;
        const values = fields;
        fields = { ...values, ...Object.fromEntries(ctx.forms()[input.form].fields.map((field) => [field.id, values[old.find((item) => item.label === field.label && item.type === field.type)?.id]])) };
      }
      return { ...row, fields, formName: ctx.forms()[row.form]?.name || row.form, retentionLabel: retentionLabel(row.retention), until };
    });
  }

  function stats(actor, input) {
    rights(actor, ['admin']);
    const year = integer(input.year || yearNow(), '연도', 2000, 2200);
    const inYear = (column) => `CAST(strftime('%Y', ${column}, '+9 hours') AS INTEGER) = ?`;
    return {
      year,
      months: all(`SELECT strftime('%m', approved, '+9 hours') AS month, count(*) AS n FROM documents WHERE status = 'approved' AND ${inYear('approved')} GROUP BY 1 ORDER BY 1`, year),
      forms: all(`SELECT form, count(*) AS n, AVG((julianday(approved) - julianday(submitted)) * 24) AS hours FROM documents WHERE status = 'approved' AND ${inYear('approved')} GROUP BY form ORDER BY n DESC`, year)
        .map((row) => ({ ...row, name: ctx.forms()[row.form]?.name || row.form })),
      spending: all(`SELECT substr(date, 6, 2) AS month, SUM(amount) AS n FROM ledger WHERE kind = 'expense' AND substr(date, 1, 4) = ? GROUP BY 1 ORDER BY 1`, String(year)),
      waiting: all(`SELECT s.name, s.department, count(*) AS n, MIN(d.updated) AS since FROM documents d JOIN steps s ON s.document_id = d.id AND s.stage = d.stage AND s.decision IS NULL
        WHERE d.status = 'pending' GROUP BY s.user_id ORDER BY since`),
      storage: get('SELECT count(*) AS files, COALESCE(sum(length(data)), 0) AS bytes FROM attachments')
    };
  }

  return { checkPosting, post, budgets, saveBudget, importBudgets, listLedger, settle, listLeave, myLeaves, setGrant, calendar, register, stats };
}
