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
  И: '11111315191111',
  С: '0f10101010100f',
  Т: '1f040404040404',
  О: '0e11111111110e',
  Р: '1e11111e101010',
  Я: '0f11110f050911',
  Г: '1f101010101010',
  М: '111b1515111111',
  Н: '1111111f111111',
  К: '11121418141211',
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
const signed = (v, precision = 2) => {
  const places = v && Math.abs(v) < 0.005 ? 3 : precision;
  const n = Number(v.toFixed(places));
  return (n > 0 ? '+' : '') + n.toFixed(places) + '%';
};
const white = 0xe9f3ff,
  muted = 0x9caec6,
  pink = 0xff4076,
  mint = 0x50edb0,
  yellow = 0xffdc68;
const left = 32,
  right = 774,
  top = 128,
  bottom = 516;
const bg = 0x0d1520,
  grid = 0x243447;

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

function headline({ rect, text }, { ticker, price, currency }) {
  text(left, 26, ticker, 6, white);
  const value = price.toLocaleString('en-US', {
    useGrouping: false,
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  });
  const priceX = left + 36 * ticker.length + 28;
  const size = Math.min(5, Math.floor((740 - priceX - 24 * (currency?.length ?? 0)) / (6 * value.length)));
  text(priceX, 47 - Math.floor(3.5 * size), value, size, white);
  if (currency) text(priceX + 6 * size * value.length + 16, 33, currency, 4, muted);
  rect(774, 20, 98, 54, grid);
  text(796, 30, 'M1', 5, white);
  const palette = { r: 0xfa1649, d: 0xc90a38, h: 0xff6977, k: 0x030711, w: white, y: yellow, o: 0xf5891e };
  duck.forEach((row, i) =>
    [...row].forEach((key, j) => {
      if (key !== ' ') rect(900 + j * 4, 20 + i * 4, 4, 4, palette[key]);
    })
  );
}

function axes({ rect, text }, values, limit, last, floor) {
  const lo = Math.min(-limit, ...values);
  const hi = Math.max(limit, ...values);
  const places = hi === lo || hi - lo >= 0.03 ? 2 : 3;
  const unit = 10 ** places;
  const step = Math.max(1, Math.ceil(((hi - lo) * unit) / 4)) / unit;
  const min = lo === hi ? -step : Math.floor(lo / step) * step;
  const max = lo === hi ? step : Math.ceil(hi / step) * step;
  const y = v => Math.round(bottom - ((v - min) / (max - min)) * (bottom - top));
  const label = (value, color) => {
    const word = signed(value, places);
    const size = word.length > 7 ? 3 : 4;
    text(886 - 3 * size * word.length, y(value) - Math.floor(3.5 * size), word, size, color);
  };
  for (let i = 0; i <= 5; i++) rect(Math.round(left + ((right - left) * i) / 5), top, 2, floor - top, grid);
  for (let i = 0; i <= Math.round((max - min) / step); i++) {
    const level = Math.round((min + i * step) * unit) / unit;
    const row = y(level);
    rect(left, row, right - left, 2, level === 0 ? 0x52667c : grid);
    if (last == null || Math.abs(row - y(last)) > 48) label(level, muted);
  }
  function dotted(level, color) {
    for (let i = left; i < right; i += 16) rect(i, y(level) - 1, 9, 3, color);
  }
  if (limit) {
    dotted(limit, 0x33a889);
    dotted(-limit, 0xd64667);
  }
  if (last != null) {
    if (!limit) dotted(last, last >= 0 ? 0x326c62 : 0x80364e);
    rect(792, y(last) - 26, 188, 52, last >= 0 ? mint : pink);
    label(last, bg);
  }
  return y;
}

function drawCandles({ rect }, bars, y, hit, floor) {
  const pitch = (right - left) / bars.length;
  const body = Math.min(34, 2 * Math.round(pitch * 0.35));
  const x = i => Math.round(left + pitch * (i + 0.5));
  const volume = Math.max(...bars.filter(Boolean).map(b => b.volume));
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
    const h = Math.max(2, Math.round((64 * bar.volume) / volume));
    rect(center - body / 2, floor - h, body, h, dark);
  }
  if (hit && bars[hit - 1]) {
    const cx = x(hit - 1),
      cy = y(bars[hit - 1].close);
    rect(cx - 11, cy - 11, 22, 22, yellow);
    rect(cx - 6, cy - 6, 12, 12, bg);
  }
  rect(left, floor, right - left, 2, grid);
}

// Older saved rounds and multi-asset races contain only minute closes.
export function chartImage({ lines, start, end, result, limit = 0, hit }) {
  const single = lines.length === 1;
  const candles = single && lines[0].bars?.length;
  const floor = candles ? 606 : bottom;
  const height = floor + 96;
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
      rect(Math.round(x + ((a - x) * i) / n) - 3, Math.round(y + ((b - y) * i) / n) - 3, 7, 7, color);
  }
  const ctx = { rect, text };
  rect(0, 0, width, height, bg);
  rect(left, 90, 936, 2, grid);
  const span = Math.round((end - start) / 60000);
  const period = (result ? 'ИТОГ ' : 'ИСТОРИЯ ') + span + ' МИН';
  text(left, floor + 40, stamp(start) + '-' + stamp(end) + ' МСК', 4, white);
  text(width - left - 24 * period.length, floor + 40, period, 4, result ? yellow : muted);
  if (single) headline(ctx, lines[0]);
  const values = candles
    ? lines[0].bars.filter(Boolean).flatMap(b => [b.low, b.high])
    : lines.flatMap(l => l.points.filter(Number.isFinite));
  const y = axes(ctx, values, limit, single ? lines[0].points.at(-1) : null, floor);
  if (candles) {
    drawCandles(ctx, lines[0].bars, y, hit, floor);
    return png(rgb);
  }
  const x = (i, n) => Math.round(left + ((right - left) * i) / (n - 1));
  for (const [k, { ticker, points }] of lines.entries()) {
    const last = points.at(-1);
    const color = single ? (last >= 0 ? mint : pink) : [mint, yellow, 0xb097ff][k];
    if (!single) {
      const startX = left + k * 320;
      rect(startX, 28, 9, 36, color);
      text(startX + 22, 28, ticker, 5, white);
      const value = signed(last);
      const size = value.length > 6 ? 3 : 4;
      text(startX + 300 - 6 * size * value.length, 46 - Math.floor(3.5 * size), value, size, color);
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
  return png(rgb);
}
