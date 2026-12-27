/**
 * 汇总"穿搭组合"：同一张图的 clothing/accessory tag 算一身，把常一起出现的归成一类，
 * 每个组合生成一个套组（kind='outfit'），侧栏能一键套用。
 * 用法：node tools/build-outfits.mjs            只看
 *       node tools/build-outfits.mjs --apply    写库
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const MIN_IMAGES = 4;   // 至少几张图才算"常用穿搭"
const MIN_TAGS = 2;     // 组合里至少几个 tag
const MERGE_OVERLAP = 0.8; // 两组之间重叠到这个程度就并
const TOP = 24;
// 裸露不算穿搭
const NUDITY = /^(nude|naked|topless|bottomless|completely nude|no bra|no panties|nudity)$/i;

const rows = db
  .prepare(
    `SELECT it.image_id AS img, t.name AS name
     FROM image_tags it JOIN tags t ON t.id = it.tag_id
     WHERE t.category IN ('clothing','accessory')`,
  )
  .all();

const byImage = new Map();
for (const r of rows) {
  if (NUDITY.test(r.name)) continue;
  if (!byImage.has(r.img)) byImage.set(r.img, new Set());
  byImage.get(r.img).add(r.name);
}

// 1) 完全相同的组合 → 签名组
const sigGroups = new Map();
for (const [img, set] of byImage) {
  if (set.size < MIN_TAGS) continue;
  const sig = [...set].sort().join('\u0001');
  if (!sigGroups.has(sig)) sigGroups.set(sig, { tags: [...set].sort(), images: [] });
  sigGroups.get(sig).images.push(img);
}

// 2) 把高度相似的签名并起来（跟簇的"代表签名"比，避免并集越滚越大）
const groups = [];
for (const g of [...sigGroups.values()].sort((a, b) => b.images.length - a.images.length)) {
  if (g.images.length < 2) continue;
  let target = null;
  let best = 0;
  for (const c of groups) {
    const ratio = Math.min(g.tags.length, c.rep.length) / Math.max(g.tags.length, c.rep.length);
    if (ratio < 0.6) continue;
    let shared = 0;
    for (const t of g.tags) if (c.rep.has(t)) shared += 1;
    const overlap = shared / Math.min(g.tags.length, c.rep.size);
    if (overlap >= MERGE_OVERLAP && overlap > best) { best = overlap; target = c; }
  }
  if (target) {
    target.sigs.push(g);
    for (const t of g.tags) target.allTags.add(t);
    target.imageCount += g.images.length;
  } else {
    groups.push({ rep: new Set(g.tags), allTags: new Set(g.tags), sigs: [g], imageCount: g.images.length });
  }
}

// 3) 过滤 + 取核心 tag（在合并后的所有图里出现率 >= 60%）
const result = [];
const seenNames = new Set();
for (const c of groups) {
  if (c.imageCount < MIN_IMAGES) continue;
  const counts = new Map();
  for (const g of c.sigs) for (const t of g.tags) counts.set(t, (counts.get(t) || 0) + g.images.length);
  const core = [...counts.entries()]
    .filter(([, n]) => n / c.imageCount >= 0.6)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
  if (core.length < MIN_TAGS) continue;
  const head = core.slice(0, 2).sort();
  const key = head.join('|');
  if (seenNames.has(key)) continue;
  seenNames.add(key);
  result.push({ name: head.join(' · '), core, imageCount: c.imageCount });
}
result.sort((a, b) => b.imageCount - a.imageCount);
const top = result.slice(0, TOP);

console.log(`共 ${byImage.size} 张图有服装 tag，汇总出 ${result.length} 组穿搭，取前 ${top.length} 组：\n`);
for (const r of top) {
  console.log(`  ${String(r.imageCount).padStart(4)} 张  ${r.name}`);
  console.log(`               ${r.core.slice(0, 8).join(', ')}${r.core.length > 8 ? ' …' : ''}`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const findCol = db.prepare(`SELECT id FROM collections WHERE name = ?`);
const insCol = db.prepare(
  `INSERT INTO collections (name, description, kind, created_at, updated_at) VALUES (?, ?, 'outfit', datetime('now','localtime'), datetime('now','localtime'))`,
);
const updCol = db.prepare(`UPDATE collections SET description = ?, kind = 'outfit', updated_at = datetime('now','localtime') WHERE id = ?`);
const delCt = db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`);
const insCt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, 1, ?)`);
const findTag = db.prepare(`SELECT id FROM tags WHERE name = ?`);

db.exec('BEGIN IMMEDIATE');
let made = 0;
try {
  for (const r of top) {
    const desc = `从 ${r.imageCount} 张图里汇总出的穿搭组合`;
    const exist = findCol.get(r.name);
    let cid;
    if (exist) {
      cid = exist.id;
      updCol.run(desc, cid);
    } else {
      cid = Number(insCol.run(r.name, desc).lastInsertRowid);
      made += 1;
    }
    delCt.run(cid);
    r.core.slice(0, 20).forEach((name, i) => {
      const t = findTag.get(name);
      if (t) insCt.run(cid, t.id, i);
    });
  }
  db.exec('COMMIT');
  console.log(`\n已写入 ${top.length} 个穿搭套组（新建 ${made}）`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('写入失败，已回滚：', err.message);
  process.exit(1);
}
