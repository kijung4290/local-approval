import { randomBytes } from 'node:crypto';
import { roles, stepKinds } from '../public/catalog.js';
import { Problem, date, halfUnits, integer, now, parse, passwordHash, passwordMatches, pick, randomPassword, sha256, sniffImage, text, today } from './util.mjs';

const publicUser = 'id, username, name, department, position, role, active, hired, annual_units, must_change, sign_id';
const sessionHours = 12;
const firstDays = 14;

export function people(ctx) {
  const { get, all, run, atomic, event, rights } = ctx;
  const user = (id) => get('SELECT ' + publicUser + ' FROM users WHERE id = ?', id);

  function setUser(actor, input, id) {
    const previous = id ? user(id) : null;
    if (id && !previous) throw new Problem('직원 계정을 찾을 수 없습니다.', 404);
    const username = text(input.username, '아이디', 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) throw new Problem('아이디는 영문 소문자, 숫자, 점, 밑줄, 하이픈으로 3~40자 입력해 주세요.');
    if (get('SELECT id FROM users WHERE username = ? AND id <> ?', username, id || 0)) throw new Problem('이미 사용하는 아이디입니다: ' + username, 409);
    const name = text(input.name, '이름', 50);
    const department = text(input.department, '부서', 60);
    const position = text(input.position, '직위', 40);
    const role = input.role;
    if (!Object.hasOwn(roles, role)) throw new Problem('권한을 선택해 주세요.');
    const hired = input.hired ? date(input.hired, '입사일') : '';
    const units = halfUnits(input.annual ?? 15, '기본 연차 일수');
    const active = input.active === false ? 0 : 1;
    if (id && id === actor?.id && (!active || role !== 'admin')) throw new Problem('본인 관리자 권한은 변경할 수 없습니다.');
    if (id && !active && get(`SELECT 1 FROM documents d JOIN steps s ON s.document_id = d.id
        WHERE d.status = 'pending' AND s.user_id = ? AND s.decision IS NULL LIMIT 1`, id)) {
      throw new Problem('이 직원에게 배정된 진행 중 결재가 있습니다. 먼저 [결재 넘기기]로 다른 직원에게 넘겨 주세요.', 409);
    }
    // 새 직원의 첫 비밀번호는 사람마다 다르게 만들어 한 번만 보여 준다. 본인이 처음 로그인할 때 바꾸고, 14일이 지나면 쓸 수 없다.
    const first = actor && (id ? input.reset === true && id !== actor.id : !input.password) ? randomPassword() : '';
    const hash = first || !id || input.password ? passwordHash(first || input.password) : null;
    const mustChange = hash && actor && actor.id !== id ? 1 : null;
    const until = mustChange ? new Date(Date.parse(today()) + firstDays * 86400000).toISOString().slice(0, 10) : null;
    if (id) {
      run(`UPDATE users SET username = ?, name = ?, department = ?, position = ?, role = ?, hired = ?, annual_units = ?, active = ?,
        password = COALESCE(?, password), must_change = COALESCE(?, must_change), first_until = COALESCE(?, first_until) WHERE id = ?`,
      username, name, department, position, role, hired, units, active, hash, mustChange, until, id);
      if (hash || !active || previous.role !== role) run('DELETE FROM sessions WHERE user_id = ?', id);
      if (!active) run('UPDATE absences SET canceled = ? WHERE deputy_id = ? AND canceled IS NULL AND end >= ?', now(), id, today());
    } else {
      id = Number(run('INSERT INTO users(username, password, name, department, position, role, hired, annual_units, active, must_change, first_until) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        username, hash, name, department, position, role, hired, units, active, mustChange ?? 0, until ?? '').lastInsertRowid);
    }
    event(actor, previous ? '직원 계정 변경' : '직원 계정 등록', name + ' (' + username + ')' + (previous && hash ? ' · 비밀번호 새로 만듦' : ''));
    return first ? { ...user(id), first_password: first } : user(id);
  }

  function setup(input) {
    return atomic(() => {
      if (get('SELECT id FROM users LIMIT 1')) throw new Problem('이미 초기 설정을 마쳤습니다.', 409);
      run("INSERT INTO settings(key, value) VALUES('org', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", text(input.org, '기관명', 80));
      const admin = setUser(null, { ...input, role: 'admin', active: true });
      event(admin, '초기 설정 완료');
      return admin;
    });
  }

  // 여러 명을 한 번에 등록한다. 한 줄이라도 잘못되면 아무도 등록하지 않는다.
  function importUsers(actor, input) {
    rights(actor, ['admin']);
    if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 300) throw new Problem('등록할 직원을 1~300명 입력해 주세요.');
    const byLabel = Object.fromEntries(Object.entries(roles).map(([key, label]) => [label, key]));
    return atomic(() => {
      const made = input.rows.map((row, index) => {
        try {
          const { name, username, department, first_password: password } = setUser(actor, { ...row, role: byLabel[row.role] || row.role || 'staff', annual: row.annual || 15, hired: row.hired || '', password: undefined });
          return { name, username, department, password };
        } catch (error) {
          if (error instanceof Problem) throw new Problem(index + 1 + '번째 줄: ' + error.message, error.status);
          throw error;
        }
      });
      return { count: made.length, made };
    });
  }

  function login(username, password) {
    username = text(username, '아이디', 40);
    const account = get('SELECT id, password, active, must_change, first_until FROM users WHERE username = ?', username);
    if (!passwordMatches(password, account?.password) || !account?.active) throw new Problem('아이디 또는 비밀번호를 확인해 주세요.', 401);
    if (account.must_change && account.first_until && account.first_until < today()) throw new Problem('첫 비밀번호를 쓸 수 있는 기간이 지났습니다. 관리자에게 새로 만들어 달라고 요청해 주세요.', 403);
    return user(account.id);
  }

  const checkPassword = (actor, password) => passwordMatches(password, get('SELECT password FROM users WHERE id = ?', actor.id)?.password);

  function issueSession(actor) {
    const token = randomBytes(32).toString('base64url');
    run('DELETE FROM sessions WHERE expires <= ?', Date.now());
    run('INSERT INTO sessions(token, user_id, expires) VALUES(?, ?, ?)', sha256(token), actor.id, Date.now() + sessionHours * 3600000);
    return token;
  }

  function actorFor(token) {
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
    const row = get('SELECT user_id FROM sessions WHERE token = ? AND expires > ?', sha256(token), Date.now());
    const actor = row ? user(row.user_id) : null;
    return actor?.active ? actor : null;
  }

  // 쓰고 있는 동안에는 로그인이 끊기지 않게 늘려 준다. 한 시간 안에 이미 늘렸으면 그대로 둔다.
  function touchSession(token) {
    const until = Date.now() + sessionHours * 3600000;
    return run('UPDATE sessions SET expires = ? WHERE token = ? AND expires < ?', until, sha256(token), until - 3600000).changes > 0;
  }

  function changePassword(actor, input) {
    return atomic(() => {
      if (!checkPassword(actor, input.current)) throw new Problem('현재 비밀번호를 확인해 주세요.');
      if (input.current === input.password) throw new Problem('지금과 다른 비밀번호를 입력해 주세요.');
      run("UPDATE users SET password = ?, must_change = 0, first_until = '' WHERE id = ?", passwordHash(input.password), actor.id);
      run('DELETE FROM sessions WHERE user_id = ?', actor.id);
      event(actor, '비밀번호 변경');
      return issueSession(actor);
    });
  }

  function activeIds(list, label, limit) {
    if (!Array.isArray(list) || list.length > limit) throw new Problem(label + ' 명단을 확인해 주세요. 최대 ' + limit + '명입니다.');
    const ids = list.map((id) => integer(id, label));
    if (new Set(ids).size !== ids.length) throw new Problem(label + '에 같은 직원을 두 번 넣을 수 없습니다.');
    if (ids.some((id) => !user(id)?.active)) throw new Problem(label + '에 사용 중지된 직원이 있습니다.');
    return ids;
  }

  function cleanSteps(list, label = '결재선') {
    if (!Array.isArray(list)) throw new Problem(label + '을 확인해 주세요.');
    const rows = list.map((step) => typeof step === 'number' ? { id: step, kind: 'approve' } : step);
    const ids = activeIds(rows.map((step) => step?.id), label, 15);
    return rows.map((step, index) => ({ id: ids[index], kind: pick(step.kind, Object.keys(stepKinds), '결재 구분') }));
  }

  // 누가 빠졌는지도 함께 알려 줘서, 결재선이 말없이 짧아지지 않게 한다.
  function usableSteps(value) {
    const steps = parse(value, []).map((step) => typeof step === 'number' ? { id: step, kind: 'approve' } : step);
    const gone = steps.filter((step) => !user(step.id)?.active);
    return { steps: steps.filter((step) => !gone.includes(step)), missing: gone.map((step) => user(step.id)?.name || '알 수 없는 직원') };
  }
  const listLines = (actor) => all('SELECT id, name, steps FROM lines WHERE user_id = ? ORDER BY name', actor.id).map((row) => ({ ...row, ...usableSteps(row.steps) }));

  function saveLine(actor, input) {
    return atomic(() => {
      const name = text(input.name, '결재선 이름', 40);
      const steps = cleanSteps(input.steps);
      if (!steps.length) throw new Problem('결재자를 한 명 이상 지정해 주세요.');
      if (get('SELECT count(*) AS n FROM lines WHERE user_id = ?', actor.id).n >= 30) throw new Problem('결재선은 30개까지 저장할 수 있습니다.');
      run('DELETE FROM lines WHERE user_id = ? AND name = ?', actor.id, name);
      run('INSERT INTO lines(user_id, name, steps) VALUES(?, ?, ?)', actor.id, name, JSON.stringify(steps));
      return listLines(actor);
    });
  }

  function removeLine(actor, id) {
    run('DELETE FROM lines WHERE id = ? AND user_id = ?', id, actor.id);
    return listLines(actor);
  }

  const absenceView = `SELECT a.id, a.user_id, a.start, a.end, a.deputy_id, a.reason, a.canceled, a.document_id, u.name, u.department, p.name AS deputy
    FROM absences a JOIN users u ON u.id = a.user_id JOIN users p ON p.id = a.deputy_id`;
  const absentNow = (id) => get(absenceView + ' WHERE a.user_id = ? AND a.canceled IS NULL AND a.start <= ? AND a.end >= ? LIMIT 1', id, today(), today());

  // 휴가·출장 기간 가운데 이미 다른 부재가 등록된 날은 빼고, 비어 있는 날만 묶어서 등록한다.
  function coverAbsence(actor, documentId, userId, { start, end, deputyId }, reason) {
    const free = [];
    for (let time = Date.parse(start); time <= Date.parse(end); time += 86400000) {
      const day = new Date(time).toISOString().slice(0, 10);
      if (day < today() || get('SELECT 1 FROM absences WHERE user_id = ? AND canceled IS NULL AND start <= ? AND end >= ?', userId, day, day)) continue;
      const last = free.at(-1);
      if (last && Date.parse(last.end) + 86400000 === time) last.end = day;
      else free.push({ start: day, end: day });
    }
    free.forEach((range) => addAbsence(actor, { user_id: userId, ...range, deputy_id: deputyId, reason }, documentId));
  }

  function addAbsence(actor, input, documentId = null) {
    const owner = input.user_id ? integer(input.user_id, '직원') : actor.id;
    if (owner !== actor.id && !documentId) rights(actor, ['admin', 'hr']);
    const person = user(owner);
    if (!person?.active) throw new Problem('직원을 찾을 수 없습니다.', 404);
    const start = date(input.start, '시작일');
    const end = date(input.end, '종료일');
    if (start > end) throw new Problem('종료일은 시작일과 같거나 이후여야 합니다.');
    if (end < today() && !documentId) throw new Problem('이미 지난 기간입니다.');
    const deputy = user(integer(input.deputy_id, '대결자'));
    if (!deputy?.active || deputy.id === owner) throw new Problem('본인이 아닌 사용 중인 직원을 대결자로 지정해 주세요.');
    // 남의 결재 권한을 스스로 가져가는 일을 막는다. 휴가·출장 문서로 등록되는 경우는 당사자가 직접 적은 것이다.
    if (owner !== actor.id && !documentId && deputy.id === actor.id) throw new Problem('다른 직원의 부재에 자신을 대결자로 등록할 수 없습니다. 당사자나 다른 관리자가 등록해 주세요.', 403);
    const reason = text(input.reason, '사유', 100, false);
    return atomic(() => {
      if (get('SELECT 1 FROM absences WHERE user_id = ? AND canceled IS NULL AND start <= ? AND end >= ?', owner, end, start)) {
        throw new Problem('같은 기간에 이미 등록된 부재가 있습니다.', 409);
      }
      run('INSERT INTO absences(user_id, start, end, deputy_id, reason, document_id, created) VALUES(?, ?, ?, ?, ?, ?, ?)', owner, start, end, deputy.id, reason, documentId, now());
      event(actor, '부재·대결자 등록', person.name + ' ' + start + '~' + end + ' → ' + deputy.name);
      ctx.notify([deputy.id], null, 'absence', person.name + ' 님의 ' + start + '~' + end + ' 대결자로 지정되었습니다.');
      if (owner !== actor.id) ctx.notify([owner], null, 'absence', '내 부재 기간 ' + start + '~' + end + '의 결재를 ' + deputy.name + ' 님이 대신합니다.');
      return { ok: true };
    });
  }

  function cancelAbsence(actor, id) {
    return atomic(() => {
      const row = get(absenceView + ' WHERE a.id = ?', id);
      if (!row || row.canceled) throw new Problem('부재 설정을 찾을 수 없습니다.', 404);
      if (row.user_id !== actor.id) rights(actor, ['admin', 'hr']);
      run('UPDATE absences SET canceled = ? WHERE id = ?', now(), id);
      event(actor, '부재·대결자 해제', row.name + ' ' + row.start + '~' + row.end);
      ctx.notify([row.user_id, row.deputy_id].filter((person) => person !== actor.id), null, 'absence', row.name + ' 님의 ' + row.start + '~' + row.end + ' 대결 지정이 해제되었습니다.');
      return { ok: true };
    });
  }

  function listAbsences(actor) {
    const wide = ['admin', 'hr'].includes(actor.role) ? 1 : 0;
    return all(absenceView + ' WHERE a.canceled IS NULL AND a.end >= ? AND (? = 1 OR a.user_id = ? OR a.deputy_id = ?) ORDER BY a.start', today(), wide, actor.id, actor.id);
  }

  function saveImage(actor, kind, bytes) {
    const mime = sniffImage(bytes);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) throw new Problem('PNG, JPG, WEBP 그림을 올려 주세요.');
    if (bytes.length > 512 * 1024) throw new Problem('그림은 512KB 이하로 올려 주세요.');
    if (kind === 'seal') rights(actor, ['admin']);
    return atomic(() => {
      const id = Number(run('INSERT INTO images(kind, user_id, mime, data, created) VALUES(?, ?, ?, ?, ?)', kind, kind === 'sign' ? actor.id : null, mime, bytes, now()).lastInsertRowid);
      if (kind === 'sign') run('UPDATE users SET sign_id = ? WHERE id = ?', id, actor.id);
      event(actor, kind === 'sign' ? '서명 그림 등록' : '직인 그림 등록');
      return { id };
    });
  }

  function clearSign(actor) {
    run('UPDATE users SET sign_id = NULL WHERE id = ?', actor.id);
    return { ok: true };
  }

  return {
    user, setUser, setup, importUsers, login, checkPassword, issueSession, actorFor, touchSession, changePassword, activeIds, cleanSteps, usableSteps,
    listLines, saveLine, removeLine, absentNow, addAbsence, coverAbsence, cancelAbsence, listAbsences, saveImage, clearSign,
    needsSetup: () => !get('SELECT id FROM users LIMIT 1'),
    signOut: (token) => run('DELETE FROM sessions WHERE token = ?', sha256(token || '')),
    employees() {
      const away = new Map(all(absenceView + ' WHERE a.canceled IS NULL AND a.start <= ? AND a.end >= ?', today(), today()).map((row) => [row.user_id, row.deputy]));
      return all('SELECT id, name, department, position FROM users WHERE active = 1 ORDER BY department, name').map((row) => away.has(row.id) ? { ...row, away: away.get(row.id) } : row);
    },
    adminUsers(actor) {
      rights(actor, ['admin']);
      return all('SELECT ' + publicUser + `, (SELECT count(*) FROM steps s JOIN documents d ON d.id = s.document_id WHERE s.user_id = users.id AND s.decision IS NULL AND d.status = 'pending') AS waiting
        FROM users ORDER BY active DESC, department, name`);
    },
    adminSave(actor, input, id) {
      rights(actor, ['admin']);
      return atomic(() => setUser(actor, input, id));
    }
  };
}
