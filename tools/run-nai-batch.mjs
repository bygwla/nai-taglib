/**
 * 批量跑图器：读 data/runner.json，按配方出图 → 存到 C:\nai\出图\日期 → 自动收进标签库
 *
 * 双击 跑图.cmd 即可；也可以 node tools/run-nai-batch.mjs [--dry]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatTag } from '../lib/parse.mjs';
import { stripPngFile, countTextChunks } from '../lib/png-strip.mjs';
import { postJsonNoCurl } from '../lib/nai-transport.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const TMP = path.join(ROOT, 'data', 'tmp');
fs.mkdirSync(TMP, { recursive: true });

const DRY = process.argv.includes('--dry');
const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const CFG_FILE = path.isAbsolute(argVal('config', '')) || !argVal('config', '')
  ? (argVal('config', '') ? path.resolve(argVal('config', '')) : path.join(ROOT, 'data', 'runner.json'))
  : path.join(ROOT, argVal('config', ''));
if (!fs.existsSync(CFG_FILE)) {
  console.error(`没有配置文件：${CFG_FILE}`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
// 用 --config 指定的配置时，没写的字段回落到主配置
const BASE_FILE = path.join(ROOT, 'data', 'runner.json');
if (CFG_FILE !== BASE_FILE && fs.existsSync(BASE_FILE)) {
  const base = JSON.parse(fs.readFileSync(BASE_FILE, 'utf8'));
  for (const [k, v] of Object.entries(base)) if (cfg[k] === undefined) cfg[k] = v;
}

const TOKEN = cfg.token || process.env.NAI_TOKEN || '';
const PROXY = cfg.proxy || process.env.NAI_PROXY || 'http://127.0.0.1:7897';
const MODEL = cfg.model || 'nai-diffusion-4-5-full';
const NAI_URL = cfg.apiUrl || 'https://image.novelai.net/ai/generate-image';
const LIB = (cfg.taglibUrl || 'http://127.0.0.1:7788').replace(/\/+$/, '');
if (!TOKEN) {
  console.error('data/runner.json 里没有 token');
  process.exit(1);
}

const QUALITY = cfg.qualityPrefix === '' ? '' : (cfg.qualityPrefix
  || 'year 2025, best quality, very aesthetic, masterpiece, incredibly absurdres');
const NEGATIVE = cfg.negative
  || 'lowres, bad anatomy, bad hands, worst quality, low quality, bad quality, watermark, signature, username, artist name, jpeg artifacts, extra digits, fewer digits, cropped, displeasing';

/** 画师串：优先从文件读（用户习惯把整段模板存在 txt 里） */
function loadArtistString() {
  if (cfg.artistFile) {
    const f = path.isAbsolute(cfg.artistFile) ? cfg.artistFile : path.join(ROOT, cfg.artistFile);
    if (fs.existsSync(f)) {
      const text = fs.readFileSync(f, 'utf8').replace(/\r/g, '').replace(/\n{2,}/g, ', ').replace(/\n/g, ', ').trim();
      return text.replace(/,\s*,/g, ',').replace(/\s*,\s*$/, '');
    }
    console.warn(`! 画师串文件不存在：${f}`);
  }
  return (cfg.artistString || '').trim();
}
const ARTIST = loadArtistString();

const ROLE_KEEP = cfg.keepRoles || ['body', 'wear'];

/** 从本地标签库取套组的提示词（只取本体 + 服饰）；本地接口偶尔抖，重试几次 */
async function promptFromCollection(name, times = 4) {
  let last;
  for (let i = 1; i <= times; i += 1) {
    try {
      const state = await (await fetch(`${LIB}/api/state`)).json();
      const col = (state.collections || []).find((c) => c.name === name);
      if (!col) throw new Error(`标签库里没有套组「${name}」`);
      const d = await (await fetch(`${LIB}/api/collections/${col.id}`)).json();
      const tags = (d.collection.tags || []).filter((t) => !t.role || ROLE_KEEP.includes(t.role));
      return tags.map((t) => formatTag(t.name, t.set_weight ?? 1)).join(', ');
    } catch (err) {
      last = err;
      if (/没有套组/.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 800 * i));
    }
  }
  throw last;
}

