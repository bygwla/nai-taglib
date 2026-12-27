/**
 * 找出"其实是同一个 tag"的重复项（1girl / 1 girl、下划线、多余空格、大小写…），并合并
 * 用法：node tools/merge-dupes.mjs           只看
 *       node tools/merge-dupes.mjs --apply   合并
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

// 归一 key：1 girl → 1girl；下划线→空格；压空白；小写
function keyOf(name) {
  return String(name || '')
    .replace(/\\([()\[\]{}])/g, '$1')
    .replace(/_/g, ' ')
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s*\(\s*/g, ' (')
    .replace(/\s*\)/g, ')')
    .replace(/(\d)\s+([a-z])/g, '$1$2')
    .replace(/([a-z])\s+(\d)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

const tags = db.prepare(`SELECT * FROM tags`).all();
const groups = new Map();
for (const t of tags) {
  const k = keyOf(t.name);
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(t);
}

const dupes = [...groups.entries()].filter(([, list]) => list.length > 1);
console.log(`共 ${tags.length} 个 tag，其中 ${dupes.length} 组是同一个东西：\n`);

let totalRemoved = 0;
const plans = [];
for (const [k, list] of dupes) {
  // 保留哪个名字：优先"不带空格"的写法（1girl 比 1 girl 好），其次图片关联多的
  const score = (t) => {
    const imgN = db.prepare(`SELECT COUNT(*) n FROM image_tags WHERE tag_id = ?`).get(t.id).n;
    const noSpace = /\d[a-z]/i.test(t.name) ? 1 : 0;
    return noSpace * 1000 + imgN * 10 + (t.uses || 0);
  };
  const sorted = [...list].sort((a, b) => score(b) - score(a));
  const keep = sorted[0];
  const drop = sorted.slice(1);
  totalRemoved += drop.length;
  plans.push({ keep, drop });
  console.log(`  「${keep.name}」  ←  合并 ${drop.map((t) => `「${t.name}」`).join(' ')}`);
}

console.log(`\n合并后还能少掉 ${totalRemoved} 个 tag（${tags.length} → ${tags.length - totalRemoved}）`);

if (!apply) {
  console.log('（只列不改。加 --apply 才合并）');
  process.exit(0);
}

const moveImg = db.prepare(`INSERT OR IGNORE INTO image_tags (image_id, tag_id) SELECT image_id, ? FROM image_tags WHERE tag_id = ?`);
const dropImg = db.prepare(`DELETE FROM image_tags WHERE tag_id = ?`);
const moveCol = db.prepare(`INSERT OR IGNORE INTO collection_tags (collection_id, tag_id, weight, position) SELECT collection_id, ?, weight, position FROM collection_tags WHERE tag_id = ?`);
const dropCol = db.prepare(`DELETE FROM collection_tags WHERE tag_id = ?`);
const dropTag = db.prepare(`DELETE FROM tags WHERE id = ?`);
const updKey = db.prepare(`UPDATE tags SET key = ? WHERE id = ?`);

db.exec('BEGIN IMMEDIATE');
try {
  for (const { keep, drop } of plans) {
    for (const d of drop) {
      moveImg.run(keep.id, d.id);
      dropImg.run(d.id);
      moveCol.run(keep.id, d.id);
      dropCol.run(d.id);
      dropTag.run(d.id);
    }
  }
  // 合并后把 key 统一成新规则，否则以后新入库会再建一条重复
  let rekeyed = 0;
  for (const t of db.prepare(`SELECT id, name, key FROM tags`).all()) {
    const k = keyOf(t.name);
    if (k !== t.key) {
      try { updKey.run(k, t.id); rekeyed += 1; } catch { /* 撞 key 就跳过 */ }
    }
  }
  db.exec('COMMIT');
  console.log(`已合并，删掉 ${totalRemoved} 个重复 tag，重写 ${rekeyed} 条 key`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('合并失败，已回滚：', err.message);
  process.exit(1);
}
