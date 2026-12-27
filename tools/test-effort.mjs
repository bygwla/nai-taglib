// 临时验证脚本：确认 NAI V5 的 effort 参数放在哪、是否生效
// 判据：Medium 强制 14 步 + Euler Ancestral。请求里写 28 步，若返回图元数据是 14 步 → 生效
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'runner.json'), 'utf8'));
const TOKEN = cfg.token;
const PROXY = cfg.proxy || 'http://127.0.0.1:7897';
const URL_ = 'https://image.novelai.net/ai/generate-image';
const TMP = path.join(ROOT, 'data', 'tmp');
fs.mkdirSync(TMP, { recursive: true });

function buildBody(attempt) {
  const prompt = '1girl, solo, looking at viewer, city street, day';
  const neg = 'lowres, bad anatomy, worst quality, low quality';
  const params = {
    width: 832,
    height: 1216,
    scale: 5,
    sampler: 'k_euler_ancestral',
    steps: 28,
    seed: 0,
    n_samples: 1,
    ucPreset: 0,
    qualityToggle: true,
    sm: false,
    sm_dyn: false,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    legacy: false,
    add_original_image: false,
    cfg_rescale: 0,
    noise_schedule: 'karras',
    legacy_v3_extend: false,
    negative_prompt: neg,
    v4_prompt: { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true },
    v4_negative_prompt: { caption: { base_caption: neg, char_captions: [] } },
  };
  const base = { input: prompt, model: 'nai-diffusion-5-full', action: 'generate', parameters: params };
  if (attempt === 1) base.parameters.effort = 'medium';       // 试法 1：放进 parameters
  if (attempt === 2) base.effort = 'medium';                  // 试法 2：放顶层
  if (attempt === 3) { /* 对照组：不加任何 effort */ }
  if (attempt === 4) base.model = 'nai-diffusion-5-full-medium';      // 试法 4：模型后缀
  if (attempt === 5) base.parameters.effort_level = 'medium';         // 试法 5
  if (attempt === 6) base.parameters.effortLevel = 'medium';          // 试法 6
  return base;
}

function extractZipEntry(buf) {
  // 走中央目录（本地文件头里 compSize 常是 0，不可靠）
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
      // 从本地头算出数据起点
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const raw = buf.slice(dataStart, dataStart + compSize);
      const data = method === 0 ? raw : zlib.inflateRawSync(raw);
      return { name, data };
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function readPngComment(png) {
  // 遍历 PNG chunk 找 tEXt，键通常是 Comment
  let off = 8;
  const out = {};
  while (off < png.length - 8) {
    const len = png.readUInt32BE(off);
    const type = png.slice(off + 4, off + 8).toString('latin1');
    const data = png.slice(off + 8, off + 8 + len);
    if (type === 'tEXt' || type === 'iTXt') {
      const s = data.toString('utf8');
      const idx = s.indexOf('\u0000');
      const key = idx >= 0 ? s.slice(0, idx) : 'text';
      const val = idx >= 0 ? s.slice(idx + 1) : s;
      out[key] = val;
    }
    if (type === 'IEND') break;
    off += 12 + len;
  }
  return out;
}

function run(attempt, label) {
  const body = buildBody(attempt);
  const stamp = `${attempt}-${Date.now()}`;
  const req = path.join(TMP, `eff-req-${stamp}.json`);
  const res = path.join(TMP, `eff-res-${stamp}.bin`);
  fs.writeFileSync(req, JSON.stringify(body));
  let status = '';
  try {
    status = execFileSync('curl.exe', [
      '-sS', '-x', PROXY, '--max-time', '200',
      '-H', `Authorization: Bearer ${TOKEN}`,
      '-H', 'Content-Type: application/json',
      '-d', `@${req}`, URL_, '-o', res, '-w', '%{http_code}',
    ], { encoding: 'utf8' }).trim();
  } catch (e) {
    return { label, error: `curl: ${e.message}` };
  }
  const raw = fs.readFileSync(res);
  try { fs.unlinkSync(req); } catch {}
  try { fs.unlinkSync(res); } catch {}
  if (Number(status) !== 200 && Number(status) !== 201) {
    return { label, status, body: raw.toString('utf8').slice(0, 300) };
  }
  const entry = extractZipEntry(raw);
  if (!entry) return { label, status, error: 'zip 解析失败' };
  const texts = readPngComment(entry.data);
  let meta = null;
  try { meta = JSON.parse(texts.Comment || texts.comment || 'null'); } catch {}
  return {
    label,
    status,
    file: entry.name,
    pngBytes: entry.data.length,
    steps: meta?.steps ?? meta?.request?.steps,
    sampler: meta?.sampler ?? meta?.request?.sampler,
    model: meta?.model ?? meta?.software,
    effort: meta?.effort ?? meta?.request?.effort,
    metaKeys: meta ? Object.keys(meta).slice(0, 12) : [],
  };
}

const which = process.argv[2] ? Number(process.argv[2]) : 1;
const labels = { 1: 'parameters.effort', 2: '顶层 effort', 3: 'parameters.use_effort' };
const r = run(which, labels[which]);
console.log(JSON.stringify(r, null, 2));
