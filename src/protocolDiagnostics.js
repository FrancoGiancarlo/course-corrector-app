export function packetView(value) {
  if (value instanceof DataView) return value;
  if (value instanceof Uint8Array) return new DataView(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new DataView(value);
  return null;
}

const hex = value => value === undefined ? 'N/A' : `0x${value.toString(16).padStart(2, '0').toUpperCase()}`;

export function protocolFailure(value, { characteristic, types, length, archive = false }, reason) {
  const view = packetView(value);
  const bytes = view ? Array.from({ length: Math.min(4, view.byteLength) }, (_, i) => view.getUint8(i)) : [];
  const first = bytes[0];
  const version = archive ? bytes[1] : first === undefined ? undefined : (first >> 4) & 0x0f;
  return new Error(`${reason}\nCharacteristic: ${characteristic}\nExpected protocol version: 1; received version: ${version ?? 'N/A'}\n` +
    `Expected packet types: ${types.map(hex).join(', ')}; received first byte: ${hex(first)}; received packet type: ${hex(archive ? first : first === undefined ? undefined : first & 0x0f)}\n` +
    `Flags: ${hex(bytes[archive ? 3 : 1])}\nPacket length: ${view?.byteLength ?? 'N/A'}; expected: ${length}\n` +
    `First four bytes: ${bytes.map(hex).join(' ') || 'N/A'}`);
}
