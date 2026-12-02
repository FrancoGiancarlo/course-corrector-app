export function impactMetadata({ bootId = 123, oldestId = 1, count = 2, overwritten = 0 } = {}) {
  const v = new DataView(new ArrayBuffer(64));
  v.setUint8(0, 0xa5); v.setUint8(1, 1); v.setUint8(3, 1);
  [bootId, count ? oldestId : 0, count ? ((oldestId - 1 + count - 1) % 0xffffffff) + 1 : 0, overwritten].forEach((n, i) => v.setUint32(4 + i * 4, n, true));
  [count, 128, 411, 177].forEach((n, i) => v.setUint16(20 + i * 2, n, true));
  [2000, 20000, 18000, 3].forEach((n, i) => v.setUint32(28 + i * 4, n, true));
  v.setUint8(44, 255); v.setUint8(45, 2); v.setUint8(46, 1);
  for (let i = 0; i < 8; i++) v.setUint16(48 + i * 2, 100 + i, true);
  return v;
}
export function impactEvent({ id = 1, onset = 1100123n, peak = onset + 255n, end = onset + 2100n, flags = 15 } = {}) {
  const v = new DataView(new ArrayBuffer(64));
  v.setUint8(0, 0xa6); v.setUint8(1, 1); v.setUint8(3, flags); v.setUint32(4, id, true);
  [onset, peak, end].forEach((n, i) => v.setBigUint64(8 + i * 8, n, true));
  v.setUint32(32, 40, true); v.setUint32(36, 333, true);
  for (let i = 0; i < 8; i++) v.setUint16(40 + i * 2, 500 + i, true);
  v.setUint8(56, 255); v.setUint8(57, 8); v.setUint8(58, 255);
  v.setUint16(60, 411, true); v.setUint16(62, 177, true);
  return v;
}
export const impactError = status => new DataView(Uint8Array.from([0xaf, 1, status, 0]).buffer);
