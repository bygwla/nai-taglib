/**
 * 自测脚本：node test/smoke.mjs [baseUrl]
 * 覆盖：解析 / 自动分类 / 入库 / 检索 / 套组 / 导出 / PNG 元数据（普通 + Stealth 隐写）
 */
import zlib from 'node:zlib';

const BASE = process.argv[2] || 'http://127.0.0.1:7788';
let pass = 0;
let fail = 0;

function ok(cond, label, extra) {
  if (cond) { pass += 1; console.log(`  ✔ ${label}`); }
  else { fail += 1; console.log(`  ✘ ${label}${extra ? ' — ' + extra : ''}`); }
}

async function api(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text.slice(0, 200)}`);
  return json;
}

/* ---------------- 造 PNG ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}
function textChunk(keyword, value) {
  return chunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]));
}

function makePng({ comment, stealthPayload, width = 64, height = 32, channels = 3 } = {}) {
  const colorType = channels === 4 ? 6 : 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < stride; x += 1) raw[y * (stride + 1) + 1 + x] = (x * 7 + y * 13) % 256;
    if (channels === 4) {
      for (let x = 0; x < width; x += 1) raw[y * (stride + 1) + 1 + x * 4 + 3] = 255;
    }
  }

  if (stealthPayload) {
    const payload = zlib.deflateSync(Buffer.from(stealthPayload, 'utf8'));
    const bits = [];
    for (const byte of payload) for (let i = 0; i < 8; i += 1) bits.push((byte >> i) & 1);
    let idx = 0;
    outer: for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (idx >= bits.length) break outer;
        const p = y * (stride + 1) + 1 + x * 4 + 3;
        raw[p] = (raw[p] & 0xfe) | bits[idx];
        idx += 1;
      }
    }
    if (idx < bits.length) throw new Error('画布太小，隐写数据放不下');
  }

  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (comment) parts.push(textChunk('Comment', comment), textChunk('Software', 'NovelAI'));
  parts.push(chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

/* ---------------- 用例 ---------------- */
const PROMPT = [
  'masterpiece, best quality, very awa, 1girl, solo, {{long hair}}, (blue eyes:1.3)',
  'hatsune_miku \\(cosplay\\), {{black dress}}, white thighhighs, sitting, from above',
  'night sky, city, neon lights, lens flare, {{depth of field}}, {{looking at viewer}}',
  'Negative prompt: worst quality, low quality, bad anatomy, watermark, signature',
  'Steps: 28, Sampler: k_euler_ancestral, CFG scale: 5, Seed: 12345, Size: 832x1216',
].join(',\n').replace('Neg', '\nNeg');

console.log(`\n== 目标服务：${BASE} ==\n`);

console.log('[1] /api/parse 解析 + 自动分类');
const parsed = await api('/api/parse', { method: 'POST', body: JSON.stringify({ text: PROMPT }) });
ok(parsed.items.length >= 15, `解析出 ${parsed.items.length} 个 tag`, JSON.stringify(parsed.items.map((i) => i.name)));
const byName = Object.fromEntries(parsed.items.map((i) => [i.name, i]));
ok(byName['masterpiece']?.category === 'quality', 'masterpiece → 质量词');
ok(byName['1girl']?.category === 'subject', '1girl → 主体人数');
ok(byName['long hair']?.category === 'appearance', 'long hair → 外貌');
ok(byName['long hair']?.weight === 1.1025, '{{long hair}} 权重 1.1025', String(byName['long hair']?.weight));
ok(byName['blue eyes']?.weight === 1.3, '(blue eyes:1.3) 权重 1.3');
ok(byName['black dress']?.category === 'clothing', 'black dress → 服装');
ok(byName['sitting']?.category === 'pose', 'sitting → 姿势');
ok(byName['from above']?.category === 'camera', 'from above → 构图');
ok(byName['neon lights']?.category === 'lighting', 'neon lights → 光照');
ok(byName['night sky']?.category === 'background', 'night sky → 场景');
ok(byName['worst quality']?.category === 'negative', '负面段 worst quality → 负面词');
ok(parsed.params.length === 5, `尾部参数识别 ${parsed.params.length} 条`, JSON.stringify(parsed.params));

console.log('[2] /api/tags 入库（合并幂等）');
const first = await api('/api/tags', { method: 'POST', body: JSON.stringify({ tags: parsed.items.map((i) => ({ name: i.name, weight: i.weight, category: i.category })), source: 'test' }) });
ok(first.added + first.updated === 23, `入库：新增 ${first.added} + 合并 ${first.updated} = 23`);
const second = await api('/api/tags', { method: 'POST', body: JSON.stringify({ tags: parsed.items.map((i) => ({ name: i.name, weight: i.weight, category: i.category })), source: 'test' }) });
ok(second.added === 0, `重复导入不再新增（added=${second.added}, updated=${second.updated}）`);

console.log('[3] 检索 / 分类计数');
const all = await api('/api/tags?limit=1000');
ok(all.tags.length >= 20, `库里共 ${all.tags.length} 个 tag`);
const search = await api('/api/tags?q=' + encodeURIComponent('hair'));
ok(search.tags.some((t) => t.name === 'long hair'), '搜索 hair 命中 long hair');
const byCat = await api('/api/tags?category=clothing');
ok(byCat.tags.length > 0 && byCat.tags.every((t) => t.category === 'clothing'), `按服装分类过滤 ${byCat.tags.length} 个`);
ok((all.counts.all || 0) >= 15, `分类计数总和 ${all.counts.all}`);

console.log('[4] 套组');
const col = await api('/api/collections', { method: 'POST', body: JSON.stringify({ name: '自测套组', tagIds: all.tags.slice(0, 4).map((t) => ({ id: t.id, weight: 1.2 })) }) });
ok(col.collection.tags.length === 4, `套组保存 ${col.collection.tags.length} 个 tag`);
const colGet = await api(`/api/collections/${col.collection.id}`);
ok(colGet.collection.tags[0].set_weight === 1.2, '套组内权重保存正确');

console.log('[5] 导出');
const csvRes = await fetch(`${BASE}/api/export?format=csv`);
const csvText = await csvRes.text();
ok(csvRes.headers.get('content-type').includes('csv') && csvText.split('\n').length >= 5, 'CSV 导出');
const jsonRes = await fetch(`${BASE}/api/export?format=json`);
const exported = await jsonRes.json();
ok(Array.isArray(exported.tags) && exported.tags.length >= 15, `JSON 导出含 ${exported.tags.length} 个 tag`);

console.log('[6] 图片提取（普通 PNG + Comment）');
const naiJson = JSON.stringify({ prompt: 'masterpiece, 1girl, silver hair, red eyes, kimono, standing, cherry blossoms', uc: 'worst quality, bad anatomy', steps: 28, sampler: 'k_euler_ancestral', seed: 998877, scale: 5, width: 832, height: 1216, software: 'NovelAI' });
const png = makePng({ comment: naiJson, channels: 3 });
const img = await api('/api/image', { method: 'POST', body: JSON.stringify({ dataUrl: 'data:image/png;base64,' + png.toString('base64') }) });
ok(img.items.length === 9, `提取到 ${img.items.length} 个 tag`, JSON.stringify(img.items.map((i) => i.name)));
ok(img.meta.seed === 998877 && img.meta.steps === 28, `图片参数 seed=${img.meta.seed} steps=${img.meta.steps}`);
ok(img.items.find((i) => i.name === 'silver hair')?.category === 'appearance', 'silver hair → 外貌');

console.log('[7] 图片提取（Stealth 隐写：数据藏在 alpha 最低位）');
const stealthJson = JSON.stringify({ prompt: 'best quality, 1girl, twintails, mecha, underwater, dramatic lighting', uc: 'low quality', steps: 30, seed: 424242 });
const stealthPng = makePng({ comment: '{"prompt":"","uc":"","steps":0,"software":"NovelAI"}', stealthPayload: stealthJson, channels: 4, width: 256, height: 64 });
const img2 = await api('/api/image', { method: 'POST', body: JSON.stringify({ dataUrl: 'data:image/png;base64,' + stealthPng.toString('base64') }) });
ok(img2.meta.stealth === true, 'stealth 通道被识别');
ok(img2.items.some((i) => i.name === 'twintails'), '隐写里的 twintails 解析出来了', JSON.stringify(img2.items.map((i) => i.name)));
ok(img2.meta.seed === 424242, '隐写参数 seed 正确');

console.log('[8] 自定义规则优先于内置词库');
await api('/api/tags', { method: 'POST', body: JSON.stringify({ tags: [{ name: 'twintails' }] }) });
const twin = (await api('/api/tags?q=twintails')).tags[0];
ok(Boolean(twin), '先找到 twintails 这个 tag');
const ruleRes = await api('/api/rules', { method: 'POST', body: JSON.stringify({ keyword: 'twintails', category: 'clothing' }) });
const ruleId = ruleRes.rules.find((r) => r.keyword === 'twintails')?.id;
const r2 = await api('/api/tags/reclassify', { method: 'POST', body: JSON.stringify({ ids: [twin.id] }) });
const after = (await api('/api/tags?q=twintails')).tags[0];
ok(after.category === 'clothing', `规则生效：twintails 现在是 ${after.category}（改动 ${r2.changed}）`);
if (ruleId) await fetch(`${BASE}/api/rules/${ruleId}`, { method: 'DELETE' });
await api('/api/tags/reclassify', { method: 'POST', body: JSON.stringify({ ids: [twin.id] }) });

console.log('[9] 权重拼装');
const built = await api('/api/build', { method: 'POST', body: JSON.stringify({ tags: [{ name: 'a b', weight: 1.25 }, { name: 'c (d)', weight: 1 }] }) });
ok(built.prompt === '(a b:1.25), c \\(d\\)', `拼装结果：${built.prompt}`);

console.log(`\n== 通过 ${pass} 项，失败 ${fail} 项 ==\n`);
process.exit(fail ? 1 : 0);
