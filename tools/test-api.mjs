const mode = process.argv[2] || 'upscale';
const payload = mode === 'upscale'
  ? { day: '2026-10-27', name: '自定义-1793076100925-1.png' }
  : {
    day: '2026-10-27',
    name: '自定义-1793076100925-1.png',
    prompt: '1girl, solo, city street, day, detailed',
    strength: 0.45,
    noise: 0.1,
  };
const url = mode === 'upscale'
  ? 'http://127.0.0.1:7788/api/run/upscale'
  : 'http://127.0.0.1:7788/api/run/img2img';
console.log('POST', url);
const t0 = Date.now();
const r = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
const text = await r.text();
console.log(`HTTP ${r.status} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
console.log(text);
