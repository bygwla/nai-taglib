/**
 * 相似图聚类：用提示词 tag 的 IDF 加权余弦把"同一套配方出的图"归到一起
 *
 * 为什么不用简单的重叠度：画师串 + 通用光影词会让所有图都"很像"，
 * 按连通分量一路串联会把半个库并成一个大簇。这里改成：
 *   1) 每个 tag 按 idf 降权（满库都是的 tag 几乎不算数）
 *   2) 贪心聚类 + 簇质心，只有和质心足够像才进簇
 */

const EXCLUDED_CATEGORIES = ['negative', 'quality', 'text', 'rating'];

export function loadTagSets(db, { maxPerImage = 80, minCount = 6, maxShare = 0.5 } = {}) {
  const total = db.prepare(`SELECT COUNT(*) n FROM images`).get().n;
  const maxCount = Math.max(minCount + 1, Math.floor(total * maxShare));
  const ex = EXCLUDED_CATEGORIES.map(() => '?').join(',');

  const useful = new Set(
    db
      .prepare(
        `SELECT t.id, COUNT(*) c FROM tags t JOIN image_tags it ON it.tag_id = t.id
         WHERE t.category NOT IN (${ex}) GROUP BY t.id HAVING c BETWEEN ? AND ?`,
      )
      .all(...EXCLUDED_CATEGORIES, minCount, maxCount)
      .map((r) => r.id),
  );

  const rows = db
    .prepare(
      `SELECT it.image_id AS img, it.tag_id AS tag FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE t.category NOT IN (${ex})`,
    )
    .all(...EXCLUDED_CATEGORIES);

  const byImage = new Map();
  for (const r of rows) {
    if (!useful.has(r.tag)) continue;
    if (!byImage.has(r.img)) byImage.set(r.img, []);
    byImage.get(r.img).push(r.tag);
  }
  for (const [img, list] of byImage) {
    if (list.length > maxPerImage) byImage.set(img, list.slice(0, maxPerImage));
  }
  return { byImage, total };
}

function buildVectors(byImage, total) {
  const df = new Map();
  for (const list of byImage.values()) for (const t of list) df.set(t, (df.get(t) || 0) + 1);
  const idf = (t) => Math.log((total + 1) / ((df.get(t) || 1) + 1)) + 1;

  const vecs = new Map();
  for (const [img, list] of byImage) {
    const v = new Map();
    let norm = 0;
    for (const t of list) {
      const w = idf(t);
      v.set(t, w);
      norm += w * w;
    }
    vecs.set(img, { v, norm: Math.sqrt(norm) || 1 });
  }
  return { vecs, idf };
}

export function buildSimilarClusters(db, opts = {}) {
  const { threshold = 0.62, minShared = 3, minSize = 2 } = opts;
  const { byImage, total } = loadTagSets(db, opts);
  const { vecs, idf } = buildVectors(byImage, total);

  const clusters = []; // {id, tags:Map<tag,count>, size, images:number[], norm}
  const tagToClusters = new Map();

  const cosine = (a, centroid) => {
    let dot = 0;
    for (const [t, w] of a.v) {
      const c = centroid.tags.get(t);
      if (c) dot += w * c; // c 已是「占比 × idf」
    }
    return dot / (a.norm * centroid.norm || 1);
  };

  for (const img of [...byImage.keys()].sort((x, y) => x - y)) {
    const a = vecs.get(img);
    const hits = new Map();
    for (const t of a.v.keys()) {
      const bucket = tagToClusters.get(t);
      if (!bucket) continue;
      for (const cid of bucket) hits.set(cid, (hits.get(cid) || 0) + 1);
    }

    let bestCid = -1;
    let bestSim = 0;
    for (const [cid, hit] of hits) {
      if (hit < minShared) continue;
      const sim = cosine(a, clusters[cid]);
      if (sim > bestSim) { bestSim = sim; bestCid = cid; }
    }

    if (bestCid >= 0 && bestSim >= threshold) {
      const c = clusters[bestCid];
      c.size += 1;
      c.images.push(img);
      let normSq = 0;
      for (const [t, w] of a.v) {
        const next = (c.raw.get(t) || 0) + 1;
        c.raw.set(t, next);
        if (!tagToClusters.has(t)) tagToClusters.set(t, new Set());
        tagToClusters.get(t).add(bestCid);
      }
      // 重算质心（占比 × idf）
      c.tags = new Map();
      for (const [t, cnt] of c.raw) {
        const w = (cnt / c.size) * idf(t);
        c.tags.set(t, w);
        normSq += w * w;
      }
      c.norm = Math.sqrt(normSq) || 1;
      continue;
    }

    const cid = clusters.length;
    const raw = new Map();
    let normSq = 0;
    const tags = new Map();
    for (const [t, w] of a.v) {
      raw.set(t, 1);
      tags.set(t, w);
      normSq += w * w;
      if (!tagToClusters.has(t)) tagToClusters.set(t, new Set());
      tagToClusters.get(t).add(cid);
    }
    clusters.push({ id: cid, size: 1, images: [img], raw, tags, norm: Math.sqrt(normSq) || 1 });
  }

  const groups = clusters.map((c) => c.images).filter((g) => g.length >= minSize);
  const singles = clusters.map((c) => c.images).filter((g) => g.length < minSize);
  return { groups, singles };
}

