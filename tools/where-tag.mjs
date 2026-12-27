/**
 * 查某个 tag 在某张图里到底出现在正向还是负向
 * 用法：node tools/where-tag.mjs "rabbit ears" [数量]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
const needle = (process.argv[2] || 'rabbit ears').toLowerCase();
const limit = Number(process.argv[3] || 3);

const rows = db
  .prepare(`SELECT i.id, i.prompt, i.negative FROM images i JOIN image_tags it ON it.image_id = i.id JOIN tags t ON t.id = it.tag_id WHERE lower(t.name) = ? LIMIT ?`)
  .all(needle, limit);

console.log(`「${needle}」出现在 ${rows.length} 张图里：`);
for (const r of rows) {
  const pos = (r.prompt || '').toLowerCase().includes(needle);
  const neg = (r.negative || '').toLowerCase().includes(needle);
  console.log(`  #${r.id} 正向=${pos} 负向=${neg}`);
  if (pos) {
    const i = r.prompt.toLowerCase().indexOf(needle);
    console.log(`     正向片段: ${JSON.stringify(r.prompt.slice(Math.max(0, i - 60), i + 60))}`);
  }
  if (neg) {
    const i = r.negative.toLowerCase().indexOf(needle);
    console.log(`     负向片段: ${JSON.stringify(r.negative.slice(Math.max(0, i - 60), i + 60))}`);
  }
}
