/**
 * 可选的 AI 兜底分类（OpenAI 兼容接口：OpenAI / DeepSeek / 本地 ollama / 各类中转）
 * 只把内置词库认不出的 tag 发过去，省 token。
 */
import { CATEGORIES } from './classify.mjs';

const IDS = CATEGORIES.map((c) => c.id);

export function aiConfig(settings = {}) {
  return {
    baseUrl: String(settings.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey: String(settings.aiApiKey || ''),
    model: String(settings.aiModel || 'gpt-4o-mini'),
  };
}

export async function classifyWithAI(names, settings, opts = {}) {
  const cfg = aiConfig(settings);
  if (!cfg.apiKey) throw new Error('还没配置 AI 的 API Key，去「设置」里填一下～');
  const list = [...new Set((names || []).map((n) => String(n).trim()).filter(Boolean))].slice(0, opts.limit || 120);
  if (!list.length) return {};

  const prompt = [
    '你是 Danbooru/NovelAI 标签分类助手。把下面每个 tag 分到唯一一个分类 id。',
    `可选分类 id：${IDS.join(', ')}`,
    '分类含义：quality=质量词, negative=负面词, rating=分级, artist=画师, style=画风媒介, subject=主体人数, character=角色IP/作品, appearance=外貌(发/眼/体型/兽耳尾巴/身体部位), expression=表情, pose=姿势动作, clothing=服装, accessory=配饰, object=道具物品, background=场景背景, lighting=光照氛围, camera=构图镜头, effect=特效, text=文字标识, other=其他。',
    '规则：能归进上面任一具体分类就别用 other；露骨的身体部位/性行为相关名词归 appearance 或 pose。',
    '只输出 JSON：{"tag原文": "分类id", ...}，键要和输入完全一致，不要解释、不要代码块。',
    '待分类：',
    JSON.stringify(list, null, 0),
  ].join('\n');

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      messages: [
        { role: 'system', content: '你只输出严格 JSON，键是原始 tag，值是分类 id。' },
        { role: 'user', content: prompt },
      ],
      response_format: { type: 'json_object' },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`AI 接口返回 ${res.status}：${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  const jsonText = text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  let map = {};
  try {
    map = JSON.parse(jsonText);
  } catch {
    const m = jsonText.match(/\{[\s\S]*\}/);
    if (m) map = JSON.parse(m[0]);
  }
  const out = {};
  for (const [tag, cat] of Object.entries(map || {})) {
    if (IDS.includes(cat)) out[tag] = cat;
  }
  return out;
}
