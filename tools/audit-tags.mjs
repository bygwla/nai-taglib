/**
 * 体检：用当前解析器重跑库里所有图的提示词，报告仍然可疑的 tag
 * 用法：node tools/audit-tags.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePrompt } from '../lib/parse.mjs';

const dbFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tags.db');
const db = new DatabaseSync(dbFile);
const rows = db.prepare(`SELECT id, prompt, negative FROM images`).all();

const suspicious = new Map();
const names = new Set();

const isSuspect = (n) =>
  n.includes('::') ||
  /^[0-9]+\./.test(n) ||
  /[\[\]{}]/.test(n) ||
  /^[^a-zA-Z\u4e00-\u9fff]/.test(n) ||
  n.length > 80;

let total = 0;
for (const r of rows) {
  const p = parsePrompt(r.prompt || '');
  const q = parsePrompt(r.negative || '', { negativeOnly: true });
  for (const t of [...p.positive, ...q.negative]) {
    total += 1;
    names.add(t.name);
    if (isSuspect(t.name)) suspicious.set(t.name, (suspicious.get(t.name) || 0) + 1);
  }
}

console.log(`图片 ${rows.length} 张，解析出 tag 引用 ${total} 次，唯一 tag ${names.size} 个`);
console.log(`可疑 tag ${suspicious.size} 个：`);
for (const [name, n] of [...suspicious.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
  console.log(`  ${String(n).padStart(4)}×  ${JSON.stringify(name)}`);
}
