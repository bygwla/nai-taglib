/**
 * 精简 OC 人设包：只留「本体 + 服饰」，去掉场景/道具/动作这些
 *  - 本体：appearance / oc / character / subject
 *  - 服饰：clothing / accessory
 *  - 其它分类（object / background / pose / expression / lighting / camera / effect / text）全部移除
 * 并且按「本体在前、服饰在后」重排顺序。
 *
 * 用法：node tools/trim-oc-sets.mjs [--apply]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const BODY = ['appearance', 'oc', 'character', 'subject'];
const WEAR = ['clothing', 'accessory'];
const KEEP = new Set([...BODY, ...WEAR]);

const cols = db.prepare(`SELECT id, name, kind FROM collections WHERE kind = 'oc'`).all();
if (!cols.length) {
  console.log('没有人设包（kind=oc）');
  process.exit(0);
}

const tagOf = db.prepare(
  `SELECT ct.tag_id AS id, ct.weight AS w, ct.position AS pos, t.name, t.category
   FROM collection_tags ct JOIN tags t ON t.id = ct.tag_id
   WHERE ct.collection_id = ? ORDER BY ct.position`,
);

let totalDrop = 0;
const plans = [];
for (const c of cols) {
  const rows = tagOf.all(c.id);
  const body = rows.filter((r) => BODY.includes(r.category));
  const wear = rows.filter((r) => WEAR.includes(r.category));
  const drop = rows.filter((r) => !KEEP.has(r.category));
  totalDrop += drop.length;
  plans.push({ c, body, wear, drop });
  console.log(`\n【${c.name}】原有 ${rows.length} → 本体 ${body.length} + 服饰 ${wear.length}（去掉 ${drop.length}）`);
  console.log(`  本体：${body.map((r) => r.name).join(', ')}`);
  console.log(`  服饰：${wear.map((r) => r.name).join(', ')}`);
  if (drop.length) console.log(`  去掉：${drop.map((r) => `${r.name}[${r.category}]`).join(', ')}`);
}

console.log(`\n合计会去掉 ${totalDrop} 个 tag`);

if (!apply) {
  console.log('（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const delCt = db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`);
const insCt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, ?, ?)`);
const updCol = db.prepare(`UPDATE collections SET description = ?, updated_at = datetime('now','localtime') WHERE id = ?`);

db.exec('BEGIN IMMEDIATE');
try {
  for (const p of plans) {
    delCt.run(p.c.id);
    let i = 0;
    for (const r of [...p.body, ...p.wear]) insCt.run(p.c.id, r.id, r.w, i++);
    updCol.run('本体 + 服饰（已去掉场景/道具/动作）', p.c.id);
  }
  db.exec('COMMIT');
  console.log(`\n已精简 ${plans.length} 个人设包`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败，已回滚：', err.message);
  process.exit(1);
}
