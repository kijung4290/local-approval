import { categories, customTypes, forms as builtin, retentions, sendMethods, stepKinds } from '../public/catalog.js';
import { Problem, date, integer, now, parse, pick, text, today, yearNow } from './util.mjs';

const defaults = {
  numbering: 'category', numberAt: 'final', shortName: '', finalPosition: '', approvalPassword: false, archive: true, archiveHr: false
};
const infoFields = { postcode: 10, address: 150, phone: 40, fax: 40, email: 100, homepage: 100, signer: 80 };

export function office(ctx) {
  const { get, all, run, atomic, event, rights } = ctx;
  const setting = (key) => get('SELECT value FROM settings WHERE key = ?', key)?.value;
  const putSetting = (key, value) => run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);

  const org = () => setting('org') || '우리 기관';
  const options = () => ({ ...defaults, ...parse(setting('options'), {}) });
  const orgInfo = () => ({ ...Object.fromEntries(Object.keys(infoFields).map((key) => [key, ''])), ...parse(setting('info'), {}) });
  const sealImage = () => get("SELECT id, created FROM images WHERE kind = 'seal' ORDER BY id DESC LIMIT 1") || null;

  let formCache;
  // 직접 만든 양식은 고치면 새 번호로 만들어, 이미 작성된 문서가 옛 칸 이름을 그대로 유지하게 한다.
  function forms() {
    formCache ||= { ...builtin, ...Object.fromEntries(all('SELECT * FROM custom_forms ORDER BY id').map((row) => [
      'c' + row.id, { category: row.category, name: row.name, retention: row.retention, fields: parse(row.fields, []), custom: row.id, active: Boolean(row.active), next: row.next_id ? 'c' + row.next_id : '' }
    ])) };
    return formCache;
  }

  function saveForm(actor, input) {
    rights(actor, ['admin']);
    const name = text(input.name, '양식 이름', 40);
    const category = pick(input.category, Object.keys(categories), '업무 구분');
    const retention = pick(input.retention, retentions, '보존기간');
    if (!Array.isArray(input.fields) || input.fields.length > 25) throw new Problem('입력 칸은 25개까지 만들 수 있습니다.');
    const fields = input.fields.map((item, index) => {
      const type = pick(item?.type, Object.keys(customTypes), '입력 칸 종류');
      const label = text(item.label, '입력 칸 이름', 40);
      const options = type === 'select' ? String(item.options || '').split(',').map((entry) => entry.trim()).filter(Boolean) : undefined;
      if (options && (options.length < 2 || options.length > 30 || options.some((entry) => entry.length > 60))) throw new Problem(label + '에 고를 항목을 쉼표로 나눠 2개 이상 적어 주세요.');
      return { id: 'f' + (index + 1), label, type, required: Boolean(item.required) && type !== 'items', ...(options ? { options } : {}) };
    });
    return atomic(() => {
      if (input.id) {
        const old = get('SELECT id FROM custom_forms WHERE id = ? AND active = 1', integer(input.id, '양식'));
        if (!old) throw new Problem('양식을 찾을 수 없습니다.', 404);
        run('UPDATE custom_forms SET active = 0 WHERE id = ?', old.id);
      }
      const id = Number(run('INSERT INTO custom_forms(name, category, fields, retention, created) VALUES(?, ?, ?, ?, ?)', name, category, JSON.stringify(fields), retention, now()).lastInsertRowid);
      if (input.id) {
        // 이미 쓴 문서도 옛 양식의 결재 규칙을 계속 따르도록, 옮기지 않고 복사한다.
        run('UPDATE custom_forms SET next_id = ? WHERE id = ?', id, Number(input.id));
        run('INSERT INTO rules(form, instruction, approvers, final) SELECT ?, instruction, approvers, final FROM rules WHERE form = ?', 'c' + id, 'c' + input.id);
        run('INSERT INTO delegations(form, position, max_amount) SELECT ?, position, max_amount FROM delegations WHERE form = ?', 'c' + id, 'c' + input.id);
      }
      formCache = null;
      event(actor, input.id ? '양식 수정' : '양식 추가', name);
      return { id: 'c' + id };
    });
  }

  function hideForm(actor, id) {
    rights(actor, ['admin']);
    return atomic(() => {
      const row = get('SELECT name FROM custom_forms WHERE id = ? AND active = 1', id);
      if (!row) throw new Problem('양식을 찾을 수 없습니다.', 404);
      run('UPDATE custom_forms SET active = 0 WHERE id = ?', id);
      formCache = null;
      event(actor, '양식 숨김', row.name);
      return { ok: true };
    });
  }

  function saveOffice(actor, input) {
    rights(actor, ['admin']);
    return atomic(() => {
      const name = text(input.org, '기관명', 80);
      putSetting('org', name);
      putSetting('info', JSON.stringify(Object.fromEntries(Object.entries(infoFields).map(([key, max]) => [key, text(input[key], '기관 정보', max, false)]))));
      event(actor, '기관 정보 변경', name);
      return { ok: true };
    });
  }

  function saveOptions(actor, input) {
    rights(actor, ['admin']);
    return atomic(() => {
      const next = {
        numbering: pick(input.numbering, ['category', 'org', 'department'], '문서번호 방식'),
        numberAt: pick(input.numberAt, ['final', 'submit'], '번호 부여 시점'),
        shortName: text(input.shortName, '기관 약칭', 20, input.numbering === 'org'),
        finalPosition: text(input.finalPosition, '최종 결재자 직위', 40, false),
        approvalPassword: input.approvalPassword === true, archive: input.archive === true, archiveHr: input.archiveHr === true
      };
      putSetting('options', JSON.stringify(next));
      event(actor, '결재 설정 변경');
      return next;
    });
  }

  const listDelegations = () => all('SELECT id, form, position, max_amount FROM delegations ORDER BY form, max_amount DESC');
  function saveDelegation(actor, input) {
    rights(actor, ['admin']);
    return atomic(() => {
      if (!Object.hasOwn(forms(), input.form)) throw new Problem('양식을 선택해 주세요.');
      const position = text(input.position, '전결권자 직위', 40);
      const max = integer(input.max_amount || 0, '전결 금액', 0);
      run('INSERT INTO delegations(form, position, max_amount) VALUES(?, ?, ?) ON CONFLICT(form, position) DO UPDATE SET max_amount = excluded.max_amount', input.form, position, max);
      event(actor, '위임전결 규정 변경', forms()[input.form].name + ' · ' + position + (max ? ' · ' + max.toLocaleString('ko-KR') + '원 이하' : ''));
      return listDelegations();
    });
  }

  function removeDelegation(actor, id) {
    rights(actor, ['admin']);
    return atomic(() => {
      const row = get('SELECT form, position FROM delegations WHERE id = ?', id);
      if (!row) throw new Problem('전결 규정을 찾을 수 없습니다.', 404);
      run('DELETE FROM delegations WHERE id = ?', id);
      event(actor, '위임전결 규정 삭제', (forms()[row.form]?.name || row.form) + ' · ' + row.position);
      return listDelegations();
    });
  }

  // 전결 한도와 견줄 금액: 금액 칸(없으면 첫 번째 금액 종류 칸). 금액 칸이 없는 양식은 한도를 따지지 않는다.
  function amountOf(form, fields) {
    const list = forms()[form]?.fields || [];
    const field = list.find((item) => item.id === 'amount') || list.find((item) => item.type === 'money');
    return field ? fields[field.id] ?? 0 : 0;
  }

  // 금액 칸이 있는 문서에 한도가 정해져 있으면 그 금액까지만 전결할 수 있다.
  function mayDelegate(form, position, amount) {
    const row = get('SELECT max_amount FROM delegations WHERE form = ? AND position = ?', form, position);
    return Boolean(row) && (!row.max_amount || (Number.isFinite(amount) && amount <= row.max_amount));
  }

  // 기안자가 동료끼리만 결재선을 짜서 끝내지 못하게, 마지막 결재자의 직위를 확인한다. 전결권자는 규정 한도 안에서 허용한다.
  function checkFinal(form, position, amount, author) {
    const needed = get('SELECT final FROM rules WHERE form = ?', form)?.final || options().finalPosition;
    // 그 직위에 있는 사람이 직접 기안하면 자기보다 위의 결재자가 없으므로 따지지 않는다.
    if (!needed || author === needed || position === needed || mayDelegate(form, position, amount)) return;
    throw new Problem('이 문서의 마지막 결재자는 ' + needed + '이거나 위임전결 규정에 있는 직위여야 합니다.');
  }

  const listFolders = () => all(`SELECT f.id, f.year, f.name, f.active, (SELECT count(*) FROM documents WHERE folder_id = f.id) AS used FROM folders f ORDER BY f.year DESC, f.name`);
  function saveFolder(actor, input) {
    rights(actor, ['admin', 'clerk']);
    return atomic(() => {
      const year = integer(input.year, '연도', 2000, 2200);
      const name = text(input.name, '문서철 이름', 80);
      const id = input.id ? integer(input.id, '문서철') : 0;
      if (get('SELECT 1 FROM folders WHERE year = ? AND name = ? AND id <> ?', year, name, id)) throw new Problem('같은 이름의 문서철이 있습니다.', 409);
      if (id) run('UPDATE folders SET year = ?, name = ?, active = ? WHERE id = ?', year, name, input.active === false ? 0 : 1, id);
      else run('INSERT INTO folders(year, name) VALUES(?, ?)', year, name);
      event(actor, id ? '문서철 변경' : '문서철 등록', year + ' ' + name);
      return listFolders();
    });
  }

  function rules() {
    return Object.fromEntries(all('SELECT * FROM rules').map((row) => [row.form, { instruction: row.instruction, final: row.final, ...ctx.usableSteps(row.approvers) }]));
  }

  function setRule(actor, input) {
    rights(actor, ['admin']);
    return atomic(() => {
      if (!Object.hasOwn(forms(), input.form)) throw new Problem('양식을 선택해 주세요.');
      const instruction = text(input.instruction, '기본 본문', 30000, false);
      const steps = ctx.cleanSteps(input.steps ?? input.approvers);
      run('INSERT INTO rules(form, instruction, approvers, final) VALUES(?, ?, ?, ?) ON CONFLICT(form) DO UPDATE SET instruction = excluded.instruction, approvers = excluded.approvers, final = excluded.final',
        input.form, instruction, JSON.stringify(steps), text(input.final, '최종 결재자 직위', 40, false));
      event(actor, '결재 양식 변경', forms()[input.form].name);
      return { ok: true };
    });
  }

  function sealDocument(actor, id) {
    rights(actor, ['admin', 'clerk']);
    return atomic(() => {
      const doc = get("SELECT id, title FROM documents WHERE id = ? AND form = 'outgoing' AND status = 'approved'", id);
      if (!doc) throw new Problem('결재가 끝난 시행문에만 직인을 찍을 수 있습니다.', 409);
      const seal = sealImage();
      if (!seal) throw new Problem('관리자 설정에서 직인 그림을 먼저 등록해 주세요.', 409);
      if (get('SELECT sealed FROM dispatches WHERE document_id = ?', id)?.sealed) throw new Problem('이미 직인을 찍은 문서입니다.', 409);
      run(`INSERT INTO dispatches(document_id, seal_id, sealed, sealed_by) VALUES(?, ?, ?, ?)
        ON CONFLICT(document_id) DO UPDATE SET seal_id = excluded.seal_id, sealed = excluded.sealed, sealed_by = excluded.sealed_by`, id, seal.id, now(), actor.name);
      // 직인이 들어간 모양으로 PDF 보관본을 다시 만든다.
      run("UPDATE documents SET archived = '' WHERE id = ?", id);
      event(actor, '직인 날인', '', id);
      ctx.touched();
      return { ok: true };
    });
  }

  function sendDocument(actor, id, input) {
    rights(actor, ['admin', 'clerk']);
    return atomic(() => {
      if (!get("SELECT 1 FROM documents WHERE id = ? AND form = 'outgoing' AND status = 'approved'", id)) throw new Problem('결재가 끝난 시행문만 발송 처리할 수 있습니다.', 409);
      const sent = date(input.date || today(), '발송일');
      const method = pick(input.method, sendMethods, '발송 방법');
      const note = text(input.note, '메모', 300, false);
      run(`INSERT INTO dispatches(document_id, sent, method, note, sent_by) VALUES(?, ?, ?, ?, ?)
        ON CONFLICT(document_id) DO UPDATE SET sent = excluded.sent, method = excluded.method, note = excluded.note, sent_by = excluded.sent_by`, id, sent, method, note, actor.name);
      run("UPDATE documents SET archived = '' WHERE id = ?", id);
      event(actor, '발송 처리', [sent, method, note].filter(Boolean).join(' · '), id);
      ctx.touched();
      return { ok: true };
    });
  }

  return {
    org, options, orgInfo, sealImage, forms, saveForm, hideForm, saveOffice, saveOptions, listDelegations, saveDelegation, removeDelegation, amountOf, mayDelegate, checkFinal,
    listFolders, saveFolder, rules, setRule, sealDocument, sendDocument,
    catalog: () => ({ forms: forms(), folders: listFolders(), stepKinds, year: yearNow() }),
    audit(actor, page) {
      rights(actor, ['admin']);
      const current = integer(page || 1, '페이지', 1, 500000);
      const total = get('SELECT count(*) AS n FROM events WHERE document_id IS NULL').n;
      const items = all('SELECT id, actor_name, action, detail, created FROM events WHERE document_id IS NULL ORDER BY id DESC LIMIT 50 OFFSET ?', (current - 1) * 50);
      return { items, total, page: current, size: 50 };
    }
  };
}
