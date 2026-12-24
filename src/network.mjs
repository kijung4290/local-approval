import { createSocket } from 'node:dgram';
import { hostname, networkInterfaces } from 'node:os';

export const application = 'welfare-local-approval';
export const discoveryPort = 47878;

export const localAddresses = () => Object.values(networkInterfaces()).flat().filter((item) => item.family === 'IPv4');

// 같은 망에서만 쓰는 프로그램이므로 사설 주소와 이 PC에서 온 연결만 받는다.
export function isPrivate(address = '') {
  const [a, b] = address.replace(/^::ffff:/, '').split('.').map(Number);
  return address === '::1' || a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}
export const isLoopback = (address = '') => address === '::1' || address.replace(/^::ffff:/, '').startsWith('127.');

// 직원에게 알려 줄 대표 주소. 가상 어댑터보다 192.168·10·172 대역의 실제 랜 주소를 먼저 고른다.
export function mainAddresses() {
  const score = ({ address }) => address.startsWith('192.168.') ? 0 : address.startsWith('10.') ? 1 : address.startsWith('172.') ? 2 : 3;
  const virtual = new Set(Object.entries(networkInterfaces()).filter(([name]) => /vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback|Tailscale/i.test(name)).flatMap(([, list]) => list.map((item) => item.address)));
  return localAddresses().filter((item) => !item.internal && isPrivate(item.address) && !item.address.startsWith('169.254.'))
    .sort((a, b) => virtual.has(a.address) - virtual.has(b.address) || score(a) - score(b)).map((item) => item.address);
}

const broadcastOf = ({ address, netmask }) => {
  const mask = netmask.split('.').map(Number);
  return address.split('.').map((part, index) => (Number(part) & mask[index]) | (~mask[index] & 255)).join('.');
};

// 보관 PC: "전자결재 보관 PC 있나요?" 하고 묻는 앱에게만 답한다.
export function answerDiscovery(describe, onError = () => {}) {
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('message', (message, from) => {
    if (message.length > 200 || !isPrivate(from.address)) return;
    try {
      if (JSON.parse(message.toString('utf8')).ask !== application) return;
    } catch { return; }
    socket.send(JSON.stringify({ application, host: hostname(), ...describe() }), from.port, from.address);
  });
  socket.on('error', (error) => { onError(error); socket.close(); });
  socket.bind(discoveryPort);
  return { close: () => { try { socket.close(); } catch { /* 이미 닫혔다. */ } } };
}

export function cleanAnswer(data, address) {
  if (data?.application !== application || !Number.isInteger(data.port) || data.port < 1024 || data.port > 65535) return null;
  if (typeof data.fingerprint !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(data.fingerprint)) return null;
  return { address, port: data.port, fingerprint: data.fingerprint, org: String(data.org || '').slice(0, 80), host: String(data.host || '').slice(0, 60) };
}

export function findHosts(wait = 1800, everyAddress = false) {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = createSocket('udp4');
    const finish = () => { try { socket.close(); } catch { /* 이미 닫혔다. */ } resolve([...found.values()]); };
    socket.on('error', finish);
    socket.on('message', (message, from) => {
      if (message.length > 1000 || !isPrivate(from.address)) return;
      try {
        const host = cleanAnswer(JSON.parse(message.toString('utf8')), from.address);
        // 같은 PC가 여러 주소로 답하면 한 번만 보여 준다.
        const key = host && (everyAddress ? host.fingerprint + host.address + host.port : host.fingerprint);
        if (host && found.size < 200 && (!found.has(key) || isLoopback(found.get(key).address))) found.set(key, host);
      } catch { /* 다른 프로그램의 신호는 무시한다. */ }
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const ask = JSON.stringify({ ask: application });
      const targets = new Set(['127.0.0.1', '255.255.255.255', ...localAddresses().filter((item) => !item.internal).map(broadcastOf)]);
      const shout = () => targets.forEach((target) => socket.send(ask, discoveryPort, target, () => {}));
      shout();
      setTimeout(() => { try { shout(); } catch { /* 이미 닫혔다. */ } }, 500);
      setTimeout(finish, wait);
    });
  });
}
