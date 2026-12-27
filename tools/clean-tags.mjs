/**
 * 清洗库里那些"不是 tag"的脏数据（早期解析留下的）
 * 用法：node tools/clean-tags.mjs        只列出
 *       node tools/clean-tags.mjs --apply  真删
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { isProse, isBalanced } from '../lib/parse.mjs';

const apply = process.argv.includes('--apply');
const dbFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'tags.db');
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA foreign_keys = ON');

const rows = db.prepare(`SELECT id, name FROM tags`).all();
const bad = [];
for (const r of rows) {
  const n = r.name;
  const why = [];
  if (/\*/.test(n)) why.push('星号');
  if (n.includes('::')) why.push('残留::');
  if (!isBalanced(n)) why.push('括号不配平');
  if (/^[()\[\]{}*_+\-.:#'"`]+$/.test(n)) why.push('纯符号');
  // 句子碎片：代词开头，或 "a/an + 词"
  if (/^(she|he|her|his|they|it|this|these|those)\b/i.test(n)) why.push('句子碎片');
  if (/^(a|an)\s+\p{L}+$/iu.test(n)) why.push('句子碎片');
  if (!/\p{L}/u.test(n)) why.push('没有文字');
  if (why.length) bad.push({ ...r, why: why.join('/') });
}

console.log(`共 ${rows.length} 个 tag，可疑 ${bad.length} 个：`);
for (const b of bad) console.log(`  #${b.id}  ${JSON.stringify(b.name)}   ← ${b.why}`);

if (apply && bad.length) {
  const del = db.prepare(`DELETE FROM tags WHERE id = ?`);
  db.exec('BEGIN IMMEDIATE');
  for (const b of bad) del.run(b.id);
  db.exec('COMMIT');
  console.log(`\n已删除 ${bad.length} 个`);
} else if (bad.length) {
  console.log('\n（只列不改。加 --apply 才真删）');
}
