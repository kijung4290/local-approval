// 서버와 화면이 함께 쓰는 기본 양식 목록. 기관이 직접 만든 양식은 서버가 여기에 더해 내려준다.
export const categories = {
  general: { name: '일반문서', prefix: '문서', icon: 'file' },
  finance: { name: '회계', prefix: '회계', icon: 'wallet' },
  hr: { name: '인사', prefix: '인사', icon: 'people' }
};

const field = (id, label, type = 'text', required = true, options) => ({ id, label, type, required, options });
const amount = field('amount', '금액', 'money');
const budget = field('budgetId', '예산 항목', 'budget');
const date = field('date', '일자', 'date');
const party = field('party', '거래처 또는 수납처');
const period = [field('start', '시작일', 'date'), field('end', '종료일', 'date')];
const items = field('items', '세부 내역', 'items', false);
const deputy = field('deputyId', '업무 대행자 (기간 중 결재 대결)', 'person', false);

export const forms = {
  // 기안자가 올린 PDF 서류에 결재란을 붙여 결재받는다. 업무 구분은 기안할 때 고른다.
  pdfdoc: { category: 'general', name: 'PDF 서류 결재', retention: '5', paper: true, fields: [] },
  memo: { category: 'general', name: '일반기안', retention: '5', fields: [field('project', '관련 사업', 'text', false)] },
  // 계획서·결과보고서처럼 따로 만든 파일을 붙여 결재받는 내부기안. 첨부파일이 있어야 상신할 수 있다.
  internal: { category: 'general', name: '내부기안 (첨부 결재)', retention: '5', attach: true, fields: [field('docKind', '첨부 문서 종류', 'select', true, ['계획서', '결과보고서', '정산서', '제안서', '회의자료', '기타']), field('project', '관련 사업', 'text', false)] },
  outgoing: { category: 'general', name: '시행문(공문)', retention: '5', fields: [field('recipient', '수신'), field('via', '경유', 'text', false), field('sender', '발신명의', 'text', false), date],
    template: '1. 귀 기관의 무궁한 발전을 기원합니다.\n2. ' },
  incoming: { category: 'general', name: '접수문서', retention: '5', fields: [field('sender', '발신처'), field('reference', '원문 문서번호', 'text', false), date, field('handler', '처리 담당'), field('due', '처리 기한', 'date', false)] },
  plan: { category: 'general', name: '사업계획', retention: '10', fields: [field('project', '사업명'), ...period, field('audience', '대상', 'text', false), field('cost', '소요 예산', 'money', false)] },
  report: { category: 'general', name: '결과보고', retention: '10', fields: [field('project', '사업명'), date, field('audience', '참여 인원', 'text', false), field('cost', '집행액', 'money', false)] },
  minutes: { category: 'general', name: '회의록', retention: '5', fields: [date, field('location', '장소'), field('attendees', '참석자')] },
  cooperation: { category: 'general', name: '업무협조 요청', retention: '3', fields: [field('department', '협조 부서'), field('due', '회신 기한', 'date', false)] },
  vehicle: { category: 'general', name: '차량사용 신청', retention: '3', fields: [field('vehicle', '사용 차량'), date, field('from', '출발 시각', 'time'), field('to', '도착 예정', 'time'), field('destination', '행선지'), field('passengers', '탑승자', 'text', false)] },
  expense: { category: 'finance', name: '지출결의', posting: 'expense', retention: '5', fields: [budget, items, amount, party, date, field('method', '지급 방법', 'select', true, ['계좌이체', '법인카드', '보조금 전용카드', '현금', '기타'])] },
  income: { category: 'finance', name: '수입결의', posting: 'income', retention: '5', fields: [budget, items, amount, party, date, field('method', '수납 방법', 'select', true, ['계좌입금', '현금', '기타'])] },
  purchase: { category: 'finance', name: '구매·지출품의', retention: '5', fields: [budget, items, amount, field('item', '구매 물품·용역'), field('party', '예정 거래처', 'text', false)] },
  refund: { category: 'finance', name: '여입결의', posting: 'refund', retention: '5', fields: [budget, amount, party, date, field('cause', '반납 사유')] },
  budgetChange: { category: 'finance', name: '예산변경', posting: 'budget', retention: '10', fields: [budget, amount, field('direction', '변경 방식', 'select', true, ['증액', '감액']), date] },
  transfer: { category: 'finance', name: '과목전용', posting: 'transfer', retention: '10', fields: [field('budgetId', '줄일 예산 항목', 'budget'), field('targetId', '늘릴 예산 항목', 'budget'), amount, date, field('basis', '전용 근거 (운영위원회 보고 등)', 'text', false)] },
  settlement: { category: 'finance', name: '사업비 정산', retention: '10', fields: [field('project', '사업명'), ...period, items, amount] },
  leave: { category: 'hr', name: '휴가신청', posting: 'leave', retention: '5', fields: [field('kind', '휴가 종류', 'select', true, ['연차', '병가', '공가', '특별휴가', '기타']), ...period, field('days', '사용 일수', 'days'), field('handover', '업무 인계', 'text', false), deputy] },
  leaveCancel: { category: 'hr', name: '휴가취소', posting: 'leaveCancel', retention: '5', fields: [field('leaveId', '취소할 휴가', 'leave'), field('reason', '취소 사유')] },
  trip: { category: 'hr', name: '출장신청', posting: 'trip', retention: '5', fields: [...period, field('destination', '출장지'), field('purpose', '출장 목적'), field('transport', '교통편', 'text', false), field('cost', '예상 여비', 'money', false), deputy] },
  tripReport: { category: 'hr', name: '출장복명', retention: '5', fields: [...period, field('destination', '출장지'), field('cost', '실제 여비', 'money', false)] },
  overtime: { category: 'hr', name: '초과근무신청', retention: '5', fields: [date, field('from', '시작 시각', 'time'), field('to', '종료 시각', 'time'), field('hours', '근무 시간', 'days')] },
  personnel: { category: 'hr', name: '인사발령', retention: '영구', fields: [field('employee', '대상 직원'), field('kind', '발령 구분', 'select', true, ['채용', '이동', '승진', '휴직', '복직', '퇴직', '기타']), date] },
  training: { category: 'hr', name: '교육신청', retention: '5', fields: [field('course', '교육명'), ...period, field('provider', '주관기관'), field('cost', '교육비', 'money', false)] },
  certificate: { category: 'hr', name: '제증명 발급신청', retention: '3', fields: [field('kind', '증명서 종류', 'select', true, ['재직증명서', '경력증명서', '기타']), field('use', '용도'), field('count', '부수', 'number')] },
  statement: { category: 'hr', name: '경위서', retention: '5', fields: [date, field('location', '장소', 'text', false)] }
};

