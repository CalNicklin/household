import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * RTN-1, practice household (QA-9): a photo of a written list, as a small valid PNG whose words ride in
 * a `tEXt` chunk keyed "words". The practice model reads that chunk where a real model reads the image,
 * so a photo journey runs end to end with no network and the same bytes path as a real photo.
 */
export function practicePhoto(words: string): Uint8Array {
  return withWords(blankPng(), words);
}

/**
 * The same words chunk on a real picture (`pnpm eval` renders a written list with a browser): a real
 * model reads the pixels, the practice model the chunk, so one case runs on both.
 */
export function withWords(png: Uint8Array, words: string): Uint8Array {
  // The signature (8 bytes) and IHDR (25) come first; the words go straight after.
  const head = 33;
  return Buffer.concat([png.subarray(0, head), chunk("tEXt", Buffer.concat([Buffer.from("words", "latin1"), Buffer.from([0]), Buffer.from(words, "utf8")])), png.subarray(head)]);
}

function blankPng(): Uint8Array {
  // A 64×48 off-white image: grey, 8 bits, one filter byte per row.
  const width = 64;
  const height = 48;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(0, 9);
  const rows = Buffer.alloc((width + 1) * height, 0xf4);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}
