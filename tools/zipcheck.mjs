import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const b = fs.readFileSync(file);
let e = -1;
for (let i = b.length - 22; i >= 0 && i > b.length - 65558; i -= 1) {
  if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
}
console.log('EOCD', e, '| 大小', (b.length / 1024 / 1024).toFixed(2), 'MB');
if (e < 0) { console.log('不是 zip，前 120 字节:', b.slice(0, 120).toString()); process.exit(0); }
const count = b.readUInt16LE(e + 10);
let off = b.readUInt32LE(e + 16);
console.log('条目数', count);
for (let k = 0; k < count; k += 1) {
  const method = b.readUInt16LE(off + 10);
  const compSize = b.readUInt32LE(off + 20);
  const nameLen = b.readUInt16LE(off + 28);
  const extraLen = b.readUInt16LE(off + 30);
  const commentLen = b.readUInt16LE(off + 32);
  const localOff = b.readUInt32LE(off + 42);
  const name = b.slice(off + 46, off + 46 + nameLen).toString('utf8');
  console.log('条目', JSON.stringify(name), 'method', method, 'comp', compSize);
  if (/\.png$/i.test(name)) {
    const lNameLen = b.readUInt16LE(localOff + 26);
    const lExtraLen = b.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = b.slice(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    console.log('  → 尺寸', `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`);
  }
  off += 46 + nameLen + extraLen + commentLen;
}
