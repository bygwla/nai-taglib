/**
 * 清理"tag 名字里还带着权重语法"的残留（例如 "from angl (anime CG:1.3)"、"(hazy sky:1.4)**"）
 * 做法：剥掉尾巴上的 (xxx:数字) 和星号，剩下的名字如果有对应 tag 就合并过去，没有就改名。
 * 用法：node tools/clean-weight-junk.mjs [--apply]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { normalizeName, displayName } from '../lib/parse.mjs';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const JUNK = /^(.*?)\s*(?:\(\s*[^()]*?:\s*[-+]?[0-9.]+\s*\)|\[\s*[^[\]]*?:\s*[-+]?[0-9.]+\s*\])\s*\**\s*$/;

const tags = db.prepare(`SELECT id, name, category FROM tags`).all();
const byKey = new Map(tags.map((t) => [normalizeName(t.name), t]));
const plans = [];
for (const t of tags) {
  if (!/[:(]/.test(t.name)) continue;
  const m = t.name.match(JUNK);
  if (!m) continue;
  const clean = displayName(m[1].replace(/\*+$/, ''));
  if (!clean || clean === t.name) continue;
  const target = byKey.get(normalizeName(clean));
  plans.push({ junk: t, clean, target });
}

console.log(`带权重残留的 tag ${plans.length} 个：`);
for (const p of plans) {
  console.log(`  「${p.junk.name}」 → ${p.target ? `合并到「${p.target.name}」` : `改名为「${p.clean}」`}`);
}

if (!apply || !plans.length) {
  console.log(apply ? '' : '\n（只列不改。加 --apply 才处理）');
  process.exit(0);
}

const moveImg = db.prepare(`INSERT OR IGNORE INTO image_tags (image_id, tag_id) SELECT image_id, ? FROM image_tags WHERE tag_id = ?`);
const delImg = db.prepare(`DELETE FROM image_tags WHERE tag_id = ?`);
const delTag = db.prepare(`DELETE FROM tags WHERE id = ?`);
const renTag = db.prepare(`UPDATE tags SET name = ?, key = ? WHERE id = ?`);
const insTag = db.prepare(
  `INSERT INTO tags (name, key, category, weight, note, favorite, uses, source, created_at, updated_at)
   VALUES (?, ?, ?, 1, '', 0, 0, 'cleanup', datetime('now','localtime'), datetime('now','localtime'))`,
);
const updImg = db.prepare(`UPDATE OR IGNORE image_tags SET tag_id = ? WHERE tag_id = ?`);

db.exec('BEGIN IMMEDIATE');
try {
  let merged = 0;
  let renamed = 0;
  for (const p of plans) {
    if (p.target) {
      moveImg.run(p.target.id, p.junk.id);
      delImg.run(p.junk.id);
      delTag.run(p.junk.id);
      merged += 1;
    } else {
      const key = normalizeName(p.clean);
      if (byKey.has(key)) continue;
      // 找到一个同名目标就挪过去，没有就直接改名
      const existing = db.prepare(`SELECT id FROM tags WHERE key = ?`).get(key);
      if (existing) {
        updImg.run(existing.id, p.junk.id);
        delImg.run(p.junk.id);
        delTag.run(p.junk.id);
        merged += 1;
      } else {
        renTag.run(p.clean, key, p.junk.id);
        renamed += 1;
      }
    }
  }
  db.exec('COMMIT');
  console.log(`\n合并 ${merged} 个，改名 ${renamed} 个`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败，已回滚：', err.message);
  process.exit(1);
}
void insTag;