const MEANINGLESS_DIR = /^(c:?|nai|novelai|成图|sd|lora训练集|无水印|新建文件夹( \(\d\))?|n|m|l|pocket|images?|output|png|1|2|3|4|5)$/i;

/** 从目录路径里挑一个说得上话的段名 */
function meaningfulDirName(dir) {
  const parts = String(dir || '').split(/[\\/]/).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const p = parts[i];
    if (MEANINGLESS_DIR.test(p)) continue;
    if (/^NAI-images/i.test(p)) continue;
    if (/^\d+$/.test(p)) continue;
    if (p.length < 2) continue;
    return p;
  }
  return '';
}

/** 给一个簇编个能看懂的名字 */
export function nameCluster(db, imageIds) {
  const ph = imageIds.map(() => '?').join(',');
  const total = imageIds.length;

  const dirs = db
    .prepare(`SELECT dir, COUNT(*) c FROM images WHERE id IN (${ph}) GROUP BY dir ORDER BY c DESC LIMIT 3`)
    .all(...imageIds);
  const topDir = dirs[0];
  const dirName = topDir ? meaningfulDirName(topDir.dir) : '';
  const dirShare = topDir ? topDir.c / total : 0;

  const tags = db
    .prepare(
      `SELECT t.name, COUNT(*) c FROM image_tags it JOIN tags t ON t.id = it.tag_id
       WHERE it.image_id IN (${ph})
         AND t.category IN ('character','oc','appearance','clothing','background','pose','object','style')
       GROUP BY t.id ORDER BY c DESC LIMIT 5`,
    )
    .all(...imageIds);
  const topTags = tags.filter((t) => t.c / total >= 0.55).slice(0, 2).map((t) => t.name);

  if (dirName && dirShare >= 0.6) {
    const extra = topTags[0] && topTags[0].length <= 18 ? ` · ${topTags[0]}` : '';
    return `${dirName}${extra}`.slice(0, 34);
  }
  if (topTags.length) return topTags.join(' · ').slice(0, 34);
  return dirName ? dirName.slice(0, 34) : `图集 ${imageIds[0]}`;
}

export function saveClusters(db, groups) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`DELETE FROM cluster_images WHERE cluster_id IN (SELECT id FROM clusters WHERE kind = 'similar')`).run();
    db.prepare(`DELETE FROM clusters WHERE kind = 'similar'`).run();
    const insC = db.prepare(
      `INSERT INTO clusters (kind, key, name, size, cover_id, created_at) VALUES ('similar', ?, ?, ?, ?, datetime('now','localtime'))`,
    );
    const insI = db.prepare(`INSERT OR IGNORE INTO cluster_images (cluster_id, image_id, position) VALUES (?, ?, ?)`);
    for (const g of groups) {
      const name = nameCluster(db, g);
      const cid = Number(insC.run(String(g[0]), name, g.length, g[0]).lastInsertRowid);
      g.forEach((imgId, i) => insI.run(cid, imgId, i));
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export function listClusters(db, { limit = 30, offset = 0, minSize = 2, preview = 14 } = {}) {
  const rows = db
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM cluster_images ci WHERE ci.cluster_id = c.id) AS size
       FROM clusters c WHERE c.kind = 'similar'
       ORDER BY c.size DESC, c.id ASC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset)
    .filter((c) => c.size >= minSize);

  const imgStmt = db.prepare(
    `SELECT i.id, i.name, i.width, i.height, i.steps
     FROM cluster_images ci JOIN images i ON i.id = ci.image_id
     WHERE ci.cluster_id = ? ORDER BY ci.position ASC LIMIT ?`,
  );
  return rows.map((c) => ({ ...c, images: imgStmt.all(c.id, preview) }));
}

export function getCluster(db, id) {
  const c = db.prepare(`SELECT * FROM clusters WHERE id = ?`).get(Number(id));
  if (!c) return null;
  const images = db
    .prepare(
      `SELECT i.id, i.name, i.dir, i.width, i.height, i.steps, i.seed, i.favorite
       FROM cluster_images ci JOIN images i ON i.id = ci.image_id
       WHERE ci.cluster_id = ? ORDER BY ci.position ASC`,
    )
    .all(Number(id));
  return { ...c, images };
}

export function clusterStats(db) {
  const row = db
    .prepare(`SELECT COUNT(*) n, COALESCE(SUM(size), 0) imgs, COALESCE(MAX(size), 0) biggest FROM clusters WHERE kind = 'similar'`)
    .get();
  return { clusters: row.n, images: row.imgs, biggest: row.biggest };
}
