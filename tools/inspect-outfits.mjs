/**
 * 看看"服装组合"在库里长什么样：同一张图里的 clothing/accessory tag 算一身穿搭
 * 用法：node tools/inspect-outfits.mjs [阈值，默认0.6]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
const THR = Number(process.argv[2] || 0.6);

const rows = db
  .prepare(
    `SELECT it.image_id AS img, t.name AS name, t.category AS cat
     FROM image_tags it JOIN tags t ON t.id = it.tag_id
     WHERE t.category IN ('clothing','accessory')
     ORDER BY it.image_id`,
  )
  .all();

const byImage = new Map();
for (const r of rows) {
  if (!byImage.has(r.img)) byImage.set(r.img, new Set());
  byImage.get(r.img).add(r.name);
}
console.log(`有服装 tag 的图 ${byImage.size} 张，平均每张 ${(rows.length / byImage.size).toFixed(1)} 个服装/配饰 tag`);

// 1) 完全相同的组合有多少
const exact = new Map();
for (const set of byImage.values()) {
  const sig = [...set].sort().join(' | ');
  exact.set(sig, (exact.get(sig) || 0) + 1);
}
const exactDup = [...exact.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]);
console.log(`\n完全相同的服装组合（≥3 张）：${exactDup.length} 组`);
for (const [sig, n] of exactDup.slice(0, 8)) console.log(`  ${n} 张  ${sig.slice(0, 110)}`);

// 2) 重叠系数聚类，把"基本是一套"的并起来
const imgs = [...byImage.keys()];
const sets = imgs.map((i) => byImage.get(i));
const used = new Array(imgs.length).fill(false);
const clusters = [];

for (let i = 0; i < imgs.length; i += 1) {
  if (used[i]) continue;
  const members = [i];
  used[i] = true;
  const base = sets[i];
  for (let j = i + 1; j < imgs.length; j += 1) {
    if (used[j]) continue;
    const s = sets[j];
    let shared = 0;
    for (const t of s) if (base.has(t)) shared += 1;
    const overlap = shared / Math.min(base.size, s.size);
    if (overlap >= THR) {
      used[j] = true;
      members.push(j);
    }
  }
  clusters.push(members);
}

const big = clusters.filter((m) => m.length >= 3).sort((a, b) => b.length - a.length);
console.log(`\n聚类后（重叠≥${THR}）≥3 张的组合：${big.length} 组，覆盖 ${big.reduce((a, m) => a + m.length, 0)} 张图`);
for (const m of big.slice(0, 12)) {
  const counts = new Map();
  for (const idx of m) for (const t of sets[idx]) counts.set(t, (counts.get(t) || 0) + 1);
  const core = [...counts.entries()]
    .filter(([, c]) => c / m.length >= 0.6)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([t]) => t);
  console.log(`\n  ${m.length} 张：${core.join(', ')}`);
}
