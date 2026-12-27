/**
 * 零依赖 PNG 缩略图：解码（8bit / 非隔行 / 常见颜色类型）→ 最近邻缩放 → 重新编码
 * 解不了就返回 null，调用方回退到原图。
 */
import zlib from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return null;
  const out = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const start = p + 8;
    const end = start + len;
    if (end + 4 > buf.length) break;
    out.push({ type, data: buf.subarray(start, end) });
    p = end + 4;
    if (type === 'IEND') break;
  }
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** @returns {{width:number,height:number,rgba:Buffer}|null} */
export function decodeToRgba(buf) {
  const cs = chunks(buf);
  if (!cs) return null;
  const ihdr = cs.find((c) => c.type === 'IHDR');
  const plte = cs.find((c) => c.type === 'PLTE');
  const trns = cs.find((c) => c.type === 'tRNS');
  if (!ihdr) return null;

  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];
  if (bitDepth !== 8 || interlace !== 0) return null;
  if (width <= 0 || height <= 0 || width * height > 40_000_000) return null;

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) return null;

  const raw = zlib.inflateSync(Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const ft = raw[pos];
    pos += 1;
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x += 1) {
      const b = raw[pos];
      pos += 1;
      const a = x >= channels ? px[rowStart + x - channels] : 0;
      const up = y > 0 ? px[prevStart + x] : 0;
      const c = x >= channels && y > 0 ? px[prevStart + x - channels] : 0;
      let v;
      switch (ft) {
        case 0: v = b; break;
        case 1: v = b + a; break;
        case 2: v = b + up; break;
        case 3: v = b + ((a + up) >> 1); break;
        case 4: v = b + paeth(a, up, c); break;
        default: return null;
      }
      px[rowStart + x] = v & 0xff;
    }
  }

  const rgba = Buffer.alloc(width * height * 4, 255);
  const palette = plte ? plte.data : null;
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    if (colorType === 2) {
      rgba[o] = px[i * 3]; rgba[o + 1] = px[i * 3 + 1]; rgba[o + 2] = px[i * 3 + 2];
    } else if (colorType === 6) {
      rgba[o] = px[i * 4]; rgba[o + 1] = px[i * 4 + 1]; rgba[o + 2] = px[i * 4 + 2]; rgba[o + 3] = px[i * 4 + 3];
    } else if (colorType === 0) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = px[i];
    } else if (colorType === 4) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = px[i * 2]; rgba[o + 3] = px[i * 2 + 1];
    } else if (colorType === 3) {
      if (!palette) return null;
      const idx = px[i] * 3;
      rgba[o] = palette[idx]; rgba[o + 1] = palette[idx + 1]; rgba[o + 2] = palette[idx + 2];
      if (trns && trns.data.length > px[i]) rgba[o + 3] = trns.data[px[i]];
    }
  }
  return { width, height, rgba };
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crcTable = chunk.table || (chunk.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  let c = -1;
  for (const b of body) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ -1) >>> 0);
  return Buffer.concat([len, body, crc]);
}

/** @returns {Buffer|null} 输出 RGB（丢掉 alpha，体积更小） */
export function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const si = (y * width + x) * 4;
      const di = rowStart + 1 + x * 3;
      raw[di] = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
    }
  }
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 生成缩略图（最长边 maxSide） */
export function makeThumbnail(buf, maxSide = 360) {
  const img = decodeToRgba(buf);
  if (!img) return null;
  const { width, height, rgba } = img;
  const ratio = Math.min(1, maxSide / Math.max(width, height));
  if (ratio >= 1) return null; // 本来就小，直接用原图
  const tw = Math.max(1, Math.round(width * ratio));
  const th = Math.max(1, Math.round(height * ratio));
  const out = Buffer.alloc(tw * th * 4);
  for (let y = 0; y < th; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y * height) / th));
    for (let x = 0; x < tw; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x * width) / tw));
      const si = (sy * width + sx) * 4;
      const di = (y * tw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return encodeRgbaPng(tw, th, out);
}

export function pngSize(buf) {
  const cs = chunks(buf);
  const ihdr = cs && cs.find((c) => c.type === 'IHDR');
  if (!ihdr) return null;
  return { width: ihdr.data.readUInt32BE(0), height: ihdr.data.readUInt32BE(4) };
}
