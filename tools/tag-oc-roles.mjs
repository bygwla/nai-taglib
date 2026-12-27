/**
 * 给 OC 人设包里的每个 tag 标一个角色：body（本体）/ wear（服饰）/ drop（场景道具动作）
 *
 * 注意：只打标签，不删除任何 tag —— 用户给的 tag 全部保留，只是展示时分组。
 *
 * 用法：node tools/tag-oc-roles.mjs            看看 AI 怎么分
 *       node tools/tag-oc-roles.mjs --apply    写库
 *       node tools/tag-oc-roles.mjs --rule     不调 AI，按分类硬分
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const apply = process.argv.includes('--apply');
const useRule = process.argv.includes('--rule');
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(here, '..', 'data', 'tags.db'));
db.exec('PRAGMA foreign_keys = ON');

const RULE_BODY = ['appearance', 'oc', 'character', 'subject'];
const RULE_WEAR = ['clothing', 'accessory'];

const settings = Object.fromEntries(db.prepare(`SELECT key, value FROM settings`).all().map((r) => [r.key, r.value]));
const cfg = {
  baseUrl: (settings.aiBaseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
  apiKey: settings.aiApiKey || '',
  model: settings.aiModel || 'deepseek-chat',
};

async function askAI(items) {
  if (!cfg.apiKey) throw new Error('没配 API Key');
  const prompt = [
    '你在给 NovelAI 原创角色（OC）的提示词分类。判断每个 tag 属于哪一类：',
    'body = 角色本体：外貌、发型、瞳色、肤色、体型、年龄感、兽耳/角/尾巴/翅膀、纹身、中文写的外貌设定',
    'wear = 穿在身上的：衣服、鞋袜、帽子、配饰、发饰、首饰',
    'drop = 场景、道具、动作、姿势、表情、气质、光线、镜头、构图',
    '注意：方括号里的旧分类可能是错的，以语义为准。',
    '只输出严格 JSON：{"tag原文": "body|wear|drop"}，键要和输入完全一致。',
    '待分类：',
    items.join('\n'),
  ].join('\n');
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0,
      messages: [
        { role: 'system', content: '你只输出严格 JSON。' },
        { role: 'user', content: prompt },
      ],
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`AI ${res.status}`);
  const data = await res.json();
  const text = (data?.choices?.[0]?.message?.content || '').replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try { return JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : {};
  }
}

const cols = db.prepare(`SELECT id, name FROM collections WHERE kind = 'oc'`).all();
const tagOf = db.prepare(
  `SELECT ct.tag_id AS id, t.name, t.category
   FROM collection_tags ct JOIN tags t ON t.id = ct.tag_id
   WHERE ct.collection_id = ? ORDER BY ct.position`,
);

const plans = [];
for (const c of cols) {
  const tags = tagOf.all(c.id);
  let verdict = {};
  if (useRule) {
    for (const t of tags) verdict[t.name] = RULE_BODY.includes(t.category) ? 'body' : RULE_WEAR.includes(t.category) ? 'wear' : 'drop';
  } else {
    try {
      verdict = await askAI(tags.map((t) => `${t.name}   [旧分类:${t.category}]`));
    } catch (err) {
      console.error(`  ! ${c.name} AI 失败（${err.message}），用规则兜底`);
      for (const t of tags) verdict[t.name] = RULE_BODY.includes(t.category) ? 'body' : RULE_WEAR.includes(t.category) ? 'wear' : 'drop';
    }
  }
  const roles = tags.map((t) => verdict[t.name] || 'body');
  plans.push({ c, tags, roles });
  const count = (r) => roles.filter((x) => x === r).length;
  console.log(`【${c.name}】${tags.length} 个 tag → 本体 ${count('body')} / 服饰 ${count('wear')} / 场景道具 ${count('drop')}`);
  console.log(`  场景道具：${tags.filter((_, i) => roles[i] === 'drop').map((t) => t.name).join(', ') || '（无）'}`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const upd = db.prepare(`UPDATE collection_tags SET role = ?, position = ? WHERE collection_id = ? AND tag_id = ?`);
db.exec('BEGIN IMMEDIATE');
try {
  for (const p of plans) {
    // 本体在前、服饰中间、场景道具最后
    const order = [...p.tags.keys()].sort((a, b) => {
      const rank = { body: 0, wear: 1, drop: 2 };
      return (rank[p.roles[a]] ?? 2) - (rank[p.roles[b]] ?? 2) || a - b;
    });
    order.forEach((idx, pos) => upd.run(p.roles[idx], pos, p.c.id, p.tags[idx].id));
  }
  db.exec('COMMIT');
  console.log(`\n已给 ${plans.length} 个人设包打好分类标签（tag 一个没删）`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败，已回滚：', err.message);
  process.exit(1);
}
