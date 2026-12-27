// 往空库里塞一点演示数据，方便截图检查界面
const B = 'http://127.0.0.1:7788';
const prompt = [
  'masterpiece, best quality, very awa, absurdres, 1girl, solo,',
  'silver hair, long hair, twintails, red eyes, heterochromia, pale skin,',
  'black dress, white thighhighs, choker, hair ornament, ribbon,',
  'smile, blush, looking at viewer, sitting, hand on hip,',
  'from above, depth of field, dutch angle, close-up,',
  'night sky, city, neon lights, rain, puddle,',
  'lens flare, sparkle, light particles,',
  'by wlop, cinematic lighting, volumetric lighting,',
  'Negative prompt: worst quality, low quality, bad anatomy, bad hands, watermark, signature',
].join(' ');

const r = await fetch(`${B}/api/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: prompt, source: 'demo' }) });
console.log('入库:', await r.text());

const tags = (await (await fetch(`${B}/api/tags?limit=100`)).json()).tags;
const pick = tags.filter((t) => ['masterpiece', 'silver hair', 'black dress', 'night sky', 'neon lights', 'looking at viewer', 'smile'].includes(t.name));
await fetch(`${B}/api/collections`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: '夜景少女', description: '演示套组', tagIds: pick.map((t) => ({ id: t.id, weight: 1.1 })) }),
});
await fetch(`${B}/api/templates`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: '通用质量前缀', kind: 'positive', prompt: 'masterpiece, best quality, very awa, absurdres' }),
});
console.log('演示数据就绪');
