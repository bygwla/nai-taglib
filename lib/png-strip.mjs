/**
 * 去掉 PNG 里的元数据（tEXt / zTXt / iTXt / eXIf / tIME），只保留像素和必要块
 * 像素数据一个字节都不动，ICC/透明通道/调色板这些必要的都留着。
 */
import zlib from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

export function stripPngMetadata(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return { buf, removed: 0 };
  const parts = [SIG];
  let p = 8;
  let removed = 0;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const end = p + 12 + len;
    if (end > buf.length) break;
    if (DROP.has(type)) {
      removed += 1;
    } else {
      parts.push(buf.subarray(p, end));
    }
    p = end;
    if (type === 'IEND') break;
  }
  return { buf: Buffer.concat(parts), removed };
}

/** 文件版 */
export function stripPngFile(file, fs) {
  const raw = fs.readFileSync(file);
  const { buf, removed } = stripPngMetadata(raw);
  if (removed) fs.writeFileSync(file, buf);
  return removed;
}

/** 只读检查：这张图里还有几个文本块 */
export function countTextChunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return -1;
  let p = 8;
  let n = 0;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (DROP.has(type)) n += 1;
    p += 12 + len;
    if (type === 'IEND') break;
  }
  return n;
}

void zlib;
