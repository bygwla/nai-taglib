/**
 * 把 OC 提示词文件导入成「人设包」套组
 *
 * - 每个 txt 按空行分段，一段 = 一个形态（同一个角色有多种形态时会拆成多个套组）
 * - 整段 tag 原样入套组，连权重一起保留（{{tag}} → 1.1025）
 * - 判定"是不是这个 OC 的专属特征"：出现在 2 个以上文件里的算通用词（girl/loli/white hair），
 *   只出现在一个文件里的标成 oc 分类
 *
 * 用法：node tools/import-oc-files.mjs "D:\oc\角色A.txt" ... [--apply]
 *       node tools/import-oc-files.mjs --dir "D:\oc" [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parsePrompt, normalizeName, displayName, round4 } from '../lib/parse.mjs';
import { classifyTag, CATEGORY_MAP } from '../lib/classify.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const apply = process.argv.includes('--apply');
const dirArg = process.argv.find((a) => a.startsWith('--dir='))?.slice(6)
  || (process.argv.includes('--dir') ? process.argv[process.argv.indexOf('--dir') + 1] : '');
// 目录里可能混着别的东西（比如放着 key 的 api.txt），只收像是人设的 txt
const looksLikePrompt = (text) => !/sk-[a-z0-9]{16,}/i.test(text) && !/^\s*(api|key|token|password)\s*[:=]/im.test(text);
let files = process.argv.slice(2).filter((a) => !a.startsWith('--') && !a.endsWith('\\') && a !== dirArg);
if (dirArg) {
  files = fs.readdirSync(dirArg)
    .filter((f) => /\.txt$/i.test(f) && looksLikePrompt(fs.readFileSync(path.join(dirArg, f), 'utf8')))
    .map((f) => path.join(dirArg, f));
}
files = files.filter((f) => looksLikePrompt(fs.readFileSync(f, 'utf8')));
if (!files.length) {
  console.error('给我 txt 文件路径，或者用 --dir 指定目录');
  process.exit(1);
}

// 1) 读文件、按空行切形态
const docs = [];
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  const stem = path.basename(f, path.extname(f)).replace(/\s*(两种|两个)?形态$/, '').trim();
  const segs = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const forms = [];
  for (const seg of segs) {
    const parsed = parsePrompt(seg);
    if (parsed.positive.length) forms.push(parsed.positive);
  }
  if (!forms.length) {
    console.warn(`  ! ${path.basename(f)} 里没解析出 tag，跳过`);
    continue;
  }
  docs.push({ file: f, stem, forms });
  console.log(`${path.basename(f)} → ${stem}：${forms.length} 个形态，${forms.map((t) => t.length).join(' / ')} 个 tag`);
}

// 2) 统计每个 tag 出现在几个 OC 文件里
const fileCount = new Map();
for (const d of docs) {
  const seen = new Set();
  for (const form of d.forms) for (const t of form) seen.add(normalizeName(t.name));
  for (const k of seen) fileCount.set(k, (fileCount.get(k) || 0) + 1);
}

const plan = [];
for (const d of docs) {
  d.forms.forEach((form, idx) => {
    const name = d.forms.length > 1 ? `${d.stem} · 形态${idx + 1}` : d.stem;
    const items = form.map((t) => {
      const key = normalizeName(t.name);
      const shared = fileCount.get(key) || 1;
      const auto = classifyTag(t.name);
      // 专属：只在这一个 OC 的设定里出现，而且不是词库里就有的通用词（bangs / red eyes 这类不算）
      const generic = auto.via === 'lexicon' || auto.via.startsWith('regex');
      const isOc = shared === 1 && !generic;
      return {
        name: displayName(t.name),
        weight: round4(t.weight),
        category: isOc ? 'oc' : auto.category,
        isOc,
        shared,
      };
    });
    plan.push({ name, items, file: d.file });
  });
}

console.log('');
for (const p of plan) {
  const oc = p.items.filter((i) => i.isOc);
  console.log(`【${p.name}】${p.items.length} 个 tag，其中专属 ${oc.length} 个`);
  console.log(`  专属：${oc.slice(0, 10).map((i) => i.name).join(', ')}${oc.length > 10 ? ' …' : ''}`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

// 3) 入库
const findTag = db.prepare(`SELECT * FROM tags WHERE key = ?`);
const insTag = db.prepare(
  `INSERT INTO tags (name, key, category, weight, note, favorite, uses, source, created_at, updated_at)
   VALUES (?, ?, ?, ?, '', 0, 0, 'oc-file', datetime('now','localtime'), datetime('now','localtime'))`,
);
const updTag = db.prepare(`UPDATE tags SET category = ?, weight = ?, updated_at = datetime('now','localtime') WHERE id = ?`);
const findCol = db.prepare(`SELECT id FROM collections WHERE name = ?`);
const insCol = db.prepare(
  `INSERT INTO collections (name, description, kind, created_at, updated_at) VALUES (?, ?, 'oc', datetime('now','localtime'), datetime('now','localtime'))`,
);
const updCol = db.prepare(`UPDATE collections SET description = ?, kind = 'oc', updated_at = datetime('now','localtime') WHERE id = ?`);
const delCt = db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`);
const insCt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, ?, ?)`);

db.exec('BEGIN IMMEDIATE');
let madeTags = 0;
try {
  for (const p of plan) {
    const tagIds = [];
    for (const it of p.items) {
      const key = normalizeName(it.name);
      const exist = findTag.get(key);
      let id;
      if (exist) {
        id = exist.id;
        const cat = it.isOc ? 'oc' : exist.category === 'other' ? it.category : exist.category;
        updTag.run(cat, it.weight, id);
      } else {
        id = Number(insTag.run(it.name, key, it.category, it.weight).lastInsertRowid);
        madeTags += 1;
      }
      tagIds.push({ id, weight: it.weight });
    }

    const desc = `来自 ${path.basename(p.file)} 的 OC 人设`;
    const exist = findCol.get(p.name);
    let cid;
    if (exist) {
      cid = exist.id;
      updCol.run(desc, cid);
    } else {
      cid = Number(insCol.run(p.name, desc).lastInsertRowid);
    }
    delCt.run(cid);
    tagIds.forEach((t, i) => insCt.run(cid, t.id, t.weight, i));
    console.log(`  ✓ 套组「${p.name}」：${tagIds.length} 个 tag`);
  }
  db.exec('COMMIT');
  console.log(`\n完成：${plan.length} 个 OC 人设包，新建 ${madeTags} 个 tag`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('写入失败，已回滚：', err.message);
  process.exit(1);
}
