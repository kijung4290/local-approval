import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 사내망 통신을 암호화할 자체 인증서를 만든다. 외부 기관이 보증하지 않는 대신,
// 접속하는 앱이 처음 연결할 때 확인 코드를 견주고 그 뒤로는 같은 인증서만 받아들인다.
const tlv = (tag, ...parts) => {
  const value = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const size = value.length < 128 ? [value.length] : value.length < 256 ? [0x81, value.length] : [0x82, value.length >> 8, value.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), value]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const oid = (...bytes) => tlv(0x06, bytes);
const time = (date) => tlv(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));

export function createCertificate(name = 'local-approval') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ecdsaSha256 = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02));
  const subject = seq(tlv(0x31, seq(oid(0x55, 0x04, 0x03), tlv(0x0c, Buffer.from(name)))));
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const start = new Date(Date.now() - 86400000);
  const end = new Date(start);
  end.setUTCFullYear(end.getUTCFullYear() + 20);
  const names = tlv(0x04, seq(tlv(0x82, Buffer.from('localhost')), tlv(0x82, Buffer.from(name)), tlv(0x87, [127, 0, 0, 1])));
  const body = seq(tlv(0xa0, tlv(0x02, [2])), tlv(0x02, serial), ecdsaSha256, subject, seq(time(start), time(end)), subject,
    publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa3, seq(seq(oid(0x55, 0x1d, 0x11), names))));
  const der = seq(body, ecdsaSha256, tlv(0x03, [0], sign('sha256', body, privateKey)));
  const cert = '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
  return { cert, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

export const fingerprint = (der) => createHash('sha256').update(der).digest('base64');

// 사람이 눈으로 견주는 12자리(60비트) 코드. 헷갈리는 글자 0·O·1·I는 쓰지 않는다.
export function pairingCode(print) {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = [...Buffer.from(print, 'base64').subarray(0, 12)].map((byte) => letters[byte & 31]).join('');
  return code.match(/.{4}/g).join('-');
}

export function ensureCertificate(folder) {
  const file = join(folder, 'tls.json');
  let pair;
  if (existsSync(file)) {
    pair = JSON.parse(readFileSync(file, 'utf8'));
    if (!new X509Certificate(pair.cert).checkPrivateKey(createPrivateKey(pair.key))) throw new Error('보안 접속 파일(tls.json)이 손상되었습니다.');
  } else {
    pair = createCertificate();
    writeFileSync(file, JSON.stringify(pair), { mode: 0o600 });
  }
  const print = fingerprint(new X509Certificate(pair.cert).raw);
  // 브라우저의 인증서 창에 나오는 것과 같은 모양의 지문
  const hex = Buffer.from(print, 'base64').toString('hex').toUpperCase().match(/../g).join(':');
  return { ...pair, fingerprint: print, code: pairingCode(print), hex };
}
