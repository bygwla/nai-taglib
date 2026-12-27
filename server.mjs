import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as store from './lib/db.mjs';
import { parsePrompt, buildPrompt, normalizeName, displayName, round4 } from './lib/parse.mjs';
import { classifyTag, CATEGORIES, CATEGORY_MAP } from './lib/classify.mjs';
import { extractFromPng } from './lib/png.mjs';
import { pngSize, makeThumbnail } from './lib/png-thumb.mjs';
import { stripPngMetadata } from './lib/png-strip.mjs';
import { parseCsv, toCsv } from './lib/csv.mjs';
import { classifyWithAI } from './lib/ai.mjs';
import { buildSimilarClusters, saveClusters, listClusters, getCluster, clusterStats } from './lib/cluster.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');

/* ---------- NAI 直连小工具（放大 / 图生图 / 精修） ---------- */

function naiCfg() {
  const dataDir = path.dirname(DB_FILE);
  let base = {};
  try { base = JSON.parse(fs.readFileSync(path.join(dataDir, 'runner.json'), 'utf8')); } catch { /* ignore */ }
  return { token: String(base.token || ''), proxy: String(base.proxy || 'http://127.0.0.1:7897'), dataDir };
}

/** 用 curl 打 NAI，返回 {status, body(Buffer)} */
function naiPost(url, bodyObj, timeoutSec = 300) {
  const { token, proxy, dataDir } = naiCfg();
  if (!token) return Promise.resolve({ error: '还没设置 token' });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const reqFile = path.join(dataDir, 'tmp', `x-req-${stamp}.json`);
  const resFile = path.join(dataDir, 'tmp', `x-res-${stamp}.bin`);
  fs.mkdirSync(path.dirname(reqFile), { recursive: true });
  fs.writeFileSync(reqFile, JSON.stringify(bodyObj));
  return new Promise((resolve) => {
    const cp = spawn('curl.exe', [
      '-sS', '-x', proxy, '--max-time', String(timeoutSec),
      '-H', `Authorization: Bearer ${token}`,
      '-H', 'Content-Type: application/json',
      '-d', `@${reqFile}`, url, '-o', resFile, '-w', '%{http_code}',
    ], { windowsHide: true });
    let status = '';
    cp.stdout.on('data', (d) => { status += d.toString(); });
    cp.on('error', (e) => {
      fs.rmSync(reqFile, { force: true });
      resolve({ error: `curl 起不来 ${e.message}` });
    });
    cp.on('close', () => {
      fs.rmSync(reqFile, { force: true });
      let buf = Buffer.alloc(0);
      try { buf = fs.readFileSync(resFile); } catch { /* ignore */ }
      fs.rmSync(resFile, { force: true });
      resolve({ status: Number(status.trim()) || 0, body: buf });
    });
  });
}

