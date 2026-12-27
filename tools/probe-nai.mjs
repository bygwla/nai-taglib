// 探测 NAI 的 img2img / upscale / enhance 是否可用、参数怎么传
// 用法：node tools/probe-nai.mjs img2img [图片路径]
//      node tools/probe-nai.mjs upscale [图片路径]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'runner.json'), 'utf8'));
const TOKEN = cfg.token;
const PROXY = cfg.proxy || 'http://127.0.0.1:7897';
const NAI_URL = 'https://image.novelai.net/ai/generate-image';
const TMP = path.join(ROOT, 'data', 'tmp');
fs.mkdirSync(TMP, { recursive: true });

function extractZipEntry(buf) {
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
      const data = method === 0 ? raw : zlib.inflateRawSync(raw);
      return { name, data };
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function readPngText(png) {
  let off = 8;
  const out = {};
  while (off < png.length - 8) {
    const len = png.readUInt32BE(off);
    const type = png.slice(off + 4, off + 8).toString('latin1');
    const data = png.slice(off + 8, off + 8 + len);
    if (type === 'tEXt') {
      const s = data.toString('utf8');
      const i = s.indexOf('\u0000');
      if (i > 0) out[s.slice(0, i)] = s.slice(i + 1);
    }
    if (type === 'IEND') break;
    off += 12 + len;
  }
  return out;
}

function pngDim(buf) {
  // IHDR: 8 字节签名 + 4 len + 4 type + width(4) height(4)
  if (buf.length < 24) return { w: 0, h: 0 };
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function post(url, body) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const req = path.join(TMP, `p-req-${stamp}.json`);
  const res = path.join(TMP, `p-res-${stamp}.bin`);
  fs.writeFileSync(req, JSON.stringify(body));
  let status = '';
  try {
    status = execFileSync('curl.exe', [
      '-sS', '-x', PROXY, '--max-time', '300',
      '-H', `Authorization: Bearer ${TOKEN}`,
      '-H', 'Content-Type: application/json',
      '-d', `@${req}`, url, '-o', res, '-w', '%{http_code}',
    ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim();
  } catch (e) {
    fs.rmSync(req, { force: true });
    return { error: `curl: ${e.message}` };
  }
  const raw = fs.readFileSync(res);
  fs.rmSync(req, { force: true });
  fs.rmSync(res, { force: true });
  return { status, raw };
}

const mode = process.argv[2] || 'img2img';
const imgPath = process.argv[3] || 'C:\\nai\\出图\\2026-10-27\\自定义-1793076100925-1.png';
if (!fs.existsSync(imgPath)) { console.error('图片不存在:', imgPath); process.exit(1); }
const src = fs.readFileSync(imgPath);
const dim = pngDim(src);
const b64 = src.toString('base64');
console.log(`输入图: ${path.basename(imgPath)} ${dim.w}x${dim.h} ${(src.length / 1024) | 0}KB → base64 ${(b64.length / 1024) | 0}KB`);

// 按目标尺寸等比缩（img2img 要求输入尺寸与目标一致）
const targetW = 832;
const targetH = Math.round((dim.h / dim.w) * targetW / 64) * 64;
console.log(`目标尺寸: ${targetW}x${targetH}`);

let url = NAI_URL;
let body;
if (mode === 'img2img') {
  body = {
    input: '1girl, solo, city street, day',
    model: 'nai-diffusion-5-full',
    action: 'img2img',
    parameters: {
      width: targetW,
      height: targetH,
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
      add_original_image: true,
      cfg_rescale: 0,
      noise_schedule: 'karras',
      legacy_v3_extend: false,
      negative_prompt: 'lowres, bad anatomy, worst quality, low quality',
      image: b64,
      strength: 0.5,
      noise: 0,
      extra_noise_seed: 0,
      v4_prompt: {
        caption: { base_caption: '1girl, solo, city street, day', char_captions: [] },
        use_coords: false,
        use_order: true,
      },
      v4_negative_prompt: {
        caption: { base_caption: 'lowres, bad anatomy, worst quality, low quality', char_captions: [] },
      },
    },
  };
} else if (mode === 'augment' || mode === 'enhance') {
  // Director Tools：POST /ai/augment-image，req_type=upscale|declutter|colorize|lineart|emotion|bg-removal
  url = 'https://image.novelai.net/ai/augment-image';
  const reqType = mode === 'enhance' ? 'upscale' : 'upscale';
  const w = 2048;
  const h = Math.round((dim.h / dim.w) * w / 64) * 64;
  console.log(`augment 目标: ${w}x${h} req_type=${reqType}`);
  body = {
    req_type: reqType,
    use_new_shared_trial: true,
    width: w,
    height: h,
    image: b64,
    ai_assist: false,
  };
} else if (mode === 'upscale') {
  // action=upscale 存在，但分辨率上限 1536x2048，按 1.5 倍并夹到上限内
  const scaleUp = 1.5;
  let w = Math.round((dim.w * scaleUp) / 64) * 64;
  let h = Math.round((dim.h * scaleUp) / 64) * 64;
  if (w > 1536 && h > 2048) { w = 1536; h = 2048; }
  if (w > 1536) { const k = 1536 / w; w = 1536; h = Math.round((h * k) / 64) * 64; }
  if (h > 2048) { const k = 2048 / h; h = 2048; w = Math.round((w * k) / 64) * 64; }
  console.log(`放大目标: ${w}x${h}`);
  body = {
    input: '',
    model: 'nai-diffusion-5-full',
    action: 'upscale',
    parameters: {
      width: w,
      height: h,
      scale: 5,
      sampler: 'k_euler_ancestral',
      steps: 28,
      n_samples: 1,
      ucPreset: 0,
      qualityToggle: true,
      image: b64,
      strength: 0.5,
      noise: 0,
      v4_prompt: { caption: { base_caption: '', char_captions: [] }, use_coords: false, use_order: true },
      v4_negative_prompt: { caption: { base_caption: '', char_captions: [] } },
    },
  };
}

console.log(`模式 ${mode} 请求中…`);
const r = post(url, body);
if (r.error) { console.log(JSON.stringify(r)); process.exit(1); }
console.log('HTTP', r.status, '字节', r.raw.length);
if (Number(r.status) !== 200 && Number(r.status) !== 201) {
  console.log('响应:', r.raw.toString('utf8').slice(0, 400));
  process.exit(0);
}
const entry = extractZipEntry(r.raw);
if (!entry) { console.log('zip 解析失败'); process.exit(0); }
const outDim = pngDim(entry.data);
const texts = readPngText(entry.data);
let meta = null;
try { meta = JSON.parse(texts.Comment || 'null'); } catch {}
console.log(JSON.stringify({
  file: entry.name,
  outSize: `${outDim.w}x${outDim.h}`,
  steps: meta?.steps,
  sampler: meta?.sampler,
  strength: meta?.strength,
  action: meta?.request_type ?? meta?.action,
}, null, 2));
