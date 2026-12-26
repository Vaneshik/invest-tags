import { crc32, deflateSync } from 'node:zlib';

// Shared 5 × 7 lettering for charts and reaction panels.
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
  А: '0e11111f111111',
  Б: '1f10101e11111e',
  В: '1e11111e11111e',
  Д: '07090909091f11',
  Е: '1f10101e10101f',
  Ё: '0a001f101e101f',
  Ж: '1515150e151515',
  З: '1e01010e01011e',
  Й: '0a041113151911',
  Л: '07090909090911',
  П: '1f111111111111',
  У: '1111110f01011e',
  Ф: '040e1515150e04',
  Х: '11110a040a1111',
  Ц: '12121212121f01',
  Ч: '1111110f010101',
  Ш: '1515151515151f',
  Щ: '15151515151f01',
  Ъ: '1810080e09090e',
  Ы: '1111111d15151d',
  Ь: '1010101e11111e',
  Э: '0e11010701110e',
  Ю: '1215151d151512',
  '!': '04040404040004',
  '?': '0e110102040004',
  ',': '00000000040408',
  '(': '02040808080402',
  ')': '08040202020408',
  '/': '01010204081010',
  '"': '0a0a0000000000',
  "'": '04040000000000',
  '=': '00001f001f0000',
  '#': '0a0a1f0a1f0a0a',
  '&': '0c12140815120d',
  '%': '19190204081313',
  '+': '0004041f040400',
  '-': '0000001f000000',
  ':': '00040400040400',
  '.': '00000000000c0c',
};
function chunk(type, bytes) {
  const part = Buffer.alloc(bytes.length + 12);
  part.writeUInt32BE(bytes.length);
  part.write(type, 4);
  bytes.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return part;
}
function png(rgb, width, stride) {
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

export function bitmap(width, height) {
  const stride = width * 3 + 1;
  const rgb = Buffer.alloc(height * stride);
  function rect(x, y, w, h, color) {
    for (let i = Math.max(0, y); i < Math.min(height, y + h); i++)
      for (let j = Math.max(0, x); j < Math.min(width, x + w); j++)
        rgb.writeUIntBE(color, i * stride + 1 + j * 3, 3);
  }
  function text(x, y, string, size, color, weight = 0) {
    for (const c of string) {
      const glyph = glyphs[c];
      if (glyph)
        for (let row = 0; row < 7; row++) {
          const bits = parseInt(glyph.slice(2 * row, 2 * row + 2), 16);
          for (let col = 0; col < 5; col++)
            if (bits & (16 >> col)) rect(x + col * size, y + row * size, size + weight, size + weight, color);
        }
      x += 6 * size;
    }
  }
  return { rect, text, rgb, stride, png: () => png(rgb, width, stride) };
}
