/**
 * 用已配置的 AI 接口把「其他」里的 tag 分批分类（调用本地服务，不需要在这里写 key）
 * 用法：node tools/ai-classify-all.mjs [每批数量] [baseUrl]
 */
const BATCH = Number(process.argv[2] || 120);
const BASE = process.argv[3] || 'http://127.0.0.1:7788';

let round = 0;
let totalChanged = 0;
let stall = 0;
const t0 = Date.now();

for (;;) {
  round += 1;
  const before = (await (await fetch(`${BASE}/api/state`)).json()).counts.other || 0;
  if (!before) {
    console.log('没有「其他」了，收工');
    break;
  }
  let d;
  try {
    d = await (await fetch(`${BASE}/api/tags/ai-classify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: BATCH }),
    })).json();
  } catch (err) {
    console.log('请求失败，等一下重试：', err.message);
    await new Promise((r) => setTimeout(r, 3000));
    continue;
  }
  const after = d.counts?.other ?? before;
  const moved = before - after;
  totalChanged += moved;
  console.log(`第 ${round} 轮：改成具体分类 ${d.changed} 个，AI 也判 other ${d.keptOther ?? 0} 个，「其他」${before} → ${after}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  if (d.changed === 0) {
    stall += 1;
    if (stall >= 2) {
      console.log('连续两轮都没能再归类，停下（剩下的 AI 也认不出来）');
      break;
    }
  } else {
    stall = 0;
  }
  if (round > 60) {
    console.log('轮次上限，停下');
    break;
  }
  await new Promise((r) => setTimeout(r, 600));
}

const st = await (await fetch(`${BASE}/api/state`)).json();
console.log('\n完成：共挪动', totalChanged, '个 tag；剩余「其他」', st.counts.other, '个；总 tag', st.counts.all);
