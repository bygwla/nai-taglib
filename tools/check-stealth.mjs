/**
 * 抽查：被标记为「无元数据」的图里，有没有能用 Stealth 隐写救回来的
 * 用法：node tools/check-stealth.mjs [数量]
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { decodeStealth } from '../lib/png.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
const limit = Number(process.argv[2] || 25);
const rows = db.prepare(`SELECT path FROM image_skips LIMIT ?`).all(limit);

function readChunks(buf) {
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

let found = 0;
for (const r of rows) {
  let info = '读不到';
  try {
    const buf = fs.readFileSync(r.path);
    const cs = readChunks(buf);
    const types = cs.map((c) => c.type);
    const hasText = types.some((t) => ['tEXt', 'iTXt', 'zTXt'].includes(t));
    const t0 = Date.now();
    const stealth = decodeStealth(cs);
    const ms = Date.now() - t0;
    if (stealth) {
      found += 1;
      info = `✔ 隐写解出！${ms}ms  提示词：${String(stealth.prompt).slice(0, 90)}`;
    } else {
      info = `✘ 无 (${ms}ms, 文本块=${hasText ? '有' : '无'}, 色型=${cs.find((c) => c.type === 'IHDR')?.data[9]})`;
    }
  } catch (err) {
    info = `✘ ${err.message.slice(0, 60)}`;
  }
  console.log(path.basename(r.path).slice(0, 50).padEnd(52), info);
}
console.log(`\n抽查 ${rows.length} 张，隐写解出 ${found} 张`);
