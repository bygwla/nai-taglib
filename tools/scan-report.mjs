/**
 * 只读扫描：统计 C:\nai 下带 NovelAI 提示词元数据的图片（不写库、不复制）
 * 用法：node tools/scan-report.mjs [root]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.argv[2] || 'C:\\nai';
const SKIP = /(^|\\)(dsh专用|node_modules|\.git|\.dsh-meow|data)(\\|$)/i;

function readImageMeta(file) {
  const isPng = /\.png$/i.test(file);
  if (!isPng) return { kind: 'non-png' };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const sig = Buffer.alloc(8);
    if (fs.readSync(fd, sig, 0, 8, 0) < 8) return { kind: 'bad' };
    if (sig[0] !== 0x89 || sig.toString('latin1', 1, 4) !== 'PNG') return { kind: 'bad' };
    let pos = 8;
    const texts = {};
    const ihdr = [];
    while (pos < 1e9) {
      const hdr = Buffer.alloc(8);
      const n = fs.readSync(fd, hdr, 0, 8, pos);
      if (n < 8) break;
      const len = hdr.readUInt32BE(0);
      const type = hdr.toString('latin1', 4, 8);
      if (type === 'IHDR' || type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        const data = Buffer.alloc(len);
        fs.readSync(fd, data, 0, len, pos + 8);
        if (type === 'IHDR') ihdr.push(data);
        else {
          try {
            if (type === 'tEXt') {
              const i = data.indexOf(0);
              texts[data.toString('latin1', 0, i).toLowerCase()] = data.subarray(i + 1).toString('latin1');
            } else if (type === 'zTXt') {
              const i = data.indexOf(0);
              texts[data.toString('latin1', 0, i).toLowerCase()] = zlib.inflateSync(data.subarray(i + 2)).toString('utf8');
            } else {
              const i = data.indexOf(0);
              const key = data.toString('latin1', 0, i).toLowerCase();
              let p = i + 1;
              const compressed = data[p] === 1;
              p += 2;
              p = data.indexOf(0, p) + 1;
              p = data.indexOf(0, p) + 1;
              const payload = data.subarray(p);
              texts[key] = compressed ? zlib.inflateSync(payload).toString('utf8') : payload.toString('utf8');
            }
          } catch { /* 忽略坏块 */ }
        }
      }
      pos += 12 + len;
      if (type === 'IEND') break;
    }
    return { kind: 'png', texts, ihdr: ihdr[0] };
  } catch (err) {
    return { kind: 'error', error: err.message };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function promptOf(texts) {
  const raw = texts.comment || texts.description || texts.parameters || '';
  if (!raw) return null;
  const t = raw.trim();
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t);
      const p = o.prompt || o.v4_prompt?.caption?.base_caption || '';
      const n = o.uc || o.v4_negative_prompt?.caption?.base_caption || '';
      if (!p && !n) return { empty: true, software: texts.software || o.software || '' };
      return { prompt: String(p), negative: String(n), steps: o.steps, seed: o.seed };
    } catch {
      return { prompt: t };
    }
  }
  return { prompt: t };
}

const t0 = Date.now();
let files = 0;
let pngs = 0;
let withMeta = 0;
let stealth = 0;
let noMeta = 0;
let bytes = 0;
const seen = new Map();
const samples = [];

function walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (SKIP.test(full)) continue;
    if (e.isDirectory()) { walk(full); continue; }
    if (!/\.(png|jpg|jpeg|webp)$/i.test(e.name)) continue;
    files += 1;
    const st = fs.statSync(full);
    bytes += st.size;
    const meta = readImageMeta(full);
    if (meta.kind !== 'png') { noMeta += 1; continue; }
    pngs += 1;
    const p = promptOf(meta.texts);
    if (!p) { noMeta += 1; continue; }
    if (p.empty) { stealth += 1; continue; }
    withMeta += 1;
    if (samples.length < 8) samples.push({ file: full, prompt: String(p.prompt).slice(0, 120), steps: p.steps });
  }
}

walk(ROOT);
console.log(`扫描 ${files} 个图片文件（${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB），用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`  PNG: ${pngs}  |  带提示词: ${withMeta}  |  疑似隐写(需解像素): ${stealth}  |  无元数据: ${noMeta}`);
console.log('\n样例：');
for (const s of samples) console.log(`  ${s.file}\n    → ${s.prompt}${s.steps ? ' …(steps ' + s.steps + ')' : ''}`);
