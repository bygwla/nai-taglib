/**
 * 看一眼 OC 目录下的图都共享哪些 tag，用来决定哪些是"角色 tag"
 * 用法：node tools/inspect-oc.mjs [目录关键字，默认 \OC\]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
const needle = process.argv[2] || '\\OC\\';

const imgs = db.prepare(`SELECT id, dir FROM images WHERE dir LIKE ?`).all(`%${needle}%`);
console.log(`匹配「${needle}」的图片 ${imgs.length} 张`);
const dirs = {};
for (const i of imgs) dirs[i.dir] = (dirs[i.dir] || 0) + 1;
for (const [d, c] of Object.entries(dirs)) console.log(`  ${c} × ${d}`);
if (!imgs.length) process.exit(0);

const ids = imgs.map((r) => r.id);
const ph = ids.map(() => '?').join(',');
const rows = db
  .prepare(
    `SELECT t.name, t.category, COUNT(*) c
     FROM image_tags it JOIN tags t ON t.id = it.tag_id
     WHERE it.image_id IN (${ph})
       AND t.category NOT IN ('negative','quality','text','rating')
     GROUP BY t.id ORDER BY c DESC LIMIT 120`,
  )
  .all(...ids);

console.log('\n共享 tag（已排除负面/质量/文字类；按出现图数排序）：');
for (const r of rows) {
  const pct = Math.round((r.c / ids.length) * 100);
  console.log(`  ${String(r.c).padStart(4)} 张 ${String(pct).padStart(3)}%  ${r.name}  [${r.category}]`);
}
