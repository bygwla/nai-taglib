/**
 * 批量导入 C:\nai 下带 NovelAI 元数据的图（调用本地服务的 /api/images/scan）
 * 用法：node tools/import-images.mjs [root] [baseUrl]
 */
const ROOT = process.argv[2] || 'C:\\nai';
const BASE = process.argv[3] || 'http://127.0.0.1:7788';

let added = 0;
let duplicated = 0;
let noMeta = 0;
let errors = 0;
let round = 0;
const t0 = Date.now();

while (true) {
  round += 1;
  const res = await fetch(`${BASE}/api/images/scan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root: ROOT, max: 40 }),
  });
  if (!res.ok) {
    console.error('扫描失败：', res.status, (await res.text()).slice(0, 300));
    process.exit(1);
  }
  const d = await res.json();
  added += d.added;
  duplicated += d.duplicated;
  noMeta += d.noMeta;
  errors += d.errors;
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  process.stdout.write(`\r第 ${round} 批：已入库 ${d.counts.total} 张 | 新增 ${added} 重复 ${duplicated} 无元数据 ${noMeta} 出错 ${errors} | 剩余 ${d.remaining} | ${secs}s   `);
  if (d.processed === 0 || d.remaining === 0) break;
}

console.log(`\n完成：新增 ${added} 张例图，跳过重复 ${duplicated}，无元数据 ${noMeta}，出错 ${errors}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
