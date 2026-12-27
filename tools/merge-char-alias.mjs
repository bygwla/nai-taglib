/**
 * 合并"角色裸名"和"角色名 (作品)"：somechar 与 somechar (work) 是同一个人
 * 判据：裸名出现的图有 >=90% 也出现在带作品名的 tag 里（说明是同一个人）
 * 用法：node tools/merge-char-alias.mjs [--apply]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { normalizeName } from '../lib/parse.mjs';

const apply = process.argv.includes('--apply');
const force = process.argv.includes('--force'); // 不看重合率，只要裸名和"名字(作品)"都在就合
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const tags = db.prepare(`SELECT id, name, category FROM tags`).all();
const imagesOf = new Map();
for (const r of db.prepare(`SELECT tag_id AS t, image_id AS img FROM image_tags`).all()) {
  if (!imagesOf.has(r.t)) imagesOf.set(r.t, new Set());
  imagesOf.get(r.t).add(r.img);
}
const byKey = new Map(tags.map((t) => [normalizeName(t.name), t]));

const plans = [];
// 括号里是 danbooru 的"类型标注"时，不是角色作品名，别合（photo 和 photo (object) 是两个意思）
const GENERIC_TAG = /^\s*\(?\s*(object|character|animal|phrase|artwork|medium|concept|symbol|weapon|food|plant|vehicle)\s*\)?\s*$/i;
for (const t of tags) {
  const m = t.name.match(/\(([^()]+)\)$/);
  if (!m) continue;
  if (GENERIC_TAG.test(m[1])) continue;
  if (/[:：]/.test(m[1])) continue; // 括号里带权重，是解析残留，另外处理
  const base = normalizeName(t.name.replace(/\s*\([^()]+\)\s*$/, ''));
  if (!base) continue;
  const bare = byKey.get(base);
  if (!bare || bare.id === t.id) continue;
  const imgs = imagesOf.get(bare.id) || new Set();
  if (!imgs.size) continue;
  const target = imagesOf.get(t.id) || new Set();
  let inside = 0;
  for (const i of imgs) if (target.has(i)) inside += 1;
  const ratio = inside / imgs.size;
  if (ratio >= 0.9 || force) {
    const keep = imgs.size >= target.size ? bare : t;
    const drop = keep === bare ? t : bare;
    plans.push({ keep, drop, ratio, n: imgs.size });
  }
}

console.log(`找到 ${plans.length} 组"裸名 ↔ 带作品名"的同一角色：`);
for (const p of plans) {
  console.log(`  保留「${p.keep.name}」(${(imagesOf.get(p.keep.id) || new Set()).size} 张) ← 合并「${p.drop.name}」(${(imagesOf.get(p.drop.id) || new Set()).size} 张)  重合 ${Math.round(p.ratio * 100)}%`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才合并）');
  process.exit(0);
}

const moveImg = db.prepare(`INSERT OR IGNORE INTO image_tags (image_id, tag_id) SELECT image_id, ? FROM image_tags WHERE tag_id = ?`);
const delImg = db.prepare(`DELETE FROM image_tags WHERE tag_id = ?`);
const delTag = db.prepare(`DELETE FROM tags WHERE id = ?`);
db.exec('BEGIN IMMEDIATE');
try {
  for (const p of plans) {
    moveImg.run(p.keep.id, p.drop.id);
    delImg.run(p.drop.id);
    delTag.run(p.drop.id);
  }
  db.exec('COMMIT');
  console.log(`\n已合并 ${plans.length} 组`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败，已回滚：', err.message);
  process.exit(1);
}
