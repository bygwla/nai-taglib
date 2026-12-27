/* detector.js —— 本地动漫打码检测（ONNX + onnxruntime-web，全程离线）
 *
 * 模型：deepghs/anime_censor_detection（MIT），动漫插画专用，3 类：pussy / penis / nipple_f
 * 依赖同目录：ort/ort.min.js · ort/ort-wasm-simd-threaded.mjs/.wasm · model/model.onnx · model/labels.json · model/threshold.json
 * 需要 http 环境（python _serve.py 8791）：file:// 下取不到 wasm 与模型，本模块会静默不可用。
 *
 * 规格（由 python onnxruntime 实测确认，见 _probe.py）：
 *   输入 images  [1, 3, H, W] float32，H/W 动态
 *   输出 output0 [1, 7, A] —— 行 0..3 = cx,cy,w,h（输入像素单位），行 4..6 = 3 类概率（已 sigmoid）
 */
'use strict';

(function () {
  const CFG = {
    // 用 wasm 专用小包：ort.min.js 是全后端包，会去拉 WebGPU 用的 jsep 胶水（本机没有那几个文件）
    ort: 'ort/ort.wasm.min.js',
    model: 'model/model.onnx',
    labels: 'model/labels.json',
    threshold: 'model/threshold.json',
    iou: 0.45,
    padValue: 114            // YOLO 系 letterbox 常用的灰边
  };

  const S = {
    ready: false,
    loading: null,
    error: '',
    ort: null,
    session: null,
    inputName: 'images',
    labels: [],
    threshold: 0.25,
    lastMs: 0
  };

  const NOTE = () => document.getElementById('detectNote');
  function note(text) {
    const el = NOTE();
    if (el) el.textContent = text;
  }
  const FILE_HINT = '要自动检测：双击同目录的「启动打码器.bat」，'
    + '或在该目录运行 python _serve.py 8791 后打开 http://127.0.0.1:8791/index.html';
  /* 环境提示：file:// 下浏览器不给读本地模型文件，这是最常见的原因 */
  function envHint() {
    if (location.protocol === 'file:') {
      return '你现在是 file:// 直接打开的（双击 html 就是这样），读不到本地模型文件。' + FILE_HINT;
    }
    return '取不到 ' + CFG.model + '：确认服务在跑（python _serve.py 8791）、且 model/ 与 ort/ 和页面同目录';
  }

  /* ---------- 工具 ---------- */
  function loadScript(src) {
    return new Promise(function (res, rej) {
      const s = document.createElement('script');
      s.src = src;
      s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('加载失败：' + src)); };
      document.head.appendChild(s);
    });
  }

  async function fetchProgress(url, onProgress) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(url + ' -> HTTP ' + res.status);
    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      got += step.value.length;
      if (onProgress) onProgress(got, total);
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }

  /* ---------- 预/后处理（导出成纯函数，方便单测） ---------- */
  function letterbox(src, size) {
    const sw = src.width || src.naturalWidth;
    const sh = src.height || src.naturalHeight;
    const r = Math.min(size / sw, size / sh);
    const nw = Math.max(1, Math.round(sw * r));
    const nh = Math.max(1, Math.round(sh * r));
    const dx = Math.floor((size - nw) / 2);
    const dy = Math.floor((size - nh) / 2);
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.fillStyle = 'rgb(' + CFG.padValue + ',' + CFG.padValue + ',' + CFG.padValue + ')';
    g.fillRect(0, 0, size, size);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, sw, sh, dx, dy, nw, nh);
    return { canvas: cv, r: r, dx: dx, dy: dy, sw: sw, sh: sh };
  }

  function toNCHW(lb, size, bgr) {
    const data = lb.canvas.getContext('2d').getImageData(0, 0, size, size).data;
    const n = size * size;
    const f = new Float32Array(n * 3);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = data[p] / 255;
      const g = data[p + 1] / 255;
      const b = data[p + 2] / 255;
      f[i] = bgr ? b : r;
      f[n + i] = g;
      f[n * 2 + i] = bgr ? r : b;
    }
    return f;
  }

  function iou(a, b) {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    if (inter <= 0) return 0;
    return inter / (a.w * a.h + b.w * b.h - inter);
  }

  /* raw: Float32Array，布局 [7, A]（行 0..3 框，行 4..6 类别概率） */
  function decodeYolo(raw, opt) {
    const A = opt.anchors;
    const lb = opt.lb;
    const labels = opt.labels;
    const thr = opt.thr;
    const out = [];
    for (let i = 0; i < A; i++) {
      let best = -1;
      let bestS = 0;
      for (let c = 0; c < labels.length; c++) {
        const s = raw[(4 + c) * A + i];
        if (s > bestS) { bestS = s; best = c; }
      }
      if (best < 0 || bestS < thr) continue;
      const cx = raw[i];
      const cy = raw[A + i];
      const w = raw[2 * A + i];
      const h = raw[3 * A + i];
      out.push({
        x: (cx - w / 2 - lb.dx) / lb.r,
        y: (cy - h / 2 - lb.dy) / lb.r,
        w: w / lb.r,
        h: h / lb.r,
        label: labels[best],
        score: bestS
      });
    }
    return nms(out, CFG.iou);
  }

  function nms(list, thr) {
    list.sort(function (a, b) { return b.score - a.score; });
    const keep = [];
    for (const b of list) {
      let drop = false;
      for (const k of keep) {
        if (k.label === b.label && iou(k, b) > thr) { drop = true; break; }
      }
      if (!drop) keep.push(b);
    }
    return keep;
  }

  /* 插入/结合部位推断：penis 与 pussy 重叠或紧邻 → 合并成一块「penetration」
   * 这是对 PIXIV 第②类（结合/插入部位）的近似——模型本身没有这个类别。 */
  function mergeInsertion(boxes) {
    const pen = boxes.filter(function (b) { return b.label === 'penis'; });
    const vul = boxes.filter(function (b) { return b.label === 'pussy'; });
    const extra = [];
    pen.forEach(function (p) {
      vul.forEach(function (v) {
        const dx = (p.x + p.w / 2) - (v.x + v.w / 2);
        const dy = (p.y + p.h / 2) - (v.y + v.h / 2);
        const minSide = Math.min(p.w, p.h, v.w, v.h);
        const near = Math.sqrt(dx * dx + dy * dy) < minSide * 0.75;
        if (iou(p, v) > 0 || near) {
          const x = Math.min(p.x, v.x);
          const y = Math.min(p.y, v.y);
          const w = Math.max(p.x + p.w, v.x + v.w) - x;
          const h = Math.max(p.y + p.h, v.y + v.h) - y;
          const mx = w * 0.08;
          const my = h * 0.08;
          extra.push({
            x: x - mx, y: y - my, w: w + mx * 2, h: h + my * 2,
            label: 'penetration', score: Math.min(p.score, v.score), derived: true
          });
        }
      });
    });
    return boxes.concat(extra);
  }

  /* ---------- 初始化 ---------- */
  function opts() {
    const st = (window.MosaicTool && window.MosaicTool.state) || {};
    return {
      size: st.detectSize || 1024,
      nipple: !!st.detectNipple,
      bgr: !!st.detectBgr
    };
  }

  async function init() {
    if (S.ready) return S;
    if (S.loading) return S.loading;
    S.loading = (async function () {
      note('加载推理引擎…');
      await loadScript(CFG.ort);
      const ort = window.ort;
      if (!ort) throw new Error('onnxruntime-web 未就绪');
      // 必须是可解析的绝对 URL：直接写 'ort/' 会被当成裸模块名，import() 报 Failed to resolve module specifier
      ort.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href;
      ort.env.wasm.numThreads = (typeof SharedArrayBuffer === 'function')
        ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1;
      S.ort = ort;

      note('读取模型参数…');
      const [labels, thr] = await Promise.all([
        fetch(CFG.labels).then(function (r) { return r.json(); }),
        fetch(CFG.threshold).then(function (r) { return r.json(); }).catch(function () { return {}; })
      ]);
      S.labels = labels;
      S.threshold = thr.threshold || 0.25;

      const bytes = await fetchProgress(CFG.model, function (got, total) {
        note('下载模型 ' + (got / 1048576).toFixed(1) + ' / ' + (total / 1048576).toFixed(1) + ' MB');
      });
      note('编译模型…');
      S.session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });
      S.inputName = S.session.inputNames ? S.session.inputNames[0] : 'images';
      S.ready = true;
      note('✓ 本地模型就绪（anime_censor_detection，' + S.labels.join(' / ') + '）');
      return S;
    })().catch(function (e) {
      S.error = (e && e.message) || String(e);
      S.loading = null;
      note('⚠ 本地模型没起来：' + S.error + ' —— ' + envHint());
      throw e;
    });
    return S.loading;
  }

  /* ---------- 对外：检测函数 ---------- */
  async function detect(canvas) {
    await init();
    const o = opts();
    const size = o.size;
    const t0 = (performance && performance.now) ? performance.now() : Date.now();
    const lb = letterbox(canvas, size);
    const tensor = new S.ort.Tensor('float32', toNCHW(lb, size, o.bgr), [1, 3, size, size]);
    const feed = {};
    feed[S.inputName] = tensor;
    const out = await S.session.run(feed);
    const key = Object.keys(out)[0];
    const dims = out[key].dims;              // [1, 7, A]
    const anchors = dims[2];
    const raw = out[key].data;
    S.lastMs = ((performance && performance.now) ? performance.now() : Date.now()) - t0;
    S.lastRaw = raw;            // 供自动化交叉复核用（python 侧独立跑同一输入比对）
    S.lastDims = dims;
    S.lastLb = lb;

    let boxes = decodeYolo(raw, { anchors: anchors, lb: lb, labels: S.labels, thr: S.threshold });
    boxes = mergeInsertion(boxes);
    if (!o.nipple) boxes = boxes.filter(function (b) { return b.label !== 'nipple_f'; });

    // 裁到图像范围内
    const W = canvas.width, H = canvas.height;
    boxes = boxes.map(function (b) {
      const x = Math.max(0, Math.min(W, b.x));
      const y = Math.max(0, Math.min(H, b.y));
      const w = Math.max(1, Math.min(W - x, b.w));
      const h = Math.max(1, Math.min(H - y, b.h));
      return { x: x, y: y, w: w, h: h, label: b.label, score: b.score };
    }).filter(function (b) { return b.w > 2 && b.h > 2; });

    note('检测完成：' + boxes.length + ' 处（输入 ' + size + 'px，耗时 '
      + (S.lastMs / 1000).toFixed(1) + 's，阈值 ' + S.threshold + '）');
    return boxes;
  }

  /* ---------- 挂到 app 上 ---------- */
  function register() {
    if (!window.MosaicTool || !window.MosaicTool.registerDetector) {
      // app.js 还没执行完，稍后重试
      return false;
    }
    window.MosaicTool.registerDetector(detect);
    window.AnimeDetector = {
      init: init,
      detect: detect,
      decodeYolo: decodeYolo,
      mergeInsertion: mergeInsertion,
      letterbox: letterbox,
      toNCHW: toNCHW,
      state: S,
      CFG: CFG
    };
    // file:// 下提前把话说清楚，别等用户点了按钮才报错
    if (location.protocol === 'file:') {
      note('⚠ file:// 模式下用不了自动检测（浏览器不给读本地模型）；手动打码照常。' + FILE_HINT);
    }
    return true;
  }

  if (!register()) {
    let tries = 0;
    const timer = setInterval(function () {
      if (register() || ++tries > 40) clearInterval(timer);
    }, 50);
  }
})();
