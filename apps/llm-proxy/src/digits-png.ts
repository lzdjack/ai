// The little picture a model has to read before screenshots are sent to it (docs/06 §17.1 第 17 条): a few
// digits, black on white. Drawn here, new ones each time, so an answer cannot be remembered or guessed.
import zlib from 'node:zlib';

/** 5×7 dots a digit: seven rows, five bits each */
const DOTS: Record<string, number[]> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
};
/** pixels a dot, and dots of white around the digits */
const DOT = 14;
const EDGE = 3;

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}

/** An 8-bit grey PNG of the digits. */
export function digitsPng(digits: string): Buffer {
  const cols = digits.length * 6 - 1 + EDGE * 2;
  const rows = 7 + EDGE * 2;
  const black = (x: number, y: number) => {
    const at = x - EDGE;
    const row = DOTS[digits[Math.floor(at / 6)] ?? '']?.[y - EDGE];
    return at >= 0 && at % 6 < 5 && !!row && ((row >> (4 - (at % 6))) & 1) === 1;
  };
  const lines = Array.from({ length: rows }, (_, y) => {
    // a filter byte (none) before each line
    const line = Buffer.alloc(1 + cols * DOT, 0xff);
    line[0] = 0;
    for (let x = 0; x < cols; x++) if (black(x, y)) line.fill(0, 1 + x * DOT, 1 + (x + 1) * DOT);
    return Array<Buffer>(DOT).fill(line);
  }).flat();
  const head = Buffer.alloc(13);
  head.writeUInt32BE(cols * DOT, 0);
  head.writeUInt32BE(rows * DOT, 4);
  head[8] = 8;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(lines))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
