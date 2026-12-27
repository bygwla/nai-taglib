import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeName, displayName, round4 } from './parse.mjs';
import { categoryMeta } from './classify.mjs';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tags (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  key         TEXT NOT NULL UNIQUE,
  category    TEXT NOT NULL DEFAULT 'other',
  weight      REAL NOT NULL DEFAULT 1,
  note        TEXT NOT NULL DEFAULT '',
  favorite    INTEGER NOT NULL DEFAULT 0,
  uses        INTEGER NOT NULL DEFAULT 0,
  source      TEXT NOT NULL DEFAULT 'manual',
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_tags_category ON tags(category);
CREATE INDEX IF NOT EXISTS idx_tags_uses ON tags(uses);

CREATE TABLE IF NOT EXISTS collections (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'tagset',
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS collection_tags (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  tag_id        INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  weight        REAL NOT NULL DEFAULT 1,
  position      INTEGER NOT NULL DEFAULT 0,
  role          TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (collection_id, tag_id)
);

CREATE TABLE IF NOT EXISTS templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'positive',
  prompt      TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS rules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword     TEXT NOT NULL,
  category    TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS images (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  path        TEXT NOT NULL UNIQUE,
  dir         TEXT NOT NULL DEFAULT '',
  name        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  hash        TEXT NOT NULL DEFAULT '',
  width       INTEGER NOT NULL DEFAULT 0,
  height      INTEGER NOT NULL DEFAULT 0,
  prompt      TEXT NOT NULL DEFAULT '',
  negative    TEXT NOT NULL DEFAULT '',
  steps       INTEGER NOT NULL DEFAULT 0,
  sampler     TEXT NOT NULL DEFAULT '',
  seed        TEXT NOT NULL DEFAULT '',
  scale       REAL NOT NULL DEFAULT 0,
  model       TEXT NOT NULL DEFAULT '',
  meta        TEXT NOT NULL DEFAULT '{}',
  favorite    INTEGER NOT NULL DEFAULT 0,
  imported    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_images_hash ON images(hash);
CREATE INDEX IF NOT EXISTS idx_images_imported ON images(imported);

CREATE TABLE IF NOT EXISTS image_tags (
  image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  tag_id   INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (image_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_image_tags_tag ON image_tags(tag_id);

CREATE TABLE IF NOT EXISTS image_skips (
  path       TEXT PRIMARY KEY,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS clusters (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL DEFAULT 'similar',
  key        TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  cover_id   INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_clusters_kind_key ON clusters(kind, key);

CREATE TABLE IF NOT EXISTS cluster_images (
  cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  image_id   INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cluster_id, image_id)
);
CREATE INDEX IF NOT EXISTS idx_cluster_images_img ON cluster_images(image_id);
`;

export function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // 轻量迁移：老库补列
  const cols = db.prepare(`PRAGMA table_info(tags)`).all().map((c) => c.name);
  if (!cols.includes('favorite')) db.exec(`ALTER TABLE tags ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0`);
  if (!cols.includes('uses')) db.exec(`ALTER TABLE tags ADD COLUMN uses INTEGER NOT NULL DEFAULT 0`);
  const ctCols = db.prepare(`PRAGMA table_info(collection_tags)`).all().map((c) => c.name);
  if (!ctCols.includes('role')) db.exec(`ALTER TABLE collection_tags ADD COLUMN role TEXT NOT NULL DEFAULT ''`);
  const imgCols = db.prepare(`PRAGMA table_info(images)`).all().map((c) => c.name);
  if (!imgCols.includes('person')) db.exec(`ALTER TABLE images ADD COLUMN person TEXT NOT NULL DEFAULT ''`);
  if (!imgCols.includes('rating')) db.exec(`ALTER TABLE images ADD COLUMN rating TEXT NOT NULL DEFAULT ''`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_images_person ON images(person)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_images_rating ON images(rating)`);
  return db;
}

const now = () => new Date().toLocaleString('sv-SE').replace('T', ' ');

/** 预编译语句缓存：批量导入时能省掉大量解析 SQL 的开销 */
const STMTS = new Map();
function prep(db, sql) {
  let s = STMTS.get(sql);
  if (!s) {
    s = db.prepare(sql);
    STMTS.set(sql, s);
  }
  return s;
}

/** 把一个函数包进事务里执行 */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

/* ----------------------------- tags ----------------------------- */

export function findTagByKey(db, key) {
  return prep(db, `SELECT * FROM tags WHERE key = ?`).get(key);
}

export function getTag(db, id) {
  return prep(db, `SELECT * FROM tags WHERE id = ?`).get(Number(id));
}

/**
 * 写入 / 合并一个 tag
 * 已存在时：分类只在“现有为 other / 新分类更具体”时更新，权重以非 1 的新值为准。
 */
export function upsertTag(db, input) {
  const name = displayName(input.name);
  if (!name) return null;
  const key = normalizeName(name);
  if (!key) return null;
  const category = categoryMeta(input.category || 'other').id;
  const weight = round4(input.weight ?? 1);
  const note = String(input.note ?? '');
  const source = String(input.source ?? 'manual');
  const existing = findTagByKey(db, key);

  if (existing) {
    let nextCategory = existing.category;
    if (category !== 'other' && (existing.category === 'other' || input.forceCategory)) nextCategory = category;
    const nextWeight = weight !== 1 || existing.weight === 1 ? weight : existing.weight;
    const nextNote = note && !existing.note ? note : existing.note;
    prep(
      db,
      `UPDATE tags SET name = ?, category = ?, weight = ?, note = ?, updated_at = ? WHERE id = ?`,
    ).run(existing.name || name, nextCategory, nextWeight, nextNote, now(), existing.id);
    return { id: existing.id, created: false };
  }

  const info = prep(
    db,
    `INSERT INTO tags (name, key, category, weight, note, favorite, uses, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run(name, key, category, weight, note, input.favorite ? 1 : 0, source, now(), now());
  return { id: Number(info.lastInsertRowid), created: true };
}

export function updateTag(db, id, patch) {
  const tag = getTag(db, id);
  if (!tag) return null;
  const name = patch.name !== undefined ? displayName(patch.name) : tag.name;
  const key = normalizeName(name);
  const category = patch.category !== undefined ? categoryMeta(patch.category).id : tag.category;
  const weight = patch.weight !== undefined ? round4(patch.weight) : tag.weight;
  const note = patch.note !== undefined ? String(patch.note) : tag.note;
  const favorite = patch.favorite !== undefined ? (patch.favorite ? 1 : 0) : tag.favorite;
  try {
    db.prepare(
      `UPDATE tags SET name = ?, key = ?, category = ?, weight = ?, note = ?, favorite = ?, updated_at = ? WHERE id = ?`,
    ).run(name, key, category, weight, note, favorite, now(), Number(id));
  } catch (err) {
    return { error: '同一个 tag 已存在（大小写/下划线视为相同）' };
  }
  return getTag(db, id);
}

export function deleteTag(db, id) {
  return db.prepare(`DELETE FROM tags WHERE id = ?`).run(Number(id)).changes > 0;
}

export function bulkUpdateTags(db, ids, patch) {
  let n = 0;
  for (const id of ids || []) {
    db.prepare(
      `UPDATE tags SET category = COALESCE(?, category), weight = COALESCE(?, weight),
                       favorite = COALESCE(?, favorite), updated_at = ? WHERE id = ?`,
    ).run(patch.category ?? null, patch.weight ?? null, patch.favorite === undefined ? null : (patch.favorite ? 1 : 0), now(), Number(id));
    n += 1;
  }
  return n;
}

export function bumpUses(db, ids) {
  const stmt = db.prepare(`UPDATE tags SET uses = uses + 1 WHERE id = ?`);
  for (const id of ids || []) stmt.run(Number(id));
  return (ids || []).length;
}

export function listTags(db, opts = {}) {
  const where = [];
  const args = [];
  if (opts.category && opts.category !== 'all') {
    if (opts.category === 'favorite') where.push('favorite = 1');
    else if (opts.category === 'uncategorized') where.push(`category = 'other'`);
    else {
      const list = String(opts.category).split(',').filter(Boolean);
      where.push(`category IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
  }
  if (opts.q) {
    const raw = String(opts.q);
    const escLike = (s) => `%${s.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    const like = escLike(raw);
    const nlike = escLike(normalizeName(raw));
    where.push(`(name LIKE ? ESCAPE '\\' OR key LIKE ? ESCAPE '\\' OR key LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\')`);
    args.push(like, like, nlike, like);
  }
  const sortMap = {
    uses: 'uses DESC, name ASC',
    name: 'name ASC',
    recent: 'updated_at DESC, id DESC',
    created: 'id DESC',
    weight: 'weight DESC, name ASC',
    category: 'category ASC, name ASC',
  };
  const order = sortMap[opts.sort] || sortMap.uses;
  const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 5000);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const sql = `SELECT * FROM tags ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...args, limit, offset);
}

export function countByCategory(db) {
  const rows = db.prepare(`SELECT category, COUNT(*) AS n FROM tags GROUP BY category`).all();
  const out = { all: 0 };
  for (const r of rows) {
    out[r.category] = r.n;
    out.all += r.n;
  }
  out.favorite = db.prepare(`SELECT COUNT(*) AS n FROM tags WHERE favorite = 1`).get().n;
  out.uncategorized = out.other || 0;
  return out;
}

/* --------------------------- collections -------------------------- */

export function listCollections(db) {
  return db
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM collection_tags ct WHERE ct.collection_id = c.id) AS count
       FROM collections c ORDER BY c.updated_at DESC, c.id DESC`,
    )
    .all();
}

export function getCollection(db, id) {
  const c = db.prepare(`SELECT * FROM collections WHERE id = ?`).get(Number(id));
  if (!c) return null;
  const tags = db
    .prepare(
      `SELECT t.*, ct.weight AS set_weight, ct.position, ct.role
       FROM collection_tags ct JOIN tags t ON t.id = ct.tag_id
       WHERE ct.collection_id = ? ORDER BY ct.position ASC, t.id ASC`,
    )
    .all(Number(id));
  return { ...c, tags };
}

export function saveCollection(db, input) {
  const id = input.id ? Number(input.id) : null;
  const name = String(input.name || '未命名套组').slice(0, 120);
  const description = String(input.description || '');
  let cid = id;
  if (cid) {
    db.prepare(`UPDATE collections SET name = ?, description = ?, updated_at = ? WHERE id = ?`).run(name, description, now(), cid);
  } else {
    cid = Number(db.prepare(`INSERT INTO collections (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(name, description, now(), now()).lastInsertRowid);
  }
  if (Array.isArray(input.tagIds)) {
    db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`).run(cid);
    const stmt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, ?, ?)`);
    input.tagIds.forEach((item, i) => {
      const tagId = typeof item === 'object' ? Number(item.id ?? item.tagId) : Number(item);
      const weight = typeof item === 'object' ? round4(item.weight ?? 1) : 1;
      if (Number.isFinite(tagId)) stmt.run(cid, tagId, weight, i);
    });
    db.prepare(`UPDATE collections SET updated_at = ? WHERE id = ?`).run(now(), cid);
  }
  return getCollection(db, cid);
}

export function deleteCollection(db, id) {
  return db.prepare(`DELETE FROM collections WHERE id = ?`).run(Number(id)).changes > 0;
}

/* ---------------------------- templates --------------------------- */

export function listTemplates(db) {
  return db.prepare(`SELECT * FROM templates ORDER BY updated_at DESC, id DESC`).all();
}

export function saveTemplate(db, input) {
  const id = input.id ? Number(input.id) : null;
  const name = String(input.name || '未命名模板').slice(0, 120);
  const kind = String(input.kind || 'positive');
  const prompt = String(input.prompt || '');
  const note = String(input.note || '');
  if (id) {
    db.prepare(`UPDATE templates SET name = ?, kind = ?, prompt = ?, note = ?, updated_at = ? WHERE id = ?`).run(name, kind, prompt, note, now(), id);
    return db.prepare(`SELECT * FROM templates WHERE id = ?`).get(id);
  }
  const nid = Number(db.prepare(`INSERT INTO templates (name, kind, prompt, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(name, kind, prompt, note, now(), now()).lastInsertRowid);
  return db.prepare(`SELECT * FROM templates WHERE id = ?`).get(nid);
}

export function deleteTemplate(db, id) {
  return db.prepare(`DELETE FROM templates WHERE id = ?`).run(Number(id)).changes > 0;
}

/* ------------------------------ rules ----------------------------- */

export function listRules(db) {
  return db.prepare(`SELECT * FROM rules ORDER BY id ASC`).all();
}

export function addRule(db, keyword, category) {
  const kw = String(keyword || '').trim();
  if (!kw) return null;
  const exist = db.prepare(`SELECT * FROM rules WHERE lower(keyword) = lower(?)`).get(kw);
  if (exist) {
    db.prepare(`UPDATE rules SET category = ? WHERE id = ?`).run(categoryMeta(category).id, exist.id);
    return { ...exist, category: categoryMeta(category).id };
  }
  const id = Number(db.prepare(`INSERT INTO rules (keyword, category, created_at) VALUES (?, ?, ?)`).run(kw, categoryMeta(category).id, now()).lastInsertRowid);
  return db.prepare(`SELECT * FROM rules WHERE id = ?`).get(id);
}

export function deleteRule(db, id) {
  return db.prepare(`DELETE FROM rules WHERE id = ?`).run(Number(id)).changes > 0;
}

/* ---------------------------- settings ---------------------------- */

export function getSettings(db) {
  const rows = db.prepare(`SELECT key, value FROM settings`).all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function setSettings(db, patch) {
  const stmt = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  for (const [k, v] of Object.entries(patch || {})) stmt.run(String(k), String(v ?? ''));
  return getSettings(db);
}

/* ---------------------------- images ----------------------------- */

export function findImageByPath(db, p) {
  return prep(db, `SELECT * FROM images WHERE path = ?`).get(String(p));
}

export function findImageByHash(db, hash) {
  return prep(db, `SELECT * FROM images WHERE hash = ?`).get(String(hash));
}

export function insertImage(db, img) {
  const info = prep(
    db,
    `INSERT INTO images (path, dir, name, size, hash, width, height, prompt, negative, steps, sampler, seed, scale, model, meta, favorite, imported, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
  ).run(
      String(img.path),
      String(img.dir || ''),
      String(img.name || ''),
      Number(img.size) || 0,
      String(img.hash || ''),
      Number(img.width) || 0,
      Number(img.height) || 0,
      String(img.prompt || ''),
      String(img.negative || ''),
      Number(img.steps) || 0,
      String(img.sampler || ''),
      String(img.seed ?? ''),
      Number(img.scale) || 0,
      String(img.model || ''),
      JSON.stringify(img.meta || {}),
      now(),
    );
  return Number(info.lastInsertRowid);
}

export function listImages(db, opts = {}) {
  const where = [];
  const args = [];
  if (opts.q) {
    where.push(`(name LIKE ? ESCAPE '\\' OR dir LIKE ? ESCAPE '\\' OR prompt LIKE ? ESCAPE '\\')`);
    const like = `%${String(opts.q).replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    args.push(like, like, like);
  }
  if (opts.favorite) where.push('favorite = 1');
  if (opts.person) {
    if (opts.person === '__none') where.push(`person = ''`);
    else {
      where.push('person = ?');
      args.push(opts.person);
    }
  }
  if (opts.rating === 'sfw') where.push(`rating = 'sfw'`);
  if (opts.rating === 'nsfw') where.push(`rating = 'nsfw'`);
  if (opts.rating === 'none') where.push('1 = 0');
  if (opts.tagId) {
    where.push('id IN (SELECT image_id FROM image_tags WHERE tag_id = ?)');
    args.push(Number(opts.tagId));
  }
  const order = opts.sort === 'recent' ? 'id DESC' : opts.sort === 'random' ? 'RANDOM()' : 'id ASC';
  const limit = Math.min(Math.max(Number(opts.limit) || 60, 1), 200);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const sql = `SELECT id, name, dir, width, height, steps, seed, favorite, imported, hash,
                      substr(prompt, 1, 200) AS excerpt
               FROM images ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...args, limit, offset);
}

/** 按人物分组的图片数（空名字归到"未识别"） */
export function listPersons(db) {
  return db
    .prepare(
      `SELECT person AS name, COUNT(*) AS n,
              SUM(CASE WHEN rating = 'sfw' THEN 1 ELSE 0 END) AS sfw
       FROM images GROUP BY person ORDER BY n DESC`,
    )
    .all();
}

export function countImages(db) {  const total = db.prepare(`SELECT COUNT(*) AS n FROM images`).get().n;
  const favorite = db.prepare(`SELECT COUNT(*) AS n FROM images WHERE favorite = 1`).get().n;
  const imported = db.prepare(`SELECT COUNT(*) AS n FROM images WHERE imported = 1`).get().n;
  return { total, favorite, imported };
}

export function getImage(db, id) {
  const img = db.prepare(`SELECT * FROM images WHERE id = ?`).get(Number(id));
  if (!img) return null;
  const tags = db
    .prepare(
      `SELECT t.id, t.name, t.category, t.weight, t.favorite
       FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE it.image_id = ? ORDER BY t.category ASC, t.name ASC`,
    )
    .all(Number(id));
  return { ...img, tags };
}

export function linkImageTags(db, imageId, tagIds) {
  const stmt = prep(db, `INSERT OR IGNORE INTO image_tags (image_id, tag_id) VALUES (?, ?)`);
  let n = 0;
  for (const id of tagIds) { stmt.run(Number(imageId), Number(id)); n += 1; }
  prep(db, `UPDATE images SET imported = 1 WHERE id = ?`).run(Number(imageId));
  return n;
}

export function updateImage(db, id, patch) {
  const img = getImage(db, id);
  if (!img) return null;
  db.prepare(`UPDATE images SET favorite = ? WHERE id = ?`).run(patch.favorite === undefined ? img.favorite : (patch.favorite ? 1 : 0), Number(id));
  return getImage(db, id);
}

export function deleteImage(db, id) {
  return db.prepare(`DELETE FROM images WHERE id = ?`).run(Number(id)).changes > 0;
}

/** 某个 tag 关联了多少张例图 */
export function imageCountsByTag(db, tagIds) {
  if (!tagIds || !tagIds.length) return {};
  const rows = db
    .prepare(`SELECT tag_id, COUNT(*) AS n FROM image_tags WHERE tag_id IN (${tagIds.map(() => '?').join(',')}) GROUP BY tag_id`)
    .all(...tagIds.map(Number));
  return Object.fromEntries(rows.map((r) => [r.tag_id, r.n]));
}

/** 找"用了这套 tag"的例图：按 IDF 加权命中率排序（稀有 tag 权重高，通用词几乎不算数） */
export function imagesMatchingTags(db, tagIds, opts = {}) {
  const ids = (tagIds || []).map(Number).filter(Number.isFinite);
  if (!ids.length) return { total: 0, images: [] };
  const { limit = 24, threshold = 0.6, minShared = 2 } = opts;
  const required = new Set((opts.required || []).map(Number).filter(Number.isFinite));
  const ph = ids.map(() => '?').join(',');
  const totalImages = db.prepare(`SELECT COUNT(*) n FROM images`).get().n || 1;

  // 每个 tag 的 idf：满库都有的 tag 权重低
  const dfRows = db
    .prepare(`SELECT tag_id AS tag, COUNT(*) n FROM image_tags WHERE tag_id IN (${ph}) GROUP BY tag_id`)
    .all(...ids);
  const idf = new Map(dfRows.map((r) => [r.tag, Math.log((totalImages + 1) / (r.n + 1)) + 1]));
  const weightOf = (id) => idf.get(id) || Math.log(totalImages + 2) + 1;
  const totalWeight = ids.reduce((a, id) => a + weightOf(id), 0) || 1;

  const rows = db
    .prepare(`SELECT image_id AS img, tag_id AS tag FROM image_tags WHERE tag_id IN (${ph})`)
    .all(...ids);

  const acc = new Map();
  for (const r of rows) {
    const hit = acc.get(r.img);
    if (hit) {
      hit.w += weightOf(r.tag);
      hit.n += 1;
      if (required.has(r.tag)) hit.req += 1;
    } else {
      acc.set(r.img, { w: weightOf(r.tag), n: 1, req: required.has(r.tag) ? 1 : 0 });
    }
  }

  const scored = [];
  const requiredMin = required.size ? Math.max(1, Math.ceil(required.size * 0.7)) : 0;
  for (const [img, hit] of acc) {
    if (hit.n < minShared) continue;
    if (required.size && hit.req < requiredMin) continue; // 必须带上这个角色的专属特征
    const coverage = hit.w / totalWeight;
    if (coverage < threshold) continue;
    scored.push({ img, coverage, shared: hit.n, req: hit.req });
  }
  scored.sort((a, b) => b.req - a.req || b.coverage - a.coverage || b.shared - a.shared);
  const picked = scored.slice(0, Math.min(Math.max(Number(limit) || 24, 1), 120));
  if (!picked.length) return { total: scored.length, images: [] };

  const imgPh = picked.map(() => '?').join(',');
  const info = db
    .prepare(`SELECT id, name, dir, width, height, steps, seed, favorite FROM images WHERE id IN (${imgPh})`)
    .all(...picked.map((r) => r.img));
  const byId = new Map(info.map((i) => [i.id, i]));
  return {
    total: scored.length,
    images: picked.map((r) => ({ ...(byId.get(r.img) || { id: r.img }), shared: r.shared, coverage: Math.round(r.coverage * 1000) / 1000 })),
  };
}

export function listSkippedPaths(db) {  return new Set(prep(db, `SELECT path FROM image_skips`).all().map((r) => r.path));
}

export function markSkipped(db, p, reason) {
  prep(db, `INSERT OR REPLACE INTO image_skips (path, reason, created_at) VALUES (?, ?, ?)`).run(String(p), String(reason || ''), now());
}
