import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { bitmap } from '../pixels.mjs';

export const poses = ['smug', 'panic', 'hamster', 'shave', 'doubt', 'win'];
const tile = 512,
  size = 508;
let sheet;

// Only the bundled 3 × 2, 8-bit RGB sprite sheet is decoded, never a Telegram upload.
function sprites() {
  const b = readFileSync(new URL('./reactions.png', import.meta.url));
  if (
    b.readUInt32BE(16) !== 3 * tile ||
    b.readUInt32BE(20) !== 2 * tile ||
    b.readUInt16BE(24) !== 0x0802 ||
    b[28]
  )
    throw new Error('Bad reaction sheet');
  const chunks = [];
  for (let i = 8; i < b.length; ) {
    const n = b.readUInt32BE(i);
    if (b.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(b.subarray(i + 8, i + 8 + n));
    i += 12 + n;
  }
  const stride = tile * 9 + 1,
    length = stride * tile * 2;
  const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: length });
  if (pixels.length !== length) throw new Error('Missing reaction rows');
  for (let row = 0; row < length; row += stride) {
    const filter = pixels[row];
    if (filter > 4) throw new Error('Unsupported PNG filter');
    if (!filter) continue;
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + 3 ? pixels[i - 3] : 0;
      const up = row ? pixels[i - stride] : 0;
      const corner = row && i > row + 3 ? pixels[i - stride - 3] : 0;
      pixels[i] +=
        filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
    }
  }
  return pixels;
}

function paeth(a, b, c) {
  const x = Math.abs(b - c),
    y = Math.abs(a - c),
    z = Math.abs(a + b - 2 * c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

function panel(ctx, pose, y) {
  sheet ??= sprites();
  const i = poses.indexOf(pose);
  const x0 = (i % 3) * tile + 2,
    y0 = Math.floor(i / 3) * tile + 2;
  for (let j = 0; j < size; j++) {
    const start = (y0 + j) * (tile * 9 + 1) + 1 + 3 * x0;
    sheet.copy(ctx.rgb, (y + j) * ctx.stride + 1, start, start + 3 * size);
  }
}

// Never lose a word or truncate an ending to squeeze it onto the picture.
function lettering(value, width, maxSize) {
  const s = value
    .toUpperCase()
    .replace(/[«»“”]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/;/g, ',');
  if (!s || /[^A-ZА-ЯЁ0-9 ?!():,.'"+%#=&\/\-]/u.test(s)) return;
  for (let k = maxSize; k >= 5; k--) {
    const limit = Math.floor((width - 36 + k - 1) / (6 * k));
    const lines = [];
    for (const word of s.split(' ')) {
      if (lines.length && lines.at(-1).length + word.length + 1 <= limit)
        lines[lines.length - 1] += ' ' + word;
      else lines.push(word);
    }
    if (lines.length > 3 || lines.some(l => l.length > limit)) continue;
    for (let i = lines.length - 1; i > 0; i--) {
      const last = lines[i - 1].match(/ (В|К|С|И|А|О|У|Я|НА|ПО|ЗА|ДО|ИЗ|НЕ)$/u);
      if (last && last[0].length + lines[i].length <= limit) {
        lines[i - 1] = lines[i - 1].slice(0, -last[0].length);
        lines[i] = last[1] + ' ' + lines[i];
      }
    }
    // Keep an isolated short word off the last line when it can be balanced.
    if (lines.length > 1) {
      const prev = lines.length - 2;
      const left = lines[prev].split(' ');
      while (left.length > 1 && lines[prev].length - lines[prev + 1].length > 2 + 2 * left.at(-1).length) {
        lines[prev + 1] = left.pop() + ' ' + lines[prev + 1];
        lines[prev] = left.join(' ');
      }
    }
    return { k, lines, height: k * (10 * lines.length - 3) + 44 };
  }
}

const ink = 0x10121a,
  paper = 0xfffdf5;
function caption(ctx, lettering, x, y, w, h, punch) {
  const { k, lines, height } = lettering;
  ctx.rect(x, y, w, h, punch ? ink : paper);
  for (const [i, line] of lines.entries()) {
    const left = Math.round(x + (w - (line.length * 6 - 1) * k) / 2);
    ctx.text(left, y + Math.floor((h - height) / 2) + 22 + i * 10 * k, line, k, punch ? 0xffdf62 : ink, 1);
  }
}

export function meme({ before, pose, setup, punch }) {
  if (!poses.includes(pose) || typeof setup !== 'string' || typeof punch !== 'string') return;
  const pair = before !== pose && poses.includes(before);
  const width = pair ? 576 : size;
  const head = lettering(setup, width, pair ? 10 : 7),
    foot = lettering(punch, width, pair ? 10 : 7);
  if (!head || !foot) return;
  if (pair) {
    const ctx = bitmap(size + width, 2 * size);
    panel(ctx, before, 0);
    panel(ctx, pose, size);
    caption(ctx, head, size, 0, width, size, false);
    caption(ctx, foot, size, size, width, size, true);
    return ctx.png();
  }
  const ctx = bitmap(width, head.height + size + foot.height);
  caption(ctx, head, 0, 0, width, head.height, false);
  panel(ctx, pose, head.height);
  caption(ctx, foot, 0, head.height + size, width, foot.height, true);
  return ctx.png();
}
