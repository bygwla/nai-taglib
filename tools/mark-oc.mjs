/**
 * 把"OC 专属人设 tag"归到 oc 分类：
 * 规则 = 在 OC 目录的图里出现率 >= A，且在其它图里出现率 <= B（独有性）
 * 用法：node tools/mark-oc.mjs            只看候选
 *       node tools/mark-oc.mjs --apply    写入
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));

const A = 0.5;  // OC 图里至少一半有
const B = 0.15; // 别的图里很少见

const ocIds = db.prepare(`SELECT id FROM images WHERE dir LIKE '%\\OC\\%'`).all().map((r) => r.id);
const total = db.prepare(`SELECT COUNT(*) n FROM images`).get().n;
const nonOc = total - ocIds.length;
console.log(`OC 图 ${ocIds.length} 张，其它图 ${nonOc} 张`);

const ph = ocIds.map(() => '?').join(',');
const rows = db
  .prepare(
    `SELECT t.id, t.name, t.category,
            SUM(CASE WHEN it.image_id IN (${ph}) THEN 1 ELSE 0 END) AS oc_count,
            COUNT(*) AS all_count
     FROM image_tags it JOIN tags t ON t.id = it.tag_id
     GROUP BY t.id`,
  )
  .all(...ocIds);

const candidates = [];
for (const r of rows) {
  const inOc = r.oc_count / ocIds.length;
  const inOther = (r.all_count - r.oc_count) / Math.max(1, nonOc);
  if (inOc >= A && inOther <= B && r.category !== 'oc') {
    candidates.push({ ...r, inOc, inOther });
  }
}
candidates.sort((a, b) => b.inOc - a.inOc);

console.log(`\nOC 专属候选 ${candidates.length} 个（OC 内≥${A * 100}%，OC 外≤${B * 100}%）：`);
for (const c of candidates) {
  console.log(`  ${(c.inOc * 100).toFixed(0).padStart(3)}% / ${(c.inOther * 100).toFixed(0).padStart(3)}%  ${c.name}  [${c.category}]`);
}

if (apply && candidates.length) {
  const upd = db.prepare(`UPDATE tags SET category = 'oc', updated_at = datetime('now','localtime') WHERE id = ?`);
  db.exec('BEGIN IMMEDIATE');
  for (const c of candidates) upd.run(c.id);
  db.exec('COMMIT');
  console.log(`\n已把 ${candidates.length} 个 tag 改成 oc`);
} else if (candidates.length) {
  console.log('\n（只列不改。加 --apply 才写库）');
}
