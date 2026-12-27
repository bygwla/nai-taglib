/**
 * NovelAI 出图（走系统代理 + curl，零依赖）
 * 测一张：node tools/nai-gen.mjs --test
 * 正式：  node tools/nai-gen.mjs --prompt "..." [--n 1] [--out 目录]
 *
 * 环境变量：NAI_TOKEN（必填）、NAI_PROXY（默认 http://127.0.0.1:7897）、NAI_MODEL、NAI_URL
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const TMP = path.join(ROOT, 'data', 'tmp');
fs.mkdirSync(TMP, { recursive: true });

const TOKEN = process.env.NAI_TOKEN || '';
const PROXY = process.env.NAI_PROXY || 'http://127.0.0.1:7897';
const MODEL = process.env.NAI_MODEL || 'nai-diffusion-4-5-full';
const NAI_URL = process.env.NAI_URL || 'https://image.novelai.net/ai/generate-image';
if (!TOKEN) {
  console.error('缺 NAI_TOKEN 环境变量');
  process.exit(1);
}

const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const NEGATIVE = process.env.NAI_NEGATIVE
  || 'lowres, bad anatomy, bad hands, worst quality, low quality, bad quality, watermark, signature, username, artist name, jpeg artifacts, extra digits, fewer digits, cropped, displeasing';

function buildBody(prompt, { width = 832, height = 1216, steps = 28, scale = 5, sampler = 'k_euler_ancestral' } = {}) {
  return {
    input: prompt,
    model: MODEL,
    action: 'generate',
    parameters: {
      width,
      height,
      scale,
      sampler,
      steps,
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
      negative_prompt: NEGATIVE,
      v4_prompt: { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true },
      v4_negative_prompt: { caption: { base_caption: NEGATIVE, char_captions: [] } },
    },
  };
}

function callApi(body, tag = 'out') {
  const reqFile = path.join(TMP, `req-${tag}.json`);
  const resFile = path.join(TMP, `res-${tag}.bin`);
  fs.writeFileSync(reqFile, JSON.stringify(body));
  let status = '0';
  try {
    const out = execFileSync('curl.exe', [
      '-sS',
      '-x', PROXY,
      '--max-time', '300',
      '-H', `Authorization: Bearer ${TOKEN}`,
      '-H', 'Content-Type: application/json',
      '-d', `@${reqFile}`,
      NAI_URL,
      '-o', resFile,
      '-w', '%{http_code}',
    ], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
    status = (out || '').trim();
  } catch (err) {
    throw new Error(`curl 失败：${err.message}`);
  }
  return { status: Number(status), file: resFile, reqFile };
}

/** 从 NAI 返回的 zip 里抠出第一张 png */
function extractPng(zipBuf) {
  let p = 0;
  while (p + 30 <= zipBuf.length) {
    if (zipBuf.readUInt32LE(p) !== 0x04034b50) { p += 1; continue; }
    const method = zipBuf.readUInt16LE(p + 8);
    const compSize = zipBuf.readUInt32LE(p + 18);
    const nameLen = zipBuf.readUInt16LE(p + 26);
    const extraLen = zipBuf.readUInt16LE(p + 28);
    const dataStart = p + 30 + nameLen + extraLen;
    const data = zipBuf.subarray(dataStart, dataStart + (compSize || zipBuf.length - dataStart));
    try {
      if (method === 0) return { name: 'raw', data };
      if (method === 8) return { name: 'deflate', data: zlib.inflateRawSync(data) };
    } catch {
      /* 换下一个候选 */
    }
    p = dataStart + compSize;
  }
  return null;
}

async function generate(prompt, opts = {}) {
  const body = buildBody(prompt, opts);
  const { status, file, reqFile } = callApi(body, String(Date.now()));
  const raw = fs.readFileSync(file);
  if (status !== 200 && status !== 201) {
    let msg = raw.toString('utf8').slice(0, 400);
    try { msg = JSON.stringify(JSON.parse(msg)); } catch { /* ignore */ }
    throw new Error(`HTTP ${status}: ${msg}`);
  }
  const head = raw.subarray(0, 4).toString('hex');
  let png;
  if (head === '89504e47') png = raw;
  else {
    const hit = extractPng(raw);
    if (!hit) throw new Error(`返回既不是 PNG 也解不开（前 80 字节 ${raw.subarray(0, 80).toString('hex')}）`);
    png = hit.data;
  }
  try { fs.unlinkSync(file); } catch { /* ignore */ }
  try { fs.unlinkSync(reqFile); } catch { /* ignore */ }
  return png;
}

const isTest = args.includes('--test');
if (args.length || process.env.NAI_RUN === '1') {
  const prompt = argVal('prompt', isTest ? 'masterpiece, best quality, 1girl, solo, white hair, blue eyes, simple background' : '');
  const count = Number(argVal('n', 1));
  const outDir = argVal('out', path.join('C:\\nai', '出图', new Date().toISOString().slice(0, 10)));
  if (prompt) {
    fs.mkdirSync(outDir, { recursive: true });
    console.log(`模型 ${MODEL} | 代理 ${PROXY} | ${count} 张 -> ${outDir}`);
    for (let i = 1; i <= count; i += 1) {
      const t0 = Date.now();
      try {
        const png = await generate(prompt, isTest ? { width: 512, height: 768 } : {});
        const file = path.join(outDir, `nai-${Date.now()}-${i}.png`);
        fs.writeFileSync(file, png);
        console.log(`  [OK] ${i}/${count}  ${((Date.now() - t0) / 1000).toFixed(1)}s  ${(png.length / 1024).toFixed(0)}KB  ${path.basename(file)}`);
      } catch (err) {
        console.error(`  [NG] ${i}/${count}  ${err.message}`);
        if (isTest) process.exit(1);
      }
    }
  }
}
