import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classify, joinUrl, normaliseRemote, pickAddress, rankInterfaces } from '../src/server/net.js';

const ipv4 = (address) => ({ address, family: 'IPv4', internal: false });

describe('classify', () => {
  it('recognises the three private ranges as LAN', () => {
    assert.equal(classify('Wi-Fi', '192.168.1.42'), 'lan');
    assert.equal(classify('Ethernet', '10.0.0.7'), 'lan');
    assert.equal(classify('Ethernet 2', '172.20.3.9'), 'lan');
  });

  it('does not treat 172.15 or 172.32 as private', () => {
    assert.equal(classify('Ethernet', '172.15.0.1'), 'other');
    assert.equal(classify('Ethernet', '172.32.0.1'), 'other');
  });

  it('flags virtual adapters by name even on a private address', () => {
    assert.equal(classify('vEthernet (Default Switch)', '172.28.96.1'), 'virtual');
    assert.equal(classify('VirtualBox Host-Only Network', '192.168.56.1'), 'virtual');
  });

  it('keeps VPN adapters, by name or by CGNAT range', () => {
    assert.equal(classify('Tailscale', '100.101.102.103'), 'vpn');
    assert.equal(classify('utun3', '10.8.0.2'), 'vpn');
    assert.equal(classify('Some Adapter', '100.80.0.1'), 'vpn');
  });

  it('sinks link-local addresses', () => {
    assert.equal(classify('Ethernet', '169.254.12.9'), 'link-local');
  });
});

describe('rankInterfaces', () => {
  it('puts a real LAN address ahead of virtual and link-local ones', () => {
    const ranked = rankInterfaces({
      'vEthernet (WSL)': [ipv4('172.28.96.1')],
      'Ethernet': [ipv4('169.254.7.7')],
      'Wi-Fi': [ipv4('192.168.1.42')],
    });

    assert.deepEqual(ranked.map((r) => r.address),
      ['192.168.1.42', '172.28.96.1', '169.254.7.7']);
  });

  it('ranks LAN above VPN, and VPN above virtual', () => {
    const ranked = rankInterfaces({
      'VirtualBox Host-Only Network': [ipv4('192.168.56.1')],
      'Tailscale': [ipv4('100.101.1.1')],
      'Wi-Fi': [ipv4('192.168.1.42')],
    });

    assert.deepEqual(ranked.map((r) => r.kind), ['lan', 'vpn', 'virtual']);
  });

  it('prefers 192.168 over 10.x within the LAN group', () => {
    const ranked = rankInterfaces({
      'Ethernet': [ipv4('10.1.2.3')],
      'Wi-Fi': [ipv4('192.168.0.5')],
    });

    assert.equal(ranked[0].address, '192.168.0.5');
  });

  it('drops loopback, IPv6 and internal addresses', () => {
    const ranked = rankInterfaces({
      'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      'Wi-Fi': [
        { address: 'fe80::1', family: 'IPv6', internal: false },
        ipv4('192.168.1.42'),
      ],
    });

    assert.deepEqual(ranked.map((r) => r.address), ['192.168.1.42']);
  });

  it('accepts the legacy numeric family shape', () => {
    const ranked = rankInterfaces({ 'Wi-Fi': [{ address: '192.168.1.9', family: 4, internal: false }] });
    assert.equal(ranked.length, 1);
  });

  it('is total and stable when everything else ties', () => {
    const interfaces = { 'Eth B': [ipv4('192.168.1.9')], 'Eth A': [ipv4('192.168.1.8')] };
    assert.deepEqual(rankInterfaces(interfaces).map((r) => r.name), ['Eth A', 'Eth B']);
  });

  it('survives an empty machine', () => {
    assert.deepEqual(rankInterfaces({}), []);
    assert.deepEqual(rankInterfaces(undefined), []);
  });
});

describe('pickAddress', () => {
  const candidates = [{ address: '192.168.1.42' }, { address: '10.0.0.7' }];

  it('keeps a still-present preference', () => {
    assert.equal(pickAddress(candidates, '10.0.0.7'), '10.0.0.7');
  });

  it('falls back to the best candidate when the preference has gone', () => {
    assert.equal(pickAddress(candidates, '192.168.99.1'), '192.168.1.42');
  });

  it('falls back to loopback with no candidates at all', () => {
    assert.equal(pickAddress([], '192.168.1.1'), '127.0.0.1');
  });
});

describe('joinUrl / normaliseRemote', () => {
  it('builds the address the host reads out', () => {
    assert.equal(joinUrl('192.168.1.42', 4000), 'http://192.168.1.42:4000');
  });

  it('unwraps IPv6-mapped IPv4 addresses', () => {
    assert.equal(normaliseRemote('::ffff:192.168.1.5'), '192.168.1.5');
    assert.equal(normaliseRemote('::1'), '127.0.0.1');
    assert.equal(normaliseRemote(undefined), 'unknown');
  });
});
