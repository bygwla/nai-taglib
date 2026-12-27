/**
 * 修角色/画师分类错判 + 合并裸名与 artist: 前缀版本
 *
 * 规则：
 *  1) char1: / char2: 这种 NAI 多角色语法残留 → 删掉
 *  2) dragon girl / mesugaki / trap 这种"类型/种族" → subject
 *  3) 带 (作品名) 后缀的是真角色 → 保留 character
 *  4) 其余裸名字，如果它出现的图里平均有一堆 artist: 标签 → 其实是画师 → artist
 *  5) 「xxx」和「artist:xxx」同时存在 → 合并成一条
 *
 * 用法：node tools/fix-char-artist.mjs            只看
 *       node tools/fix-char-artist.mjs --apply    写库
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { normalizeName, parsePrompt } from '../lib/parse.mjs';

const apply = process.argv.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const TYPE_WORDS = new Set([
  'dragon girl', 'demon girl', 'magical girl', 'mesugaki', 'trap', 'assertive male',
  'homeless drifter', 'daoist priest', 'dancer', 'pervert', 'female pervert',
  'lalafell', 'half angel half demon', 'the long slime', 'slug monster', 'doberman',
  'vines dragon', 'slime musume', 'doro c',
]);

const tags = db.prepare(`SELECT id, name, category FROM tags`).all();
const imgCount = new Map(
  db.prepare(`SELECT tag_id AS t, COUNT(*) n FROM image_tags GROUP BY tag_id`).all().map((r) => [r.t, r.n]),
);
// 每张图里有多少个 artist: 标签
const artistPerImage = new Map(
  db
    .prepare(
      `SELECT it.image_id AS img, COUNT(*) n
       FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE t.category = 'artist' GROUP BY it.image_id`,
    )
    .all()
    .map((r) => [r.img, r.n]),
);
const imagesOf = new Map();
for (const r of db.prepare(`SELECT tag_id AS t, image_id AS img FROM image_tags`).all()) {
  if (!imagesOf.has(r.t)) imagesOf.set(r.t, []);
  imagesOf.get(r.t).push(r.img);
}

const charRows = tags.filter((t) => t.category === 'character');
const candidates = new Set(
  charRows.filter((t) => !/\([^()]+\)\s*$/i.test(t.name) && !/^char\d+:$/i.test(normalizeName(t.name))).map((t) => normalizeName(t.name)),
);

// 画师判据：看它在提示词里是不是"站在画师串中间"（前后 2 个位置内有 artist: 前缀的 tag）
const neighbor = new Map();
for (const p of db.prepare(`SELECT prompt FROM images`).all()) {
  const seq = parsePrompt(p.prompt || '').positive.map((t) => normalizeName(t.name));
  for (let i = 0; i < seq.length; i += 1) {
    const key = seq[i];
    if (!candidates.has(key)) continue;
    let hasArtist = false;
    for (let d = -2; d <= 2; d += 1) {
      if (d === 0) continue;
      const j = i + d;
      if (j >= 0 && j < seq.length && seq[j].startsWith('artist:')) { hasArtist = true; break; }
    }
    const st = neighbor.get(key) || { hit: 0, total: 0 };
    st.total += 1;
    if (hasArtist) st.hit += 1;
    neighbor.set(key, st);
  }
}

const toDelete = [];
const toSubject = [];
const toText = [];
const toArtist = [];
const keep = [];

for (const t of charRows) {
  const key = normalizeName(t.name);
  if (/^char\d+:$/i.test(key)) { toDelete.push(t); continue; }
  if (TYPE_WORDS.has(key)) { toSubject.push(t); continue; }
  if (/\([^()]+\)\s*$/i.test(t.name)) { keep.push(t); continue; } // 带作品后缀 = 真角色
  if (t.name.includes('#')) { toText.push(t); continue; }        // target#cosplay 这类
  const st = neighbor.get(key);
  const ratio = st && st.total ? st.hit / st.total : 0;
  // 证据要够硬：至少出现 5 次、且九成都在画师串里
  if (ratio >= 0.9 && st.total >= 5) toArtist.push({ ...t, ratio, total: st.total });
  else keep.push(t);
}

// 5) 裸名 vs artist: 前缀 的重复
const byKey = new Map(tags.map((t) => [normalizeName(t.name), t]));
const merges = [];
for (const t of tags) {
  const key = normalizeName(t.name);
  if (/^artist\s*:/.test(key)) continue;
  const withPrefix = byKey.get(`artist:${key}`);
  if (!withPrefix || withPrefix.id === t.id) continue;
  const a = { ...t, n: imgCount.get(t.id) || 0 };
  const b = { ...withPrefix, n: imgCount.get(withPrefix.id) || 0 };
  merges.push({ keep: a.n >= b.n ? a : b, drop: a.n >= b.n ? b : a });
}

const line = (t, extra = '') =>
  `  ${String(imgCount.get(t.id) || 0).padStart(4)} 张  ${t.name}${extra}`;

console.log(`character 共 ${charRows.length} 个\n`);
console.log(`① 解析残留（删）${toDelete.length} 个：`);
toDelete.forEach((t) => console.log(line(t)));
console.log(`\n② 类型/种族词（→ subject）${toSubject.length} 个：`);
toSubject.forEach((t) => console.log(line(t)));
console.log(`\n②b 带 # 的杂项（→ text）${toText.length} 个：`);
toText.forEach((t) => console.log(line(t)));
console.log(`\n③ 其实是画师（→ artist）${toArtist.length} 个：`);
toArtist.sort((a, b) => (imgCount.get(b.id) || 0) - (imgCount.get(a.id) || 0));
toArtist.forEach((t) => console.log(line(t, `   出现在画师串中间的比例 ${Math.round(t.ratio * 100)}%（${t.total} 次）`)));
console.log(`\n④ 保留为角色 ${keep.length} 个`);
console.log(`\n⑤ 重复合并（裸名 ↔ artist: 前缀）${merges.length} 组：`);
merges.forEach((m) => console.log(`  保留「${m.keep.name}」(${m.keep.n} 张) ← 合并「${m.drop.name}」(${m.drop.n} 张)`));

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const updCat = db.prepare(`UPDATE tags SET category = ?, updated_at = datetime('now','localtime') WHERE id = ?`);
const moveImg = db.prepare(`INSERT OR IGNORE INTO image_tags (image_id, tag_id) SELECT image_id, ? FROM image_tags WHERE tag_id = ?`);
const delImg = db.prepare(`DELETE FROM image_tags WHERE tag_id = ?`);
const moveCol = db.prepare(`INSERT OR IGNORE INTO collection_tags (collection_id, tag_id, weight, position) SELECT collection_id, ?, weight, position FROM collection_tags WHERE tag_id = ?`);
const delCol = db.prepare(`DELETE FROM collection_tags WHERE tag_id = ?`);
const delTag = db.prepare(`DELETE FROM tags WHERE id = ?`);

db.exec('BEGIN IMMEDIATE');
try {
  for (const t of toSubject) updCat.run('subject', t.id);
  for (const t of toText) updCat.run('text', t.id);
  for (const t of toArtist) updCat.run('artist', t.id);
  for (const t of toDelete) {
    delImg.run(t.id); delCol.run(t.id); delTag.run(t.id);
  }
  for (const m of merges) {
    moveImg.run(m.keep.id, m.drop.id);
    delImg.run(m.drop.id);
    moveCol.run(m.keep.id, m.drop.id);
    delCol.run(m.drop.id);
    delTag.run(m.drop.id);
  }
  db.exec('COMMIT');
  console.log(`\n已改：subject ${toSubject.length}、text ${toText.length}、artist ${toArtist.length}、删除 ${toDelete.length}、合并 ${merges.length}`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('写入失败，已回滚：', err.message);
  process.exit(1);
}
