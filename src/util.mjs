import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export const now = () => new Date().toISOString();
export const yearNow = () => Number(today().slice(0, 4));
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const parse = (value, fallback) => {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
};

export function text(value, label, max = 200, required = true) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new Problem(label + ' 입력값을 확인해 주세요.');
  const cleaned = value.trim();
  if ((required && !cleaned) || cleaned.length > max) throw new Problem(label + ' 입력값을 확인해 주세요. 최대 ' + max + '자입니다.');
  return cleaned;
}

export function integer(value, label, min = 1, max = 1_000_000_000_000) {
  const number = (typeof value === 'number' || (typeof value === 'string' && /^-?\d+$/.test(value))) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Problem(label + ' 입력값을 확인해 주세요.');
  return number;
}

// 휴가 일수처럼 0.5 단위인 값은 두 배로 저장해 소수 오차를 없앤다.
export function halfUnits(value, label, min = 0, max = 366) {
  const number = (typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.[05])?$/.test(value))) ? Number(value) : NaN;
  if (!Number.isFinite(number) || !Number.isInteger(number * 2) || number < min || number > max) throw new Problem(label + '은(는) 0.5 단위로 입력해 주세요.');
  return number * 2;
}

export function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new Problem(label + '을(를) 확인해 주세요.');
  return value;
}

export function pick(value, allowed, label) {
  if (!allowed.includes(value)) throw new Problem(label + '을(를) 선택해 주세요.');
  return value;
}

// 사람마다 다른 첫 비밀번호. 헷갈리는 글자(0·o·1·l)는 빼고 만든다.
export function randomPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...randomBytes(12)].map((byte) => letters[byte % letters.length]).join('').match(/.{4}/g).join('-');
}

// 글자 방향을 뒤집어 exe를 pdf처럼 보이게 하는 문자까지 함께 걷어 낸다.
export const cleanFileName = (value) => String(value).replace(/[\\/:*?"<>|\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '_');

export function passwordHash(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 128) throw new Problem('비밀번호는 10자 이상 128자 이하로 입력해 주세요.');
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function passwordMatches(password, stored) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [salt, hash] = (stored || '0'.repeat(32) + ':' + '0'.repeat(128)).split(':');
  const matches = timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(hash, 'hex'));
  return Boolean(stored && matches);
}

// 윈도우에서 쓸 수 없는 글자와 끝의 점·공백을 없애고, 경로가 너무 길어지지 않게 자른다.
export const safeName = (value, max = 60) => [...cleanFileName(value).replaceAll('_', ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').replace(/[. ]+$/, '') || '문서';

// 그림 파일은 확장자가 아니라 앞부분 바이트로 확인한다.
export function sniffImage(bytes) {
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length > 6 && /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

export const sniffPreview = (bytes) => bytes.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf' : sniffImage(bytes);
