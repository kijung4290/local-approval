import { accesses, categories, disclosures, factTypes, retentions, stepKinds } from '../public/catalog.js';
import { cleanModel, plain } from '../public/rich.js';
import { Problem, cleanFileName, date, halfUnits, integer, now, parse, pick, sha256, text, today, yearNow } from './util.mjs';

export const fileLimit = { bytes: 30 * 1024 * 1024, count: 10 };
const editable = new Set(['draft', 'rejected', 'recalled']);

// 부재 중인 결재자의 대결자인지 보는 조건. 기안자는 자기 문서를 대결할 수 없다.
const deputy = (step) => `(d.author_id <> $user AND EXISTS(SELECT 1 FROM absences b WHERE b.user_id = ${step}.user_id AND b.deputy_id = $user
  AND b.canceled IS NULL AND b.start <= $today AND b.end >= $today))`;
const myTurn = `EXISTS(SELECT 1 FROM steps t WHERE t.document_id = d.id AND t.stage = d.stage AND t.decision IS NULL AND (t.user_id = $user OR ${deputy('t')}))`;
const participant = `(d.author_id = $user OR (d.status IN ('pending', 'approved') AND (
  EXISTS(SELECT 1 FROM steps s WHERE s.document_id = d.id AND (s.user_id = $user OR s.actor_id = $user)) OR
  EXISTS(SELECT 1 FROM readers r WHERE r.document_id = d.id AND r.user_id = $user) OR
  (d.status = 'pending' AND ${myTurn}) OR
  ($role = 'admin' AND d.category <> 'hr') OR
  (d.status = 'approved' AND (
    ($role = 'finance' AND d.category = 'finance') OR ($role = 'hr' AND d.category = 'hr') OR ($role = 'clerk' AND d.category = 'general') OR
    (d.category <> 'hr' AND (d.access = 'all' OR (d.access = 'department' AND d.author_department = $department)))
  ))
)))`;
const buckets = {
  inbox: `d.status = 'pending' AND ${myTurn}`,
  upcoming: "d.status = 'pending' AND EXISTS(SELECT 1 FROM steps t WHERE t.document_id = d.id AND t.stage > d.stage AND t.user_id = $user AND t.decision IS NULL)",
  progress: "d.author_id = $user AND d.status = 'pending'",
  mine: 'd.author_id = $user',
  drafts: "d.author_id = $user AND d.status IN ('draft', 'rejected', 'recalled')",
  done: "d.status IN ('pending', 'approved') AND EXISTS(SELECT 1 FROM steps t WHERE t.document_id = d.id AND t.actor_id = $user AND t.decision IS NOT NULL)",
  review: "d.status IN ('pending', 'approved') AND EXISTS(SELECT 1 FROM steps t WHERE t.document_id = d.id AND t.user_id = $user AND t.actor_id <> $user AND t.decision = 'approve' AND t.confirmed IS NULL)",
  reference: "d.status IN ('pending', 'approved') AND EXISTS(SELECT 1 FROM readers r WHERE r.document_id = d.id AND r.user_id = $user)",
  unread: "d.status IN ('pending', 'approved') AND EXISTS(SELECT 1 FROM readers r WHERE r.document_id = d.id AND r.user_id = $user AND r.read_at IS NULL)",
  archive: "d.status = 'approved'",
  department: "d.status = 'approved' AND d.author_department = $department",
  dispatch: "d.status = 'approved' AND d.form = 'outgoing' AND NOT EXISTS(SELECT 1 FROM dispatches p WHERE p.document_id = d.id AND p.sent IS NOT NULL)",
  all: '1 = 1'
};
const authorColumns = `COALESCE(d.author_name, u.name) AS author, COALESCE(d.author_department, u.department) AS department, COALESCE(d.author_job, u.position) AS author_position`;
const waiting = `(SELECT group_concat(s.name, ', ') FROM steps s WHERE s.document_id = d.id AND s.stage = d.stage AND s.decision IS NULL)`;
const listColumns = `d.id, d.number, d.title, d.category, d.form, d.status, d.updated, d.created, d.submitted, d.approved, d.urgent, d.held, d.revision, d.stage,
  ${authorColumns}, CASE WHEN d.status = 'pending' THEN ${waiting} END AS waiting,
  CASE WHEN json_valid(d.fields) THEN json_extract(d.fields, '$.amount') END AS amount,
  (SELECT count(*) FROM attachments a WHERE a.document_id = d.id AND a.id IS NOT d.paper_id AND a.id NOT IN (SELECT attachment_id FROM removed_files)) AS files`;
const from = ' FROM documents d JOIN users u ON u.id = d.author_id';

