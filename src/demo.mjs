import { today } from './util.mjs';

// 둘러보기용 가상 자료. 이름·기관·금액은 모두 지어낸 것이다.
export function seedDemo(store) {
  const date = today();
  const year = Number(date.slice(0, 4));
  const later = (days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  const password = 'welfare-demo';
  const admin = store.setup({ org: '행복마을복지관(체험)', username: 'admin', password, name: '김서윤', department: '운영지원팀', position: '팀장' });
  const addStaff = (username, name, department, position, role = 'staff') =>
    store.adminSave(admin, { username, name, department, position, role, password, hired: year - 2 + '-03-01' });
  const finance = addStaff('finance', '이민준', '운영지원팀', '회계 담당', 'finance');
  const hr = addStaff('hr01', '박하린', '운영지원팀', '인사 담당', 'hr');
  const clerk = addStaff('clerk', '오세아', '운영지원팀', '문서 담당', 'clerk');
  const staff = addStaff('staff', '최지우', '지역조직팀', '사회복지사');
  const leader = addStaff('leader', '한도윤', '지역조직팀', '팀장');
  const manager = addStaff('manager', '윤가온', '사무국', '부장');
  const director = addStaff('director', '정다온', '기관장', '관장');
  store.db.exec("UPDATE users SET must_change = 0, first_until = ''");
  store.saveOffice(admin, { org: '행복마을복지관(체험)', postcode: '00000', address: '가상시 행복구 나눔로 1', phone: '000-000-0000', fax: '000-000-0001', email: 'hello@example.com', homepage: 'example.com', signer: '행복마을복지관장' });
  const budget = (kind, code, name, initial) => {
    store.saveBudget(finance, { kind, code, name, initial, year });
    return store.budgets().find((row) => row.code === code).id;
  };
  const programs = budget('expense', '211', '지역복지 사업비', 4000000);
  const adminBudget = budget('expense', '122', '사무관리비', 1800000);
  const gifts = budget('income', '411', '지정후원금', 9000000);
  store.saveFolder(admin, { year, name: '지역조직화 사업' });
  store.saveFolder(admin, { year, name: '일반 행정' });
  store.saveDelegation(admin, { form: 'expense', position: '부장', max_amount: 500000 });
  store.saveDelegation(admin, { form: 'leave', position: '부장', max_amount: 0 });
  store.saveForm(admin, { name: '시설 사용 신청', category: 'general', retention: '3', fields: [
    { label: '사용 공간', type: 'select', required: true, options: '강당, 프로그램실 1, 프로그램실 2, 회의실' }, { label: '사용일', type: 'date', required: true },
    { label: '시작 시각', type: 'time', required: true }, { label: '사용 인원', type: 'number' }] });
  const line = (...list) => list.map((item) => Array.isArray(item) ? { id: item[0].id, kind: 'agree' } : { id: item.id, kind: 'approve' });
  const approveAll = (doc, chain) => {
    for (const step of chain) doc = store.decide(store.user(step.id), doc.id, { action: 'approve', revision: doc.revision, stage: doc.stage, comment: '' });
    return doc;
  };
  const items = (...rows) => rows.map(([name, spec, qty, price]) => ({ name, spec, qty, price }));
  const samples = [
    { person: staff, form: 'expense', title: '우리동네 돌봄 모임 다과비 지출결의', body: '주민 돌봄 모임 운영에 사용한 다과 비용을 지출하고자 합니다.\n\n거래명세서와 카드전표를 확인해 주세요.',
      fields: { budgetId: programs, items: items(['다과', '20인분', 2, 28000], ['음료', '1.5L', 10, 3000]), party: '동네상점', date, method: '법인카드' }, chain: line(leader, [finance], manager, director), upTo: 2 },
    { person: staff, form: 'plan', title: '겨울철 안부 확인 사업 운영계획', body: '지역 내 돌봄이 필요한 주민에게 안부를 확인하고, 필요한 경우 생활지원을 연계합니다.', fields: { project: '우리동네 안부 확인', start: date, end: later(30), audience: '지역 주민', cost: 1200000 }, chain: line(leader, [finance], [hr], manager, director), upTo: 1, access: 'department' },
    { person: hr, form: 'training', title: '사회복지 실무 교육 참가 신청', body: '교육 이수 후 팀 회의에서 주요 내용을 공유하겠습니다.', fields: { course: '지역사회 복지 실무', start: later(7), end: later(8), provider: '교육지원센터' }, chain: line(admin, manager), upTo: 0 },
    { person: finance, form: 'income', title: '지정후원금 수입결의', body: '지역복지 사업에 사용할 지정후원금의 수납을 보고합니다.', fields: { budgetId: gifts, amount: 5250000, party: '함께걷는 모임', date, method: '계좌입금' }, chain: line(admin, director), paid: true },
    { person: staff, form: 'expense', title: '주민공간 운영 물품 지출결의', body: '주민공간 프로그램 운영 물품을 구입했습니다.', fields: { budgetId: programs, amount: 2140000, party: '마을문구', date, method: '계좌이체' }, chain: line(leader, [finance], manager, director), paid: true },
    { person: finance, form: 'expense', title: '복합기 소모품 구입 지출결의', body: '복합기 토너와 사무용품을 구매했습니다.', fields: { budgetId: adminBudget, amount: 430000, party: '준비사무기기', date, method: '계좌이체' }, chain: line(admin, manager) },
    { person: staff, form: 'report', title: '주민 프로그램 운영 결과보고', body: '정기 모임을 마치고 참여자 의견을 정리했습니다.', fields: { project: '주민 관계망', date, audience: '18명' }, chain: line(leader, manager), access: 'all' },
    { person: staff, form: 'leave', title: '연차 휴가 신청', body: '업무 인계 사항을 팀에 공유했습니다.', fields: { kind: '연차', start: later(3), end: later(3), days: 1, deputyId: leader.id }, chain: line(leader, [hr], manager) },
    { person: clerk, form: 'outgoing', title: '지역사회보장협의체 회의 참석 협조 요청', body: '1. 귀 기관의 무궁한 발전을 기원합니다.\n2. 지역사회보장협의체 회의를 아래와 같이 개최하오니 참석하여 주시기 바랍니다.\n  가. 일시: 다음 주 화요일 14:00\n  나. 장소: 복지관 회의실', fields: { recipient: '행복구청장(복지정책과장)', date }, chain: line(admin, manager, director), disclosure: '공개' },
    { person: clerk, form: 'incoming', title: '사회복지시설 안전점검 실시 안내', body: '관할 구청에서 안전점검 일정을 안내해 접수합니다.', fields: { sender: '행복구청', reference: '복지정책과-1204', date, handler: '운영지원팀', due: later(10) }, chain: line(admin, director), upTo: 1 },
    { person: admin, form: 'minutes', title: '운영지원팀 정례 회의록', body: '다음 달 지원 일정과 담당자를 정리합니다.', fields: { date, location: '회의실', attendees: '운영지원팀' }, chain: line(director), draft: true },
    { person: admin, form: 'memo', title: '공용 공간 이용 안내 개정', body: '이용 안내문 배포 전 검토를 요청합니다.', fields: {}, chain: line(manager, director), upTo: 0, reject: manager }
  ];
  for (const item of samples) {
    const draft = store.saveDocument(item.person, { form: item.form, title: item.title, body: item.body, fields: item.fields, steps: item.chain, readers: [], access: item.access, disclosure: item.disclosure });
    if (item.form === 'plan') store.addAttachment(item.person, draft.id, '운영계획-첨부-예시.txt', Buffer.from('가상 체험용 첨부파일입니다.'));
    if (item.draft) continue;
    let doc = store.submit(item.person, draft.id);
    doc = approveAll(doc, item.upTo == null ? item.chain : item.chain.slice(0, item.upTo));
    if (item.reject) store.decide(item.reject, doc.id, { action: 'reject', revision: doc.revision, stage: doc.stage, comment: '적용 시작일을 보완해 주세요.' });
    if (item.paid) store.settle(finance, store.listLedger(finance, { year }).find((row) => row.document_id === doc.id).id, { date, note: '거래 내역 확인' });
  }
  store.setRule(admin, { form: 'expense', instruction: '1. 지출 목적: \n2. 증빙 자료: ', steps: line(leader, [finance], manager, director) });
  store.setRule(admin, { form: 'leave', instruction: '업무 인계 사항\n', steps: line(leader, [hr], manager) });
  store.addAbsence(director, { start: date, end: later(1), deputy_id: manager.id, reason: '외부 회의' });
}
