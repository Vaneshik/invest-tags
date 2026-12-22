import { crc32, deflateSync } from 'node:zlib';

// Compact pixel lettering keeps the chart independent of system fonts.
const glyphs = {
  0: '0e11131519110e',
  1: '040c040404040e',
  2: '0e11010204081f',
  3: '1e01010e01011e',
  4: '02060a121f0202',
  5: '1f10101e01011e',
  6: '0e10101e11110e',
  7: '1f010204080808',
  8: '0e11110e11110e',
  9: '0e11110f01010e',
  A: '0e11111f111111',
  B: '1e11111e11111e',
  C: '0f10101010100f',
  D: '1e11111111111e',
  E: '1f10101e10101f',
  F: '1f10101e101010',
  G: '0f10101711110f',
  H: '1111111f111111',
  I: '0e04040404040e',
  J: '0702020212120c',
  K: '11121418141211',
  L: '1010101010101f',
  M: '111b1515111111',
  N: '11191915131311',
  O: '0e11111111110e',
  P: '1e11111e101010',
  Q: '0e11111115120d',
  R: '1e11111e141211',
  S: '0f10100e01011e',
  T: '1f040404040404',
  U: '1111111111110e',
  V: '11111111110a04',
  W: '11111115151b11',
  X: '11110a040a1111',
  Y: '11110a04040404',
  Z: '1f01020408101f',
  '?': '0e110102040004',
  '%': '19190204081313',
  '+': '0004041f040400',
  '-': '0000001f000000',
  ':': '00040400040400',
  '.': '00000000000c0c',
};
const width = 1000,
  stride = width * 3 + 1;