export function documents(ctx) {
  const { get, all, run, atomic, event, rights, notify } = ctx;
  const viewer = (actor) => ({ $user: actor.id, $role: actor.role, $department: actor.department, $today: today() });
  const formOf = (key) => ctx.forms()[key];
  const rawDocument = (id) => get('SELECT * FROM documents WHERE id = ?', id);
  const canView = (actor, id) => Boolean(get('SELECT 1 AS ok' + from + ' WHERE d.id = $id AND ' + participant, { ...viewer(actor), $id: id }));

  function checkItems(value, label) {
    if (!Array.isArray(value) || value.length > 60) throw new Problem(label + '은 60줄까지 입력할 수 있습니다.');
    return value.map((row, index) => {
      const at = label + ' ' + (index + 1) + '번째 줄';
      const name = text(row?.name, at + ' 적요', 100);
      const spec = text(row.spec, at + ' 규격', 100, false);
      const qty = row.qty === '' || row.qty == null ? 1 : Number(row.qty);
      if (!Number.isFinite(qty) || qty <= 0 || qty > 1e6 || Math.abs(qty * 100 - Math.round(qty * 100)) > 1e-6) throw new Problem(at + ' 수량을 확인해 주세요.');
      const price = integer(row.price, at + ' 단가', 0);
      return { name, spec, qty, price, amount: Math.round(qty * price) };
    });
  }

  function checkFields(actor, form, values, complete, old = {}) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Problem('문서 양식 값을 확인해 주세요.');
    const result = {};
    for (const { id, label, type, required, options } of formOf(form).fields) {
      const value = values[id];
      const blank = value === '' || value == null || (type === 'items' && Array.isArray(value) && !value.length);
      if (blank) {
        if (complete && required && !(id === 'amount' && result.items)) throw new Problem(label + '을(를) 입력해 주세요.');
        continue;
      }
      if (type === 'date') result[id] = date(value, label);
      else if (type === 'time') {
        result[id] = text(value, label, 5);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(result[id])) throw new Problem(label + '을(를) 확인해 주세요.');
      } else if (type === 'money') result[id] = integer(value, label);
      else if (type === 'number') result[id] = integer(value, label, 0);
      else if (type === 'days') result[id] = halfUnits(value, label, 0.5) / 2;
      else if (type === 'select') result[id] = pick(value, options, label);
      else if (type === 'check') result[id] = 1;
      else if (type === 'items') result[id] = checkItems(value, label);
      else if (type === 'textarea') result[id] = text(value, label, 3000, complete && required);
      else if (type === 'budget') {
        const chosen = get('SELECT id, code, name, kind, year FROM budgets WHERE id = ?', integer(value, label));
        if (!chosen) throw new Problem('예산 항목을 찾을 수 없습니다.');
        const task = ctx.baseOf(form);
        const expected = task === 'income' ? 'income' : task === 'budgetChange' ? null : 'expense';
        if (expected && expected !== chosen.kind) throw new Problem('문서 양식에 맞는 예산 구분을 선택해 주세요.');
        const nameKey = id === 'budgetId' ? 'budgetName' : 'targetName';
        result[id] = chosen.id;
        result[nameKey] = (old[id] === chosen.id && old[nameKey]) || chosen.year + ' · ' + chosen.code + ' ' + chosen.name;
      } else if (type === 'person') {
        const person = ctx.user(integer(value, label));
        if (!person?.active || person.id === actor.id) throw new Problem(label + '은(는) 본인이 아닌 사용 중인 직원으로 지정해 주세요.');
        result[id] = person.id;
        result.deputyName = person.name + ' (' + person.department + ')';
      } else if (type === 'leave') {
        const leave = get('SELECT document_id, kind, start, end, units FROM leaves WHERE document_id = ? AND user_id = ? AND canceled_by IS NULL', integer(value, label), actor.id);
        if (!leave) throw new Problem('취소할 수 있는 휴가를 찾을 수 없습니다.');
        result[id] = leave.document_id;
        result.leaveName = leave.kind + ' ' + leave.start + ' ~ ' + leave.end + ' (' + leave.units / 2 + '일)';
      } else result[id] = text(value, label, 400, complete && required);
    }
    // 내역표를 쓰면 금액은 항상 내역 합계로 정한다.
    if (result.items && formOf(form).fields.some((item) => item.id === 'amount')) {
      result.amount = result.items.reduce((sum, row) => sum + row.amount, 0);
      if (complete && !result.amount) throw new Problem('내역 합계가 0원입니다.');
    }
    return result;
  }

  function verifyComplete(doc, fields) {
    if (fields.start && fields.end && fields.start > fields.end) throw new Problem('종료일은 시작일과 같거나 이후여야 합니다.');
    if (doc.base === 'leave') {
      if (fields.start.slice(0, 4) !== fields.end.slice(0, 4)) throw new Problem('연도가 바뀌는 휴가는 연도별로 신청해 주세요.');
      const span = (Date.parse(fields.end) - Date.parse(fields.start)) / 86400000 + 1;
      if (fields.days > span) throw new Problem('사용 일수가 신청 기간보다 깁니다.');
    }
    if (doc.base === 'overtime' && fields.from === fields.to) throw new Problem('시작 시각과 종료 시각을 다르게 입력해 주세요.');
    if (fields.budgetId && fields.date && get('SELECT year FROM budgets WHERE id = ?', fields.budgetId).year !== Number(fields.date.slice(0, 4))) {
      throw new Problem('일자의 연도와 예산연도를 맞춰 주세요.');
    }
  }

  function validateEdit(id, actor) {
    const doc = rawDocument(id);
    if (!doc || doc.author_id !== actor.id) throw new Problem('편집할 문서를 찾을 수 없습니다.', 404);
    if (!editable.has(doc.status)) throw new Problem('이 문서는 현재 편집할 수 없습니다.', 409);
    return doc;
  }

  // 나란히 놓인 협조자는 같은 단계로 묶어 동시에 검토한다.
  const withStages = (steps) => steps.reduce((list, step) => {
    const before = list.at(-1);
    return [...list, { ...step, stage: before ? before.stage + (before.kind === 'agree' && step.kind === 'agree' ? 0 : 1) : 1 }];
  }, []);

  const lineOf = (id) => all('SELECT user_id AS id, kind FROM steps WHERE document_id = ? ORDER BY seq', id);

  function saveDocument(actor, input, id) {
    return atomic(() => {
      const old = id ? validateEdit(id, actor) : null;
      if (old && input.updated && input.updated !== old.updated) throw new Problem('문서가 다른 화면에서 변경되었습니다. 다시 열어 주세요.', 409);
      const key = input.form;
      const form = Object.hasOwn(ctx.forms(), key) ? formOf(key) : null;
      if (!form || (old && key !== old.form) || (!old && form.active === false)) throw new Problem('문서 양식을 확인해 주세요.');
      const title = text(input.title, '제목', 150);
      let rich = '';
      let body;
      if (input.rich != null) {
        const model = cleanModel(input.rich);
        if (!model) throw new Problem('본문이 너무 길거나 읽을 수 없는 내용이 있습니다.');
        rich = JSON.stringify(model);
        body = plain(model);
      } else body = text(input.body, '본문', 30000, false);
      const fields = checkFields(actor, key, input.fields || {}, false, old ? parse(old.fields, {}) : {});
      const steps = ctx.cleanSteps(input.steps ?? input.approvers ?? []);
      const readers = ctx.activeIds(input.readers || [], '참조자', 100);
      const people = [actor.id, ...steps.map((step) => step.id), ...readers];
      if (new Set(people).size !== people.length) throw new Problem('기안자, 결재자, 참조자는 서로 다른 직원을 선택해 주세요.');
      const retention = pick(input.retention ?? old?.retention ?? form.retention, retentions, '보존기간');
      const disclosure = pick(input.disclosure ?? old?.disclosure ?? '비공개', disclosures, '공개 구분');
      // PDF 서류 결재는 업무 구분을 기안자가 고른다. 결재란 자리는 쪽 크기에 대한 비율로 저장한다.
      const category = form.paper ? pick(input.category ?? old?.category ?? 'general', Object.keys(categories), '업무 구분') : form.category;
      const layout = form.paper && input.layout ? JSON.stringify({ box: { ...ctx.cleanBox(input.layout.box, 200, '결재란'), align: 'right' }, room: input.layout.room === true, ...(input.layout.facts ? { facts: ctx.cleanBox(input.layout.facts, 200, '문서 정보표') } : {}) }) : old?.paper_layout || '';
      const access = category === 'hr' ? 'line' : pick(input.access ?? old?.access ?? 'line', Object.keys(accesses), '열람 범위');
      const folder = input.folder_id ? get('SELECT id FROM folders WHERE id = ?', integer(input.folder_id, '문서철'))?.id : null;
      if (input.folder_id && !folder) throw new Problem('문서철을 찾을 수 없습니다.');
      const urgent = input.urgent === true ? 1 : 0;
      const stamp = new Date(Math.max(Date.now(), old ? Date.parse(old.updated) + 1 : 0)).toISOString();
      if (old) {
        run(`UPDATE documents SET title = ?, body = ?, rich = ?, fields = ?, retention = ?, category = ?, paper_layout = ?, access = ?, disclosure = ?, folder_id = ?, urgent = ?, updated = ? WHERE id = ?`,
          title, body, rich, JSON.stringify(fields), retention, category, layout, access, disclosure, folder, urgent, stamp, id);
      } else {
        id = Number(run(`INSERT INTO documents(paper_layout, author_id, form, base, category, title, body, rich, fields, retention, access, disclosure, folder_id, urgent, status, created, updated)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
        layout, actor.id, key, ctx.baseOf(key), category, title, body, rich, JSON.stringify(fields), retention, access, disclosure, folder, urgent, stamp, stamp).lastInsertRowid);
      }
      if (JSON.stringify(lineOf(id)) !== JSON.stringify(steps.map(({ id: person, kind }) => ({ id: person, kind })))) {
        run('DELETE FROM steps WHERE document_id = ?', id);
        withStages(steps).forEach((step, index) => {
          const person = ctx.user(step.id);
          run('INSERT INTO steps(document_id, seq, stage, user_id, kind, name, department, job) VALUES(?, ?, ?, ?, ?, ?, ?, ?)', id, index + 1, step.stage, step.id, step.kind, person.name, person.department, person.position);
        });
      }
      run('DELETE FROM readers WHERE document_id = ?', id);
      readers.forEach((person) => run("INSERT INTO readers(document_id, user_id, kind, added) VALUES(?, ?, 'ref', ?)", id, person, stamp));
      const links = Array.isArray(input.links) ? [...new Set(input.links.map((link) => integer(link, '관련 문서')))] : [];
      if (links.length > 10) throw new Problem('관련 문서는 10건까지 연결할 수 있습니다.');
      const before = new Set(all('SELECT linked_id FROM links WHERE document_id = ?', id).map((row) => row.linked_id));
      for (const link of links) {
        if (before.has(link)) continue;
        const target = rawDocument(link);
        if (link === id || !target || target.status !== 'approved' || !canView(actor, link)) throw new Problem('연결할 수 있는 완료 문서를 선택해 주세요.');
        // 연결하면 결재선 사람도 볼 수 있게 되므로, 인사 문서는 본인이 쓴 것만 연결한다.
        if (target.category === 'hr' && target.author_id !== actor.id) throw new Problem('다른 직원의 인사 문서는 연결할 수 없습니다.', 403);
      }
      run('DELETE FROM links WHERE document_id = ?', id);
      links.forEach((link) => run('INSERT INTO links VALUES(?, ?)', id, link));
      event(actor, old ? '문서 수정' : '임시저장', '', id);
      return { id, updated: stamp };
    });
  }

  const stepsOf = (id) => all(`SELECT seq, stage, user_id AS id, kind, name, department, job, decision, comment, acted, delegated, actor_id, actor_name, actor_job, sign_id, confirmed
    FROM steps WHERE document_id = ? ORDER BY seq`, id);
  // 결재받는 서류(paper) 자체는 붙임 목록에 넣지 않는다.
  const filesOf = (id) => all('SELECT id, filename, length(data) AS bytes FROM attachments WHERE document_id = ? AND id NOT IN (SELECT attachment_id FROM removed_files) AND id IS NOT (SELECT paper_id FROM documents WHERE id = ?) ORDER BY id', id, id);
  // 문서의 바탕이 되는 PDF: 기안자가 올린 서류이거나, 관리자가 만든 PDF 양식이다.
  function pdfOf(doc) {
    if (!doc.paper_id) return formOf(doc.form)?.pdf || null;
    const { box, room, facts } = parse(doc.paper_layout, {});
    return { url: '/api/documents/' + doc.id + '/files/' + doc.paper_id + '?preview=1', sizes: parse(doc.paper_sizes, []), marks: box ? [{ type: 'signTable', ...box }, ...(facts ? [{ type: 'facts', rows: Object.keys(factTypes), ...facts }] : [])] : [], stamp: true, room: room && box ? box.page : 0, paper: true };
  }
  // 관련 문서는 그 문서를 결재하는 사람이 근거를 확인하도록 여는 것이다. 참조자나 같은 부서 사람에게까지 열리지는 않는다.
  const linkedVisible = (id, via, actor) => Boolean(via && get('SELECT 1 FROM links WHERE document_id = ? AND linked_id = ?', via, id) && canView(actor, via) &&
    get(`SELECT 1 AS ok${from} WHERE d.id = $id AND (EXISTS(SELECT 1 FROM steps s WHERE s.document_id = d.id AND (s.user_id = $user OR s.actor_id = $user)) OR (d.status = 'pending' AND ${myTurn}))`,
      { $id: via, $user: actor.id, $today: today() }));

  // 지금 이 사람이 처리할 결재 칸. 내 칸이 먼저이고, 없으면 대결로 맡은 칸을 준다.
  function turnOf(actor, doc, steps) {
    if (doc.status !== 'pending') return null;
    const open = steps.filter((step) => step.stage === doc.stage && !step.decision);
    const own = open.find((step) => step.id === actor.id);
    if (own) return { ...own, proxy: false };
    if (doc.author_id === actor.id) return null;
    const proxy = open.find((step) => ctx.absentNow(step.id)?.deputy_id === actor.id);
    return proxy ? { ...proxy, proxy: true } : null;
  }

  function getDocument(actor, id, via) {
    const direct = canView(actor, id);
    if (!direct && !linkedVisible(id, via, actor)) throw new Problem('문서를 찾을 수 없습니다.', 404);
    const doc = get(`SELECT d.*, ${authorColumns}, CASE WHEN d.submitted IS NULL THEN u.sign_id ELSE d.sign_id END AS author_sign, (SELECT year || ' ' || name FROM folders WHERE id = d.folder_id) AS folder` + from + ' WHERE d.id = ?', id);
    const steps = stepsOf(id).map((step) => {
      const away = doc.status === 'pending' && step.stage === doc.stage && !step.decision ? ctx.absentNow(step.id) : null;
      return away ? { ...step, away: { until: away.end, deputy: away.deputy_id === doc.author_id ? '' : away.deputy } } : step;
    });
    const fields = parse(doc.fields, {});
    const turn = direct ? turnOf(actor, doc, steps) : null;
    const lastStage = steps.at(-1)?.stage;
    const own = doc.author_id === actor.id;
    const office = ['admin', 'clerk'].includes(actor.role);
    const involved = own || steps.some((step) => step.id === actor.id || step.actor_id === actor.id);
    return {
      ...doc, rich: parse(doc.rich, null), fields, steps, attachments: filesOf(id),
      formName: formOf(doc.form)?.name || doc.form, formFields: formOf(doc.form)?.fields || [], pdf: pdfOf(doc), isPaper: Boolean(formOf(doc.form)?.paper),
      readers: all('SELECT u.id, u.name, u.department, r.kind, r.read_at FROM readers r JOIN users u ON u.id = r.user_id WHERE r.document_id = ? ORDER BY r.kind DESC, u.name', id),
      dispatch: get('SELECT seal_id, sealed, sealed_by, sent, method, note, sent_by FROM dispatches WHERE document_id = ?', id) || null,
      links: all(`SELECT d.id, d.number, d.title, d.form FROM links l JOIN documents d ON d.id = l.linked_id WHERE l.document_id = ? ORDER BY d.id`, id)
        .map((link) => canView(actor, link.id) || linkedVisible(link.id, id, actor) ? { ...link, open: true } : { ...link, title: '열람 권한이 없는 문서', open: false }),
      via: direct ? null : via,
      ...(direct ? {
        comments: all('SELECT c.id, c.body, c.created, u.name, u.id AS user_id FROM comments c JOIN users u ON u.id = c.user_id WHERE c.document_id = ? ORDER BY c.id', id),
        backlinks: all('SELECT d.id, d.number, d.title, d.form' + from + ` JOIN links l ON l.document_id = d.id WHERE l.linked_id = $id AND d.status <> 'draft' AND ` + participant + ' ORDER BY d.id', { ...viewer(actor), $id: id }),
        events: all('SELECT id, actor_name, action, detail, created FROM events WHERE document_id = ? ORDER BY id DESC', id),
        versions: own ? all('SELECT revision, created FROM revisions WHERE document_id = ? ORDER BY revision DESC', id) : [],
        turn: turn && {
          seq: turn.seq, kind: turn.kind, proxyFor: turn.proxy ? turn.name + ' ' + turn.job : '', last: turn.stage === lastStage, canReturn: doc.stage > 1 && steps.every((step) => step.stage !== doc.stage - 1 || ctx.user(step.id).active),
          canFinalize: turn.kind === 'approve' && turn.stage < lastStage && ctx.mayDelegate(doc.form, turn.job, ctx.amountOf(doc.form, fields))
        },
        canEdit: own && editable.has(doc.status),
        canRecall: own && doc.status === 'pending',
        canDecide: Boolean(turn),
        canConfirm: steps.some((step) => step.id === actor.id && step.actor_id && step.actor_id !== actor.id && step.decision === 'approve' && !step.confirmed),
        // 인사 문서는 기안자와 인사 담당만 공람을 지정할 수 있다.
        canCirculate: doc.category === 'hr' ? doc.status === 'approved' && (own || actor.role === 'hr') : doc.status === 'approved' ? involved || office : doc.form === 'incoming' && doc.status === 'pending' && (involved || office),
        canComment: ['pending', 'approved'].includes(doc.status),
        canReassign: actor.role === 'admin' && doc.status === 'pending',
        canSeal: office && doc.form === 'outgoing' && doc.status === 'approved',
        canCopy: own || doc.category !== 'hr'
      } : { comments: [], backlinks: [], events: [], versions: [], turn: null })
    };
  }

  // 참조·공람자가 문서를 처음 열면 확인 시각이 자동으로 남는다.
  function openDocument(actor, id, via) {
    const doc = getDocument(actor, id, via);
    if (!via) {
      run('UPDATE notices SET read_at = ? WHERE user_id = ? AND document_id = ? AND read_at IS NULL', now(), actor.id, id);
      const mine = doc.readers.find((reader) => reader.id === actor.id && !reader.read_at);
      if (mine && doc.status !== 'draft') {
        mine.read_at = now();
        run('UPDATE readers SET read_at = ? WHERE document_id = ? AND user_id = ?', mine.read_at, id, actor.id);
      }
    }
    return doc;
  }

  function listing(actor, query) {
    const bucket = Object.hasOwn(buckets, query.box) ? query.box : 'all';
    const cond = [participant, buckets[bucket]];
    const args = viewer(actor);
    if (Object.hasOwn(categories, query.category)) { cond.push('d.category = $category'); args.$category = query.category; }
    if (Object.hasOwn(ctx.forms(), query.form)) { cond.push('d.form IN (SELECT value FROM json_each($forms))'); args.$forms = JSON.stringify(ctx.formFamily(query.form)); }
    if (['draft', 'pending', 'approved', 'rejected', 'recalled'].includes(query.status)) { cond.push('d.status = $status'); args.$status = query.status; }
    if (query.folder) { cond.push('d.folder_id = $folder'); args.$folder = integer(query.folder, '문서철'); }
    if (query.q?.trim()) {
      args.$q = query.q.trim().slice(0, 150).toLowerCase();
      cond.push(`(instr(lower(d.title), $q) OR instr(lower(COALESCE(d.number, '')), $q) OR instr(lower(COALESCE(d.author_name, u.name)), $q) OR instr(lower(d.body), $q)
        OR EXISTS(SELECT 1 FROM attachments a WHERE a.document_id = d.id AND instr(lower(a.filename), $q) AND a.id NOT IN (SELECT attachment_id FROM removed_files)))`);
    }
    if (query.from) { args.$from = date(query.from, '검색 시작일'); cond.push("date(d.created, '+9 hours') >= $from"); }
    if (query.to) { args.$to = date(query.to, '검색 종료일'); cond.push("date(d.created, '+9 hours') <= $to"); }
    const size = 30;
    const page = integer(query.page || 1, '페이지', 1, 500000);
    const where = ' WHERE ' + cond.join(' AND ');
    const { total } = get('SELECT count(*) AS total' + from + where, args);
    const order = bucket === 'inbox' ? ' ORDER BY d.urgent DESC, d.updated DESC, d.id DESC' : ' ORDER BY d.updated DESC, d.id DESC';
    const items = all('SELECT ' + listColumns + from + where + order + ' LIMIT $limit OFFSET $offset', { ...args, $limit: size, $offset: (page - 1) * size });
    return { items, total, page, size };
  }

  function counts(actor) {
    return get(`SELECT ${['inbox', 'upcoming', 'progress', 'drafts', 'archive', 'review', 'unread', 'dispatch'].map((key) =>
      'COALESCE(SUM(CASE WHEN ' + buckets[key] + ' THEN 1 ELSE 0 END), 0) AS ' + key).join(', ')} ${from} WHERE ${participant}`, viewer(actor));
  }

  // 관리자가 처음에 빠뜨리기 쉬운 설정. 모두 마치면 대시보드에서 사라진다.
  const setupTips = () => ({ alone: get('SELECT count(*) AS n FROM users WHERE active = 1').n < 2, noFinal: !ctx.options().finalPosition, noInfo: !ctx.orgInfo().address });

  const dashboard = (actor) => ({
    ...(actor.role === 'admin' ? { tips: setupTips() } : {}),
    counts: counts(actor), inbox: listing(actor, { box: 'inbox' }).items.slice(0, 6),
    progress: listing(actor, { box: 'progress' }).items.slice(0, 5), recent: listing(actor, { box: 'all' }).items.slice(0, 7)
  });

  function issueNumber(doc, author) {
    const { numbering, shortName } = ctx.options();
    const year = yearNow();
    const [counter, prefix, digits] = doc.form === 'incoming' ? ['incoming', '접수-' + year + '-', 4]
      : numbering === 'org' ? ['org', shortName + ' ' + year + '-', 3]
        : numbering === 'department' ? ['dept:' + author.department, author.department + '-' + year + '-', 4]
          : [doc.category, categories[doc.category].prefix + '-' + year + '-', 4];
    for (;;) {
      const { value } = get(`INSERT INTO counters VALUES(?, ?, 1) ON CONFLICT(year, category) DO UPDATE SET value = value + 1 RETURNING value`, year, counter);
      const number = prefix + String(value).padStart(digits, '0');
      if (!get('SELECT 1 FROM documents WHERE number = ?', number)) return number;
    }
  }

  function askPerson(doc, person) {
    const away = ctx.absentNow(person.id);
    notify([person.id], doc, 'request', '결재 요청');
    if (away && away.deputy_id !== doc.author_id) notify([away.deputy_id], doc, 'request', person.name + ' 님 대결 요청');
  }
  const askStage = (doc, stage) => all('SELECT user_id AS id, name FROM steps WHERE document_id = ? AND stage = ? AND decision IS NULL', doc.id, stage).forEach((person) => askPerson(doc, person));

  function submit(actor, id, updated) {
    return atomic(() => {
      const doc = validateEdit(id, actor);
      if (updated && updated !== doc.updated) throw new Problem('문서가 다른 화면에서 변경되었습니다. 다시 열어 주세요.', 409);
      const old = parse(doc.fields, {});
      const fields = checkFields(actor, doc.form, old, true, old);
      verifyComplete(doc, fields);
      if (formOf(doc.form).paper) {
        if (!doc.paper_id) throw new Problem('결재받을 PDF 서류를 올려 주세요.');
        const { box, facts } = parse(doc.paper_layout, {});
        const pages = parse(doc.paper_sizes, []).length;
        if (!box || box.page > pages || facts?.page > pages) throw new Problem('결재란 자리를 정해 주세요.');
      }
      if (formOf(doc.form).attach && !filesOf(id).length) throw new Problem('결재받을 파일을 첨부해 주세요.');
      const line = lineOf(id);
      if (!line.some((step) => step.kind === 'approve')) throw new Problem('결재자를 한 명 이상 지정해 주세요.');
      if (line.at(-1).kind !== 'approve') throw new Problem('결재선의 마지막은 협조가 아닌 결재여야 합니다.');
      ctx.activeIds(line.map((step) => step.id), '결재선', 15);
      ctx.checkFinal(doc.form, ctx.user(line.at(-1).id).position, ctx.amountOf(doc.form, fields), actor.position);
      const readers = ctx.activeIds(all('SELECT user_id FROM readers WHERE document_id = ?', id).map((row) => row.user_id), '참조자', 100);
      ctx.checkPosting(doc, fields);
      const number = doc.number || (doc.form === 'incoming' || ctx.options().numberAt === 'submit' ? issueNumber(doc, actor) : null);
      const stamp = now();
      run('DELETE FROM steps WHERE document_id = ?', id);
      withStages(line).forEach((step, index) => {
        const person = ctx.user(step.id);
        run('INSERT INTO steps(document_id, seq, stage, user_id, kind, name, department, job) VALUES(?, ?, ?, ?, ?, ?, ?, ?)', id, index + 1, step.stage, step.id, step.kind, person.name, person.department, person.position);
      });
      run(`UPDATE documents SET number = ?, status = 'pending', stage = 1, revision = revision + 1, submitted = ?, updated = ?, fields = ?, held = '',
        author_name = ?, author_department = ?, author_job = ?, sign_id = ? WHERE id = ?`, number, stamp, stamp, JSON.stringify(fields), actor.name, actor.department, actor.position, ctx.user(actor.id).sign_id, id);
      const submitted = getDocument(actor, id);
      const { title, body, rich, form, formName, formFields, retention, disclosure, author, department, author_position, steps, attachments, revision, category } = submitted;
      run('INSERT INTO revisions VALUES(?, ?, ?, ?)', id, revision, JSON.stringify({
        title, body, rich, fields, number, form, formName, formFields, category, retention, disclosure, author, department, author_position, steps, readers: submitted.readers, attachments, submitted: stamp,
        ...(doc.paper_id ? { pdf: { ...submitted.pdf, url: '/api/documents/' + id + '/revisions/' + revision + '/files/' + doc.paper_id + '?preview=1' } } : {})
      }), stamp);
      for (const file of [...attachments, ...(doc.paper_id ? [{ id: doc.paper_id }] : [])]) run('INSERT INTO revision_files VALUES(?, ?, ?)', id, revision, file.id);
      // 결재자가 연결된 문서를 읽게 되므로, 원래 문서에도 어디에 연결됐는지 남긴다.
      const linkedBy = category === 'hr' ? '인사 문서' : title;
      for (const link of submitted.links) if (!get("SELECT 1 FROM events WHERE document_id = ? AND action = '다른 문서에 연결' AND actor_id = ? AND detail = ?", link.id, actor.id, linkedBy)) event(actor, '다른 문서에 연결', linkedBy, link.id);
      event(actor, doc.revision ? '재상신' : '상신', steps.map((step) => step.name + (step.kind === 'agree' ? '(협조)' : '')).join(' → '), id);
      askStage(submitted, 1);
      notify(readers, submitted, 'ref', '참조 문서');
      return getDocument(actor, id);
    });
  }

  function sealOf(id) {
    const doc = rawDocument(id);
    const steps = all('SELECT seq, stage, user_id, kind, decision, comment, acted, delegated, actor_id FROM steps WHERE document_id = ? ORDER BY seq', id);
    const files = all('SELECT id, filename, data FROM attachments WHERE document_id = ? AND id NOT IN (SELECT attachment_id FROM removed_files) ORDER BY id', id)
      .map((file) => [file.id, file.filename, sha256(file.data)]);
    // PDF 양식은 바탕이 된 PDF가 바뀌지 않았는지도 함께 확인한다. 나머지 양식의 계산 방식은 예전 그대로다.
    const { pdf, fields: slots } = formOf(doc.form) || {};
    const paper = doc.paper_id ? [doc.paper_id, doc.paper_layout] : pdf ? [sha256(ctx.formFile(pdf.file).data), pdf.marks, pdf.stamp, slots, ...(pdf.room ? [pdf.room] : [])] : [];
    return sha256(JSON.stringify([doc.number, doc.form, doc.author_id, doc.title, doc.body, doc.rich, doc.fields, doc.revision, doc.submitted, doc.approved, steps.map(Object.values), files, ...paper]));
  }

  function verify(actor, id) {
    getDocument(actor, id);
    const doc = rawDocument(id);
    if (doc.status !== 'approved') throw new Problem('결재가 끝난 문서만 확인할 수 있습니다.', 409);
    if (!doc.seal) return { ok: null, seal: '' };
    return { ok: sealOf(id) === doc.seal, seal: doc.seal };
  }

  function complete(actor, doc, stamp) {
    ctx.post(actor, doc, doc.fields);
    const number = doc.number || issueNumber(doc, { department: doc.author_department });
    run("UPDATE documents SET number = ?, status = 'approved', approved = ?, updated = ?, held = '' WHERE id = ?", number, stamp, stamp, doc.id);
    run('UPDATE documents SET seal = ? WHERE id = ?', sealOf(doc.id), doc.id);
    notify([doc.author_id], doc, 'approved', '결재 완료');
    if (doc.form === 'outgoing') notify(all("SELECT id FROM users WHERE role = 'clerk' AND active = 1").map((row) => row.id).filter((id) => id !== doc.author_id), doc, 'dispatch', '발송할 공문');
    ctx.touched();
  }

  const actionNames = { approve: '승인', finalize: '전결', reject: '반려', return: '이전 단계로 반려', hold: '보류', recall: '회수' };

  function decide(actor, id, input) {
    return atomic(() => {
      const doc = getDocument(actor, id);
      const { action } = input;
      if (!Object.hasOwn(actionNames, action)) throw new Problem('처리 종류를 확인해 주세요.');
      const { turn } = doc;
      if (action === 'recall' ? !doc.canRecall : !turn) throw new Problem('현재 문서 상태에서는 이 작업을 할 수 없습니다.', 409);
      if (input.revision !== doc.revision || input.stage !== doc.stage) throw new Problem('결재 단계가 바뀌었습니다. 문서를 다시 열어 주세요.', 409);
      if (action === 'finalize' && !turn.canFinalize) throw new Problem('위임전결 규정에 없는 문서입니다.', 403);
      if (action === 'return' && !turn.canReturn) throw new Problem(doc.stage > 1 ? '앞 단계에 사용 중지된 결재자가 있어 되돌릴 수 없습니다. 기안자에게 반려하거나 관리자에게 결재자 변경을 요청해 주세요.' : '첫 단계에서는 기안자에게 반려해 주세요.', 409);
      if (action !== 'recall' && ctx.options().approvalPassword && !ctx.checkPassword(actor, input.password)) throw new Problem('결재 비밀번호를 확인해 주세요.', 403);
      const comment = text(input.comment, '의견', 2000, ['reject', 'return', 'hold'].includes(action));
      const stamp = now();
      if (action === 'recall') {
        run("UPDATE documents SET status = 'recalled', updated = ?, held = '' WHERE id = ?", stamp, id);
        event(actor, '회수', comment, id);
        run('DELETE FROM notices WHERE document_id = ? AND read_at IS NULL', id);
        ctx.ping(doc.steps.map((step) => step.id));
        return getDocument(actor, id);
      }
      const proxied = turn.proxyFor ? '대결: ' + turn.proxyFor : '';
      const note = [proxied, comment].filter(Boolean).join('\n');
      if (action === 'hold') {
        run('UPDATE documents SET held = ?, updated = ? WHERE id = ?', actor.name + ': ' + comment, stamp, id);
        event(actor, '보류', note, id);
        notify([doc.author_id], doc, 'held', '결재 보류');
        return getDocument(actor, id);
      }
      if (action === 'return') {
        const previous = doc.stage - 1;
        run(`UPDATE steps SET decision = NULL, comment = '', acted = NULL, delegated = 0, actor_id = NULL, actor_name = NULL, actor_job = NULL, sign_id = NULL, confirmed = NULL
          WHERE document_id = ? AND stage IN (?, ?)`, id, previous, doc.stage);
        run("UPDATE documents SET stage = ?, updated = ?, held = '' WHERE id = ?", previous, stamp, id);
        event(actor, '이전 단계로 반려', note, id);
        askStage(doc, previous);
        return { id, status: 'pending' };
      }
      const self = ctx.user(actor.id);
      // 마지막 결재자가 전결 규정에 있는 직위이면 전결로 표시한다(최고 결재권자가 아니라는 뜻).
      const delegated = action === 'finalize' || (action === 'approve' && turn.last && turn.kind === 'approve' &&
        ctx.mayDelegate(doc.form, doc.steps[turn.seq - 1].job, ctx.amountOf(doc.form, doc.fields))) ? 1 : 0;
      run(`UPDATE steps SET decision = ?, comment = ?, acted = ?, delegated = ?, actor_id = ?, actor_name = ?, actor_job = ?, sign_id = ? WHERE document_id = ? AND seq = ?`,
        action === 'reject' ? 'reject' : 'approve', comment, stamp, delegated, actor.id, self.name, self.position, self.sign_id, id, turn.seq);
      if (action === 'reject') {
        run("UPDATE documents SET status = 'rejected', updated = ?, held = '' WHERE id = ?", stamp, id);
        event(actor, '반려', note, id);
        notify([doc.author_id], doc, 'rejected', '반려');
        run("DELETE FROM notices WHERE document_id = ? AND kind IN ('request', 'ref') AND read_at IS NULL", id);
        return { id, status: 'rejected' };
      }
      if (action === 'finalize') run("UPDATE steps SET decision = 'skip', acted = ? WHERE document_id = ? AND decision IS NULL", stamp, id);
      const open = get('SELECT 1 FROM steps WHERE document_id = ? AND stage = ? AND decision IS NULL', id, doc.stage);
      const final = !open && (action === 'finalize' || turn.last);
      event(actor, (final ? (delegated ? '전결' : '최종 승인') : turn.kind === 'agree' ? '협조' : '승인') + (proxied ? '(대결)' : ''), note, id);
      if (proxied) notify([doc.steps[turn.seq - 1].id], doc, 'review', '대결 처리됨 · 확인 필요');
      if (final) complete(actor, doc, stamp);
      else {
        // 함께 검토하는 다른 협조자가 보류해 둔 것은 그대로 둔다.
        const held = open && !doc.held.startsWith(self.name + ': ') ? doc.held : '';
        run('UPDATE documents SET stage = ?, updated = ?, held = ? WHERE id = ?', open ? doc.stage : doc.stage + 1, stamp, held, id);
        if (!open) askStage(doc, doc.stage + 1);
      }
      // 대결자는 처리한 뒤에도 문서를 볼 수 있으므로 결과를 그대로 돌려준다.
      return getDocument(actor, id);
    });
  }

  // 한 건이 실패해도 나머지는 처리하고, 건마다 결과를 알려 준다.
  function decideMany(actor, input) {
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) throw new Problem('한 번에 50건까지 결재할 수 있습니다.');
    if (ctx.options().approvalPassword && !ctx.checkPassword(actor, input.password)) throw new Problem('결재 비밀번호를 확인해 주세요.', 403);
    return { results: input.items.map((item) => {
      try {
        const id = integer(item?.id, '문서');
        const done = decide(actor, id, { action: 'approve', revision: item.revision, stage: item.stage, comment: input.comment, password: input.password });
        return { id, ok: true, status: done.status };
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        return { id: item?.id, ok: false, error: error.message };
      }
    }) };
  }

  function confirmReview(actor, id) {
    return atomic(() => {
      if (!getDocument(actor, id).canConfirm) throw new Problem('확인할 대결 문서가 없습니다.', 409);
      run("UPDATE steps SET confirmed = ? WHERE document_id = ? AND user_id = ? AND actor_id <> user_id AND confirmed IS NULL", now(), id, actor.id);
      event(actor, '대결 문서 사후 확인', '', id);
      return { ok: true };
    });
  }

  function circulate(actor, id, input) {
    return atomic(() => {
      const doc = getDocument(actor, id);
      if (!doc.canCirculate) throw new Problem('이 문서를 공람할 수 없습니다.', 403);
      const already = new Set([doc.author_id, ...doc.readers.map((reader) => reader.id)]);
      const people = ctx.activeIds(input.users, '공람 대상', 200).filter((person) => !already.has(person));
      if (!people.length) throw new Problem('새로 공람할 직원을 선택해 주세요.');
      const stamp = now();
      people.forEach((person) => run("INSERT INTO readers(document_id, user_id, kind, added) VALUES(?, ?, 'circulate', ?)", id, person, stamp));
      event(actor, '공람 지정', people.map((person) => ctx.user(person).name).join(', '), id);
      notify(people, doc, 'circulate', '공람 문서');
      return getDocument(actor, id);
    });
  }

  function comment(actor, id, input) {
    return atomic(() => {
      const doc = getDocument(actor, id);
      if (!doc.canComment) throw new Problem('지금은 의견을 남길 수 없습니다.', 409);
      run('INSERT INTO comments(document_id, user_id, body, created) VALUES(?, ?, ?, ?)', id, actor.id, text(input.body, '의견', 2000), now());
      const people = new Set([doc.author_id, ...doc.steps.filter((step) => step.actor_id).map((step) => step.actor_id), ...doc.comments.map((row) => row.user_id)]);
      people.delete(actor.id);
      notify([...people], doc, 'comment', actor.name + ' 님의 의견');
      return getDocument(actor, id);
    });
  }

  function reassign(actor, id, input) {
    return atomic(() => {
      rights(actor, ['admin']);
      const doc = rawDocument(id);
      const step = get('SELECT * FROM steps WHERE document_id = ? AND seq = ? AND decision IS NULL', id, integer(input.seq, '결재 순서'));
      if (!doc || doc.status !== 'pending' || !step) throw new Problem('변경할 결재 칸을 찾을 수 없습니다.', 404);
      const person = ctx.user(integer(input.user_id, '새 결재자'));
      const reason = text(input.reason, '변경 사유', 300);
      if (!person?.active) throw new Problem('사용 중인 직원을 선택해 주세요.');
      // 인사 문서의 결재 칸을 관리자 자신에게 옮겨 내용을 보는 일을 막는다.
      if (doc.category === 'hr' && person.id === actor.id) throw new Problem('인사 문서의 결재는 관리자 본인에게 넘길 수 없습니다. 다른 직원을 선택해 주세요.', 403);
      if (person.id === doc.author_id || get('SELECT 1 FROM steps WHERE document_id = ? AND user_id = ?', id, person.id)) throw new Problem('기안자나 이미 결재선에 있는 직원은 선택할 수 없습니다.');
      run('DELETE FROM readers WHERE document_id = ? AND user_id = ?', id, person.id);
      run('UPDATE steps SET user_id = ?, name = ?, department = ?, job = ? WHERE document_id = ? AND seq = ?', person.id, person.name, person.department, person.position, id, step.seq);
      event(actor, '결재자 변경', step.name + ' → ' + person.name + ' · ' + reason, id);
      if (doc.held.startsWith(step.name + ': ')) run("UPDATE documents SET held = '' WHERE id = ?", id);
      if (step.stage === doc.stage) askPerson(doc, person);
      return { ok: true };
    });
  }

  // 퇴직·휴직·인사이동 때 남은 결재를 다른 직원에게 한꺼번에 넘긴다. 인사 문서는 제목을 보지 않고도 넘길 수 있다.
  const waitingSteps = (userId) => all(`SELECT d.id, d.author_id, d.category, d.title, d.stage AS now, d.form, s.seq, s.stage FROM steps s JOIN documents d ON d.id = s.document_id
    WHERE s.user_id = ? AND s.decision IS NULL AND d.status = 'pending' ORDER BY d.id`, userId);
  function transferSteps(actor, input) {
    return atomic(() => {
      rights(actor, ['admin']);
      const [from, to] = [ctx.user(integer(input.from, '넘기는 직원')), ctx.user(integer(input.to, '받는 직원'))];
      const reason = text(input.reason, '사유', 300);
      if (!from || !to?.active || from.id === to.id) throw new Problem('결재를 받을 사용 중인 직원을 선택해 주세요.');
      let moved = 0;
      let skipped = 0;
      for (const row of waitingSteps(from.id)) {
        if (row.author_id === to.id || (row.category === 'hr' && to.id === actor.id) || get('SELECT 1 FROM steps WHERE document_id = ? AND user_id = ?', row.id, to.id)) { skipped += 1; continue; }
        reassign(actor, row.id, { seq: row.seq, user_id: to.id, reason });
        moved += 1;
      }
      event(actor, '결재 넘기기', from.name + ' → ' + to.name + ' · ' + moved + '건 · ' + reason);
      return { moved, skipped };
    });
  }

  function addAttachment(actor, id, filename, bytes) {
    return atomic(() => {
      validateEdit(id, actor);
      filename = text(cleanFileName(filename), '파일명', 180);
      if (!bytes.length || bytes.length > fileLimit.bytes) throw new Problem('첨부파일은 1바이트 이상 30MB 이하여야 합니다.');
      if (filesOf(id).length >= fileLimit.count) throw new Problem('첨부파일은 최대 ' + fileLimit.count + '개까지 등록할 수 있습니다.');
      const file = run('INSERT INTO attachments(document_id, filename, data) VALUES(?, ?, ?)', id, filename, bytes);
      event(actor, '첨부 등록', filename, id);
      return { id: Number(file.lastInsertRowid), filename, bytes: bytes.length };
    });
  }

  function dropFile(fileId) {
    // 이미 상신한 적이 있는 파일은 상신 원본에 남겨 두고 새 문서에서만 뺀다.
    if (get('SELECT 1 FROM revision_files WHERE attachment_id = ? LIMIT 1', fileId)) run('INSERT INTO removed_files VALUES(?)', fileId);
    else run('DELETE FROM attachments WHERE id = ?', fileId);
  }

  // 결재받을 PDF 서류를 올리거나 바꾼다.
  function setPaper(actor, id, filename, bytes, sizes) {
    return atomic(() => {
      const doc = validateEdit(id, actor);
      if (!formOf(doc.form)?.paper) throw new Problem('이 양식에는 PDF 서류를 올릴 수 없습니다.');
      filename = text(cleanFileName(filename), '파일명', 180);
      const file = Number(run('INSERT INTO attachments(document_id, filename, data) VALUES(?, ?, ?)', id, filename, bytes).lastInsertRowid);
      run('UPDATE documents SET paper_id = ?, paper_sizes = ? WHERE id = ?', file, JSON.stringify(sizes), id);
      if (doc.paper_id) dropFile(doc.paper_id);
      event(actor, doc.paper_id ? '서류 바꿈' : '서류 올림', filename, id);
      return { id: file, filename, sizes };
    });
  }

  const liveFile = ' FROM attachments WHERE document_id = ? AND id = ? AND id NOT IN (SELECT attachment_id FROM removed_files)';
  function attachment(actor, id, fileId, via) {
    if (!canView(actor, id) && !linkedVisible(id, via, actor)) throw new Problem('첨부파일을 찾을 수 없습니다.', 404);
    const file = get('SELECT filename, data' + liveFile, id, fileId);
    if (!file) throw new Problem('첨부파일을 찾을 수 없습니다.', 404);
    return file;
  }

  function removeAttachment(actor, id, fileId) {
    return atomic(() => {
      const doc = validateEdit(id, actor);
      const file = fileId === doc.paper_id ? null : get('SELECT filename' + liveFile, id, fileId);
      if (!file) throw new Problem('첨부파일을 찾을 수 없습니다.', 404);
      dropFile(fileId);
      event(actor, '첨부 삭제', file.filename, id);
      return { ok: true };
    });
  }

  function removeDraft(actor, id) {
    return atomic(() => {
      const doc = validateEdit(id, actor);
      if (doc.revision) throw new Problem('한 번이라도 상신한 문서는 기록을 남기기 위해 지울 수 없습니다.', 409);
      for (const table of ['steps', 'readers', 'links', 'attachments', 'events', 'comments', 'notices']) run('DELETE FROM ' + table + ' WHERE document_id = ?', id);
      run('DELETE FROM documents WHERE id = ?', id);
      return { ok: true };
    });
  }

  function getRevision(actor, id, revision, fileId) {
    const row = get('SELECT r.snapshot, r.created FROM revisions r JOIN documents d ON d.id = r.document_id WHERE r.document_id = ? AND r.revision = ? AND d.author_id = ?', id, revision, actor.id);
    if (!row) throw new Problem('상신 원본을 찾을 수 없습니다.', 404);
    if (!fileId) {
      const snapshot = parse(row.snapshot, {});
      const form = formOf(snapshot.form);
      // 1.0 이전 판에서 상신한 원본은 결재선 이름이 달라 새 모양으로 바꿔 준다.
      const steps = snapshot.steps || (snapshot.approvers || []).map((step) => ({ ...step, seq: step.position, stage: step.position, kind: 'approve' }));
      return { formName: form?.name || snapshot.form, formFields: form?.fields || [], pdf: form?.pdf || null, category: form?.category, comments: [], links: [], ...snapshot, steps, created: row.created, revision, id };
    }
    const file = get('SELECT a.filename, a.data FROM revision_files f JOIN attachments a ON a.id = f.attachment_id WHERE f.document_id = ? AND f.revision = ? AND f.attachment_id = ?', id, revision, fileId);
    if (!file) throw new Problem('첨부파일을 찾을 수 없습니다.', 404);
    return file;
  }

  function getImage(actor, id) {
    const image = get('SELECT * FROM images WHERE id = ?', id);
    const used = image && (image.user_id === actor.id || actor.role === 'admin' || get('SELECT 1 AS ok' + from + ` WHERE ${participant} AND (
      EXISTS(SELECT 1 FROM steps s WHERE s.document_id = d.id AND s.sign_id = $image) OR EXISTS(SELECT 1 FROM dispatches p WHERE p.document_id = d.id AND p.seal_id = $image) OR d.sign_id = $image) LIMIT 1`,
    { ...viewer(actor), $image: id }));
    if (!used) throw new Problem('그림을 찾을 수 없습니다.', 404);
    return image;
  }

  // 연결할 문서 고르기: 완료된 문서 가운데 볼 수 있는 것만 찾는다.
  const linkable = (actor, q) => listing(actor, { box: 'archive', q }).items.filter((doc) => doc.category !== 'hr' || canOwn(actor, doc.id)).slice(0, 15);
  const canOwn = (actor, id) => rawDocument(id).author_id === actor.id;

  return {
    saveDocument, getDocument, openDocument, listing, counts, dashboard, submit, decide, decideMany, confirmReview, circulate, comment, reassign, transferSteps, verify,
    addAttachment, setPaper, attachment, removeAttachment, removeDraft, getRevision, getImage, linkable, viewer, participant, sourceSql: from, authorColumns
  };
}