function buildParams() {
  return {
    width: cfg.width || 832,
    height: cfg.height || 1216,
    scale: cfg.scale || 5,
    sampler: cfg.sampler || 'k_euler_ancestral',
    steps: cfg.steps || 28,
    // 空/非法 seed → 随机（否则永远出同一张，seed=0 是固定值）
    seed: (() => {
      const raw = cfg.seed;
      if (raw === '' || raw === null || raw === undefined) return Math.floor(Math.random() * 4294967296);
      const num = Number(raw);
      return Number.isFinite(num) ? num : Math.floor(Math.random() * 4294967296);
    })(),
    n_samples: 1,
    ucPreset: Number.isFinite(Number(cfg.ucPreset)) ? Math.max(0, Math.min(3, Number(cfg.ucPreset))) : 0,
    qualityToggle: cfg.qualityToggle !== false,
    // ⚠️ V5 不支持 SMEA：传 sm:true 会直接 500（实测）。只跑 V5 所以硬关。
    sm: false,
    sm_dyn: false,
    dynamic_thresholding: !!cfg.dynamic_thresholding,
    controlnet_strength: 1,
    legacy: false,
    add_original_image: false,
    cfg_rescale: Math.max(0, Math.min(1, Number(cfg.cfg_rescale) || 0)),
    noise_schedule: cfg.noise_schedule || 'karras',
    legacy_v3_extend: false,
  };
}

