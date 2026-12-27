/**
 * 体检角色/画师分类：列出 character、artist 两类，并找出可能归错的
 * 用法：node tools/audit-char-artist.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));

const rows = db.prepare(`SELECT id, name, category FROM tags`).all();
const imgCount = new Map(
  db.prepare(`SELECT tag_id AS t, COUNT(*) n FROM image_tags GROUP BY tag_id`).all().map((r) => [r.t, r.n]),
);

const listBy = (cat) => rows.filter((t) => t.category === cat).map((t) => ({ ...t, imgs: imgCount.get(t.id) || 0 }));

const show = (title, list) => {
  console.log(`\n=== ${title}（${list.length}）===`);
  for (const t of list.sort((a, b) => b.imgs - a.imgs)) {
    console.log(`  ${String(t.imgs).padStart(4)} 张  ${t.name}`);
  }
};

show('角色IP character', listBy('character'));
show('画师 artist', listBy('artist'));

// 像是画师但没在 artist 里的
const artistish = rows.filter(
  (t) => t.category !== 'artist' && (/^artist\s*:/i.test(t.name) || /^by\s/i.test(t.name) || /^art\s*by\s/i.test(t.name) || /^style\s+of\s/i.test(t.name)),
);
if (artistish.length) {
  console.log(`\n=== 看着是画师、但分类不是 artist 的（${artistish.length}）===`);
  for (const t of artistish) console.log(`  ${String(imgCount.get(t.id) || 0).padStart(4)} 张  ${t.name}  [${t.category}]`);
}

// 像是角色（带 (作品名) 括号后缀）但分类不是 character/oc 的
const charish = rows.filter(
  (t) => !['character', 'oc'].includes(t.category) && /\([a-z0-9 '_.-]+\)\s*$/i.test(t.name) && !/^artist\s*:/i.test(t.name),
);
if (charish.length) {
  console.log(`\n=== 看着像角色名（带作品括号）但分类不是角色/OC 的（${charish.length}）===`);
  for (const t of charish.slice(0, 60)) console.log(`  ${String(imgCount.get(t.id) || 0).padStart(4)} 张  ${t.name}  [${t.category}]`);
}
