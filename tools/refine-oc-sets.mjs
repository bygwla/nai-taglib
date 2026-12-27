/**
 * 用 AI 把 OC 人设包里的 tag 分成三档：body（本体）/ wear（服饰）/ drop（场景道具动作）
 * 然后只留 body + wear，并按「本体在前、服饰在后」重排。
 *
 * 用法：node tools/refine-oc-sets.mjs            只看 AI 的判断
 *       node tools/refine-oc-sets.mjs --apply    写库
 *       node tools/refine-oc-sets.mjs --rule     不调 AI，按分类硬过滤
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

async function classifyWithAI(items) {
  if (!cfg.apiKey) throw new Error('没配 API Key，去掉 --ai 用 --rule 吧');
  const list = items.map((t) => `${t.name}   [当前分类:${t.category}]`);
  const prompt = [
    '你在整理 NovelAI 的原创角色（OC）人设提示词。判断下面每个 tag 属于哪一类：',
    'body = 角色本体：外貌、发型、瞳色、肤色、体型、年龄感、兽耳/角/尾巴/翅膀、纹身、以及用中文写的外貌设定',
    'wear = 穿在身上的：衣服、鞋袜、帽子、配饰、发饰、首饰、手持的服饰类物件',
    'drop = 场景、道具、动作、姿势、表情、光线、镜头、构图（例如 番茄、蝴蝶、火球、背景、站姿、微笑、光影）',
    '注意：tag 后面方括号里的旧分类可能是错的，以语义为准。',
    '只输出严格 JSON：{"tag原文": "body|wear|drop"}，键要和输入完全一致，不要解释。',
    '待判断：',
    list.join('\n'),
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
  if (!res.ok) throw new Error(`AI 接口 ${res.status}：${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const text = (data?.choices?.[0]?.message?.content || '').replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  let map = {};
  try { map = JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) map = JSON.parse(m[0]);
  }
  return map;
}

const cols = db.prepare(`SELECT id, name FROM collections WHERE kind = 'oc'`).all();
const tagOf = db.prepare(
  `SELECT ct.tag_id AS id, ct.weight AS w, t.name, t.category
   FROM collection_tags ct JOIN tags t ON t.id = ct.tag_id
   WHERE ct.collection_id = ? ORDER BY ct.position`,
);

const plans = [];
for (const c of cols) {
  const tags = tagOf.all(c.id);
  let verdict = {};
  if (useRule) {
    for (const t of tags) {
      verdict[t.name] = RULE_BODY.includes(t.category) ? 'body' : RULE_WEAR.includes(t.category) ? 'wear' : 'drop';
    }
  } else {
    try {
      verdict = await classifyWithAI(tags);
    } catch (err) {
      console.error(`  ! ${c.name} AI 失败（${err.message}），退回规则`);
      for (const t of tags) {
        verdict[t.name] = RULE_BODY.includes(t.category) ? 'body' : RULE_WEAR.includes(t.category) ? 'wear' : 'drop';
      }
    }
  }
  const body = tags.filter((t) => (verdict[t.name] || 'drop') === 'body');
  const wear = tags.filter((t) => (verdict[t.name] || 'drop') === 'wear');
  const drop = tags.filter((t) => !body.includes(t) && !wear.includes(t));
  plans.push({ c, body, wear, drop });
  console.log(`\n【${c.name}】${tags.length} → 本体 ${body.length} + 服饰 ${wear.length}，去掉 ${drop.length}`);
  console.log(`  本体：${body.map((t) => t.name).join(', ')}`);
  console.log(`  服饰：${wear.map((t) => t.name).join(', ')}`);
  if (drop.length) console.log(`  去掉：${drop.map((t) => t.name).join(', ')}`);
}

if (!apply) {
  console.log('\n（只列不改。加 --apply 才写库）');
  process.exit(0);
}

const delCt = db.prepare(`DELETE FROM collection_tags WHERE collection_id = ?`);
const insCt = db.prepare(`INSERT OR REPLACE INTO collection_tags (collection_id, tag_id, weight, position) VALUES (?, ?, ?, ?)`);
const updCol = db.prepare(`UPDATE collections SET description = ?, updated_at = datetime('now','localtime') WHERE id = ?`);

db.exec('BEGIN IMMEDIATE');
try {
  for (const p of plans) {
    delCt.run(p.c.id);
    let i = 0;
    for (const t of [...p.body, ...p.wear]) insCt.run(p.c.id, t.id, t.w, i++);
    updCol.run('本体 + 服饰（场景/道具/动作已剔除）', p.c.id);
  }
  db.exec('COMMIT');
  console.log(`\n已精简 ${plans.length} 个人设包`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  console.error('失败，已回滚：', err.message);
  process.exit(1);
}