export const statuses = { draft: '임시저장', pending: '결재 진행', approved: '결재 완료', rejected: '반려', recalled: '회수' };
export const roles = { staff: '직원', finance: '회계 담당', hr: '인사 담당', clerk: '문서 담당', admin: '관리자' };
export const stepKinds = { approve: '결재', agree: '협조' };
export const retentions = ['1', '3', '5', '10', '30', '준영구', '영구'];
export const retentionLabel = (value) => /^\d+$/.test(value) ? value + '년' : value;
export const disclosures = ['공개', '부분공개', '비공개'];
export const accesses = { line: '결재선·참조자만', department: '같은 부서까지', all: '전 직원' };
export const sendMethods = ['이메일', '팩스', '우편', '등기', '직접 전달', '전자문서', '기타'];
// 직접 만드는 양식에서 고를 수 있는 입력 칸
export const customTypes = { text: '한 줄 글', textarea: '여러 줄 글', date: '날짜', time: '시각', number: '숫자', money: '금액', days: '일수·시간 (0.5 단위)', select: '고르기', check: '체크', items: '내역표' };

// PDF 양식에서 저절로 채워지는 칸과 서명 칸
export const markTypes = {
  facts: '문서 정보표', drafter: '기안자 (부서·직위·이름)', retention: '보존기간', disclosure: '공개 구분', body: '본문 내용',
  author: '기안자 이름', department: '기안자 부서', job: '기안자 직위', draftDate: '기안일', title: '제목', org: '기관명', number: '문서번호', doneDate: '결재 완료일',
  signTable: '결재란 전체', authorSign: '기안자 서명', sign: '결재자 서명', signName: '결재자 이름', signDate: '결재한 날', copy: '다른 칸 값 다시 쓰기'
};
// 문서 정보표에 넣을 수 있는 줄. 일반기안의 머리표와 같은 항목이다.
export const factTypes = { number: '문서번호', draftDate: '기안일', drafter: '기안자', doneDate: '결재 완료일', retention: '보존기간', disclosure: '공개 구분', title: '제목' };
export const dateFormats = { dot: '2026.12.24', kor: '2026년 12월 24일', year: '연도만', month: '월만', day: '일만' };
// 처리 방식이 문서 모양과 묶여 있어 PDF로 바꿀 수 없는 양식
export const fixedForms = ['outgoing', 'incoming', 'pdfdoc'];
// 결재란 자리를 만들 때 첫 쪽을 줄이는 비율. 화면(styles.css의 .with-room)과 출력물이 같은 값을 쓴다.
export const roomScale = 0.9;
// 사람 정보가 많은 인사 문서는 열람 범위를 넓힐 수 없다.
export const defaultAccess = (category) => category === 'general' ? 'department' : 'line';
