/**
 * 给每张例图打两个标签：person（属于哪个角色）和 rating（sfw / nsfw）
 *
 * person 判定：
 *   - OC 人设包：用它的「专属特征 tag」（category=oc）算命中率，超过 50% 就算这个角色
 *   - 角色IP：图里出现了某个 character 分类的 tag 就算这个角色
 *   - 多个都满足时取分数最高的
 * rating 判定：
 *   - 有 general → sfw；有 nsfw/explicit/sensitive → nsfw
 *   - 都不写就看露骨词
 *
 * 用法：node tools/build-image-meta.mjs [--apply]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));

const NSFW_WORDS = new Set([
  'nude', 'naked', 'topless', 'bottomless', 'completely nude', 'no bra', 'no panties',
  'sex', 'penis', 'pussy', 'cum', 'cum in pussy', 'nipples', 'anus', 'anal', 'vaginal',
  'fellatio', 'blowjob', 'paizuri', 'handjob', 'masturbation', 'orgasm', 'squirting',
  'ahegao', 'condom', 'dildo', 'vibrator', 'tentacles', 'bondage', 'bdsm',
  'large breasts', 'breasts out', 'nipple', 'clitoris', 'erection', 'erect penis',
  'sexually suggestive', 'spread legs', 'presenting', 'cameltoe', 'oyakodon',
]);

const images = db.prepare(`SELECT id FROM images`).all();
const tagRows = db
  .prepare(`SELECT it.image_id AS img, t.name AS name, t.category AS cat FROM image_tags it JOIN tags t ON t.id = it.tag_id`)
  .all();

const byImage = new Map();
for (const r of tagRows) {
  if (!byImage.has(r.img)) byImage.set(r.img, []);
  byImage.get(r.img).push({ name: r.name, cat: r.cat });
}

// 人物候选
const tagNameById = new Map(db.prepare(`SELECT id, name FROM tags`).all().map((r) => [r.id, r.name]));
const ocCols = db.prepare(`SELECT id, name FROM collections WHERE kind = 'oc'`).all();
const ocNameSets = new Map();
for (const c of ocCols) {
  const rows = db
    .prepare(
      `SELECT t.id FROM collection_tags ct JOIN tags t ON t.id = ct.tag_id
       WHERE ct.collection_id = ? AND t.category = 'oc'`,
    )
    .all(c.id);
  if (rows.length) ocNameSets.set(c.name, rows.map((r) => tagNameById.get(r.id)).filter(Boolean));
}
// "OC 其他"这种杂项集合不算具体人物
const ocCandidates = [...ocNameSets.entries()].filter(([name]) => !/其他|未分组|杂项/.test(name));
// 角色IP：character 分类里带作品括号的那些
const charTags = db
  .prepare(`SELECT id, name FROM tags WHERE category = 'character' AND name LIKE '%(%)%'`)
  .all();

const personOf = new Map();
const ratingOf = new Map();

for (const img of images) {
  const tags = byImage.get(img.id) || [];
  const names = new Set(tags.map((t) => t.name));

  // --- rating ---
  let rating = '';
  if (names.has('general') || names.has('safe')) rating = 'sfw';
  else if (names.has('nsfw') || names.has('explicit') || names.has('sensitive') || names.has('questionable')) rating = 'nsfw';
  else {
    let hits = 0;
    for (const n of names) if (NSFW_WORDS.has(n)) hits += 1;
    rating = hits >= 2 ? 'nsfw' : 'sfw';
  }
  ratingOf.set(img.id, rating);

  // --- person ---
  // 用「命中了几个专属 tag」排，比命中率靠谱（杂项套组的 tag 少，命中率虚高）
  let best = { name: '', hits: 0 };
  for (const [person, tagNames] of ocCandidates) {
    let hit = 0;
    for (const n of tagNames) if (names.has(n)) hit += 1;
    const need = Math.max(2, Math.ceil(tagNames.length * 0.3));
    if (hit >= need && hit > best.hits) best = { name: person, hits: hit };
  }
  if (!best.name) {
    for (const ct of charTags) {
      if (names.has(ct.name)) { best = { name: ct.name, hits: 1 }; break; }
    }
  }
  personOf.set(img.id, best.name);
}

const counts = new Map();
for (const [, p] of personOf) counts.set(p, (counts.get(p) || 0) + 1);
const rated = { sfw: 0, nsfw: 0 };
for (const [, r] of ratingOf) rated[r] = (rated[r] || 0) + 1;

console.log(`图片 ${images.length} 张`);
console.log(`\nSFW / NSFW：sfw ${rated.sfw || 0} 张，nsfw ${rated.nsfw || 0} 张`);
console.log('\n人物分布：');
for (const [p, n] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${String(n).padStart(4)} 张  ${p || '（未识别）'}`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const upd = db.prepare(`UPDATE images SET person = ?, rating = ? WHERE id = ?`);
db.exec('BEGIN IMMEDIATE');
try {
  for (const img of images) upd.run(personOf.get(img.id) || '', ratingOf.get(img.id) || 'sfw', img.id);
  db.exec('COMMIT');
  console.log(`\n已写入 ${images.length} 张图的 person / rating`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败：', err.message);
  process.exit(1);
}
