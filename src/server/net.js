// LAN interface detection.
//
// rankInterfaces() is pure and takes the shape of os.networkInterfaces(), so it
// can be tested against fixtures from machines we don't have.

import os from 'node:os';

// Adapter names that are almost never the one you want to hand to a room of people.
const VIRTUAL_HINTS = [
  /vethernet/i, /virtualbox/i, /vmware/i, /hyper-?v/i, /docker/i,
  /loopback/i, /bluetooth/i, /npcap/i, /vmnet/i, /\bbridge\d/i,
];

// VPN adapters are kept and labelled: running a retro over a VPN is a stated use case.
const VPN_HINTS = [
  /tailscale/i, /wireguard/i, /openvpn/i, /tap-windows/i, /zerotier/i,
  /forticlient/i, /globalprotect/i, /anyconnect/i, /pulse/i, /nordlynx/i,
  /^utun\d/i, /^tun\d/i, /^ppp\d/i,
];

const octets = (address) => address.split('.').map(Number);

function isPrivate(address) {
  const [a, b] = octets(address);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

// 100.64/10 — carrier-grade NAT, which is also what Tailscale hands out.
function isCgnat(address) {
  const [a, b] = octets(address);
  return a === 100 && b >= 64 && b <= 127;
}

const isLinkLocal = (address) => address.startsWith('169.254.');

const matches = (name, patterns) => patterns.some((re) => re.test(name));

// Lower sorts first. Physical LAN, then VPN, then anything else routable,
// then virtual adapters, then link-local addresses that almost never work.
const RANKS = { lan: 1, vpn: 2, other: 3, virtual: 4, 'link-local': 5 };

export function classify(name, address) {
  if (isLinkLocal(address)) return 'link-local';
  if (matches(name, VPN_HINTS) || isCgnat(address)) return 'vpn';
  if (matches(name, VIRTUAL_HINTS)) return 'virtual';
  if (isPrivate(address)) return 'lan';
  return 'other';
}

// Within the LAN group, home/office Wi-Fi ranges are the likeliest answer.
function subRank(address) {
  const [a, b] = octets(address);
  if (a === 192 && b === 168) return 0;
  if (a === 10) return 1;
  return 2;
}

export function rankInterfaces(interfaces) {
  const found = [];

  for (const [name, addrs] of Object.entries(interfaces ?? {})) {
    for (const addr of addrs ?? []) {
      // Node >= 18 reports family as the string 'IPv4'; older shapes used 4.
      const isIPv4 = addr.family === 'IPv4' || addr.family === 4;
      if (!isIPv4 || addr.internal) continue;

      const kind = classify(name, addr.address);
      found.push({ name, address: addr.address, kind });
    }
  }

  found.sort((x, y) =>
    RANKS[x.kind] - RANKS[y.kind] ||
    subRank(x.address) - subRank(y.address) ||
    x.name.localeCompare(y.name) ||
    x.address.localeCompare(y.address));

  return found;
}

export function detectInterfaces() {
  return rankInterfaces(os.networkInterfaces());
}

// Keeps a previously chosen address selected across restarts when it still exists.
export function pickAddress(candidates, preferred) {
  if (preferred && candidates.some((c) => c.address === preferred)) return preferred;
  return candidates[0]?.address ?? '127.0.0.1';
}

export function joinUrl(address, port) {
  return `http://${address}:${port}`;
}

// req.socket.remoteAddress arrives IPv6-mapped ("::ffff:192.168.1.5") on dual-stack sockets.
export function normaliseRemote(address) {
  if (!address) return 'unknown';
  if (address.startsWith('::ffff:')) return address.slice(7);
  if (address === '::1') return '127.0.0.1';
  return address;
}
