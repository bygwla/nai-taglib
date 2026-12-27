/**
 * PNG 内嵌元数据提取（NovelAI 出图 → tag）
 *
 * 支持：
 *   - tEXt / zTXt / iTXt 三个文本块（NAI 的 Comment / Description，A1111 的 parameters）
 *   - Comment 里是 JSON（NAI）或纯提示词字符串（其它工具）
 *   - Stealth PNG Info（NAI 隐藏信息，数据藏在 alpha 通道最低位）：暴力找回 zlib 流
 */
import zlib from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readChunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('不是 PNG 文件');
  const chunks = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const start = p + 8;
    const end = start + len;
    if (end + 4 > buf.length) break;
    chunks.push({ type, data: buf.subarray(start, end) });
    p = end + 4;
    if (type === 'IEND') break;
  }
  return chunks;
}

function decodeLatin1(b) {
  return b.toString('latin1');
}

function readTextChunks(chunks) {
  const out = {};
  for (const c of chunks) {
    try {
      if (c.type === 'tEXt') {
        const i = c.data.indexOf(0);
        if (i < 0) continue;
        out[c.data.toString('latin1', 0, i)] = decodeLatin1(c.data.subarray(i + 1));
      } else if (c.type === 'zTXt') {
        const i = c.data.indexOf(0);
        if (i < 0) continue;
        const keyword = c.data.toString('latin1', 0, i);
        const rest = c.data.subarray(i + 1);
        if (rest[0] !== 0) continue;
        out[keyword] = zlib.inflateSync(rest.subarray(1)).toString('utf8');
      } else if (c.type === 'iTXt') {
        const i = c.data.indexOf(0);
        if (i < 0) continue;
        const keyword = c.data.toString('latin1', 0, i);
        let p = i + 1;
        const compressed = c.data[p++] === 1;
        p += 1; // compression method
        const langEnd = c.data.indexOf(0, p);
        p = langEnd + 1;
        const transEnd = c.data.indexOf(0, p);
        p = transEnd + 1;
        const payload = c.data.subarray(p);
        out[keyword] = compressed ? zlib.inflateSync(payload).toString('utf8') : payload.toString('utf8');
      }
    } catch {
      /* 单个块坏了不影响其它 */
    }
  }
  return out;
}

function tryJson(text) {
  const s = String(text || '').trim();
  if (!s || (s[0] !== '{' && s[0] !== '[')) return null;
  try {
    return JSON.parse(s);
  } catch {
    try {
      return JSON.parse(s.replace(/,\s*}$/, '}'));
    } catch {
      return null;
    }
  }
}

function fromJson(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) return null;

  let prompt = obj.prompt ?? obj.Prompt ?? obj.description ?? obj.Description ?? '';
  let negative = obj.uc ?? obj.negative_prompt ?? obj.negativePrompt ?? obj.NegativePrompt ?? '';

  // NovelAI V4 系列：主提示词在 v4_prompt.caption 里
  const v4 = obj.v4_prompt?.caption;
  if (!prompt && v4?.base_caption) prompt = v4.base_caption;
  const v4neg = obj.v4_negative_prompt?.caption;
  if (!negative && v4neg?.base_caption) negative = v4neg.base_caption;

  // 多角色提示词也一并收下，方便提取 tag
  const chars = (v4?.char_captions || []).map((c) => c?.char_caption).filter(Boolean);
  if (chars.length) prompt = [prompt, ...chars].filter(Boolean).join(', ');

  const meta = {};
  for (const key of ['steps', 'sampler', 'seed', 'scale', 'cfg_scale', 'width', 'height', 'noise_schedule', 'model', 'software']) {
    if (obj[key] !== undefined) meta[key] = obj[key];
  }
  if (chars.length) meta.characterPrompts = chars.length;
  if (!prompt && !negative) return null;
  return { prompt: String(prompt || ''), negative: String(negative || ''), meta };
}

