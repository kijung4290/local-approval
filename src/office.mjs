import { categories, customTypes, dateFormats, factTypes, fixedForms, forms as builtin, markTypes, retentions, sendMethods, stepKinds } from '../public/catalog.js';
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
  const hiddenForms = () => parse(setting('hidden'), []);
  // 직접 만든 양식은 고치면 새 번호로 만들어, 이미 작성된 문서가 옛 칸 이름을 그대로 유지하게 한다.
  function forms() {
    if (formCache) return formCache;
    const hidden = hiddenForms();
    const made = Object.fromEntries(all('SELECT f.*, p.sizes FROM custom_forms f LEFT JOIN form_files p ON p.id = f.file_id ORDER BY f.id').map((row) => [
      'c' + row.id, { category: row.category, name: row.name, retention: row.retention, fields: parse(row.fields, []), custom: row.id, active: Boolean(row.active), next: row.next_id ? 'c' + row.next_id : '', base: row.base,
        ...(row.base ? { posting: builtin[row.base].posting } : {}),
        ...(row.file_id ? { pdf: { file: row.file_id, url: '/api/forms/file/' + row.file_id, sizes: parse(row.sizes, []), marks: [], stamp: true, ...parse(row.layout, {}) } } : {}) }
    ]));
    // 숨긴 기본 양식은 그 자리를 대신하는 PDF 양식으로 이어 준다.
    const standard = Object.fromEntries(Object.entries(builtin).map(([key, form]) => {
      if (!hidden.includes(key)) return [key, form];
      const next = Object.entries(made).findLast(([, item]) => item.base === key && item.active)?.[0] || '';
      return [key, { ...form, active: false, next }];
    }));
    formCache = { ...standard, ...made };
    return formCache;
  }

  const baseOf = (key) => forms()[key]?.base || key;
  // 찾기와 대장에서 한 양식으로 볼 묶음: 기본 양식은 그 업무로 처리하는 PDF 양식까지, 만든 양식은 고치기 전 판까지.
  function formFamily(key) {
    const list = Object.entries(forms());
    if (!forms()[key]?.custom) return [key, ...list.filter(([, form]) => form.base === key).map(([id]) => id)];
    const family = [key];
    for (let index = 0; index < family.length; index += 1) family.push(...list.filter(([, form]) => form.custom && form.next === family[index]).map(([id]) => id));
    return family;
  }

  // 칸 위치는 쪽 크기에 대한 비율(0~1)로 저장해, 화면 크기나 확대 배율이 달라도 같은 자리에 놓이게 한다.
  function cleanBox(box, pages, label) {
    const ratio = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
    if (!box || !Number.isInteger(box.page) || box.page < 1 || box.page > pages || ![box.x, box.y, box.w, box.h].every(ratio) || box.w < 0.004 || box.h < 0.004 || box.x + box.w > 1.001 || box.y + box.h > 1.001) {
      throw new Problem(label + ' 칸의 위치를 확인해 주세요.');
    }
    const round = (value) => Math.round(value * 10000) / 10000;
    return { page: box.page, x: round(box.x), y: round(box.y), w: round(box.w), h: round(box.h), size: integer(box.size ?? 10, '글자 크기', 6, 40), align: pick(box.align ?? 'left', ['left', 'center', 'right'], '맞춤'), format: pick(box.format ?? 'dot', Object.keys(dateFormats), '날짜 모양') };
  }

  function cleanMarks(list, pages, keys) {
    if (!Array.isArray(list) || list.length > 80) throw new Problem('자동 칸과 서명 칸은 80개까지 놓을 수 있습니다.');
    return list.map((mark) => {
      const type = pick(mark?.type, Object.keys(markTypes), '자동 칸 종류');
      const clean = { type, ...cleanBox(mark.box, pages, markTypes[type]) };
      if (type === 'facts') {
        const rows = Array.isArray(mark.rows) ? Object.keys(factTypes).filter((key) => mark.rows.includes(key)) : [];
        if (!rows.length) throw new Problem('문서 정보표에 넣을 항목을 하나 이상 골라 주세요.');
        return { ...clean, rows };
      }
      if (type === 'copy') {
        if (!Object.hasOwn(keys, mark.field)) throw new Problem('다시 쓸 칸을 선택해 주세요.');
        return { ...clean, field: keys[mark.field] };
      }
      if (!['sign', 'signName', 'signDate'].includes(type)) return mark.named === true && Object.hasOwn(factTypes, type) ? { ...clean, named: true } : clean;
      // 몇 번째 결재자인지, 또는 어떤 직위인지로 서명할 사람을 찾는다.
      return mark.job ? { ...clean, job: text(mark.job, '직위', 40) } : { ...clean, order: integer(mark.order ?? 1, '결재 순서', 1, 15) };
    });
  }

  function saveForm(actor, input) {
    rights(actor, ['admin']);
    const name = text(input.name, '양식 이름', 40);
    const file = input.file_id ? get('SELECT id, sizes FROM form_files WHERE id = ?', integer(input.file_id, 'PDF')) : null;
    if (input.file_id && !file) throw new Problem('PDF를 다시 올려 주세요.', 404);
    const pages = file ? parse(file.sizes, []).length : 0;
    const base = file && input.base ? pick(input.base, Object.keys(builtin).filter((key) => !fixedForms.includes(key)), '연결할 업무') : '';
    const category = base ? builtin[base].category : pick(input.category, Object.keys(categories), '업무 구분');
    const retention = pick(input.retention, retentions, '보존기간');
    const limit = file ? 80 : 25;
    if (!Array.isArray(input.fields) || input.fields.length > limit) throw new Problem('입력 칸은 ' + limit + '개까지 만들 수 있습니다.');
    const keys = {};
    // 연결한 업무의 칸은 이름과 종류를 바꾸지 않아야 휴가대장·원장이 그대로 처리된다.
    const linked = base ? builtin[base].fields.filter((field) => field.type !== 'items').map((field) => {
      const placed = input.fields.find((item) => item?.ref === field.id);
      keys['ref:' + field.id] = field.id;
      return placed?.box ? { ...field, box: cleanBox(placed.box, pages, field.label) } : field;
    }) : [];
    const own = input.fields.filter((item) => !item?.ref).map((item, index) => {
      const type = pick(item?.type, Object.keys(customTypes).filter((key) => !file || key !== 'items'), '입력 칸 종류');
      if (item.key) keys[item.key] = 'f' + (index + 1);
      const label = text(item.label, '입력 칸 이름', 40);
      const options = type === 'select' ? String(item.options || '').split(',').map((entry) => entry.trim()).filter(Boolean) : undefined;
      if (options && (options.length < 2 || options.length > 30 || options.some((entry) => entry.length > 60))) throw new Problem(label + '에 고를 항목을 쉼표로 나눠 2개 이상 적어 주세요.');
      return { id: 'f' + (index + 1), label, type, required: Boolean(item.required) && !['items', 'check'].includes(type), ...(options ? { options } : {}), ...(file ? { box: cleanBox(item.box, pages, label) } : {}) };
    });
    const fields = [...linked, ...own];
    const layout = file ? { marks: cleanMarks(input.marks || [], pages, keys), stamp: input.stamp !== false, ...(input.room ? { room: integer(input.room, '자리를 만들 쪽', 1, pages) } : {}) } : null;
    return atomic(() => {
      let oldBase = '';
      if (input.id) {
        const old = get('SELECT id, base FROM custom_forms WHERE id = ? AND active = 1', integer(input.id, '양식'));
        if (!old) throw new Problem('양식을 찾을 수 없습니다.', 404);
        run('UPDATE custom_forms SET active = 0 WHERE id = ?', old.id);
        oldBase = old.base;
      }
      const id = Number(run('INSERT INTO custom_forms(name, category, fields, retention, file_id, base, layout, created) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
        name, category, JSON.stringify(fields), retention, file?.id ?? null, base, layout ? JSON.stringify(layout) : '', now()).lastInsertRowid);
      if (input.id) {
        // 이미 쓴 문서도 옛 양식의 결재 규칙을 계속 따르도록, 옮기지 않고 복사한다.
        run('UPDATE custom_forms SET next_id = ? WHERE id = ?', id, Number(input.id));
        run('INSERT INTO rules(form, instruction, approvers, final) SELECT ?, instruction, approvers, final FROM rules WHERE form = ?', 'c' + id, 'c' + input.id);
        run('INSERT INTO delegations(form, position, max_amount) SELECT ?, position, max_amount FROM delegations WHERE form = ?', 'c' + id, 'c' + input.id);
      }
      if (oldBase && oldBase !== base) giveBack(oldBase);
      if (base) setHidden(base, input.replace === true);
      formCache = null;
      event(actor, input.id ? '양식 수정' : file ? 'PDF 양식 추가' : '양식 추가', name);
      return { id: 'c' + id };
    });
  }

  const setHidden = (key, on) => putSetting('hidden', JSON.stringify([...new Set([...hiddenForms().filter((item) => item !== key), ...(on ? [key] : [])])]));
  // 대신하던 PDF 양식이 없어지면 기본 양식을 다시 꺼내, 휴가신청 같은 업무가 사라지지 않게 한다.
  const giveBack = (key) => { if (!get('SELECT 1 FROM custom_forms WHERE base = ? AND active = 1', key)) setHidden(key, false); };
  function toggleBuiltin(actor, input) {
    rights(actor, ['admin']);
    return atomic(() => {
      const key = pick(input.form, Object.keys(builtin), '양식');
      setHidden(key, input.hidden === true);
      formCache = null;
      event(actor, input.hidden === true ? '기본 양식 숨김' : '기본 양식 다시 사용', builtin[key].name);
      return { ok: true };
    });
  }

  function saveFormFile(actor, filename, bytes, sizes) {
    rights(actor, ['admin']);
    return atomic(() => {
      const id = Number(run('INSERT INTO form_files(filename, data, sizes, created) VALUES(?, ?, ?, ?)', text(filename, '파일명', 180), bytes, JSON.stringify(sizes), now()).lastInsertRowid);
      event(actor, '양식 PDF 올림', filename);
      return { id, filename, sizes };
    });
  }

  function formFile(id) {
    const row = get('SELECT filename, data FROM form_files WHERE id = ?', id);
    if (!row) throw new Problem('양식 PDF를 찾을 수 없습니다.', 404);
    return row;
  }

  function hideForm(actor, id) {
    rights(actor, ['admin']);
    return atomic(() => {
      const row = get('SELECT name, base FROM custom_forms WHERE id = ? AND active = 1', id);
      if (!row) throw new Problem('양식을 찾을 수 없습니다.', 404);
      run('UPDATE custom_forms SET active = 0 WHERE id = ?', id);
      if (row.base) giveBack(row.base);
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
    const row = get('SELECT max_amount FROM delegations WHERE form = ? AND position = ?', form, position) || get('SELECT max_amount FROM delegations WHERE form = ? AND position = ?', baseOf(form), position);
    return Boolean(row) && (!row.max_amount || (Number.isFinite(amount) && amount <= row.max_amount));
  }

  // 기안자가 동료끼리만 결재선을 짜서 끝내지 못하게, 마지막 결재자의 직위를 확인한다. 전결권자는 규정 한도 안에서 허용한다.
  function checkFinal(form, position, amount, author) {
    const needed = get('SELECT final FROM rules WHERE form = ?', form)?.final || get('SELECT final FROM rules WHERE form = ?', baseOf(form))?.final || options().finalPosition;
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
    org, options, orgInfo, sealImage, forms, baseOf, formFamily, cleanBox, saveForm, hideForm, toggleBuiltin, saveFormFile, formFile, saveOffice, saveOptions, listDelegations, saveDelegation, removeDelegation, amountOf, mayDelegate, checkFinal,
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
