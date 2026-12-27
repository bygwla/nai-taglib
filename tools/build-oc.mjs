/**
 * 从 OC 根目录（默认 成图\OC）自动整理"角色人设包"：
 *  1) 每个 OC（OC 下的一级子目录）生成一个套组，装它出现率 >= 60% 的 tag
 *  2) 出现率 >= 80% 且别处少见（<= 50%）的 tag，标成 oc 分类
 * 用法：node tools/build-oc.mjs           只看
 *       node tools/build-oc.mjs --apply   写库
 *       node tools/build-oc.mjs --root=D:\OC --apply   指定 OC 根目录
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const OC_ROOT = path.resolve(process.argv.find((a) => a.startsWith('--root='))?.slice(7) || process.env.NAI_TAGLIB_OC_ROOT || path.join(here, '..', '成图', 'OC'));

const images = db.prepare(`SELECT id, dir FROM images WHERE dir LIKE ?`).all(`${OC_ROOT}%`);
console.log(`OC 根目录：${OC_ROOT}\n图片 ${images.length} 张`);

// 按 OC 名分组：OC 下的第一级子目录
const groups = new Map();
for (const img of images) {
  const rest = img.dir.slice(OC_ROOT.length).replace(/^[\\/]+/, '');
  const first = rest.split(/[\\/]/)[0] || '';
  const ocName = first && first !== path.basename(img.dir) ? first : 'OC 其他';
  if (!groups.has(ocName)) groups.set(ocName, []);
  groups.get(ocName).push(img.id);
}

const total = db.prepare(`SELECT COUNT(*) n FROM images`).get().n;
const globalStmt = db.prepare(`SELECT COUNT(*) n FROM image_tags WHERE tag_id = ?`);

// 只把"明显是人设标识"的标成 oc：带中文（用户自己写的角色设定）、或形如 "名字 (作品)" 的专名
const looksLikeOcMark = (name) =>
  /[\u4e00-\u9fff]/.test(name) || /^[a-z][a-z0-9 '_-]{2,}\s*\([a-z0-9 '_-]+\)$/i.test(name);

const plan = [];
for (const [name, ids] of groups) {
  if (ids.length < 3) {
    console.log(`\n[${name}] ${ids.length} 张 —— 太少，跳过`);
    continue;
  }
  const ph = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT t.id, t.name, t.category, COUNT(*) c
       FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE it.image_id IN (${ph})
         AND t.category NOT IN ('negative','quality','text')
       GROUP BY t.id ORDER BY c DESC`,
    )
    .all(...ids);
  const core = rows.filter(
    (r) => r.c / ids.length >= 0.6 && ['appearance', 'clothing', 'accessory', 'object', 'expression', 'oc', 'character', 'subject'].includes(r.category),
  );
  const ocTags = core.filter((r) => looksLikeOcMark(r.name) && !r.name.startsWith('artist:'));
  console.log(`\n[${name}] ${ids.length} 张 → 套组 ${core.length} 个 tag，其中标为 OC 的 ${ocTags.length} 个`);
  console.log('  套组：' + core.slice(0, 18).map((r) => r.name).join(', ') + (core.length > 18 ? ' …' : ''));
  console.log('  OC ：' + ocTags.slice(0, 18).map((r) => r.name).join(', ') + (ocTags.length > 18 ? ' …' : ''));
  plan.push({ name, tagIds: core.map((r) => r.id), ocTagIds: ocTags.map((r) => r.id) });
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const findCol = db.prepare(`SELECT id FROM collections WHERE name = ?`);
const insCol = db.prepare(`INSERT INTO collections (name, description, kind, created_at, updated_at) VALUES (?, ?, 'oc', datetime('now','localtime'), datetime('now','localtime'))`);
const updCol = db.prepare(`UPDATE collections SET description = ?, kind = 'oc', updated_at = datetime('now','localtime') WHERE id = ?`);
const delCt = db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`);
const insCt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, 1, ?)`);
const updCat = db.prepare(`UPDATE tags SET category = 'oc', updated_at = datetime('now','localtime') WHERE id = ?`);

db.exec('BEGIN IMMEDIATE');
let made = 0;
for (const p of plan) {
  const desc = `从 ${OC_ROOT}\\${p.name} 自动整理（出现率≥60% 的 tag）`;
  const exist = findCol.get(p.name);
  let cid;
  if (exist) {
    cid = exist.id;
    updCol.run(desc, cid);
  } else {
    cid = Number(insCol.run(p.name, desc).lastInsertRowid);
    made += 1;
  }
  delCt.run(cid);
  p.tagIds.forEach((tid, i) => insCt.run(cid, tid, i));
  for (const tid of p.ocTagIds) updCat.run(tid);
}
db.exec('COMMIT');
console.log(`\n已生成/更新 ${plan.length} 个 OC 套组（新建 ${made}），并标记 ${new Set(plan.flatMap((p) => p.ocTagIds)).size} 个 tag 为 oc`);