function chunk(type, bytes) {
  const part = Buffer.alloc(bytes.length + 12);
  part.writeUInt32BE(bytes.length);
  part.write(type, 4);
  bytes.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return part;
}
function png(rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(rgb.length / stride, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rgb)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const stamp = t => new Date(t + 10800000).toISOString().slice(11, 16);
const signed = v => (v > 0 ? '+' : '') + v.toFixed(2) + '%';
const white = 0xe9f3ff,
  muted = 0x9caec6,
  pink = 0xff4076,
  mint = 0x50edb0,
  yellow = 0xffdc68;

// Small, hand-pixelled version of the duck in public/mark.svg.
const duck = [
  '    rrrrr     w  ',
  '   rrhrrrr   www ',
  '  rrhrrrrrr   w  ',
  ' kkkkkkkkkkk     ',
  '  kwkk kwkkk    r',
  '  kkkk rkkkr  rrr',
  ' yyrrrrrrrrrrrrrr',
  'yyyyyyrrrhrrrrrrd',
  '  ooorrrhrrrrrrrd',
  '   rrrrrdrrrdrdd ',
  '   drrrrrdddrdd  ',
  '    ddddddddd    ',
];

function drawCandles({ rect, text }, { ticker, price, bars, currency }, { start, end, limit, hit }) {
  const left = 32,
    right = 806,
    top = 108,
    bottom = 414;
  const pitch = (right - left) / bars.length;
  const body = Math.min(28, 2 * Math.round(pitch * 0.32));
  const x = i => Math.round(left + pitch * (i + 0.5));
  const traded = bars.filter(Boolean);
  const volume = Math.max(...traded.map(b => b.volume));
  const last = bars.at(-1).close;
  const rising = last >= 0;
  const accent = rising ? mint : pink;
  const lo = Math.min(-limit, ...traded.map(b => b.low));
  const hi = Math.max(limit, ...traded.map(b => b.high));
  const step = Math.max(0.01, Math.ceil(((hi - lo) * 100) / 4) / 100);
  const min = lo === hi ? -step : Math.floor(lo / step) * step;
  const max = lo === hi ? step : Math.ceil(hi / step) * step;
  const y = v => Math.round(bottom - ((v - min) / (max - min)) * (bottom - top));
  const bg = 0x0d1520;
  const grid = 0x202e3d;
  text(left, 28, ticker, 5, white);
  const value = price.toLocaleString('en-US', {
    useGrouping: false,
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  });
  const priceX = left + 30 * ticker.length + 40;
  text(priceX, 28, value, 5, white);
  text(priceX + 30 * value.length + 12, 35, currency, 3, muted);
  rect(790, 20, 82, 50, grid);
  text(809, 31, 'M1', 4, white);
  const palette = { r: 0xfa1649, d: 0xc90a38, h: 0xff6977, k: 0x030711, w: white, y: yellow, o: 0xf5891e };
  duck.forEach((row, i) =>
    [...row].forEach((key, j) => {
      if (key !== ' ') rect(900 + j * 4, 20 + i * 4, 4, 4, palette[key]);
    })
  );
  rect(left, 86, 936, 2, grid);
  for (let i = 0; i <= 4; i++) rect(Math.round(left + ((right - left) * i) / 4), top, 2, 376, grid);
  for (let i = 0; i <= Math.round((max - min) / step); i++) {
    const level = Math.round((min + i * step) * 100) / 100;
    const row = y(level);
    rect(left, row, right - left, 2, level === 0 ? 0x52667c : grid);
    if (Math.abs(row - y(last)) > 39) text(834, row - 10, signed(level), 3, muted);
  }
  function dotted(level, color) {
    for (let i = left; i < right; i += 16) rect(i, y(level) - 1, 9, 3, color);
  }
  if (limit) {
    dotted(limit, 0x33a889);
    dotted(-limit, 0xd64667);
  }
  if (!limit) dotted(last, rising ? 0x326c62 : 0x80364e);
  rect(820, y(last) - 21, 156, 43, accent);
  const label = signed(last);
  text(898 - 9 * label.length, y(last) - 10, label, 3, bg);
  for (const [i, bar] of bars.entries()) {
    if (!bar) continue;
    const { open, close, low, high } = bar;
    const center = x(i);
    const light = close === open ? muted : close > open ? mint : 0xff546b;
    const dark = close === open ? 0x405169 : close > open ? 0x236759 : 0x763549;
    const y1 = y(Math.max(open, close)),
      y2 = y(Math.min(open, close));
    rect(center - 2, y(high), 4, Math.max(1, y(low) - y(high) + 1), light);
    rect(center - body / 2, y1 - (y2 - y1 < 3 ? 1 : 0), body, Math.max(4, y2 - y1), light);
    const h = Math.max(2, Math.round((54 * bar.volume) / volume));
    rect(center - body / 2, 484 - h, body, h, dark);
  }
  if (hit && bars[hit - 1]) {
    const cx = x(hit - 1),
      cy = y(bars[hit - 1].close);
    rect(cx - 11, cy - 11, 22, 22, yellow);
    rect(cx - 6, cy - 6, 12, 12, bg);
  }
  rect(left, 484, right - left, 2, grid);
  const mid = Math.floor(bars.length / 2);
  text(left, 506, stamp(start), 3, muted);
  text(Math.round(left + mid * pitch) - 44, 506, stamp(start + mid * 60000), 3, muted);
  text(right - 88, 506, stamp(end), 3, white);
  text(864, 506, 'MSK', 3, muted);
}

// Older saved rounds and multi-asset races contain only minute closes.
export function chartImage({ lines, start, end, result, limit, hit }) {
  const candles = lines.length === 1 && lines[0].bars?.length;
  const height = candles ? 556 : 462;
  const rgb = Buffer.alloc(height * stride);
  function rect(x, y, w, h, color) {
    for (let i = Math.max(0, y); i < Math.min(height, y + h); i++)
      for (let j = Math.max(0, x); j < Math.min(width, x + w); j++)
        rgb.writeUIntBE(color, i * stride + 1 + j * 3, 3);
  }
  function text(x, y, string, size, color) {
    for (const c of string) {
      const glyph = glyphs[c];
      if (glyph)
        for (let row = 0; row < 7; row++) {
          const bits = parseInt(glyph.slice(2 * row, 2 * row + 2), 16);
          for (let col = 0; col < 5; col++)
            if (bits & (16 >> col)) rect(x + col * size, y + row * size, size, size, color);
        }
      x += 6 * size;
    }
  }
  function segment(x, y, a, b, color) {
    const n = Math.max(1, Math.abs(x - a), Math.abs(y - b));
    for (let i = 0; i <= n; i++)
      rect(Math.round(x + ((a - x) * i) / n) - 2, Math.round(y + ((b - y) * i) / n) - 2, 5, 5, color);
  }
  rect(0, 0, width, height, 0x0d1520);
  if (candles) {
    drawCandles({ rect, text }, lines[0], { start, end, limit, hit });
    return png(rgb);
  }
  const max = Math.max(limit || 0, 0.01, ...lines.flatMap(l => l.points.map(v => Math.abs(v))));
  const scale = Math.ceil(max * 110) / 100;
  const right = result ? 826 : 724;
  const x = (i, n) => Math.round(32 + ((right - 32) * i) / (n - 1));
  const y = v => Math.round(236 - (144 * v) / scale);
  for (let i = 0; i <= 8; i++) rect(x(i, 9), 91, 2, 290, 0x213143);
  for (const fraction of [1, 0.5, 0, -0.5, -1]) {
    const level = y(scale * fraction);
    rect(32, level, 798, 2, fraction ? 0x213143 : 0x536581);
    if (Number.isInteger(fraction)) text(848, level - 10, signed(scale * fraction), 3, muted);
  }
  if (!result) {
    rect(right + 2, 91, 104, 290, 0x192338);
    text(right + 29, 202, '?', 10, yellow);
  }
  if (limit)
    for (const sign of [-1, 1])
      for (let i = 32; i < right; i += 14) rect(i, y(limit * sign), 8, 2, sign > 0 ? mint : pink);
  for (const [k, { ticker, points, price }] of lines.entries()) {
    const last = points.at(-1),
      single = lines.length === 1;
    const color = single ? (last >= 0 ? mint : pink) : [mint, yellow, 0xb097ff][k];
    const left = 32 + k * 323;
    rect(left, 29, 9, 30, color);
    text(left + 22, 30, ticker, 4, white);
    text(left + (single ? 395 : 160), 32, signed(last), single ? 4 : 3, color);
    if (single) {
      text(190, 32, String(price), 3, muted);
      text(735, 32, result ? 'VT FINISH' : 'VT GAMBLE', 4, yellow);
    }
    for (let i = 1; i < points.length; i++) {
      if (points[i] === null || points[i - 1] === null) continue;
      segment(x(i - 1, points.length), y(points[i - 1]), x(i, points.length), y(points[i]), color);
    }
    rect(right - 5, y(last) - 5, 11, 11, color);
    if (hit && points[hit] != null) {
      rect(x(hit, points.length) - 9, y(points[hit]) - 9, 19, 19, yellow);
      rect(x(hit, points.length) - 4, y(points[hit]) - 4, 9, 9, 0x0d1520);
    }
  }
  text(32, 410, stamp(start), 3, muted);
  text(right - 86, 410, stamp(end), 3, white);
  text(850, 410, 'MSK', 3, muted);
  return png(rgb);
}
