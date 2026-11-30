import { snapshot } from './bleFixtures.mjs';

export function metadata({ sessionId = 7, startMs = 1000, captured = 400, expected = 400, state = 2, flags = 1 } = {}) {
  const v = new DataView(new ArrayBuffer(24));
  v.setUint8(0, 0xa1); v.setUint8(1, 1); v.setUint8(3, flags);
  v.setUint32(4, sessionId, true); v.setUint32(8, startMs, true); v.setUint32(12, (startMs + 2000) >>> 0, true);
  v.setUint16(16, captured, true); v.setUint16(18, expected, true); v.setUint8(20, state);
  return v;
}
export function page({ sessionId = 7, first = 0, total = 400, count = Math.min(4, total - first), startMs = 1000, seq = 65530, flags = 15 } = {}) {
  const v = new DataView(new ArrayBuffer(16 + count * 60));
  v.setUint8(0, 0xa2); v.setUint8(1, 1); v.setUint32(4, sessionId, true);
  [first, count, total, 60].forEach((n, i) => v.setUint16(8 + 2 * i, n, true));
  for (let i = 0; i < count; i++) {
    const parts = snapshot((seq + first + i) & 65535, flags, (startMs + (first + i) * 5) >>> 0);
    parts.forEach((p, j) => new Uint8Array(v.buffer).set(new Uint8Array(p.buffer), 16 + i * 60 + j * 20));
  }
  return v;
}
export function firmware({ captured = 400, startMs = 1000, state = 2, flags = 15 } = {}) {
  let command, active = false;
  const mock = { log: [], mode: 1, ack: false, state, failedReads: 0, connected: true };
  mock.control = { properties: { write: true }, async writeValueWithResponse(bytes) {
    if (active) throw new Error('Concurrent GATT operation');
    active = true; command = bytes.slice(); mock.log.push(['write', ...bytes]);
    await Promise.resolve();
    if (bytes[0] === 4) mock.mode = bytes[1];
    if (bytes[0] === 3) mock.ack = true;
  } };
  mock.data = { properties: { read: true }, async readValue() {
    mock.log.push(['read']); active = false;
    if (mock.failReads > 0) { mock.failReads--; throw new Error('Read failed'); }
    const v = new DataView(command.buffer);
    if (command[0] === 1) return metadata({ captured, startMs, state: mock.state, flags: mock.mode | (mock.ack ? 2 : 0) });
    if (command[0] === 2) return page({ first: v.getUint16(5, true), sessionId: v.getUint32(1, true), total: captured, startMs, flags });
    const result = new DataView(new ArrayBuffer(command[0] === 3 ? 8 : 4));
    result.setUint8(0, command[0] === 3 ? 0xa3 : 0xa4); result.setUint8(1, 1); result.setUint8(3, mock.mode);
    if (command[0] === 3) result.setUint32(4, v.getUint32(1, true), true);
    return result;
  } };
  return mock;
}