/** 从 NAI 返回的 zip 里取出第一张 PNG（走中央目录，本地头的 compSize 常为 0） */
function unzipFirstPng(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 65558; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count; k += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    if (!name.endsWith('/') && /\.png$/i.test(name)) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const raw = buf.slice(dataStart, dataStart + compSize);
      try {
        return method === 0 ? raw : zlib.inflateRawSync(raw);
      } catch {
        return null;
      }
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

/** 读出 PNG 里 tEXt 的 Comment（NAI 的提示词就存这儿） */
function readPngComment(png) {
  let off = 8;
  while (off < png.length - 8) {
    const len = png.readUInt32BE(off);
    const type = png.slice(off + 4, off + 8).toString('latin1');
    const data = png.slice(off + 8, off + 8 + len);
    if (type === 'tEXt') {
      const s = data.toString('latin1');
      const i = s.indexOf('\u0000');
      if (i > 0 && s.slice(0, i) === 'Comment') return s.slice(i + 1);
    }
    if (type === 'IEND') break;
    off += 12 + len;
  }
  return '';
}

/** 往 PNG 里塞一个 tEXt（插在 IHDR 后面），用于让处理后的图继承原图提示词 */
function injectPngText(png, key, value) {
  const chunks = [];
  let off = 8;
  while (off < png.length - 8) {
    const len = png.readUInt32BE(off);
    const type = png.slice(off + 4, off + 8).toString('latin1');
    const data = png.slice(off + 8, off + 8 + len);
    chunks.push({ type, data });
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const textData = Buffer.concat([
    Buffer.from(key, 'latin1'),
    Buffer.from([0]),
    Buffer.from(String(value), 'latin1'),
  ]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(textData.length);
  const typeBuf = Buffer.from('tEXt', 'latin1');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(zlib.crc32 ? zlib.crc32(Buffer.concat([typeBuf, textData])) : 0);
  const textChunk = Buffer.concat([lenBuf, typeBuf, textData, crcBuf]);
  const parts = [png.slice(0, 8)];
  let inserted = false;
  for (const c of chunks) {
    const body = Buffer.concat([Buffer.from(c.type, 'latin1'), c.data]);
    const l = Buffer.alloc(4);
    l.writeUInt32BE(c.data.length);
    const cr = Buffer.alloc(4);
    cr.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : 0);
    parts.push(l, body, cr);
    if (!inserted && c.type === 'IHDR') {
      parts.push(textChunk);
      inserted = true;
    }
  }
  return Buffer.concat(parts);
}

/** 处理后的图没有 NAI 元数据，importImageFile 会跳过，这里兜底直接插库 */
function fallbackInsert(out, png, note) {
  try {
    const dim = pngSize(png);
    const hash = crypto.createHash('sha256').update(png).digest('hex');
    store.insertImage(db, {
      path: out.file,
      dir: path.dirname(out.file),
      name: out.name,
      size: png.length,
      hash,
      width: dim.width,
      height: dim.height,
      prompt: '',
      negative: '',
      meta: { source: note, at: new Date().toISOString() },
    });
    return true;
  } catch {
    return false;
  }
}

/** 把处理结果存进出图目录（按今天日期），返回 {day, name, file} */
function saveNaiOutput(png) {
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join('C:\\nai\\出图', day);
  fs.mkdirSync(dir, { recursive: true });
  const name = `处理-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, png);
  return { day, name, file };
}


const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const PORT = Number(argValue('port', process.env.PORT || 7788));
const HOST = argValue('host', process.env.HOST || '0.0.0.0');
const DB_FILE = path.resolve(argValue('db', process.env.NAI_TAGLIB_DB || path.join(HERE, 'data', 'tags.db')));
const THUMB_DIR = path.join(path.dirname(DB_FILE), 'thumbs');
const SCAN_ROOTS = String(argValue('scan-roots', process.env.NAI_TAGLIB_SCAN_ROOTS || 'C:\\nai'))
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

fs.mkdirSync(THUMB_DIR, { recursive: true });

/* ------------------------- 跑图任务（单例） ------------------------- */

const runJob = {
  running: false,
  config: '',
  startedAt: 0,
  endedAt: 0,
  exitCode: null,
  log: [],
  child: null,
};

function pushRunLog(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '');
  for (const line of lines) runJob.log.push(line);
  if (runJob.log.length > 400) runJob.log.splice(0, runJob.log.length - 400);
}

const db = store.openDb(DB_FILE);
console.log(`[db] ${DB_FILE}`);

/* --------------------------- 小工具 --------------------------- */

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体太大了'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error('JSON 格式不对');
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

async function serveStatic(req, res, urlPath) {  const rel = decodeURIComponent(urlPath.split('?')[0]).replace(/^\/+/, '');
  const target = path.resolve(PUBLIC_DIR, rel || 'index.html');
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const stat = await fsp.stat(target);
    if (stat.isDirectory()) throw new Error('dir');
    const data = await fsp.readFile(target);
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-store',
    });
    res.end(data);
  } catch {
    const index = path.join(PUBLIC_DIR, 'index.html');
    try {
      const data = await fsp.readFile(index);
      res.writeHead(200, { 'content-type': MIME['.html'], 'content-length': data.length, 'cache-control': 'no-store' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
    }
  }
}

function serveFile(res, file, type, cacheable) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
    return;
  }
  res.writeHead(200, {
    'content-type': type,
    'content-length': st.size,
    'cache-control': cacheable ? 'public, max-age=31536000, immutable' : 'no-store',
  });
  fs.createReadStream(file).pipe(res);
}

let rulesCache = { at: 0, list: [] };function userRules() {
  const nowMs = Date.now();
  if (nowMs - rulesCache.at > 2000) {
    rulesCache = { at: nowMs, list: store.listRules(db).map((r) => ({ keyword: r.keyword, category: r.category })) };
  }
  return rulesCache.list;
}

/** 给一组解析后的 tag 补上分类 */
function classifyParsed(parsedTags, extra = {}) {
  const rules = userRules();
  return parsedTags.map((t) => {
    const auto = classifyTag(t.name, { negative: t.negative, userRules: rules, preferCategory: extra.category });
    const negWeight = t.weight < 0;
    return {
      name: t.name,
      weight: t.weight,
      negative: Boolean(t.negative || negWeight),
      category: t.negative || negWeight ? 'negative' : auto.category,
      via: t.negative ? 'negative-section' : negWeight ? 'negative-weight' : auto.via,
      matched: auto.matched || '',
      existing: Boolean(store.findTagByKey(db, normalizeName(t.name))),
    };
  });
}

function parseAndClassify(text, options = {}) {
  const parsed = parsePrompt(text, options);
  const items = classifyParsed([...parsed.positive, ...parsed.negative], { category: options.category });
  return { items, params: parsed.params, sections: { positive: parsed.positive.length, negative: parsed.negative.length } };
}

function importItems(items, source = 'paste') {
  let added = 0;
  let updated = 0;
  const saved = [];
  for (const item of items) {
    const r = store.upsertTag(db, {
      name: item.name,
      category: item.category,
      weight: item.weight,
      source,
      forceCategory: Boolean(item.forceCategory),
    });
    if (!r) continue;
    if (r.created) added += 1; else updated += 1;
    saved.push({ ...r, name: displayName(item.name) });
  }
  return { added, updated, total: saved.length, ids: saved.filter((s) => s.created).map((s) => s.id) };
}

/* --------------------------- 例图扫描 --------------------------- */

const IMAGE_EXT = /\.png$/i;
const SKIP_DIR = /^(dsh专用|node_modules|\.git|\.dsh-meow|data|thumbs|\.vscode)$/i;

function imageFilesUnder(root, limit = 30000) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < limit) {
    const dir = stack.pop();
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(e.name)) stack.push(full);
        continue;
      }
      if (IMAGE_EXT.test(e.name)) out.push(full);
      if (out.length >= limit) break;
    }
  }
  return out.sort();
}

function isAllowedRoot(root) {
  const resolved = path.resolve(root);
  return SCAN_ROOTS.some((r) => {
    const base = path.resolve(r);
    return resolved === base || resolved.startsWith(base.endsWith('\\') ? base : base + path.sep);
  });
}

function imageSignature(meta = {}, prompt = '', negative = '') {
  return crypto
    .createHash('sha1')
    .update([prompt, negative, meta.seed ?? '', meta.steps ?? '', meta.width ?? '', meta.height ?? '', meta.scale ?? '', meta.sampler ?? ''].join('|'))
    .digest('hex')
    .slice(0, 24);
}

const scanJobs = new Map();

/** 取一批"还没处理过"的图片路径（把待办列表缓存在内存里，避免每批都重新走全盘） */
function takeFreshBatch(root, max) {
  let job = scanJobs.get(root);
  if (!job || job.list.length === 0 || Date.now() - job.at > 120_000) {
    const all = imageFilesUnder(root);
    const skipped = store.listSkippedPaths(db);
    const list = all.filter((p) => !skipped.has(p) && !store.findImageByPath(db, p));
    job = { list, total: all.length, at: Date.now() };
    scanJobs.set(root, job);
  }
  const batch = job.list.splice(0, max);
  return { batch, total: job.total, remaining: job.list.length };
}

/** 读一张图 → 提取提示词 → 分类 → 入库 tags + image + 关联。没有元数据或重复会抛/返回标记 */
function importImageFile(filePath, source = 'image') {
  const buf = fs.readFileSync(filePath);
  const size = pngSize(buf);
  const meta = extractFromPng(buf);
  const parsed = parsePrompt(meta.prompt);
  const negParsed = parsePrompt(meta.negative, { negativeOnly: true });
  const items = classifyParsed([...parsed.positive, ...negParsed.negative]);
  const hash = imageSignature(meta.meta, meta.prompt, meta.negative);
  if (store.findImageByHash(db, hash)) return { duplicated: true };

  // 一张图的所有写入放进一个事务，比逐条提交快一个数量级
  return store.tx(db, () => {
    const tagIds = [];
    for (const it of items) {
      const r = store.upsertTag(db, { name: it.name, category: it.category, weight: it.weight, source });
      if (r) tagIds.push(r.id);
    }
    const imageId = store.insertImage(db, {
      path: filePath,
      dir: path.dirname(filePath),
      name: path.basename(filePath),
      size: buf.length,
      hash,
      width: size?.width || meta.meta.width || 0,
      height: size?.height || meta.meta.height || 0,
      prompt: meta.prompt,
      negative: meta.negative,
      steps: meta.meta.steps || 0,
      sampler: meta.meta.sampler || '',
      seed: meta.meta.seed ?? '',
      scale: meta.meta.scale || 0,
      model: meta.meta.model || '',
      meta: meta.meta,
    });
    store.linkImageTags(db, imageId, tagIds);
    return { added: true, imageId, tagCount: tagIds.length };
  });
}

/* --------------------------- 路由 --------------------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  try {
    if (!pathname.startsWith('/api/')) {
      await serveStatic(req, res, url.pathname);
      return;
    }

    // ---- 鉴权（可选）----
    const settings = store.getSettings(db);
    const token = settings.token || process.env.NAI_TAGLIB_TOKEN || '';
    if (token) {
      const given = req.headers['x-nai-token'] || url.searchParams.get('token') || '';
      if (given !== token) {
        sendJson(res, 401, { error: '需要访问口令', needToken: true });
        return;
      }
    }

    // ---- 单条 tag 的 /api/tags/:id ----
    const tagIdMatch = pathname.match(/^\/api\/tags\/(\d+)$/);    if (tagIdMatch) {
      const id = Number(tagIdMatch[1]);
      if (method === 'PATCH' || method === 'PUT') {
        const patch = await readJson(req);
        const r = store.updateTag(db, id, patch);
        if (!r) return sendJson(res, 404, { error: '没这个 tag' });
        if (r.error) return sendJson(res, 409, r);
        return sendJson(res, 200, { tag: r });
      }
      if (method === 'DELETE') {
        return sendJson(res, 200, { ok: store.deleteTag(db, id) });
      }
    }

    const collectionIdMatch = pathname.match(/^\/api\/collections\/(\d+)$/);
    if (collectionIdMatch) {
      const id = Number(collectionIdMatch[1]);
      if (method === 'GET') {
        const c = store.getCollection(db, id);
        return c ? sendJson(res, 200, { collection: c }) : sendJson(res, 404, { error: '没这个套组' });
      }
      if (method === 'PUT' || method === 'PATCH') {
        const body = await readJson(req);
        const c = store.saveCollection(db, { ...body, id });
        return sendJson(res, 200, { collection: c });
      }
      if (method === 'DELETE') {
        return sendJson(res, 200, { ok: store.deleteCollection(db, id) });
      }
    }

    const templateIdMatch = pathname.match(/^\/api\/templates\/(\d+)$/);
    if (templateIdMatch && (method === 'DELETE' || method === 'PUT' || method === 'PATCH')) {
      const id = Number(templateIdMatch[1]);
      if (method === 'DELETE') return sendJson(res, 200, { ok: store.deleteTemplate(db, id) });
      const body = await readJson(req);
      return sendJson(res, 200, { template: store.saveTemplate(db, { ...body, id }) });
    }

    const ruleIdMatch = pathname.match(/^\/api\/rules\/(\d+)$/);
    if (ruleIdMatch && method === 'DELETE') {
      return sendJson(res, 200, { ok: store.deleteRule(db, Number(ruleIdMatch[1])) });
    }

    // ---- 例图文件 /api/images/:id/file ----
    const imageFileMatch = pathname.match(/^\/api\/images\/(\d+)\/file$/);
    if (imageFileMatch) {
      const img = store.getImage(db, Number(imageFileMatch[1]));
      if (!img) return sendJson(res, 404, { error: '没这张例图' });
      const wantThumb = url.searchParams.get('thumb') === '1';
      if (wantThumb) {
        const thumbFile = path.join(THUMB_DIR, `${img.id}.png`);
        if (!fs.existsSync(thumbFile)) {
          try {
            const thumb = makeThumbnail(fs.readFileSync(img.path), 384);
            if (thumb) fs.writeFileSync(thumbFile, thumb);
          } catch {
            /* 缩略图失败就回退原图 */
          }
        }
        if (fs.existsSync(thumbFile)) return serveFile(res, thumbFile, 'image/png', true);
      }
      if (!fs.existsSync(img.path)) return sendJson(res, 404, { error: '原图已不在磁盘上（可能被移动或删除了）' });
      return serveFile(res, img.path, 'image/png', false);
    }

    // ---- 单条例图 /api/images/:id ----
    const imageIdMatch = pathname.match(/^\/api\/images\/(\d+)$/);
    if (imageIdMatch) {
      const id = Number(imageIdMatch[1]);
      if (method === 'GET') {
        const img = store.getImage(db, id);
        if (!img) return sendJson(res, 404, { error: '没这张例图' });
        let meta = {};
        try { meta = JSON.parse(img.meta || '{}'); } catch { meta = {}; }
        return sendJson(res, 200, { image: { ...img, meta, exists: fs.existsSync(img.path) } });
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        const img = store.updateImage(db, id, body);
        return img ? sendJson(res, 200, { image: img }) : sendJson(res, 404, { error: '没这张例图' });
      }
      if (method === 'DELETE') {
        try { fs.unlinkSync(path.join(THUMB_DIR, `${id}.png`)); } catch { /* ignore */ }
        return sendJson(res, 200, { ok: store.deleteImage(db, id) });
      }
    }

    // ---- 套组的例图 /api/collections/:id/images ----
    const colImgMatch = pathname.match(/^\/api\/collections\/(\d+)\/images$/);
    if (colImgMatch && method === 'GET') {
      const c = store.getCollection(db, Number(colImgMatch[1]));
      if (!c) return sendJson(res, 404, { error: '没这个套组' });
      const tagIds = (c.tags || []).map((t) => t.id);
      // 人设包：例图必须带上这个角色的专属特征（oc 分类的 tag），且门槛更高，免得混进别的角色
      const required = c.kind === 'oc' ? (c.tags || []).filter((t) => t.category === 'oc').map((t) => t.id) : [];
      const matched = store.imagesMatchingTags(db, tagIds, {
        limit: url.searchParams.get('limit') || 24,
        threshold: Number(url.searchParams.get('threshold')) || (required.length ? 0.7 : 0.6),
        minShared: Number(url.searchParams.get('minShared')) || 2,
        required,
      });
      return sendJson(res, 200, { collection: { id: c.id, name: c.name, kind: c.kind }, ...matched });
    }

    // ---- 图集 /api/clusters/:id ----
    const clusterIdMatch = pathname.match(/^\/api\/clusters\/(\d+)$/);
    if (clusterIdMatch && method === 'GET') {
      const c = getCluster(db, Number(clusterIdMatch[1]));
      return c ? sendJson(res, 200, { cluster: c }) : sendJson(res, 404, { error: '没这个图集' });
    }

    switch (`${method} ${pathname}`) {
      /* ---------- 总览 ---------- */
      case 'GET /api/state': {
        const s = store.getSettings(db);
        const safe = { ...s };
        delete safe.aiApiKey;
        delete safe.token;
        return sendJson(res, 200, {
          categories: CATEGORIES,
          counts: store.countByCategory(db),
          images: store.countImages(db),
          collections: store.listCollections(db),
          templates: store.listTemplates(db),
          rules: store.listRules(db),
          settings: { ...safe, hasAiKey: Boolean(s.aiApiKey), hasToken: Boolean(s.token) },
          stats: { db: DB_FILE, port: PORT, scanRoots: SCAN_ROOTS },
        });
      }

      /* ---------- tags ---------- */
      case 'GET /api/tags': {
        const tags = store.listTags(db, {
          q: url.searchParams.get('q') || '',
          category: url.searchParams.get('category') || 'all',
          sort: url.searchParams.get('sort') || 'uses',
          limit: url.searchParams.get('limit') || 500,
          offset: url.searchParams.get('offset') || 0,
        });
        const imgCounts = store.imageCountsByTag(db, tags.map((t) => t.id));
        return sendJson(res, 200, {
          tags: tags.map((t) => ({ ...t, imageCount: imgCounts[t.id] || 0 })),
          counts: store.countByCategory(db),
        });
      }

      case 'POST /api/tags': {
        const body = await readJson(req);
        if (body.text) {
          const { items } = parseAndClassify(body.text, { category: body.category, negativeOnly: body.negativeOnly });
          const result = importItems(items, body.source || 'paste');
          return sendJson(res, 200, { ...result, items });
        }
        if (Array.isArray(body.tags)) {
          const items = body.tags.map((t) => {
            const name = typeof t === 'string' ? t : t.name;
            const item = typeof t === 'string'
              ? (() => {
                  const p = parsePrompt(name);
                  return p.positive[0] || { name, weight: 1 };
                })()
              : { name, weight: t.weight ?? 1 };
            const auto = classifyTag(item.name, { userRules: userRules() });
            return {
              name: item.name,
              weight: item.weight ?? 1,
              category: (typeof t === 'object' && t.category) || auto.category,
              forceCategory: Boolean(typeof t === 'object' && t.category),
            };
          });
          return sendJson(res, 200, importItems(items, body.source || 'manual'));
        }
        return sendJson(res, 400, { error: '需要 text 或 tags' });
      }

      case 'POST /api/tags/bulk': {
        const body = await readJson(req);
        if (body.action === 'delete') {
          const n = (body.ids || []).filter((id) => store.deleteTag(db, id)).length;
          return sendJson(res, 200, { ok: n });
        }
        const n = store.bulkUpdateTags(db, body.ids, body.patch || {});
        return sendJson(res, 200, { ok: n, counts: store.countByCategory(db) });
      }

      case 'POST /api/tags/use': {
        const body = await readJson(req);
        return sendJson(res, 200, { ok: store.bumpUses(db, body.ids || []) });
      }

      case 'POST /api/tags/reclassify': {
        const body = await readJson(req);
        const ids = (body.ids || []).map(Number).filter(Number.isFinite);
        const rules = userRules();
        let changed = 0;
        const scope = ids.length ? ids : store.listTags(db, { category: 'other', limit: 5000 }).map((t) => t.id);
        for (const id of scope) {
          const tag = store.getTag(db, id);
          if (!tag) continue;
          const auto = classifyTag(tag.name, { userRules: rules });
          if (auto.category !== tag.category && auto.category !== 'other') {
            store.updateTag(db, id, { category: auto.category });
            changed += 1;
          }
        }
        return sendJson(res, 200, { changed, counts: store.countByCategory(db) });
      }

      case 'POST /api/tags/ai-classify': {
        const body = await readJson(req);
        const s = store.getSettings(db);
        const ids = (body.ids || []).map(Number).filter(Number.isFinite);
        let targets;
        if (ids.length) {
          targets = ids.map((id) => store.getTag(db, id)).filter(Boolean);
        } else {
          // 每次都从「其他」里随机抽，免得 AI 认不出的那批一直卡在队首
          targets = store.listTags(db, { category: 'other', limit: 5000 });
          for (let i = targets.length - 1; i > 0; i -= 1) {
            const j = Math.floor(Math.random() * (i + 1));
            [targets[i], targets[j]] = [targets[j], targets[i]];
          }
        }
        const map = await classifyWithAI(targets.map((t) => t.name), s, { limit: body.limit || 120 });
        let changed = 0;
        let keptOther = 0;
        for (const t of targets) {
          const cat = map[t.name] || map[t.name.toLowerCase()];
          if (!cat || !CATEGORY_MAP[cat]) continue;
          if (cat === t.category) continue;
          if (cat === 'other') { keptOther += 1; continue; }
          store.updateTag(db, t.id, { category: cat });
          changed += 1;
        }
        return sendJson(res, 200, { changed, keptOther, unmatched: targets.length - changed - keptOther, counts: store.countByCategory(db) });
      }

      /* ---------- 解析预览 ---------- */
      case 'POST /api/parse': {
        const body = await readJson(req);
        const result = parseAndClassify(body.text || '', { category: body.category, negativeOnly: body.negativeOnly });
        return sendJson(res, 200, result);
      }

      /* ---------- 例图 ---------- */
      case 'GET /api/images': {
        const images = store.listImages(db, {
          q: url.searchParams.get('q') || '',
          favorite: url.searchParams.get('favorite') === '1',
          tagId: url.searchParams.get('tagId') || 0,
          person: url.searchParams.get('person') || '',
          rating: url.searchParams.get('rating') || '',
          sort: url.searchParams.get('sort') || 'new',
          limit: url.searchParams.get('limit') || 60,
          offset: url.searchParams.get('offset') || 0,
        });
        const counts = store.countImages(db);
        const tagId = Number(url.searchParams.get('tagId') || 0);
        if (tagId) {
          const n = store.imageCountsByTag(db, [tagId])[tagId] || 0;
          counts.matched = n;
        }
        return sendJson(res, 200, { images, counts, roots: SCAN_ROOTS, persons: store.listPersons(db) });
      }

      case 'POST /api/images/scan': {
        const body = await readJson(req).catch(() => ({}));
        const root = String(body.root || SCAN_ROOTS[0] || 'C:\\nai');
        if (!isAllowedRoot(root)) {
          return sendJson(res, 403, { error: `只允许扫描这些目录：${SCAN_ROOTS.join('、')}（可用启动参数 --scan-roots 调整）` });
        }
        const max = Math.min(Math.max(Number(body.max) || 36, 1), 150);
        const { batch, total, remaining } = takeFreshBatch(root, max);
        const stat = { root, total, pending: remaining + batch.length, processed: 0, added: 0, duplicated: 0, noMeta: 0, errors: 0 };
        for (const file of batch) {
          stat.processed += 1;
          try {
            const r = importImageFile(file);
            if (r.duplicated) stat.duplicated += 1;
            else if (r.added) stat.added += 1;
          } catch (err) {
            const msg = String(err?.message || '');
            if (/没找到提示词|不是 PNG|Invalid|Unexpected|incorrect header/i.test(msg)) {
              stat.noMeta += 1;
              store.markSkipped(db, file, 'no-meta');
            } else {
              stat.errors += 1;
              console.error('[image] 处理失败', file, msg);
            }
          }
        }
        stat.remaining = remaining;
        stat.counts = store.countImages(db);
        stat.tagCounts = store.countByCategory(db);
        return sendJson(res, 200, stat);
      }

      /* ---------- 图集（相似图聚类） ---------- */
      case 'GET /api/clusters': {
        const clusters = listClusters(db, {
          limit: url.searchParams.get('limit') || 30,
          offset: url.searchParams.get('offset') || 0,
          minSize: url.searchParams.get('minSize') || 2,
        });
        return sendJson(res, 200, { clusters, stats: clusterStats(db) });
      }

      case 'POST /api/clusters/build': {
        const body = await readJson(req).catch(() => ({}));
        const t0 = Date.now();
        const { groups, singles } = buildSimilarClusters(db, {
          threshold: Number(body.threshold) || 0.62,
          minShared: Number(body.minShared) || 4,
          minSize: Number(body.minSize) || 2,
        });
        saveClusters(db, groups);
        return sendJson(res, 200, {
          ...clusterStats(db),
          grouped: groups.reduce((a, g) => a + g.length, 0),
          singles: singles.reduce((a, g) => a + g.length, 0),
          ms: Date.now() - t0,
        });
      }

      /* ---------- 套组 ---------- */
      case 'GET /api/collections':
        return sendJson(res, 200, { collections: store.listCollections(db) });

      case 'POST /api/collections': {
        const body = await readJson(req);
        return sendJson(res, 200, { collection: store.saveCollection(db, body), collections: store.listCollections(db) });
      }

      /* ---------- 模板 ---------- */
      case 'GET /api/templates':
        return sendJson(res, 200, { templates: store.listTemplates(db) });

      case 'POST /api/templates': {
        const body = await readJson(req);
        return sendJson(res, 200, { template: store.saveTemplate(db, body), templates: store.listTemplates(db) });
      }

      /* ---------- 自定义分类规则 ---------- */
      case 'GET /api/rules':
        return sendJson(res, 200, { rules: store.listRules(db) });

      case 'POST /api/rules': {
        const body = await readJson(req);
        const items = Array.isArray(body.rules) ? body.rules : [{ keyword: body.keyword, category: body.category }];
        const out = [];
        for (const it of items) {
          if (!it || !it.keyword) continue;
          const r = store.addRule(db, it.keyword, it.category || 'other');
          if (r) out.push(r);
        }
        rulesCache.at = 0;
        return sendJson(res, 200, { rules: store.listRules(db), added: out });
      }

      /* ---------- 设置 ---------- */
      case 'PUT /api/settings': {
        const body = await readJson(req);
        const patch = body.patch || body;
        const allowed = ['aiBaseUrl', 'aiApiKey', 'aiModel', 'token', 'preferredModel'];
        const clean = {};
        for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k];
        const s = store.setSettings(db, clean);
        return sendJson(res, 200, { ok: true, hasAiKey: Boolean(s.aiApiKey), hasToken: Boolean(s.token) });
      }

      /* ---------- 提示词拼装 ---------- */
      case 'POST /api/build': {
        const body = await readJson(req);
        const tags = (body.tags || []).map((t) => ({ name: t.name, weight: t.weight ?? 1 }));
        return sendJson(res, 200, {
          prompt: buildPrompt(tags),
          positive: buildPrompt(tags.filter((t) => t.negative !== true)),
          negative: buildPrompt(tags.filter((t) => t.negative === true)),
        });
      }

      /* ---------- 图片提取 ---------- */
      case 'POST /api/image': {
        const body = await readJson(req);
        const raw = body.dataUrl || body.base64 || '';
        const base64 = String(raw).includes(',') ? String(raw).split(',').pop() : String(raw);
        if (!base64) return sendJson(res, 400, { error: '没收到图片数据' });
        const buf = Buffer.from(base64, 'base64');
        const meta = extractFromPng(buf);
        const parsed = parsePrompt(meta.prompt, {});
        const negativeParsed = parsePrompt(meta.negative, { negativeOnly: true });
        const result = classifyParsed([...parsed.positive, ...negativeParsed.negative]);
        return sendJson(res, 200, {
          meta: { ...meta.meta, software: meta.software, stealth: meta.stealth, chunks: meta.chunks },
          prompt: meta.prompt,
          negative: meta.negative,
          items: result,
          params: parsed.params,
        });
      }

      /* ---------- 导入 / 导出 ---------- */
      case 'GET /api/export': {
        const format = (url.searchParams.get('format') || 'json').toLowerCase();
        const tags = store.listTags(db, { limit: 5000 });
        if (format === 'csv') {
          const rows = [['name', 'category', 'weight', 'note', 'favorite', 'uses']];
          for (const t of tags) rows.push([t.name, t.category, t.weight, t.note, t.favorite, t.uses]);
          const csv = `\uFEFF${toCsv(rows)}`;
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="nai-tags-${Date.now()}.csv"`,
          });
          return res.end(csv);
        }
        const payload = {
          version: 1,
          exportedAt: new Date().toISOString(),
          tags: tags.map((t) => ({ name: t.name, category: t.category, weight: t.weight, note: t.note, favorite: t.favorite, uses: t.uses })),
          collections: store.listCollections(db).map((c) => {
            const full = store.getCollection(db, c.id);
            return { name: c.name, description: c.description, tags: (full?.tags || []).map((t) => t.name) };
          }),
          templates: store.listTemplates(db).map((t) => ({ name: t.name, kind: t.kind, prompt: t.prompt, note: t.note })),
          rules: store.listRules(db).map((r) => ({ keyword: r.keyword, category: r.category })),
        };
        const body = JSON.stringify(payload, null, 2);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="nai-tags-${Date.now()}.json"`,
        });
        return res.end(body);
      }

      case 'POST /api/import': {
        const body = await readJson(req);
        const format = (body.format || 'json').toLowerCase();
        const content = String(body.content || '');
        let added = 0;
        let updated = 0;
        const note = [];

        if (format === 'csv') {
          const rows = parseCsv(content);
          if (!rows.length) return sendJson(res, 400, { error: 'CSV 是空的' });
          const header = rows[0].map((h) => h.trim().toLowerCase());
          const hasHeader = header.some((h) => ['name', 'tag', 'tags', 'label'].includes(h));
          const col = (names) => header.findIndex((h) => names.includes(h));
          const nameIdx = hasHeader ? col(['name', 'tag', 'tags', 'label']) : 0;
          const catIdx = hasHeader ? col(['category', '分类']) : 1;
          const weightIdx = hasHeader ? col(['weight', '权重']) : 2;
          const noteIdx = hasHeader ? col(['note', '备注']) : -1;
          for (const row of hasHeader ? rows.slice(1) : rows) {
            const name = (row[nameIdx] ?? '').trim();
            if (!name) continue;
            const cat = catIdx >= 0 ? String(row[catIdx] || '').trim() : '';
            const auto = classifyTag(name, { userRules: userRules() });
            const r = store.upsertTag(db, {
              name,
              category: CATEGORY_MAP[cat] ? cat : auto.category,
              weight: Number(row[weightIdx]) || 1,
              note: noteIdx >= 0 ? (row[noteIdx] || '') : '',
              source: 'csv',
              forceCategory: Boolean(CATEGORY_MAP[cat]),
            });
            if (r) { if (r.created) added += 1; else updated += 1; }
          }
        } else {
          let data;
          try {
            data = JSON.parse(content);
          } catch {
            // 不是 JSON 就当成纯提示词文本
            const { items } = parseAndClassify(content);
            const r = importItems(items, 'text');
            return sendJson(res, 200, { ...r, note: ['按提示词文本导入'] });
          }
          const tagList = Array.isArray(data) ? data : data.tags || [];
          for (const item of tagList) {
            const name = typeof item === 'string' ? item : item.name || item.tag;
            if (!name) continue;
            const auto = classifyTag(name, { userRules: userRules() });
            const r = store.upsertTag(db, {
              name,
              category: (typeof item === 'object' && CATEGORY_MAP[item.category] && item.category) || auto.category,
              weight: Number(item.weight) || 1,
              note: (typeof item === 'object' && item.note) || '',
              favorite: typeof item === 'object' && Boolean(item.favorite),
              source: 'json',
              forceCategory: Boolean(typeof item === 'object' && CATEGORY_MAP[item.category]),
            });
            if (r) { if (r.created) added += 1; else updated += 1; }
          }
          for (const c of data.collections || []) {
            if (!c || !c.name) continue;
            const ids = (c.tags || []).map((n) => store.findTagByKey(db, normalizeName(typeof n === 'string' ? n : n.name))).filter(Boolean).map((t) => t.id);
            store.saveCollection(db, { name: c.name, description: c.description || '', tagIds: ids });
            note.push(`套组「${c.name}」${ids.length} 个 tag`);
          }
          for (const t of data.templates || []) {
            if (!t || !t.name) continue;
            store.saveTemplate(db, { name: t.name, kind: t.kind || 'positive', prompt: t.prompt || '', note: t.note || '' });
            note.push(`模板「${t.name}」`);
          }
          for (const r of data.rules || []) {
            if (!r || !r.keyword) continue;
            store.addRule(db, r.keyword, r.category || 'other');
          }
          if ((data.templates || []).length || (data.rules || []).length) rulesCache.at = 0;
        }

        return sendJson(res, 200, { added, updated, note, counts: store.countByCategory(db) });
      }

      case 'GET /api/health':
        return sendJson(res, 200, { ok: true, tags: store.countByCategory(db).all });

      /* ---------------- 跑图 ---------------- */

      /* ---- 画师区初始内容（从 artistFile / artistString 读） ---- */

      case 'GET /api/run/artist': {
        const dataDir = path.dirname(DB_FILE);
        let base = {};
        try { base = JSON.parse(fs.readFileSync(path.join(dataDir, 'runner.json'), 'utf8')); } catch { /* ignore */ }
        let text = base.artistString || '';
        if (base.artistFile) {
          const f = path.isAbsolute(base.artistFile) ? base.artistFile : path.join(HERE, base.artistFile);
          if (fs.existsSync(f)) {
            text = fs.readFileSync(f, 'utf8')
              .replace(/\r/g, '')
              .replace(/\n{2,}/g, ', ')
              .replace(/\n/g, ', ')
              .replace(/,\s*,/g, ',')
              .trim();
          }
        }
        return sendJson(res, 200, { text });
      }

      /* ---- 账户余额（Anlas / 滚动额度） ---- */

      /* ---- 画师串方案（多套预设，存 data/artist-presets.json） ---- */

      case 'GET /api/run/artist-presets': {
        const f = path.join(path.dirname(DB_FILE), 'artist-presets.json');
        let obj = {};
        try { obj = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* ignore */ }
        const list = Object.entries(obj).map(([name, text]) => ({
          name,
          len: String(text || '').length,
          preview: String(text || '').slice(0, 60),
        }));
        return sendJson(res, 200, { presets: list });
      }

      case 'POST /api/run/artist-presets': {
        const body = await readJson(req);
        const name = String(body.name || '').trim().slice(0, 40);
        const f = path.join(path.dirname(DB_FILE), 'artist-presets.json');
        let obj = {};
        try { obj = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* ignore */ }
        if (body.remove) {
          if (!name) return sendJson(res, 400, { error: '要指定要删的方案名' });
          delete obj[name];
          fs.writeFileSync(f, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
          return sendJson(res, 200, { ok: true, removed: name, count: Object.keys(obj).length });
        }
        const text = String(body.text || '').trim();
        if (!name) return sendJson(res, 400, { error: '方案名不能为空' });
        if (!text) return sendJson(res, 400, { error: '画师区是空的，先写点东西再存' });
        obj[name] = text;
        fs.writeFileSync(f, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
        return sendJson(res, 200, { ok: true, name, count: Object.keys(obj).length });
      }

      case 'GET /api/run/artist-preset': {
        const q = new URL(req.url, 'http://x');
        const name = String(q.searchParams.get('name') || '');
        const f = path.join(path.dirname(DB_FILE), 'artist-presets.json');
        let obj = {};
        try { obj = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* ignore */ }
        if (!name || !(name in obj)) return sendJson(res, 404, { error: '没有这个方案' });
        return sendJson(res, 200, { name, text: obj[name] });
      }

      case 'GET /api/run/account': {
        const dataDir = path.dirname(DB_FILE);
        let base = {};
        try { base = JSON.parse(fs.readFileSync(path.join(dataDir, 'runner.json'), 'utf8')); } catch { /* ignore */ }
        const token = String(base.token || '');
        if (!token) return sendJson(res, 400, { error: '还没设置 token' });
        const proxy = String(base.proxy || 'http://127.0.0.1:7897');
        const body = await new Promise((resolve) => {
          const args = ['-sS', '-x', proxy, '--max-time', '20',
            '-H', `Authorization: Bearer ${token}`,
            'https://image.novelai.net/user/data'];
          let out = '';
          const cp = spawn('curl.exe', args, { windowsHide: true });
          cp.stdout.on('data', (d) => { out += d.toString(); });
          cp.on('error', () => resolve({ error: 'curl 起不来' }));
          cp.on('close', () => resolve({ raw: out }));
        });
        if (body.error) return sendJson(res, 500, { error: body.error });
        if (!body.raw) return sendJson(res, 502, { error: '代理没开？没拿到响应' });
        let d = {};
        try { d = JSON.parse(body.raw); } catch { return sendJson(res, 502, { error: '返回不是 JSON' }); }
        if (d.statusCode) return sendJson(res, 400, { error: d.message || '接口报错' });
        const sub = d.subscription || {};
        const pri = d.priority || {};
        const usage = sub.usage || {};
        return sendJson(res, 200, {
          anlas: pri.maxPriorityActions ?? 0,
          anlasMax: sub.perks?.maxPriorityActions ?? 0,
          taskPriority: pri.taskPriority ?? 0,
          nextRefillAt: pri.nextRefillAt ?? 0,
          tier: sub.tier ?? 0,
          active: !!sub.active,
          expiresAt: sub.expiresAt ?? 0,
          usagePercent: usage.percent ?? 0,
          purchasedPercent: usage.purchasedPercent ?? 0,
          timeUntilNextPercent: usage.timeUntilNextPercent ?? 0,
          isNegative: !!usage.isNegative,
          trainingLeft: sub.trainingStepsLeft?.fixedTrainingStepsLeft ?? 0,
          trainingPurchased: sub.trainingStepsLeft?.purchasedTrainingSteps ?? 0,
          unlimited: !!sub.perks?.unlimitedMaxPriority,
        });
      }

      /* ---- 放大 4× / 图生图 / 精修（输入是出图目录里已有的图） ---- */

      case 'POST /api/run/upscale': {
        const body = await readJson(req);
        const day = path.basename(String(body.day || ''));
        const name = path.basename(String(body.name || ''));
        if (!day || !name) return sendJson(res, 400, { error: '要指定 day 和 name' });
        const src = path.join('C:\\nai\\出图', day, name);
        if (!fs.existsSync(src)) return sendJson(res, 404, { error: '找不到这张图' });
        const buf = fs.readFileSync(src);
        const size = pngSize(buf);
        const w = Math.min(2048, Math.max(64, Math.round((size.width * 2) / 64) * 64));
        const h = Math.min(2048, Math.max(64, Math.round((size.height * 2) / 64) * 64));
        const r = await naiPost('https://image.novelai.net/ai/upscale', {
          image: buf.toString('base64'),
          req_type: 'upscale',
          model: 'nai-diffusion-5-full',
          width: w,
          height: h,
        });
        if (r.error) return sendJson(res, 500, { error: r.error });
        if (!r.body || r.body.length < 100) return sendJson(res, 502, { error: '没拿到图片（代理没开？）' });
        if (r.status !== 200) {
          let msg = '';
          try { msg = JSON.parse(r.body.toString('utf8')).message || ''; } catch { /* ignore */ }
          return sendJson(res, 400, { error: msg || `HTTP ${r.status}` });
        }
        const png = unzipFirstPng(r.body);
        if (!png) return sendJson(res, 502, { error: '解不出图片' });
        // 继承原图的提示词元数据，这样入库时能正常读到
        const srcComment = readPngComment(buf);
        const withMeta = srcComment ? injectPngText(png, 'Comment', srcComment) : png;
        const out = saveNaiOutput(withMeta);
        let imported = false;
        try { imported = !!importImageFile(out.file).added; } catch { /* ignore */ }
        if (!imported) imported = fallbackInsert(out, withMeta, `upscale:${name}`);
        const dim = pngSize(withMeta);
        return sendJson(res, 200, {
          ok: true, day: out.day, name: out.name, imported,
          width: dim.width, height: dim.height,
          srcWidth: size.width, srcHeight: size.height,
        });
      }

      case 'POST /api/run/img2img': {
        const body = await readJson(req);
        const day = path.basename(String(body.day || ''));
        const name = path.basename(String(body.name || ''));
        if (!day || !name) return sendJson(res, 400, { error: '要指定 day 和 name' });
        const src = path.join('C:\\nai\\出图', day, name);
        if (!fs.existsSync(src)) return sendJson(res, 404, { error: '找不到这张图' });
        const buf = fs.readFileSync(src);
        const size = pngSize(buf);
        const prompt = String(body.prompt || '').trim();
        const neg = String(body.negative || 'lowres, bad anatomy, worst quality, low quality').trim();
        const strength = Math.max(0.05, Math.min(0.99, Number(body.strength) || 0.5));
        const noise = Math.max(0, Math.min(0.99, Number(body.noise) || 0));
        const steps = Math.max(1, Math.min(50, Number(body.steps) || 28));
        const effort = String(body.effort || 'high').toLowerCase() === 'medium' ? 'medium' : 'high';
        const model = effort === 'medium' ? 'nai-diffusion-5-full-medium' : 'nai-diffusion-5-full';
        const w = Math.round(size.width / 64) * 64;
        const h = Math.round(size.height / 64) * 64;
        const r = await naiPost('https://image.novelai.net/ai/generate-image', {
          input: prompt,
          model,
          action: 'img2img',
          parameters: {
            width: w,
            height: h,
            scale: Math.max(1, Math.min(10, Number(body.scale) || 5)),
            sampler: 'k_euler_ancestral',
            steps: effort === 'medium' ? 14 : steps,
            seed: 0,
            n_samples: 1,
            ucPreset: 0,
            qualityToggle: true,
            sm: false,
            sm_dyn: false,
            dynamic_thresholding: false,
            controlnet_strength: 1,
            legacy: false,
            add_original_image: true,
            cfg_rescale: 0,
            noise_schedule: 'karras',
            legacy_v3_extend: false,
            negative_prompt: neg,
            image: buf.toString('base64'),
            strength,
            noise,
            extra_noise_seed: 0,
            v4_prompt: { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true },
            v4_negative_prompt: { caption: { base_caption: neg, char_captions: [] } },
          },
        });
        if (r.error) return sendJson(res, 500, { error: r.error });
        if (!r.body || r.body.length < 100) return sendJson(res, 502, { error: '没拿到图片（代理没开？）' });
        if (r.status !== 200) {
          let msg = '';
          try { msg = JSON.parse(r.body.toString('utf8')).message || ''; } catch { /* ignore */ }
          return sendJson(res, 400, { error: msg || `HTTP ${r.status}` });
        }
        const png = unzipFirstPng(r.body);
        if (!png) return sendJson(res, 502, { error: '解不出图片' });
        const srcComment = readPngComment(buf);
        const withMeta = srcComment ? injectPngText(png, 'Comment', srcComment) : png;
        const out = saveNaiOutput(withMeta);
        let imported = false;
        try { imported = !!importImageFile(out.file).added; } catch { /* ignore */ }
        if (!imported) imported = fallbackInsert(out, withMeta, `img2img:${name}`);
        return sendJson(res, 200, { ok: true, day: out.day, name: out.name, imported, strength, noise });
      }

      /* ---- 更换 persistent token（PST） ---- */

      case 'GET /api/run/token': {
        const dataDir = path.dirname(DB_FILE);
        let base = {};
        try { base = JSON.parse(fs.readFileSync(path.join(dataDir, 'runner.json'), 'utf8')); } catch { /* ignore */ }
        const t = String(base.token || '');
        const masked = t ? (t.length > 16 ? `${t.slice(0, 8)}…${t.slice(-4)}` : '…') : '';
        return sendJson(res, 200, { set: !!t, masked, len: t.length });
      }

      case 'POST /api/run/token': {
        const body = await readJson(req);
        const token = String(body.token || '').trim();
        if (!token) return sendJson(res, 400, { error: 'token 不能为空' });
        if (!/^pst-/i.test(token)) return sendJson(res, 400, { error: 'NAI 的 persistent token 以 pst- 开头，检查一下复制完整没有' });
        if (token.length < 40) return sendJson(res, 400, { error: `token 只有 ${token.length} 个字符，看起来被截断了` });
        const dataDir = path.dirname(DB_FILE);
        const runFile = path.join(dataDir, 'runner.json');
        let base = {};
        try { base = JSON.parse(fs.readFileSync(runFile, 'utf8')); } catch { /* ignore */ }
        base.token = token;
        fs.writeFileSync(runFile, `${JSON.stringify(base, null, 2)}\n`, 'utf8');
        const masked = token.length > 16 ? `${token.slice(0, 8)}…${token.slice(-4)}` : '…';
        return sendJson(res, 200, { ok: true, masked, len: token.length });
      }

      /* ---- 跑图表单的服务端备份（localStorage 被清也能恢复） ---- */
      case 'GET /api/run/state': {
        const dataDir = path.dirname(DB_FILE);
        const f = path.join(dataDir, 'run-state.json');
        try {
          const j = JSON.parse(fs.readFileSync(f, 'utf8'));
          return sendJson(res, 200, { state: j.state || null, savedAt: j.savedAt || 0 });
        } catch {
          return sendJson(res, 200, { state: null, savedAt: 0 });
        }
      }

      case 'POST /api/run/state': {
        const body = await readJson(req);
        const st = body && body.state;
        if (!st || typeof st !== 'object') return sendJson(res, 400, { error: 'state 不能为空' });
        const dataDir = path.dirname(DB_FILE);
        const outFile = path.join(dataDir, 'run-state.json');
        try {
          if (fs.existsSync(outFile)) fs.copyFileSync(outFile, path.join(dataDir, 'run-state.bak.json'));
        } catch { /* ignore */ }
        fs.writeFileSync(outFile, JSON.stringify({ state: st, savedAt: Date.now() }), 'utf8');
        return sendJson(res, 200, { ok: true, savedAt: Date.now() });
      }

      case 'GET /api/run/configs': {        const dataDir = path.dirname(DB_FILE);
        const files = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((f) => /^runner.*\.json$/i.test(f)) : [];
        const configs = files.map((f) => {
          let title = f;
          let subjects = [];
          let model = '';
          try {
            const c = JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
            title = f;
            model = c.model || '';
            subjects = (c.subjects || []).map((s) => ({
              name: s.name || s.fromCollection || s.prompt?.slice(0, 20) || '配方',
              n: s.n ?? c.n ?? 1,
              multi: Array.isArray(s.characters) ? s.characters.length : 0,
            }));
          } catch { /* ignore */ }
          return { file: f, title, model, subjects };
        });
        return sendJson(res, 200, { configs, job: { ...runJob, child: undefined } });
      }

      case 'POST /api/run/start': {
        if (runJob.running) return sendJson(res, 409, { error: '已经有任务在跑了' });
        const body = await readJson(req);
        const file = String(body.config || 'runner.json');
        const cfgPath = path.join(path.dirname(DB_FILE), path.basename(file));
        if (!fs.existsSync(cfgPath)) return sendJson(res, 404, { error: `没有配置 ${file}` });
        const scriptPath = path.join(HERE, 'tools', 'run-nai-batch.mjs');
        const argv = [scriptPath, '--config', cfgPath];
        if (body.dry) argv.push('--dry');
        if (body.only) argv.push('--only', String(body.only));

        runJob.running = true;
        runJob.config = file;
        runJob.startedAt = Date.now();
        runJob.endedAt = 0;
        runJob.exitCode = null;
        runJob.log = [];
        pushRunLog(`▶ 开始：${file}${body.dry ? '（预演）' : ''}`);

        const child = spawn(process.execPath, argv, {
          cwd: HERE,
          env: { ...process.env, FORCE_COLOR: '0' },
        });
        runJob.child = child;
        child.stdout.on('data', (d) => pushRunLog(d.toString()));
        child.stderr.on('data', (d) => pushRunLog(d.toString()));
        child.on('error', (err) => pushRunLog(`! 启动失败：${err.message}`));
        child.on('close', (code) => {
          runJob.running = false;
          runJob.child = null;
          runJob.exitCode = code;
          runJob.endedAt = Date.now();
          pushRunLog(`■ 结束（退出码 ${code}）`);
        });
        return sendJson(res, 200, { ok: true, config: file });
      }

      case 'GET /api/run/status':
        return sendJson(res, 200, {
          running: runJob.running,
          config: runJob.config,
          startedAt: runJob.startedAt,
          endedAt: runJob.endedAt,
          exitCode: runJob.exitCode,
          log: runJob.log.slice(-200),
        });

      case 'POST /api/run/stop': {
        if (!runJob.running || !runJob.child) return sendJson(res, 200, { ok: true, running: false });
        pushRunLog('⏹ 手动停止');
        try { runJob.child.kill(); } catch { /* ignore */ }
        return sendJson(res, 200, { ok: true });
      }

      /* ---- 自定义跑图：把表单写成临时配置再跑 ---- */

      case 'POST /api/run/custom': {
        if (runJob.running) return sendJson(res, 409, { error: '已经有任务在跑了' });
        const body = await readJson(req);
        const prompt = String(body.prompt || '').trim();
        const chars = Array.isArray(body.characters)
          ? body.characters
              .filter((c) => c && (c.fromCollection || (c.prompt && String(c.prompt).trim())))
              .slice(0, 6)
              .map((c) => ({
                ...(c.fromCollection ? { fromCollection: String(c.fromCollection) } : {}),
                ...(c.prompt && String(c.prompt).trim() ? { prompt: String(c.prompt).trim() } : {}),
                ...(c.uc && String(c.uc).trim() ? { uc: String(c.uc).trim() } : {}),
                x: Math.max(0.05, Math.min(0.95, Number(c.x) || 0.5)),
                y: Math.max(0.05, Math.min(0.95, Number(c.y) || 0.5)),
                y: 0.5,
              }))
          : [];
        if (!prompt && !chars.length) return sendJson(res, 400, { error: '提示词不能为空（或者加一个角色）' });

        const dataDir = path.dirname(DB_FILE);
        const baseFile = path.join(dataDir, 'runner.json');
        let base = {};
        try { base = JSON.parse(fs.readFileSync(baseFile, 'utf8')); } catch { /* ignore */ }

        // 画师区：前端传了就直接用文本覆盖，不再读文件
        const artistOverride = typeof body.artistText === 'string' ? body.artistText.trim() : null;

        const effort = String(body.effort || 'high').toLowerCase() === 'medium' ? 'medium' : 'high';
        const cfg = {
          ...base,
          // Effort 靠模型名后缀切换：nai-diffusion-5-full(-medium)
          model: effort === 'medium' ? 'nai-diffusion-5-full-medium' : 'nai-diffusion-5-full',
          effort,
          width: Number(body.width) || base.width || 832,
          height: Number(body.height) || base.height || 1216,
          // Medium 强制 14 步，这里跟着改，免得前端显示和实际不一致
          steps: effort === 'medium' ? 14 : (Number(body.steps) || base.steps || 28),
          scale: Number(body.scale) || base.scale || 5,
          sampler: effort === 'medium' ? 'k_euler_ancestral' : (body.sampler || base.sampler || 'k_euler_ancestral'),
          noise_schedule: body.noise || base.noise_schedule || 'karras',
          cfg_rescale: Math.max(0, Math.min(1, Number(body.cfgRescale) || 0)),
          ucPreset: Number.isFinite(Number(body.ucPreset)) ? Math.max(0, Math.min(3, Number(body.ucPreset))) : 0,
          qualityToggle: body.quality !== false,
          sm: !!body.smea,
          sm_dyn: !!body.smeaDyn,
          dynamic_thresholding: !!body.dynTh,
          // 空 seed = 每次随机（对齐 NAI 官网行为）；填了数字才固定，用于复现同一张
          seed: (() => {
            const raw = body.seed;
            if (raw === '' || raw === undefined || raw === null) return Math.floor(Math.random() * 4294967296);
            const num = Number(raw);
            return Number.isFinite(num) ? num : Math.floor(Math.random() * 4294967296);
          })(),
          negative: body.negative ? String(body.negative) : base.negative,
          // AI's Choice（默认）= 不传坐标，让模型自己摆；custom 才用 x/y
          posMode: body.posMode === 'custom' ? 'custom' : 'auto',
          // 角色参考（V5 Precise Reference）：最多 8 张，每张 type + strength
          references: Array.isArray(body.references)
            ? body.references
                .filter((r) => r && r.image)
                .slice(0, 8)
                .map((r) => ({
                  image: String(r.image),
                  type: String(r.type || 'character'),
                  strength: Math.max(0, Math.min(1, Number(r.strength) || 0.9)),
                }))
            : [],
          artistString: artistOverride !== null ? artistOverride : (body.useArtist === false ? '' : (base.artistString || '')),
          artistFile: artistOverride !== null ? '' : (body.useArtist === false ? '' : (base.artistFile || '')),
          subjects: [{
              name: String(body.name || '自定义').slice(0, 24),
              prompt,
              n: Math.max(1, Math.min(20, Number(body.n) || 1)),
              ...(chars.length ? { characters: chars } : {}),
            },
          ],
        };
        const customFile = path.join(dataDir, 'runner-custom.json');
        fs.writeFileSync(customFile, JSON.stringify(cfg, null, 2), 'utf8');

        runJob.running = true;
        runJob.config = 'runner-custom.json';
        runJob.startedAt = Date.now();
        runJob.endedAt = 0;
        runJob.exitCode = null;
        runJob.log = [];
        pushRunLog(`▶ 自定义：${cfg.width}x${cfg.height} · ${cfg.steps} 步 · ${cfg.sampler} · ${cfg.subjects[0].n} 张`);

        const child = spawn(process.execPath, [path.join(HERE, 'tools', 'run-nai-batch.mjs'), '--config', customFile], {
          cwd: HERE,
          env: { ...process.env, FORCE_COLOR: '0' },
        });
        runJob.child = child;
        child.stdout.on('data', (d) => pushRunLog(d.toString()));
        child.stderr.on('data', (d) => pushRunLog(d.toString()));
        child.on('error', (err) => pushRunLog(`! 启动失败：${err.message}`));
        child.on('close', (code) => {
          runJob.running = false;
          runJob.child = null;
          runJob.exitCode = code;
          runJob.endedAt = Date.now();
          pushRunLog(`■ 结束（退出码 ${code}）`);
        });
        return sendJson(res, 200, { ok: true, config: 'runner-custom.json' });
      }

      /* ---- 最近出图（给结果面板和工具页用） ---- */

      case 'GET /api/run/outputs': {
        const root = path.join('C:\\nai', '出图');
        const days = fs.existsSync(root)
          ? fs.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, 3)
          : [];
        const images = [];
        for (const day of days) {
          const dir = path.join(root, day);
          for (const f of fs.readdirSync(dir)) {
            if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
            const st = fs.statSync(path.join(dir, f));
            images.push({ name: f, day, size: st.size, mtime: st.mtimeMs });
          }
        }
        images.sort((a, b) => b.mtime - a.mtime);
        return sendJson(res, 200, { total: images.length, images: images.slice(0, 60) });
      }

      case 'GET /api/run/output-file': {
        const day = String(url.searchParams.get('day') || '');
        const name = String(url.searchParams.get('name') || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !name || /[\\/]/.test(name)) {
          return sendJson(res, 400, { error: '参数不对' });
        }
        const file = path.join('C:\\nai', '出图', day, name);
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: '没有这张图' });
        const buf = fs.readFileSync(file);
        res.writeHead(200, {
          'content-type': /\.png$/i.test(name) ? 'image/png' : 'image/jpeg',
          'content-length': buf.length,
          'cache-control': 'no-store',
        });
        return res.end(buf);
      }

      case 'GET /api/run/download': {
        const day = String(url.searchParams.get('day') || '');
        const name = String(url.searchParams.get('name') || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !name || /[\\/]/.test(name)) {
          return sendJson(res, 400, { error: '参数不对' });
        }
        const file = path.join('C:\\nai', '出图', day, name);
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: '没有这张图' });
        /* strip=1：剥掉 PNG 里的 tEXt/iTXt（NAI 写的 prompt、作者 ID、参数），像素一字节不动 */
        if (url.searchParams.get('strip') === '1') {
          const raw = fs.readFileSync(file);
          const { buf, removed } = stripPngMetadata(raw);
          const outName = /\.png$/i.test(name) ? name.replace(/\.png$/i, '-clean.png') : name;
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': buf.length,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outName)}`,
            'x-stripped-chunks': String(removed),
            'cache-control': 'no-store',
          });
          return res.end(buf);
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        });
        return fs.createReadStream(file).pipe(res);
      }

      case 'POST /api/ai-test': {
        const s = store.getSettings(db);
        const sample = ['nihonga', 'teru teru bozu', 'chromatic aberration'];
        const map = await classifyWithAI(sample, s, { limit: 10 });
        return sendJson(res, 200, { ok: true, sample: map });
      }

      default:
        return sendJson(res, 404, { error: `没有这个接口：${method} ${pathname}` });
    }
  } catch (err) {
    const status = err && err.message && /太大|JSON/.test(err.message) ? 400 : 500;
    console.error('[error]', err);
    sendJson(res, status, { error: err?.message || '服务器内部错误' });
  }
});

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) out.push({ name, address: net.address });
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  const lines = [
    '',
    '  NovelAI 标签库 已启动',
    `  本机：  http://127.0.0.1:${PORT}`,
    ...lanAddresses().map((n) => `  局域网：http://${n.address}:${PORT}   (${n.name})`),
    `  数据库：${DB_FILE}`,
    '',
  ];
  console.log(lines.join('\n'));
});

process.on('SIGINT', () => {
  console.log('\nbye');
  server.close(() => process.exit(0));
});