async function generate(prompt, chars = []) {
  // chars: [{ caption, uc, x, y }] —— V4/V5 的多角色分段
  // posMode: 'auto'（AI's Choice，不传坐标）| 'custom'（按 x/y 摆），对齐官网 Character Prompts
  const refs = Array.isArray(cfg.references) ? cfg.references.filter((r) => r && r.image) : [];
  const useCoords = cfg.posMode === 'custom' && chars.length > 0;
  // centers 是必填字段：省略或传空数组都会 500。
  // AI's Choice（auto）时传默认中心 (0.5,0.5)，靠 use_coords:false 让模型自由摆位。
  const withCenters = (obj, c) => ({
    ...obj,
    centers: useCoords ? [{ x: c.x ?? 0.5, y: c.y ?? 0.5 }] : [{ x: 0.5, y: 0.5 }],
  });
  const charCaptions = chars.map((c) => withCenters({ char_caption: c.caption }, c));
  // 每个角色自己的 Undesired Content（NAI 的 v4_negative_prompt 也支持 char_captions）
  const charUc = chars.map((c) => withCenters({ char_caption: c.uc || '' }, c));
  const hasCharUc = charUc.some((c) => c.char_caption);
  const body = {
    input: prompt,
    model: MODEL,
    action: 'generate',
    parameters: {
      ...buildParams(),
      negative_prompt: NEGATIVE,
      v4_prompt: {
        caption: { base_caption: prompt, char_captions: charCaptions },
        use_coords: useCoords,
        use_order: true,
      },
      v4_negative_prompt: {
        caption: { base_caption: NEGATIVE, char_captions: hasCharUc ? charUc : [] },
        use_coords: useCoords,
      },
      // 角色参考（V5 Precise Reference）。注意：V5 Full Medium 不支持，和 Vibe 不能同时用
      ...(refs.length
        ? {
            director_reference_images: refs.map((r) => r.image),
            director_reference_descriptions: refs.map((r) => ({
              caption: { base_caption: r.type || 'character', char_captions: [] },
              legacy_uc: false,
            })),
            director_reference_information_extracted: refs.map(() => 1.0),
            director_reference_strength_values: refs.map((r) => Number(r.strength) || 0.9),
            director_reference_secondary_strength_values: refs.map(() => 0.0),
          }
        : {}),
    },
  };
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const reqFile = path.join(TMP, `req-${stamp}.json`);
  const resFile = path.join(TMP, `res-${stamp}.bin`);
  const reqJson = JSON.stringify(body);
  fs.writeFileSync(reqFile, reqJson);
  let status = '0';
  // 优先自己走 CONNECT 隧道（Node 自带 OpenSSL）：这台机器上 curl.exe 的 schannel
  // 在沙箱/受限令牌下会报 SEC_E_NO_CREDENTIALS，所有 HTTPS 都是 000。
  // 隧道失败再退回 curl.exe，兼容旧环境（NAI_TRANSPORT=curl 可强制走 curl）。
  let usedTransport = false;
  if (process.env.NAI_TRANSPORT !== 'curl') {
    try {
      const res = await postJsonNoCurl(NAI_URL, { Authorization: `Bearer ${TOKEN}` }, reqJson, PROXY, 300000);
      status = String(res.status);
      fs.writeFileSync(resFile, res.body);
      usedTransport = true;
    } catch (err) {
      console.warn(`  ! 隧道传输失败（${err.message}），退回 curl`);
    }
  }
  if (!usedTransport) {
    try {
      const out = execFileSync('curl.exe', [
        '-sS', '-x', PROXY, '--max-time', '300',
        '-H', `Authorization: Bearer ${TOKEN}`,
        '-H', 'Content-Type: application/json',
        '-d', `@${reqFile}`, NAI_URL,
        '-o', resFile, '-w', '%{http_code}',
      ], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
      status = (out || '').trim();
    } catch (err) {
      throw new Error(`curl 失败：${err.message}`);
    }
  }
  const raw = fs.readFileSync(resFile);
  const cleanup = () => {
    try { fs.unlinkSync(reqFile); } catch { /* ignore */ }
    try { fs.unlinkSync(resFile); } catch { /* ignore */ }
  };
  if (Number(status) !== 200 && Number(status) !== 201) {
    let msg = raw.toString('utf8').slice(0, 300);
    try { msg = JSON.stringify(JSON.parse(msg)); } catch { /* ignore */ }
    cleanup();
    throw new Error(`HTTP ${status}: ${msg}`);
  }
  let png = null;
  if (raw.subarray(0, 4).toString('hex') === '89504e47') png = raw;
  else {
    let p = 0;
    while (p + 30 <= raw.length) {
      if (raw.readUInt32LE(p) !== 0x04034b50) { p += 1; continue; }
      const method = raw.readUInt16LE(p + 8);
      const size = raw.readUInt32LE(p + 18);
      const nameLen = raw.readUInt16LE(p + 26);
      const extraLen = raw.readUInt16LE(p + 28);
      const start = p + 30 + nameLen + extraLen;
      const data = raw.subarray(start, start + (size || raw.length - start));
      try {
        png = method === 8 ? zlib.inflateRawSync(data) : data;
        break;
      } catch { p = start + size; }
    }
  }
  cleanup();
  if (!png) throw new Error('返回里没有可用图片');
  return png;
}

/* ---------------- 主流程 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 调本地标签库（单线程服务偶尔会拒连接，重试几次） */
async function libJson(pathname, opts = {}, times = 4) {
  let last;
  for (let i = 1; i <= times; i += 1) {
    try {
      const res = await fetch(`${LIB}${pathname}`, opts);
      return await res.json();
    } catch (err) {
      last = err;
      await sleep(600 * i);
    }
  }
  throw last;
}

/** 网络偶尔会抖（代理 SSL 握手失败），重试几次 */
async function generateWithRetry(prompt, chars = [], times = 3) {
  let last;
  for (let i = 1; i <= times; i += 1) {
    try {
      return await generate(prompt, chars);
    } catch (err) {
      last = err;
      const hard = /HTTP 4\d\d/.test(err.message) && !/HTTP 429/.test(err.message);
      if (hard || i === times) break;
      console.log(`    第 ${i} 次失败，2 秒后重试…`);
      await sleep(2000 * i);
    }
  }
  throw last;
}

let subjects = cfg.subjects || [];

// --random-chars N --match 关键词：从标签库里随机挑几个角色跑
if (args.includes('--random-chars')) {
  const n = Math.max(1, Number(argVal('random-chars', 3)) || 3);
  const match = (argVal('match', '') || '').toLowerCase();
  const d = await (await fetch(`${LIB}/api/tags?category=character&limit=500`)).json();
  const pool = (d.tags || []).filter((t) => !match || t.name.toLowerCase().includes(match));
  if (!pool.length) {
    console.error(`标签库里没有匹配「${match}」的角色`);
    process.exit(1);
  }
  const picked = pool.slice().sort(() => Math.random() - 0.5).slice(0, Math.min(n, pool.length));
  const prefix = cfg.charPrefix ?? 'solo';
  subjects = picked.map((t) => ({ name: t.name, prompt: [prefix, t.name].filter(Boolean).join(', '), n: 1 }));
  console.log(`随机抽到：${picked.map((t) => t.name).join(' / ')}`);
}

if (!subjects.length) {
  console.error('配置里没有 subjects');
  process.exit(1);
}

// --only 名字：只跑指定配方（重跑失败的那张时用）
const only = argVal('only', '');
if (only) {
  subjects = subjects.filter((s) => (s.name || '').includes(only));
  if (!subjects.length) {
    console.error(`没有名字含「${only}」的配方`);
    process.exit(1);
  }
}

const outRoot = cfg.outDir || path.join('C:\\nai', '出图');
const dayDir = path.join(outRoot, new Date().toISOString().slice(0, 10));
fs.mkdirSync(dayDir, { recursive: true });

const total = subjects.reduce((a, s) => a + (s.n ?? cfg.n ?? 1), 0);
console.log(`模型 ${MODEL} · ${cfg.width || 832}x${cfg.height || 1216} · ${cfg.steps || 28} 步`);
console.log(`计划：${subjects.length} 个配方，共 ${total} 张 → ${dayDir}`);
if (DRY) console.log('（--dry 只拼提示词，不出图）\n');

let done = 0;
let failed = 0;
const made = [];
const t0 = performance.now();

for (const sub of subjects) {
  const n = sub.n ?? cfg.n ?? 1;
  let core = sub.prompt || '';
  if (sub.fromCollection) {
    try {
      const fromSet = await promptFromCollection(sub.fromCollection);
      core = [fromSet, sub.prompt].filter(Boolean).join(', ');
    } catch (err) {
      console.error(`  ! ${sub.name}: ${err.message}`);
      failed += n;
      continue;
    }
  }

  // 多角色：每个角色一段 char_caption，按 x 坐标摆位
  let chars = [];
  if (Array.isArray(sub.characters) && sub.characters.length) {
    try {
      chars = [];
      for (const ch of sub.characters) {
        const caption = ch.fromCollection
          ? await promptFromCollection(ch.fromCollection)
          : (ch.prompt || '');
        chars.push({
          caption,
          uc: ch.uc || '',
          x: ch.x ?? 0.5,
          y: ch.y ?? 0.5,
          name: ch.fromCollection || 'char',
        });
      }
    } catch (err) {
      console.error(`  ! ${sub.name}: 取角色失败 ${err.message}`);
      failed += n;
      continue;
    }
  }

  const full = [QUALITY, core, ARTIST].filter(Boolean).join(', ');
  console.log(`\n【${sub.name || sub.fromCollection || '配方'}】${n} 张，提示词 ${full.length} 字符${chars.length ? `，${chars.length} 个角色分段` : ''}`);

  if (DRY) {
    console.log(full);
    if (chars.length) {
      for (const c of chars) console.log(`  [角色 @${c.x}] ${c.caption.slice(0, 160)}${c.caption.length > 160 ? ' …' : ''}`);
    }
    console.log(`（共 ${full.length} 字符）`);
    done += n;
    continue;
  }

  for (let i = 1; i <= n; i += 1) {
    const t1 = Date.now();
    try {
      const png = await generateWithRetry(full, chars);
      const file = path.join(dayDir, `${(sub.name || 'nai').replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}-${i}.png`);
      fs.writeFileSync(file, png);
      made.push(file);
      done += 1;
      console.log(`  [${done}/${total}] ${((Date.now() - t1) / 1000).toFixed(1)}s  ${(png.length / 1024).toFixed(0)}KB  ${path.basename(file)}`);
    } catch (err) {
      failed += 1;
      console.error(`  [失败 ${i}/${n}] ${err.message}`);
      if (/HTTP 401|HTTP 403/.test(err.message)) {
        console.error('token 可能失效了，停在');
        process.exit(2);
      }
    }
  }
}

console.log(`\n完成：成功 ${done} 张，失败 ${failed} 张，用时 ${((performance.now() - t0) / 1000).toFixed(0)} 秒`);

// 自动收进标签库（必须在清元数据之前，不然就读不到提示词了）
let imported = false;
if (!DRY && done > 0 && cfg.autoImport !== false) {
  try {
    const health = await libJson('/api/health');
    if (health.ok) {
      console.log('收进标签库…');
      for (let round = 0; round < 20; round += 1) {
        const r = await libJson('/api/images/scan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ root: outRoot, max: 40 }),
        });
        if (!r.processed) break;
        if (r.added) console.log(`  新增 ${r.added} 张`);
      }
      imported = true;
      console.log('入库完成');
    } else {
      console.log('标签库接口异常，图先放着，下次扫描会收进来');
    }
  } catch (err) {
    console.log(`标签库连不上（${err.message}），图先放着，下次扫描会收进来`);
  }
}

// 清掉 PNG 里的提示词元数据（像素不动）
if (!DRY && cfg.cleanMetadata !== false && made.length) {
  if (cfg.autoImport !== false && !imported) {
    console.log('没入库成功，这次先不清元数据（否则以后就读不出提示词了）');
  } else {
    let totalChunks = 0;
    for (const f of made) {
      try {
        totalChunks += stripPngFile(f, fs);
      } catch (err) {
        console.log(`  ! 清理失败 ${path.basename(f)}：${err.message}`);
      }
    }
    if (totalChunks) {
      const left = made.reduce((a, f) => a + Math.max(0, countTextChunks(fs.readFileSync(f))), 0);
      console.log(`元数据已清理（去掉 ${totalChunks} 个文本块，残留 ${left}）`);
    } else {
      console.log('这几张本来就没有元数据');
    }
  }
}
console.log(`\n出图目录：${dayDir}`);
