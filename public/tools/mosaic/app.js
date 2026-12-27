/* 鲸鱼打码器 —— 纯前端图片打码（马赛克笔刷 / 高斯模糊 / 纯色遮挡 / 批量打包）
 * 数据模型：items[] 每张图各自一份 ops（操作列表）；当前图 base → committed → canvas(+实时预览)
 */
'use strict';

(function () {
  /* ================= DOM ================= */
  const $ = (id) => document.getElementById(id);

  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');
  const stage = $('stage');
  const canvasWrap = $('canvasWrap');
  const fileInput = $('fileInput');
  const toastEl = $('toast');
  const brushRing = $('brushRing');

  const btnOpen = $('btnOpen');
  const btnOpen2 = $('btnOpen2');
  const btnUndo = $('btnUndo');
  const btnRedo = $('btnRedo');
  const btnReset = $('btnReset');
  const btnPng = $('btnPng');
  const btnJpg = $('btnJpg');
  const btnCopy = $('btnCopy');
  const btnFace = $('btnFace');
  const faceNote = $('faceNote');

  const btnBrush = $('btnBrush');
  const segTool = $('segTool');
  const segShape = $('segShape');
  const grpBlock = $('grpBlock');
  const grpRadius = $('grpRadius');
  const grpColor = $('grpColor');
  const grpSize = $('grpSize');
  const grpFeather = $('grpFeather');

  const rngBlock = $('rngBlock');
  const rngRadius = $('rngRadius');
  const rngSize = $('rngSize');
  const rngFeather = $('rngFeather');
  const rngQ = $('rngQ');
  const colorPicker = $('colorPicker');

  const valBlock = $('valBlock');
  const valRadius = $('valRadius');
  const valSize = $('valSize');
  const valFeather = $('valFeather');
  const valQ = $('valQ');
  const valBatch = $('valBatch');
  const zoomVal = $('zoomVal');
  const statInfo = $('statInfo');
  const statTip = $('statTip');

  const btnZoomIn = $('btnZoomIn');
  const btnZoomOut = $('btnZoomOut');
  const btnFit = $('btnFit');
  const btnActual = $('btnActual');

  const thumbs = $('thumbs');
  const btnAddBatch = $('btnAddBatch');
  const btnClearBatch = $('btnClearBatch');
  const btnApplyAll = $('btnApplyAll');
  const chkScale = $('chkScale');
  const selFormat = $('selFormat');
  const txtSuffix = $('txtSuffix');
  const btnZip = $('btnZip');
  const btnSaveAll = $('btnSaveAll');
  const btnPixivPreset = $('btnPixivPreset');
  const btnComply = $('btnComply');
  const auditNote = $('auditNote');
  const checklistBox = $('checklist');
  const btnCheckAll = $('btnCheckAll');
  const btnDetect = $('btnDetect');
  const selDetectSize = $('selDetectSize');
  const chkDetectNipple = $('chkDetectNipple');
  const selDetectBgr = $('selDetectBgr');
  const rngGrow = $('rngGrow');
  const valGrow = $('valGrow');
  const selStrength = $('selStrength');
  const btnReapply = $('btnReapply');

  /* ================= 状态 ================= */
  const S = {
    items: [],      // { id, name, img, W, H, ops:[], redo:[] }
    cur: -1,
    tool: 'mosaic',   // mosaic | blur | solid
    shape: 'rect',    // rect | free
    block: 10,
    radius: 12,
    size: 40,
    feather: 0,
    grow: 0,          // 外扩余量（px）：0 = 紧贴选区/检测框，不碰别的地方
    strength: 'std',  // light | std | strong
    color: '#000000',
    quality: 0.92,
    zoom: 1,
    autoFit: true,
    drag: null,
    outFormat: 'png',
    outScale: true,
    outSuffix: '-打码',
    detectSize: 1024,
    detectNipple: false,
    detectBgr: false
  };
  const EMPTY = [];
  Object.defineProperty(S, 'ready', { get: function () { return S.cur >= 0 && !!S.items[S.cur]; } });
  Object.defineProperty(S, 'ops', { get: function () { const it = S.items[S.cur]; return it ? it.ops : EMPTY; } });
  Object.defineProperty(S, 'redo', { get: function () { const it = S.items[S.cur]; return it ? it.redo : EMPTY; } });

  function cur() { return S.items[S.cur] || null; }

  /* 离屏画布 */
  const base = document.createElement('canvas');       // 当前图原图
  const committed = document.createElement('canvas');  // 已提交结果
  const patch = document.createElement('canvas');      // 单次操作的效果块
  const tmp = document.createElement('canvas');        // 缩放中转
  const mask = document.createElement('canvas');       // 笔迹遮罩
  const featherC = document.createElement('canvas');   // 羽化后的遮罩

  const bctx = base.getContext('2d');
  const cctx = committed.getContext('2d');
  const pctx = patch.getContext('2d');
  const tctx = tmp.getContext('2d');
  const mctx = mask.getContext('2d');
  const fctx = featherC.getContext('2d');

  const hasFaceDetector = typeof window.FaceDetector === 'function';
  let idSeq = 0;

  /* ================= 提示 ================= */
  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
  }

  /* ================= 操作 -> 像素 ================= */
  /* 外扩余量是「渲染期参数」：改一个数字，整图所有打码块一起跟着收放，不用重画 */
  function growPx() { return Math.max(0, Math.round(S.grow) || 0); }

  function bounds(op) {
    const g = growPx();
    let x0, y0, x1, y1;
    if (op.shape === 'free') {
      const pts = op.points;
      if (!pts || !pts.length) return null;
      x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      }
      const f = op.feather || 0;
      const r = op.size / 2 + 2 + f * 2 + g;
      x0 -= r; y0 -= r; x1 += r; y1 += r;
      if (op.tool === 'mosaic') {
        // 马赛克笔刷：把区域原点对齐到块网格，多次涂抹的块纹路才一致
        const blk = Math.max(1, Math.round(op.block || 10));
        x0 = Math.floor(x0 / blk) * blk;
        y0 = Math.floor(y0 / blk) * blk;
        x1 = Math.ceil(x1 / blk) * blk;
        y1 = Math.ceil(y1 / blk) * blk;
      }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    return { x: op.x - g, y: op.y - g, w: op.w + g * 2, h: op.h + g * 2 };
  }

  /* 把一次操作画到目标上下文上（从该上下文自身的内容取样） */
  function applyOp(ct, op) {
    const cv = ct.canvas;
    const b = bounds(op);
    if (!b) return;

    const x = Math.max(0, Math.floor(b.x));
    const y = Math.max(0, Math.floor(b.y));
    const w = Math.min(cv.width, Math.ceil(b.x + b.w)) - x;
    const h = Math.min(cv.height, Math.ceil(b.y + b.h)) - y;
    if (w <= 0 || h <= 0) return;

    /* 1) 生成 patch */
    patch.width = w;
    patch.height = h;
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.globalCompositeOperation = 'source-over';
    pctx.globalAlpha = 1;
    pctx.filter = 'none';
    pctx.imageSmoothingEnabled = true;
    pctx.clearRect(0, 0, w, h);

    if (op.tool === 'mosaic') {
      const blk = Math.max(1, Math.round(op.block || 14));
      const bw = Math.max(1, Math.round(w / blk));
      const bh = Math.max(1, Math.round(h / blk));
      tmp.width = bw;
      tmp.height = bh;
      tctx.setTransform(1, 0, 0, 1, 0, 0);
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.clearRect(0, 0, bw, bh);
      tctx.drawImage(cv, x, y, w, h, 0, 0, bw, bh);
      pctx.imageSmoothingEnabled = false;
      pctx.drawImage(tmp, 0, 0, bw, bh, 0, 0, w, h);
    } else if (op.tool === 'blur') {
      const pad = Math.ceil(op.radius * 2) + 2;
      const sx = Math.max(0, x - pad);
      const sy = Math.max(0, y - pad);
      const ex = Math.min(cv.width, x + w + pad);
      const ey = Math.min(cv.height, y + h + pad);
      const sw = ex - sx, sh = ey - sy;
      if (sw > 0 && sh > 0) {
        pctx.filter = 'blur(' + op.radius + 'px)';
        pctx.drawImage(cv, sx, sy, sw, sh, sx - x, sy - y, sw, sh);
        pctx.filter = 'none';
      }
    } else {
      pctx.fillStyle = op.color || '#000000';
      pctx.fillRect(0, 0, w, h);
    }

    /* 2) 自由涂抹（笔刷）：用笔迹遮罩裁出效果块 */
    if (op.shape === 'free') {
      mask.width = w;
      mask.height = h;
      mctx.setTransform(1, 0, 0, 1, 0, 0);
      mctx.globalCompositeOperation = 'source-over';
      mctx.clearRect(0, 0, w, h);
      mctx.strokeStyle = '#fff';
      mctx.fillStyle = '#fff';
      mctx.lineWidth = Math.max(1, op.size + growPx() * 2);
      mctx.lineCap = 'round';
      mctx.lineJoin = 'round';
      const pts = op.points;
      if (pts.length === 1) {
        mctx.beginPath();
        mctx.arc(pts[0][0] - x, pts[0][1] - y, Math.max(1, op.size) / 2, 0, Math.PI * 2);
        mctx.fill();
      } else {
        mctx.beginPath();
        mctx.moveTo(pts[0][0] - x, pts[0][1] - y);
        for (let i = 1; i < pts.length; i++) mctx.lineTo(pts[i][0] - x, pts[i][1] - y);
        mctx.stroke();
      }

      let maskSource = mask;
      const fe = op.feather || 0;
      if (fe > 0) {
        featherC.width = w;
        featherC.height = h;
        fctx.setTransform(1, 0, 0, 1, 0, 0);
        fctx.globalCompositeOperation = 'source-over';
        fctx.clearRect(0, 0, w, h);
        fctx.filter = 'blur(' + fe + 'px)';
        fctx.drawImage(mask, 0, 0);
        fctx.filter = 'none';
        maskSource = featherC;
      }
      pctx.globalCompositeOperation = 'destination-in';
      pctx.drawImage(maskSource, 0, 0);
      pctx.globalCompositeOperation = 'source-over';
    }

    ct.drawImage(patch, x, y);
  }

  /* ================= 渲染 ================= */
  function rebuildCommitted() {
    committed.width = canvas.width;
    committed.height = canvas.height;
    cctx.setTransform(1, 0, 0, 1, 0, 0);
    cctx.globalCompositeOperation = 'source-over';
    cctx.globalAlpha = 1;
    cctx.filter = 'none';
    cctx.clearRect(0, 0, committed.width, committed.height);
    cctx.drawImage(base, 0, 0);
    const ops = S.ops;
    for (let i = 0; i < ops.length; i++) applyOp(cctx, ops[i]);
  }

  function paint(previewOp) {
    if (!S.ready) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(committed, 0, 0);

    if (previewOp) {
      applyOp(ctx, previewOp);
      const b = bounds(previewOp);
      if (b && previewOp.shape === 'rect') {
        ctx.save();
        ctx.lineWidth = Math.max(1, 2 / S.zoom);
        ctx.setLineDash([7 / S.zoom, 5 / S.zoom]);
        ctx.strokeStyle = 'rgba(126, 231, 255, .95)';
        ctx.strokeRect(
          Math.floor(b.x) + .5, Math.floor(b.y) + .5,
          Math.max(1, Math.round(b.w)), Math.max(1, Math.round(b.h))
        );
        ctx.restore();
      }
    }
  }

  let paintQueued = false;
  let nextPreview = null;
  function schedulePaint(op) {
    nextPreview = op || null;
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(function () {
      paintQueued = false;
      // 只有当拖拽仍在进行时才画预览；否则补画已提交结果，避免把过期预览叠上去
      paint(S.drag ? nextPreview : null);
    });
  }

  /* ================= 图片列表 ================= */
  const IMG_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
  function isImageFile(f) {
    return !!f && (/^image\//.test(f.type || '') || IMG_RE.test(f.name || ''));
  }
  function stripExt(name) {
    return String(name || 'image').replace(/\.[^.]+$/, '') || 'image';
  }

  function makeItem(im, name) {
    return {
      id: 'i' + (++idSeq),
      name: stripExt(name),
      img: im,
      W: im.naturalWidth || im.width,
      H: im.naturalHeight || im.height,
      ops: [],
      redo: [],
      checklist: { g1: false, g2: false, g3: false, g4: false }
    };
  }

  function addFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []).filter(isImageFile);
    if (!files.length) { toast('这不是图片文件呀'); return; }
    const loaded = new Array(files.length).fill(null);
    let done = 0;
    files.forEach(function (f, i) {
      const url = URL.createObjectURL(f);
      const im = new Image();
      im.onload = function () {
        URL.revokeObjectURL(url);
        loaded[i] = makeItem(im, f.name);
        finish();
      };
      im.onerror = function () {
        URL.revokeObjectURL(url);
        loaded[i] = null;
        finish();
      };
      im.src = url;
    });
    function finish() {
      if (++done < files.length) return;
      const adds = loaded.filter(Boolean);
      if (!adds.length) { toast('图片解码失败，换个格式试试'); return; }
      const wasEmpty = S.items.length === 0;
      S.items = S.items.concat(adds);
      if (wasEmpty) selectItem(0);
      else { renderThumbs(); updateUI(); }
      toast('已加入 ' + adds.length + ' 张' + (adds.length > 1 ? '，点缩略图切换' : ''));
    }
  }

  /* 单图（覆盖整个列表），保留给外部调用 / 自动化测试 */
  function setupImage(im, name) {
    const it = makeItem(im, name);
    if (!it.W || !it.H) { toast('图片尺寸异常'); return; }
    S.items = [it];
    selectItem(0);
    toast('已载入 ' + it.W + '×' + it.H);
  }

  /* 追加单张（批量用） */
  function addImage(im, name) {
    const it = makeItem(im, name);
    const wasEmpty = S.items.length === 0;
    S.items.push(it);
    if (wasEmpty) selectItem(0);
    else { renderThumbs(); updateUI(); }
    return it;
  }

  function selectItem(i) {
    if (i < 0 || i >= S.items.length) return;
    const it = S.items[i];
    if (!it.W || !it.H) { toast('图片尺寸异常'); return; }
    S.cur = i;
    S.drag = null;
    nextPreview = null;
    paintQueued = false;

    canvas.width = it.W;
    canvas.height = it.H;
    base.width = it.W;
    base.height = it.H;
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.globalCompositeOperation = 'source-over';
    bctx.clearRect(0, 0, it.W, it.H);
    bctx.drawImage(it.img, 0, 0, it.W, it.H);

    document.body.classList.add('has-image');
    fitZoom();
    rebuildCommitted();
    paint(null);
    renderThumbs();
    updateUI();
  }

  function removeItem(i) {
    if (i < 0 || i >= S.items.length) return;
    S.items.splice(i, 1);
    if (!S.items.length) {
      clearItems(true);
      return;
    }
    if (S.cur >= S.items.length) selectItem(S.items.length - 1);
    else if (i === S.cur) selectItem(S.cur);
    else { if (i < S.cur) S.cur--; renderThumbs(); updateUI(); }
  }

  function clearItems(silent) {
    S.items = [];
    S.cur = -1;
    S.drag = null;
    nextPreview = null;
    canvas.width = 0;
    canvas.height = 0;
    committed.width = 0;
    committed.height = 0;
    document.body.classList.remove('has-image');
    renderThumbs();
    updateUI();
    if (!silent) toast('已清空图片列表');
  }

  function renderThumbs() {
    thumbs.innerHTML = '';
    S.items.forEach(function (it, i) {
      const card = document.createElement('div');
      card.className = 'thumb' + (i === S.cur ? ' on' : '');
      card.title = it.name + '（' + it.W + '×' + it.H + '，' + it.ops.length + ' 处打码）';
      const c = document.createElement('canvas');
      const box = 46;
      const k = Math.min(box / it.W, box / it.H);
      c.width = Math.max(1, Math.round(it.W * k));
      c.height = Math.max(1, Math.round(it.H * k));
      c.getContext('2d').drawImage(it.img, 0, 0, c.width, c.height);
      card.appendChild(c);
      if (it.ops.length) {
        const badge = document.createElement('span');
        badge.className = 'thumb-badge';
        badge.textContent = it.ops.length;
        card.appendChild(badge);
      }
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'thumb-x';
      x.textContent = '×';
      x.title = '移除这张';
      x.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeItem(i);
      });
      card.appendChild(x);
      card.addEventListener('click', function () { selectItem(i); });
      thumbs.appendChild(card);
    });
    valBatch.textContent = S.items.length + ' 张';
  }

  /* ================= 视图 ================= */
  function setZoom(z, keepAutoFit) {
    S.zoom = Math.min(8, Math.max(0.05, z));
    if (!keepAutoFit) S.autoFit = false;
    canvas.style.width = Math.round(canvas.width * S.zoom) + 'px';
    canvas.style.height = Math.round(canvas.height * S.zoom) + 'px';
    updateUI();
  }

  function fitZoom() {
    if (!S.ready) return;
    const sw = stage.clientWidth - 56;
    const sh = stage.clientHeight - 56;
    if (sw <= 0 || sh <= 0) return;
    let z = Math.min(sw / canvas.width, sh / canvas.height);
    z = Math.min(z, 4);
    S.autoFit = true;
    setZoom(z, true);
  }

  /* 笔刷光标圆环 */
  function updateBrushRing(e) {
    if (S.shape !== 'free' || !S.ready) { brushRing.style.display = 'none'; return; }
    const cr = canvas.getBoundingClientRect();
    const inside = e.clientX >= cr.left && e.clientX <= cr.right && e.clientY >= cr.top && e.clientY <= cr.bottom;
    if (!inside) { brushRing.style.display = 'none'; return; }
    const wr = canvasWrap.getBoundingClientRect();
    const size = Math.max(6, S.size * S.zoom);
    brushRing.style.display = 'block';
    brushRing.style.width = size + 'px';
    brushRing.style.height = size + 'px';
    brushRing.style.left = (e.clientX - wr.left) + 'px';
    brushRing.style.top = (e.clientY - wr.top) + 'px';
  }
  function hideBrushRing() { brushRing.style.display = 'none'; }

  /* ================= 交互 ================= */
  function toImage(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (canvas.width / r.width);
    const y = (e.clientY - r.top) * (canvas.height / r.height);
    return [
      Math.min(canvas.width, Math.max(0, x)),
      Math.min(canvas.height, Math.max(0, y))
    ];
  }

  function opFromDrag() {
    const d = S.drag;
    if (!d) return null;
    if (d.kind === 'rect') {
      const x = Math.min(d.x0, d.x);
      const y = Math.min(d.y0, d.y);
      const w = Math.abs(d.x - d.x0);
      const h = Math.abs(d.y - d.y0);
      if (w < 2 || h < 2) return null;
      return {
        tool: S.tool, shape: 'rect', x: x, y: y, w: w, h: h,
        block: S.block, radius: S.radius, color: S.color
      };
    }
    if (!d.points.length) return null;
    return {
      tool: S.tool, shape: 'free', points: d.points,
      size: S.size, feather: S.feather, block: S.block, radius: S.radius, color: S.color
    };
  }

  function commit(op) {
    const it = cur();
    if (!it) return;
    it.ops.push(op);
    it.redo.length = 0;
    rebuildCommitted();
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (!S.ready || e.button !== 0) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    const p = toImage(e);
    if (S.shape === 'rect') {
      S.drag = { kind: 'rect', x0: p[0], y0: p[1], x: p[0], y: p[1] };
    } else {
      S.drag = { kind: 'free', points: [p] };
    }
    schedulePaint(opFromDrag());
  });

  canvas.addEventListener('pointermove', function (e) {
    if (!S.drag) return;
    const p = toImage(e);
    if (S.drag.kind === 'rect') {
      S.drag.x = p[0];
      S.drag.y = p[1];
    } else {
      const pts = S.drag.points;
      const last = pts[pts.length - 1];
      const dx = p[0] - last[0], dy = p[1] - last[1];
      if (dx * dx + dy * dy < 4) return;
      if (pts.length >= 4000) pts[pts.length - 1] = p;
      else pts.push(p);
    }
    schedulePaint(opFromDrag());
  });

  function endDrag(e) {
    if (!S.drag) return;
    const op = opFromDrag();
    S.drag = null;
    // 丢掉排队中的预览帧：否则拖拽结束后补画的那一帧会把过期预览叠在已提交结果上
    nextPreview = null;
    if (e && e.pointerId !== undefined) {
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    }
    if (op) commit(op);
    paint(null);
    updateUI();
  }

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    if (S.drag) { S.drag = null; paint(null); }
  });

  /* ================= 撤销 / 重做 / 重置 ================= */
  function undo() {
    const it = cur();
    if (!it || !it.ops.length) return;
    it.redo.push(it.ops.pop());
    rebuildCommitted();
    paint(null);
    updateUI();
  }

  function redo() {
    const it = cur();
    if (!it || !it.redo.length) return;
    it.ops.push(it.redo.pop());
    rebuildCommitted();
    paint(null);
    updateUI();
  }

  function resetAll() {
    const it = cur();
    if (!it) return;
    it.ops.length = 0;
    it.redo.length = 0;
    rebuildCommitted();
    paint(null);
    renderThumbs();
    updateUI();
    toast('已恢复到原图');
  }

  /* ================= 批量 ================= */
  /* 把一张图 + 它的打码渲染到指定画布 */
  function renderItemTo(it, cv) {
    cv.width = it.W;
    cv.height = it.H;
    const cx = cv.getContext('2d');
    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.globalCompositeOperation = 'source-over';
    cx.globalAlpha = 1;
    cx.filter = 'none';
    cx.clearRect(0, 0, it.W, it.H);
    cx.drawImage(it.img, 0, 0, it.W, it.H);
    for (let i = 0; i < it.ops.length; i++) applyOp(cx, it.ops[i]);
    return cv;
  }

  /* 按比例缩放一条打码记录（用于套用到尺寸不同的图） */
  function scaleOp(op, kx, ky) {
    const k = (kx + ky) / 2;
    const o = {};
    for (const key in op) o[key] = op[key];
    if (op.shape === 'free') {
      o.points = op.points.map(function (p) { return [p[0] * kx, p[1] * ky]; });
      o.size = Math.max(2, op.size * k);
    } else {
      o.x = op.x * kx;
      o.y = op.y * ky;
      o.w = op.w * kx;
      o.h = op.h * ky;
    }
    o.block = Math.max(2, Math.round((op.block || 14) * k));
    o.radius = Math.max(1, (op.radius || 12) * k);
    o.feather = (op.feather || 0) * k;
    return o;
  }

  function applyToAll() {
    const src = cur();
    if (!src) return;
    if (!src.ops.length) { toast('当前图还没有打码，先画几笔'); return; }
    let n = 0;
    S.items.forEach(function (it) {
      if (it === src) return;
      const kx = S.outScale ? (it.W / src.W) : 1;
      const ky = S.outScale ? (it.H / src.H) : 1;
      it.ops = src.ops.map(function (op) { return scaleOp(op, kx, ky); });
      it.redo.length = 0;
      n++;
    });
    renderThumbs();
    updateUI();
    toast(n ? ('已把当前打码套用到另外 ' + n + ' 张') : '只有一张图，没什么可套的');
  }

  /* ---------- ZIP（store 模式，无依赖） ---------- */
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function makeZip(files) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
    const parts = [];
    const central = [];
    let offset = 0;
    let cdSize = 0;

    files.forEach(function (f) {
      const nameBytes = enc.encode(f.name);
      const crc = crc32(f.data);
      const size = f.data.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);       // version needed
      lv.setUint16(6, 0x0800, true);   // UTF-8 文件名
      lv.setUint16(8, 0, true);        // 不压缩
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      parts.push(lh, f.data);
      central.push(ch);
      cdSize += ch.length;
      offset += lh.length + size;
    });

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    return new Blob(parts.concat(central, [eocd]), { type: 'application/zip' });
  }

  function stamp() {
    const d = new Date();
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function uniqueName(used, name) {
    let n = name;
    let i = 1;
    while (used.some(function (u) { return u.name === n; })) {
      n = name.replace(/(\.[^.]+)$/, '-' + (++i) + '$1');
    }
    return n;
  }

  /* 生成打包 Blob（不下载），供导出与自动化测试共用 */
  function buildZip() {
    if (!S.items.length) return Promise.resolve(null);
    const type = S.outFormat === 'png' ? 'image/png' : 'image/jpeg';
    const ext = S.outFormat === 'png' ? 'png' : 'jpg';
    const files = [];
    const cv = document.createElement('canvas');
    let i = 0;

    function step() {
      if (i >= S.items.length) {
        if (!files.length) return Promise.resolve(null);
        return Promise.resolve(makeZip(files));
      }
      const it = S.items[i];
      renderItemTo(it, cv);
      btnZip.textContent = '打包中 ' + (i + 1) + '/' + S.items.length;
      return new Promise(function (res) { cv.toBlob(res, type, S.quality); }).then(function (blob) {
        if (blob) {
          return blob.arrayBuffer().then(function (ab) {
            files.push({ name: uniqueName(files, it.name + S.outSuffix + '.' + ext), data: new Uint8Array(ab) });
            i++;
            return step();
          });
        }
        i++;
        return step();
      });
    }
    return step().then(function (zip) {
      btnZip.textContent = '批量导出 ZIP';
      return zip;
    });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
  }

  function exportZip() {
    if (!S.items.length) { toast('还没有图片'); return; }
    buildZip().then(function (zip) {
      if (!zip) { toast('没有可导出的内容'); return; }
      downloadBlob(zip, '打码结果-' + stamp() + '.zip');
      toast('已打包 ' + S.items.length + ' 张（' + Math.round(zip.size / 1024) + ' KB）' + complianceWarn());
    });
  }

  /* 逐张下载（浏览器可能拦截连发下载，作为 ZIP 的备选） */
  function saveEach() {
    if (!S.items.length) { toast('还没有图片'); return; }
    const type = S.outFormat === 'png' ? 'image/png' : 'image/jpeg';
    const ext = S.outFormat === 'png' ? 'png' : 'jpg';
    const cv = document.createElement('canvas');
    S.items.forEach(function (it, i) {
      setTimeout(function () {
        renderItemTo(it, cv);
        cv.toBlob(function (blob) {
          if (blob) downloadBlob(blob, it.name + S.outSuffix + '.' + ext);
        }, type, S.quality);
      }, i * 220);
    });
    toast('开始逐张下载（若被拦截请改用 ZIP）');
  }

  /* ================= PIXIV 合规辅助 =================
   * 说明：浏览器没有性器官识别能力，离线单文件也装不下这种模型。
   * 这里做的是「规则侧」能自动化的部分——遮盖强度、外扩余量、易漏部位清单，
   * 以及一个外接检测器接口：注册自己的模型（本地 onnx/tfjs 等）即可全自动。
   */
  const GROUPS = ['g1', 'g2', 'g3', 'g4'];
  const LABEL_RULES = [
    { re: /(penetrat|insert|intercour|coupl|sex|joint|結合|插入|性交)/i, key: 'g2' },
    { re: /(anal|anus|rectum|肛)/i, key: 'g3' },
    { re: /(wound|gore|amputat|stump|cross[-_ ]?section|injur|切断|断面|伤口)/i, key: 'g4' },
    { re: /(genital|penis|vagina|pussy|crotch|groin|organ|生殖)/i, key: 'g1' }
  ];

  /* 合规块大小：按图片短边取，保证足够粗（PIXIV 判的是看不出细节） */
  function cBlock(it) { return Math.max(10, Math.min(48, Math.round(Math.min(it.W, it.H) / 50))); }
  /* 外扩余量：把「没盖到根部/边缘」这种最常见的遮盖不足补上 */
  function cGrow(it) { return Math.max(8, Math.round(Math.min(it.W, it.H) * 0.012)); }

  function growOp(op, d) {
    const o = {};
    for (const key in op) o[key] = op[key];
    if (op.shape === 'free') o.size = (op.size || 20) + d * 2;
    else { o.x = op.x - d; o.y = op.y - d; o.w = op.w + d * 2; o.h = op.h + d * 2; }
    return o;
  }
  function cloneOp(op) {
    const o = {};
    for (const key in op) o[key] = op[key];
    return o;
  }

  /* 强度档位：只决定「块大小」，外扩由单独的滑杆控制，互不干扰 */
  function strengthBlock(it, level) {
    const m = Math.min(it.W, it.H);
    if (level === 'light') return Math.max(5, Math.min(14, Math.round(m / 120)));
    if (level === 'strong') return Math.max(10, Math.min(48, Math.round(m / 50)));
    return Math.max(7, Math.min(20, Math.round(m / 80)));
  }

  function applyStrength(level) {
    const it = cur();
    if (!it) { toast('先载入图片'); return; }
    S.strength = level;
    S.block = strengthBlock(it, level);
    rngBlock.value = String(S.block);
    let n = 0;
    if (it.ops.length) {
      it.ops = it.ops.map(function (op) {
        const o = cloneOp(op);
        if (o.tool === 'mosaic') o.block = S.block;
        n++;
        return o;
      });
      it.redo.length = 0;
      rebuildCommitted();
      paint(null);
      renderThumbs();
    }
    updateUI();
    const label = level === 'light' ? '轻' : (level === 'strong' ? '强（投稿最保险）' : '标准');
    toast('强度：' + label + ' · 块 ' + S.block + 'px' + (n ? '，已重打 ' + n + ' 处' : ''));
  }

  /* 按当前块大小 / 羽化重打当前图（外扩是实时的，不用重打） */
  function reapply() {
    const it = cur();
    if (!it || !it.ops.length) { toast('当前图还没有打码，先涂几笔或先自动检测'); return; }
    let n = 0;
    it.ops = it.ops.map(function (op) {
      const o = cloneOp(op);
      if (o.tool === 'mosaic') o.block = S.block;
      if (o.shape === 'free') o.feather = S.feather;
      n++;
      return o;
    });
    it.redo.length = 0;
    rebuildCommitted();
    paint(null);
    renderThumbs();
    updateUI();
    toast('已按当前设置重打 ' + n + ' 处（块 ' + S.block + 'px · 外扩 ' + growPx() + 'px）');
  }

  function applyPixivPreset() {
    const it = cur();
    if (!it) { toast('先载入图片'); return; }
    S.tool = 'mosaic';
    S.feather = 0;
    S.block = cBlock(it);
    syncTool();
    rngBlock.value = String(S.block);
    rngFeather.value = '0';
    updateUI();
    toast('合规马赛克：块 ' + S.block + 'px、无羽化。别忘了「切断 / 伤口 / 断面」那类');
  }

  function complyImage(it, quiet) {
    const cb = cBlock(it);
    let thick = 0, toMosaic = 0;
    it.ops = it.ops.map(function (op) {
      const o = cloneOp(op);
      if (o.tool === 'blur') {
        o.tool = 'mosaic';
        o.block = cb;
        o.feather = 0;
        delete o.radius;
        toMosaic++;
      } else if (o.tool === 'mosaic') {
        const before = o.block || 10;
        o.block = Math.max(before, cb);
        if (o.block > before) thick++;
      }
      o.complied = true;   // 只调粗细与类型，不再动覆盖范围（外扩交给滑杆）
      return o;
    });
    it.redo.length = 0;
    if (!quiet) { rebuildCommitted(); paint(null); renderThumbs(); updateUI(); }
    return { thick: thick, toMosaic: toMosaic };
  }

  function complyAll() {
    const it = cur();
    if (!it || !it.ops.length) { toast('当前图还没有打码，先涂几笔或先自动检测'); return; }
    const r = complyImage(it, false);
    toast('已合规化：加粗 ' + r.thick + ' 处 · 模糊转马赛克 ' + r.toMosaic + ' 处（覆盖范围没动，外扩自己调）');
  }

  function auditImage(it) {
    const cb = cBlock(it);
    let thin = 0, blur = 0, small = 0;
    it.ops.forEach(function (op) {
      const blk = op.block || 10;
      if (op.tool === 'blur') blur++;
      if (op.tool === 'mosaic' && blk < cb) thin++;
      // 只有马赛克怕「区域太小」——小于 2 个块就等于没打码；纯色/模糊遮多大都算数
      const b = bounds(op);
      if (op.tool === 'mosaic' && b && Math.min(b.w, b.h) < blk * 2) small++;
    });
    return { thin: thin, blur: blur, small: small, block: cb, n: it.ops.length };
  }

  function auditText() {
    const it = cur();
    if (!it) return '载入图片后自动体检遮盖强度。';
    if (!it.ops.length) return '还没打码。本图合规块大小建议 ≥ ' + cBlock(it) + 'px，先点「合规预设」再涂。';
    const a = auditImage(it);
    const bad = [];
    if (a.thin) bad.push(a.thin + ' 处比保守线细（< ' + a.block + 'px）——嫌糊可以不管，被退稿就点「一键合规化」');
    if (a.blur) bad.push(a.blur + ' 处用了模糊（PIXIV 要的是马赛克，建议转换）');
    if (a.small) bad.push(a.small + ' 处区域偏小，可能盖不住整体');
    if (!bad.length) return '✓ 遮盖强度达标（' + a.n + ' 处，块 ≥ ' + a.block + 'px）。仍请人工确认没漏盖的部位。';
    return '⚠ ' + bad.join(' · ');
  }

  function syncChecklist() {
    const it = cur();
    Array.prototype.forEach.call(checklistBox.querySelectorAll('input[data-g]'), function (cb) {
      cb.checked = !!(it && it.checklist && it.checklist[cb.dataset.g]);
    });
  }

  function checklistDone(it) {
    if (!it || !it.checklist) return false;
    return GROUPS.every(function (g) { return it.checklist[g]; });
  }

  /* 导出提醒：有打码但清单没勾完的图 */
  function complianceWarn() {
    const miss = S.items.filter(function (it) { return it.ops.length && !checklistDone(it); }).length;
    return miss ? '（提醒：' + miss + ' 张图的合规清单还没勾完）' : '';
  }

  /* ---- 外接检测器：注册后即可全自动 ---- */
  let detectorFn = null;
  function registerDetector(fn) {
    if (typeof fn !== 'function') { toast('检测器必须是函数'); return; }
    detectorFn = fn;
    updateUI();
    toast('检测器已注册，可以点「自动检测并打码」');
  }

  function autoDetect() {
    const it = cur();
    if (!it) return;
    if (!detectorFn) {
      toast('本地检测器还没就绪：确认同目录有 detector.js + model/ + ort/，并用 python _serve.py 起的 http 页面打开');
      return;
    }
    const targets = S.items.length > 1 ? S.items.slice() : [it];
    let total = 0;
    let i = 0;
    function step() {
      if (i >= targets.length) {
        rebuildCommitted(); paint(null); renderThumbs(); syncChecklist(); updateUI();
        toast(total ? ('检测到 ' + total + ' 处，已按合规强度打码并登记清单') : '检测器没有返回任何区域');
        return;
      }
      const target = targets[i++];
      const cv = document.createElement('canvas');
      cv.width = target.W;
      cv.height = target.H;
      cv.getContext('2d').drawImage(target.img, 0, 0, target.W, target.H);
      return Promise.resolve(detectorFn(cv, target)).then(function (boxes) {
        (boxes || []).forEach(function (b) {
          if (!b || !(b.w > 0) || !(b.h > 0)) return;
          target.ops.push({
            tool: 'mosaic', shape: 'rect',
            x: b.x, y: b.y, w: b.w, h: b.h,     // 紧贴检测框；要不要外扩由「外扩余量」滑杆决定
            block: S.block, feather: 0, source: 'detector', label: b.label || ''
          });
          const hit = LABEL_RULES.filter(function (r) { return r.re.test(b.label || ''); })[0];
          if (hit && target.checklist) target.checklist[hit.key] = true;
          total++;
        });
        target.redo.length = 0;
        return step();
      }).catch(function (err) {
        toast('检测器报错：' + (err && err.message ? err.message : err));
      });
    }
    return step();
  }

  /* ================= 单图导出 ================= */
  function download(type, ext) {
    if (!S.ready) return;
    if (S.drag) endDrag(null);
    const it = cur();
    canvas.toBlob(function (blob) {
      if (!blob) { toast('导出失败'); return; }
      downloadBlob(blob, (it ? it.name : 'image') + '-打码.' + ext);
      toast('已导出 ' + ext.toUpperCase() + '（' + Math.round(blob.size / 1024) + ' KB）' + complianceWarn());
    }, type, S.quality);
  }

  function copyToClipboard() {
    if (!S.ready) return;
    if (!navigator.clipboard || typeof window.ClipboardItem !== 'function') {
      toast('这个浏览器不支持写剪贴板，请用导出');
      return;
    }
    canvas.toBlob(function (blob) {
      if (!blob) { toast('复制失败'); return; }
      navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })])
        .then(function () { toast('已复制到剪贴板'); })
        .catch(function () { toast('复制被浏览器拒绝，请用导出'); });
    }, 'image/png');
  }

  /* ================= 人脸自动打码（实验） ================= */
  function detectFaces() {
    if (!S.ready) return;
    if (!hasFaceDetector) { toast('当前浏览器不支持 FaceDetector'); return; }
    btnFace.disabled = true;
    btnFace.textContent = '识别中…';
    let detector;
    try {
      detector = new window.FaceDetector({ fastMode: false, maxDetectedFaces: 64 });
    } catch (err) {
      toast('初始化识别器失败：' + err.message);
      btnFace.textContent = '自动识别人脸打码';
      updateUI();
      return;
    }
    Promise.resolve()
      .then(function () { return detector.detect(base); })
      .then(function (faces) {
        if (!faces || !faces.length) { toast('没识别到人脸，可以手动框选'); return; }
        for (let i = 0; i < faces.length; i++) {
          const bb = faces[i].boundingBox;
          const ex = bb.width * 0.28;
          const ey = bb.height * 0.32;
          commit({
            tool: 'mosaic', shape: 'rect',
            x: bb.x - ex, y: bb.y - ey,
            w: bb.width + ex * 2, h: bb.height + ey * 2,
            block: Math.max(8, Math.round(bb.width / 5))
          });
        }
        paint(null);
        renderThumbs();
        updateUI();
        toast('已为 ' + faces.length + ' 张人脸加上马赛克');
      })
      .catch(function (err) {
        toast('识别失败：' + (err && err.message ? err.message : '未知错误'));
      })
      .then(function () {
        btnFace.textContent = '自动识别人脸打码';
        updateUI();
      });
  }

  /* ================= UI 刷新 ================= */
  function updateUI() {
    const it = cur();
    const ops = it ? it.ops : EMPTY;
    const redo = it ? it.redo : EMPTY;

    btnUndo.disabled = !ops.length;
    btnRedo.disabled = !redo.length;
    btnReset.disabled = !it || (!ops.length && !redo.length);
    btnPng.disabled = btnJpg.disabled = btnCopy.disabled = !it;
    btnFace.disabled = !it || !hasFaceDetector;
    if (btnFace.textContent !== '识别中…') btnFace.textContent = '自动识别人脸打码';

    const many = S.items.length > 1;
    btnApplyAll.disabled = !it || !ops.length || !many;
    btnZip.disabled = !S.items.length;
    btnSaveAll.disabled = !S.items.length;
    btnClearBatch.disabled = !S.items.length;
    btnAddBatch.disabled = false;

    zoomVal.textContent = Math.round(S.zoom * 100) + '%';
    valBlock.textContent = S.block + ' px';
    valGrow.textContent = growPx() + ' px';
    if (selStrength.value !== S.strength) selStrength.value = S.strength;
    valRadius.textContent = S.radius + ' px';
    valSize.textContent = S.size + ' px';
    valFeather.textContent = S.feather + ' px';
    valQ.textContent = Math.round(S.quality * 100) + '%';
    valBatch.textContent = S.items.length + ' 张';

    statInfo.textContent = it
      ? ('尺寸 ' + canvas.width + '×' + canvas.height +
         ' · 缩放 ' + Math.round(S.zoom * 100) + '%' +
         ' · 已打码 ' + ops.length + ' 处' +
         (many ? ' · 列表 ' + (S.cur + 1) + '/' + S.items.length : ''))
      : '未载入图片';

    statTip.textContent = S.shape === 'free'
      ? (S.tool === 'mosaic' ? '马赛克笔刷：按住左键涂抹 · [ ] 调笔刷大小 · Esc 取消' : '按住左键涂抹打码 · Esc 取消 · Ctrl+Z 撤销')
      : '按住左键拖出打码区域 · Esc 取消 · Ctrl+Z 撤销';

    btnComply.disabled = !it || !ops.length;
    btnDetect.disabled = !it;
    auditNote.textContent = auditText();
    syncChecklist();

    grpBlock.classList.toggle('hidden', S.tool !== 'mosaic');
    grpRadius.classList.toggle('hidden', S.tool !== 'blur');
    grpColor.classList.toggle('hidden', S.tool !== 'solid');
    grpSize.classList.toggle('hidden', S.shape !== 'free');
    grpFeather.classList.toggle('hidden', S.shape !== 'free');
    btnBrush.classList.toggle('on', S.tool === 'mosaic' && S.shape === 'free');
    if (S.shape !== 'free' || !it) hideBrushRing();
  }

  /* ================= 事件绑定 ================= */
  function syncTool() {
    Array.prototype.forEach.call(segTool.children, function (c) {
      c.classList.toggle('on', c.dataset.tool === S.tool);
    });
  }
  function syncShape() {
    Array.prototype.forEach.call(segShape.children, function (c) {
      c.classList.toggle('on', c.dataset.shape === S.shape);
    });
  }

  btnOpen.addEventListener('click', function () { fileInput.click(); });
  btnOpen2.addEventListener('click', function () { fileInput.click(); });
  btnAddBatch.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
    fileInput.value = '';
  });

  btnBrush.addEventListener('click', function () {
    S.tool = 'mosaic';
    S.shape = 'free';
    syncTool();
    syncShape();
    updateUI();
    toast('马赛克笔刷：按住左键开始涂');
  });

  btnUndo.addEventListener('click', undo);
  btnRedo.addEventListener('click', redo);
  btnReset.addEventListener('click', resetAll);
  btnPng.addEventListener('click', function () { download('image/png', 'png'); });
  btnJpg.addEventListener('click', function () { download('image/jpeg', 'jpg'); });
  btnCopy.addEventListener('click', copyToClipboard);
  btnFace.addEventListener('click', detectFaces);

  btnClearBatch.addEventListener('click', function () { clearItems(false); });
  btnApplyAll.addEventListener('click', applyToAll);
  btnZip.addEventListener('click', exportZip);
  btnSaveAll.addEventListener('click', saveEach);
  chkScale.addEventListener('change', function () { S.outScale = chkScale.checked; });
  selFormat.addEventListener('change', function () { S.outFormat = selFormat.value; });
  txtSuffix.addEventListener('input', function () { S.outSuffix = txtSuffix.value || ''; });

  btnPixivPreset.addEventListener('click', applyPixivPreset);
  btnComply.addEventListener('click', complyAll);
  btnDetect.addEventListener('click', autoDetect);
  selDetectSize.addEventListener('change', function () { S.detectSize = +selDetectSize.value; });
  chkDetectNipple.addEventListener('change', function () { S.detectNipple = chkDetectNipple.checked; });
  selDetectBgr.addEventListener('change', function () { S.detectBgr = selDetectBgr.value === 'bgr'; });
  btnCheckAll.addEventListener('click', function () {
    const it = cur();
    if (!it) return;
    GROUPS.forEach(function (g) { it.checklist[g] = true; });
    syncChecklist();
    toast('本图四类部位已确认');
  });
  checklistBox.addEventListener('change', function (e) {
    const cb = e.target.closest('input[data-g]');
    const it = cur();
    if (!cb || !it) return;
    it.checklist[cb.dataset.g] = cb.checked;
    auditNote.textContent = auditText();
  });

  segTool.addEventListener('click', function (e) {
    const b = e.target.closest('button[data-tool]');
    if (!b) return;
    S.tool = b.dataset.tool;
    syncTool();
    updateUI();
  });

  segShape.addEventListener('click', function (e) {
    const b = e.target.closest('button[data-shape]');
    if (!b) return;
    S.shape = b.dataset.shape;
    syncShape();
    updateUI();
  });

  const colorsBox = $('colors');
  colorsBox.addEventListener('click', function (e) {
    const b = e.target.closest('button[data-color]');
    if (!b) return;
    S.color = b.dataset.color;
    colorPicker.value = S.color;
    Array.prototype.forEach.call(colorsBox.querySelectorAll('.swatch'), function (c) {
      c.classList.toggle('on', c === b);
    });
  });
  colorPicker.addEventListener('input', function () {
    S.color = colorPicker.value;
    Array.prototype.forEach.call(colorsBox.querySelectorAll('.swatch'), function (c) {
      c.classList.remove('on');
    });
  });

  rngBlock.addEventListener('input', function () { S.block = +rngBlock.value; updateUI(); });
  rngGrow.addEventListener('input', function () {
    S.grow = +rngGrow.value;
    rebuildCommitted();     // 外扩是渲染期参数：拖一下整图打码块跟着收放
    paint(null);
    updateUI();
  });
  selStrength.addEventListener('change', function () { applyStrength(selStrength.value); });
  btnReapply.addEventListener('click', reapply);
  rngRadius.addEventListener('input', function () { S.radius = +rngRadius.value; updateUI(); });
  rngSize.addEventListener('input', function () { S.size = +rngSize.value; updateUI(); });
  rngFeather.addEventListener('input', function () { S.feather = +rngFeather.value; updateUI(); });
  rngQ.addEventListener('input', function () { S.quality = (+rngQ.value) / 100; updateUI(); });

  btnZoomIn.addEventListener('click', function () { setZoom(S.zoom * 1.25); });
  btnZoomOut.addEventListener('click', function () { setZoom(S.zoom / 1.25); });
  btnFit.addEventListener('click', fitZoom);
  btnActual.addEventListener('click', function () { setZoom(1); });

  window.addEventListener('resize', function () {
    if (S.autoFit) fitZoom();
  });

  /* 拖拽 & 粘贴 */
  ['dragenter', 'dragover'].forEach(function (t) {
    stage.addEventListener(t, function (e) {
      e.preventDefault();
      stage.classList.add('dragging');
    });
  });
  stage.addEventListener('dragleave', function (e) {
    if (e.relatedTarget && stage.contains(e.relatedTarget)) return;
    stage.classList.remove('dragging');
  });
  stage.addEventListener('drop', function (e) {
    e.preventDefault();
    stage.classList.remove('dragging');
    const dt = e.dataTransfer;
    if (dt && dt.files && dt.files.length) addFiles(dt.files);
  });
  window.addEventListener('paste', function (e) {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image/') === 0) {
        const f = items[i].getAsFile();
        if (f) { e.preventDefault(); addFiles([f]); }
        break;
      }
    }
  });

  /* 笔刷光标 */
  stage.addEventListener('pointermove', updateBrushRing);
  stage.addEventListener('pointerleave', hideBrushRing);

  /* 快捷键 */
  window.addEventListener('keydown', function (e) {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'y') { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && key === 's') { e.preventDefault(); download('image/png', 'png'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (key === 'escape') {
      if (S.drag) { S.drag = null; paint(null); }
      return;
    }
    if (key === '[' || key === ']') {
      if (S.shape !== 'free') return;
      const step = Math.max(2, Math.round(S.size * 0.18));
      S.size = Math.min(300, Math.max(8, S.size + (key === ']' ? step : -step)));
      rngSize.value = String(S.size);
      updateUI();
      return;
    }
    if (!S.ready) return;
    if (key === '1' || key === '2' || key === '3') {
      const map = { '1': 'mosaic', '2': 'blur', '3': 'solid' };
      S.tool = map[key];
      syncTool();
      updateUI();
    } else if (key === 'r') {
      S.shape = 'rect';
      syncShape();
    } else if (key === 'b') {
      S.shape = 'free';
      syncShape();
    } else if (key === 'm') {
      document.getElementById('btnBrush').click();
    } else if (key === '+' || key === '=') {
      setZoom(S.zoom * 1.25);
    } else if (key === '-' || key === '_') {
      setZoom(S.zoom / 1.25);
    } else if (key === '0') {
      fitZoom();
    }
  });

  /* 调试 / 自动化测试用的出口 */
  window.MosaicTool = {
    state: S,
    canvas: canvas,
    base: base,
    setupImage: setupImage,
    addImage: addImage,
    addFiles: addFiles,
    loadFile: addFiles,
    selectItem: selectItem,
    removeItem: removeItem,
    clearItems: clearItems,
    renderItemTo: renderItemTo,
    scaleOp: scaleOp,
    applyToAll: applyToAll,
    makeZip: makeZip,
    buildZip: buildZip,
    rebuildCommitted: rebuildCommitted,
    paint: paint,
    undo: undo,
    redo: redo,
    resetAll: resetAll,
    updateUI: updateUI,
    addFiles: addFiles,
    applyPixivPreset: applyPixivPreset,
    complyAll: complyAll,
    complyImage: complyImage,
    applyStrength: applyStrength,
    strengthBlock: strengthBlock,
    reapply: reapply,
    auditImage: auditImage,
    complianceWarn: complianceWarn,
    registerDetector: registerDetector,
    autoDetect: autoDetect
  };

  /* ================= 启动 ================= */
  if (!hasFaceDetector) {
    faceNote.textContent = '当前浏览器没有 FaceDetector（Chrome 系较新版本才有），人脸这块请手动框选。';
  }
  updateUI();

  /* 可选：本地检测器。存在 detector.js 时它自己会挂到 MosaicTool 上；
     file:// 或缺文件时加载/初始化失败都静默处理，不影响手动打码。 */
  (function loadDetector() {
    const s = document.createElement('script');
    s.src = 'detector.js';
    s.onerror = function () {
      const el = document.getElementById('detectNote');
      if (el) el.textContent = '没找到 detector.js / model / ort —— 现在是纯手动模式（需要本地模型就按 README 放好文件，并用 http 打开）。';
    };
    document.head.appendChild(s);
  })();
})();