/** 从 alpha 通道最低位里暴力找可用载荷（应对 Stealth PNG Info） */
export function decodeStealth(chunks) {
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  if (!ihdr) return null;
  const width = ihdr.data.readUInt32BE(0);
  const height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const interlace = ihdr.data[12];
  if (bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4 : colorType === 4 ? 2 : 0;
  if (!channels) return null;

  let idat;
  try {
    idat = zlib.inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  } catch {
    return null;
  }
  const stride = width * channels + 1;
  const total = Math.min(height, Math.floor(idat.length / stride));
  const alphaOffset = channels - 1;
  const nPixels = total * width;
  if (nPixels < 64) return null;

  for (const msbFirst of [false, true]) {
    const bytes = Buffer.alloc(Math.floor(nPixels / 8));
    for (let i = 0; i < nPixels; i += 1) {
      const row = Math.floor(i / width);
      const col = i % width;
      const idx = row * stride + 1 + col * channels + alphaOffset;
      const bit = idat[idx] & 1;
      const byteIdx = i >> 3;
      const bitPos = msbFirst ? 7 - (i & 7) : i & 7;
      bytes[byteIdx] |= bit << bitPos;
    }
    const found = scanForPayload(bytes);
    if (found) return found;
  }
  return null;
}

function scanForPayload(bytes) {
  const LIMIT = Math.min(bytes.length - 8, 64 * 1024);
  let attempts = 0;
  for (let i = 0; i < LIMIT; i += 1) {
    const b0 = bytes[i];
    if (b0 === 0x78 && (bytes[i + 1] === 0x01 || bytes[i + 1] === 0x5e || bytes[i + 1] === 0x9c || bytes[i + 1] === 0xda)) {
      attempts += 1;
      if (attempts > 24) break;
      try {
        const out = zlib.inflateSync(bytes.subarray(i), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
        const text = out.toString('utf8');
        const obj = tryJson(text) || tryJson(text.replace(/\0+$/, ''));
        if (obj) {
          const parsed = fromJson(obj);
          if (parsed) return { ...parsed, stealth: true };
        }
      } catch {
        /* 继续找下一个候选 */
      }
    } else if (b0 === 0x7b && bytes[i + 1] === 0x22) {
      // 未压缩 JSON 的情形
      try {
        const text = bytes.subarray(i).toString('utf8').replace(/\0+$/, '');
        const end = text.lastIndexOf('}');
        if (end > 2) {
          const obj = tryJson(text.slice(0, end + 1));
          const parsed = obj && fromJson(obj);
          if (parsed) return { ...parsed, stealth: true };
        }
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

/**
 * @param {Buffer} buf PNG 原始字节
 * @returns {{prompt: string, negative: string, meta: object, software: string, stealth: boolean, chunks: string[]}}
 */
export function extractFromPng(buf) {
  const chunks = readChunks(buf);
  const text = readTextChunks(chunks);
  const lowerMap = {};
  for (const [k, v] of Object.entries(text)) lowerMap[k.toLowerCase()] = v;

  const software = lowerMap.software || '';
  let result = null;

  const candidates = [
    'comment',
    'description',
    'parameters',
    'prompt',
    'novelai',
    'sd-metadata',
    'invokeai_metadata',
    'dream',
  ];
  for (const key of candidates) {
    const raw = lowerMap[key];
    if (!raw) continue;
    const obj = tryJson(raw);
    if (obj) {
      const parsed = fromJson(obj);
      if (parsed) { result = parsed; break; }
      continue; // 是个 JSON 但没有提示词 → 继续找，最后再走隐写通道
    }
    if (/[a-z]/i.test(raw) && raw.trim().length > 2) {
      result = { prompt: raw, negative: '', meta: {} };
      break;
    }
  }

  if (!result) {
    // 只有明确是 NovelAI 出的图（或有占位 JSON）才值得去翻 alpha 隐写，否则太慢
    const looksNovelAI = /novelai/i.test(software) || Boolean(lowerMap.comment) || Boolean(lowerMap.description);
    if (looksNovelAI) {
      const stealth = decodeStealth(chunks);
      if (stealth) result = stealth;
    }
  }

  if (!result) {
    throw new Error(
      '这张图里没找到提示词。可能原因：图片被平台压缩/转存过，或出图时是普通图（无元数据）。请直接在 NAI 里「保存为 PNG」再拖进来。',
    );
  }

  return {
    prompt: result.prompt || '',
    negative: result.negative || '',
    meta: result.meta || {},
    software: software || result.meta?.software || '',
    stealth: Boolean(result.stealth),
    chunks: Object.keys(text),
  };
}
