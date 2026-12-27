/**
 * NovelAI 提示词解析 / 格式化核心
 *
 * 支持的权重语法：
 *   {tag}        权重 ×1.05（可嵌套，{} 层层叠加）
 *   [tag]        权重 ×0.95（可嵌套）
 *   (tag:1.35)   显式数值权重
 *   (tag)        无数字时按 ×1.05 处理（NAI 常见习惯写法）
 *   \( \)        字面括号（反斜杠转义，不参与权重语法）
 */

const OPENERS = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = new Set([')', ']', '}']);

/** 括号是否配平（考虑反斜杠转义） */
export function isBalanced(text) {
  const stack = [];
  let escaped = false;
  for (const ch of text) {
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (OPENERS[ch]) { stack.push(OPENERS[ch]); continue; }
    if (CLOSERS.has(ch)) {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0 && !escaped;
}

/** 找出顶层（不在括号内）的冒号位置，返回最后一个的下标，没有则 -1 */
function lastTopLevelColon(text) {
  const stack = [];
  let escaped = false;
  let idx = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (OPENERS[ch]) { stack.push(OPENERS[ch]); continue; }
    if (CLOSERS.has(ch)) { if (stack.length) stack.pop(); continue; }
    if (ch === ':' && stack.length === 0) idx = i;
  }
  return idx;
}

/** 按顶层逗号 / 换行 / 中文标点切分提示词 */
export function splitTopLevel(text) {
  const out = [];
  let buf = '';
  const stack = [];
  let escaped = false;
  for (const ch of text) {
    if (escaped) { buf += ch; escaped = false; continue; }
    if (ch === '\\') { buf += ch; escaped = true; continue; }
    if (OPENERS[ch]) { stack.push(OPENERS[ch]); buf += ch; continue; }
    if (CLOSERS.has(ch)) { if (stack.length && stack[stack.length - 1] === ch) stack.pop(); buf += ch; continue; }
    if ((ch === ',' || ch === '，' || ch === '、' || ch === '；' || ch === ';' || ch === '|' || ch === '\n' || ch === '\r') && stack.length === 0) {
      out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out;
}

export function round4(n) {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

const ARTICLES = new Set(['this', 'the', 'a', 'an', 'it', 'they', 'she', 'he', 'we', 'you', 'i', 'her', 'his', 'their', 'that', 'these', 'those', 'there']);

/** 判断一段文本是不是"人写的描述句"而不是 tag（NAI V4 的图片里常混进作文） */
export function isProse(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (s.length > 110) return true;
  const words = s.split(/\s+/);
  if (words.length >= 8) return true;
  if (words.length >= 5 && ARTICLES.has(words[0].toLowerCase())) return true;
  // "Her large" / "She has fluffy" 这种句子碎片
  if (words.length <= 6 && ARTICLES.has(words[0].toLowerCase()) && /^\p{L}+$/u.test(words[0])) return true;
  if (/[.;!?]/.test(s) && words.length >= 5) return true;
  return false;
}

/** 开头/结尾括号数量不匹配时（"[a]]"），削到能配上的样子 */
export function trimUnbalanced(s) {
  let out = String(s || '').trim();
  for (let i = 0; i < 12; i += 1) {
    if (isBalanced(out)) return out;
    if (/[\]\}]$/.test(out)) {
      out = out.slice(0, -1).trimEnd();
      continue;
    }
    if (/^[\[\{]/.test(out)) {
      out = out.slice(1).trimStart();
      continue;
    }
    return out;
  }
  return out;
}

/** 解析单个 tag 片段 → { name, weight, syntax } */
export function parseSegment(raw) {
  let s = String(raw ?? '').trim();
  s = s.replace(/^[,;]+|[,;]+$/g, '').trim();
  if (!s) return null;
  if (/^[-–—_=*#~.\s]+$/.test(s)) return null;

  let weight = 1;
  const syntax = [];

  // 尾部孤立的 ::（例如 [[artist:xxx]]:: ）
  s = s.replace(/\s*::\s*$/, '').trim();
  // markdown 星号 / 字面量的 \n（提示词里常出现 "\\nfront view"）
  s = s.replace(/^\*+|\*+$/g, '').trim();
  s = s.replace(/\\+n/g, ' ').trim();
  // 前导冒号 + 空格（": {{class room}}"）
  s = s.replace(/^:\s+/, '').trim();
  s = trimUnbalanced(s);

  // 前导 ::（例如 ::0.5:: magical girl）
  if (s.startsWith('::')) {
    s = s.slice(2).trim();
    syntax.push('w::');
  }

  // NovelAI V4 语法： 0.85::tag / 0.85::tag:: / -1::tag
  const v4 = s.match(/^([-+]?[0-9]*\.?[0-9]+)\s*::\s*([\s\S]+)$/);
  if (v4) {
    weight *= parseFloat(v4[1]);
    syntax.push('w::');
    s = v4[2].trim();
  }

  // 外层 {} / [] / () 修饰符（逐层剥离，支持 ((a,b)) 这种套娃）
  for (let guard = 0; guard < 32; guard += 1) {
    if (s.length > 1 && s.startsWith('{') && s.endsWith('}') && isBalanced(s.slice(1, -1))) {
      weight *= 1.05;
      syntax.push('{');
      s = s.slice(1, -1).trim();
      continue;
    }
    if (s.length > 1 && s.startsWith('[') && s.endsWith(']') && isBalanced(s.slice(1, -1))) {
      weight *= 0.95;
      syntax.push('[');
      s = s.slice(1, -1).trim();
      continue;
    }
    if (s.length > 2 && s.startsWith('(') && s.endsWith(')') && isBalanced(s.slice(1, -1))) {
      const inner = s.slice(1, -1);
      const ci = lastTopLevelColon(inner);
      if (ci > 0 && /^[-+]?[0-9]*\.?[0-9]+$/.test(inner.slice(ci + 1).trim())) {
        weight *= parseFloat(inner.slice(ci + 1).trim());
        syntax.push('(n)');
        s = inner.slice(0, ci).trim();
        continue;
      }
      weight *= 1.05;
      syntax.push('()');
      s = inner.trim();
      continue;
    }
    break;
  }

  s = s.replace(/\s+/g, ' ').trim();
  // 纯符号 / 纯数字碎片（"!" "()" ")" "1.2" 之类）不是 tag
  if (!s || !/[\p{L}\p{N}]/u.test(s)) return null;
  if (!/\p{L}/u.test(s)) return null;
  if (s.length < 2) return null;
  // 漏了 :: 的权重前缀（"1.2large penis" / "1.evil smile"），只在带小数点且后面确实是词时拆
  const stuck = s.match(/^([0-9]+\.?[0-9]*\.)\s*([a-zA-Z][a-zA-Z' _-]{2,})$/) || s.match(/^([0-9]+\.[0-9]+)\s*([a-zA-Z][a-zA-Z' _-]{2,})$/);
  if (stuck) {
    weight *= parseFloat(stuck[1].replace(/\.$/, '.0'));
    syntax.push('w::');
    s = stuck[2].trim();
  }
  return { name: s, weight: round4(weight), syntax };
}

/** 归一化 key：反斜杠反转义、下划线转空格、小写、压缩空白，并把 "1 girl" 和 "1girl" 视为同一个 */
export function normalizeName(name) {
  return String(name ?? '')
    .replace(/\\([()\[\]{}])/g, '$1')
    .replace(/_/g, ' ')
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s*\(\s*/g, ' (')
    .replace(/\s*\)/g, ')')
    .replace(/(\d)\s+([a-z])/g, '$1$2')
    .replace(/([a-z])\s+(\d)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 展示用：去掉多余的空格，但保留转义 */
export function displayName(name) {
  return String(name ?? '').replace(/[\u3000\s]+/g, ' ').trim();
}

/** 转义未转义的括号，便于安全地套权重 */
export function escapeParens(name) {
  return String(name ?? '').replace(/(?<!\\)([()\[\]{}])/g, '\\$1');
}

function trimNum(n) {
  let s = (Math.round(n * 1000) / 1000).toFixed(3);
  s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s;
}

/** 单个 tag → 提示词片段 */
export function formatTag(name, weight) {
  const w = round4(weight || 1);
  const clean = escapeParens(displayName(name));
  if (Math.abs(w - 1) < 0.0005) return clean;
  return `(${clean}:${trimNum(w)})`;
}

/** tag 数组 → 提示词字符串 */
export function buildPrompt(tags) {
  return (tags || [])
    .map((t) => formatTag(t.name, t.weight))
    .filter(Boolean)
    .join(', ');
}

const PARAM_KEYS = /^(steps|sampler|schedule type|cfg scale|seed|size|model|model hash|denoising strength|clip skip|sm|sm dyn|version|quality tags|uc|negative prompt|width|height|scale|noise schedule|var\+ seed|noise seed|request type)\s*:/i;

/**
 * 解析一整段提示词（可含 Negative prompt 分段 + 尾部参数块）
 * @returns {{positive: Array, negative: Array, params: Array}}
 */
export function parsePrompt(text, options = {}) {
  const raw = String(text ?? '');
  let positiveText = raw;
  let negativeText = '';

  // 常见分段写法：Negative prompt: / Undesired content: / 负面提示词：
  const negMatch = raw.match(/(?:^|\n)\s*(?:negative\s*prompt|undesired\s*content|负面提示词|负面\s*prompt)\s*[:：]/i);
  if (negMatch) {
    const idx = negMatch.index;
    positiveText = raw.slice(0, idx);
    negativeText = raw.slice(idx + negMatch[0].length);
  } else if (options.negativeOnly) {
    negativeText = raw;
    positiveText = '';
  }

  const collect = (chunk, negative) => {
    const tags = [];
    const params = [];
    let stopped = false;
    for (const seg of splitTopLevel(chunk)) {
      const trimmed = seg.trim();
      if (!trimmed) continue;
      if (PARAM_KEYS.test(trimmed)) {
        stopped = true;
        params.push(trimmed.replace(/[,\s]+$/, ''));
        continue;
      }
      if (stopped) continue;

      // 按 :: 先拆一遍： NAIV4 的 "0.8::tag" 写法常缺结尾、或被中文标点截断
      const pieces = [];
      let pending = 1;
      for (const part of trimmed.split(/\s*::\s*/)) {
        const p = part.trim();
        if (!p) continue;
        if (/^[-+]?[0-9]*\.?[0-9]+$/.test(p)) {
          pending *= parseFloat(p);
          continue;
        }
        pieces.push([p, pending]);
        pending = 1;
      }

      for (const [piece, w] of pieces) {
        const parsed = parseSegment(piece);
        if (!parsed) continue;
        const weight = round4(parsed.weight * w);
        // 括号组里塞了好几个 tag：(a, b, c) / ((a, b))
        const sub = splitTopLevel(parsed.name);
        if (sub.length > 1) {
          for (const item of sub) {
            const sp = parseSegment(item);
            if (!sp || isProse(sp.name)) continue;
            tags.push({ name: sp.name, weight: round4(weight * sp.weight), syntax: parsed.syntax, negative });
          }
          continue;
        }
        if (isProse(parsed.name)) continue; // NAI V4 常把构图描述写进提示词，那不是 tag
        tags.push({ name: parsed.name, weight, syntax: parsed.syntax, negative });
      }
    }
    return { tags, params };
  };

  const pos = collect(positiveText, false);
  const neg = collect(negativeText, true);
  return {
    positive: pos.tags,
    negative: neg.tags,
    params: [...pos.params, ...neg.params],
  };
}
