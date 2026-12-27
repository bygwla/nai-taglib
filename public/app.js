/* NovelAI 标签库 —— 前端 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------ 访问口令 ------------------------------ */
let TOKEN = localStorage.getItem('nai-token') || '';
{
  const u = new URL(location.href);
  const t = u.searchParams.get('token');
  if (t) {
    TOKEN = t;
    localStorage.setItem('nai-token', t);
    u.searchParams.delete('token');
    history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + u.hash);
  }
}

async function api(path, opts = {}) {
  const headers = { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) };
  if (TOKEN) headers['x-nai-token'] = TOKEN;
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    const body = await res.json().catch(() => ({}));
    if (body.needToken) {
      const t = window.prompt('这个标签库设了访问口令，请输入：');
      if (t) {
        TOKEN = t.trim();
        localStorage.setItem('nai-token', TOKEN);
        return api(path, opts);
      }
    }
    throw new Error('没有权限');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `请求失败（${res.status}）`);
  }
  return res.json();
}

/* ------------------------------ 提示词片段 ------------------------------ */
function escapeParens(name) {
  return String(name ?? '').replace(/(?<!\\)([()\[\]{}])/g, '\\$1');
}
function trimNum(n) {
  return (Math.round(n * 1000) / 1000).toFixed(3).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}
function fmtTag(name, weight) {
  const w = Math.round((Number(weight) || 1) * 1000) / 1000;
  if (Math.abs(w - 1) < 0.0005) return name;
  return `(${escapeParens(name)}:${trimNum(w)})`;
}

/* ------------------------------ 状态 ------------------------------ */
const S = {
  categories: [],
  catMap: {},
  counts: {},
  tags: [],
  collections: [],
  templates: [],
  rules: [],
  settings: {},
  q: '',
  cat: 'all',
  sort: 'uses',
  sel: new Map(),
  busy: false,
  view: 'tags',
  images: [],
  imgCounts: {},
  imgOffset: 0,
  imgQuery: '',
  imageTagFilter: null,
  scanRoots: [],
  imgMode: 'wall',
  imgPerson: '',
  clusters: [],
  clusterOffset: 0,
  clusterStats: null,
};

const catColor = (id) => S.catMap[id]?.color || '#64748b';
const catName = (id) => S.catMap[id]?.name || id;

/* ------------------------------ toast ------------------------------ */
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .3s, transform .3s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 320);
  }, kind === 'err' ? 4200 : 2400);
}

/* ------------------------------ 模态框 ------------------------------ */
let modalCloser = null;

function openModal(title, bodyHtml, buttons = []) {
  const close = () => {
    $('#backdrop').hidden = true;
    modalCloser = null;
  };
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalBody').scrollTop = 0;

  const foot = $('#modalFoot');
  foot.innerHTML = '';
  const list = buttons.length ? buttons : [{ label: '关闭', onClick: close }];
  for (const b of list) {
    const btn = document.createElement('button');
    btn.className = `btn ${b.cls || ''}`;
    btn.textContent = b.label;
    btn.onclick = () => b.onClick?.({ btn, close });
    foot.appendChild(btn);
  }

  $('#backdrop').hidden = false;
  modalCloser = close;
  $('#modalClose').onclick = close;
  return { body: $('#modalBody'), foot, close };
}

function closeModal() {
  modalCloser?.();
}

$('#backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'backdrop') closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('#search').focus();
    $('#search').select();
  }
});

function categoryOptions(selected) {
  return S.categories
    .map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`)
    .join('');
}

/* ------------------------------ 数据加载 ------------------------------ */
async function loadState() {
  const d = await api('/api/state');
  S.categories = d.categories;
  S.catMap = Object.fromEntries(d.categories.map((c) => [c.id, c]));
  S.counts = d.counts;
  S.collections = d.collections;
  S.templates = d.templates;
  S.rules = d.rules;
  S.settings = d.settings;
  S.dbFile = d.stats?.db || '';
  S.scanRoots = d.stats?.scanRoots || [];
  S.imgCounts = d.images || {};
  $('#imgTotal').textContent = S.imgCounts.total ?? 0;
  $('#tagTotal').textContent = d.counts.all ?? 0;
  $('#dbInfo').textContent = d.stats?.db ? d.stats.db.replace(/^.*[\\/]/, '') : 'SQLite';
  $('#bulkCategory').innerHTML = `<option value="">改分类…</option>${categoryOptions()}`;
  renderSidebar();
}

async function loadTags() {
  const qs = new URLSearchParams({ q: S.q, category: S.cat, sort: S.sort, limit: '1000' });
  const d = await api(`/api/tags?${qs}`);
  S.tags = d.tags;
  S.counts = d.counts;
  $('#tagTotal').textContent = d.counts.all ?? 0;
  renderGrid();
  renderSidebarCounts();
}

/* ------------------------------ 侧栏 ------------------------------ */
function renderSidebar() {
  const nav = $('#catNav');
  const items = [
    { id: 'all', name: '全部标签', color: '#8fa3bf' },
    { id: 'favorite', name: '★ 收藏', color: '#f6c945' },
    ...S.categories.filter((c) => c.id !== 'other'),
    { id: 'other', name: '待归类', color: '#64748b' },
  ];
  nav.innerHTML = `<div class="side-title">分类</div>` + items
    .map((c) => `<div class="cat-item ${S.cat === c.id ? 'active' : ''}" data-cat="${c.id}">
        <span class="dot" style="background:${c.color};color:${c.color}"></span>
        <span>${esc(c.name)}</span>
        <span class="n" data-count="${c.id}">${countOf(c.id)}</span>
      </div>`)
    .join('');

  const colRow = (c) => `<div class="side-item" data-cid="${c.id}" title="载入：${esc(c.name)}">
      <span class="t">${c.kind === 'outfit' ? '👗' : c.kind === 'oc' ? '🧑' : '📦'} ${esc(c.name)}</span>
      <span class="n">${c.count}</span>
      <button class="x" data-del-cid="${c.id}" title="删除套组">✕</button>
    </div>`;
  const colSections = [
    ['oc', '人设包'],
    ['outfit', '穿搭'],
    ['tagset', '自建套组'],
  ]
    .map(([kind, label]) => {
      const list = S.collections.filter((c) => (c.kind || 'tagset') === kind);
      if (!list.length) return '';
      return `<div class="side-sub">${label}<span class="n">${list.length}</span></div>` + list.map(colRow).join('');
    })
    .join('');

  const col = colSections || '<div class="side-empty">还没有套组。选中 tag 后点「存为套组」。</div>';

  const tpl = S.templates.length
    ? S.templates
        .map(
          (t) => `<div class="side-item" data-tid="${t.id}" title="查看/复制模板">
            <span class="t">📄 ${esc(t.name)}</span>
            <span class="n">${t.kind === 'negative' ? '负' : '正'}</span>
            <button class="x" data-del-tid="${t.id}" title="删除模板">✕</button>
          </div>`,
        )
        .join('')
    : '<div class="side-empty">模板：把整套提示词存起来备用。</div>';

  $('#collectionList').innerHTML = col;
  $('#templateList').innerHTML = tpl;
}

function countOf(id) {
  if (id === 'all') return S.counts.all ?? 0;
  if (id === 'favorite') return S.counts.favorite ?? 0;
  if (id === 'other') return S.counts.uncategorized ?? 0;
  return S.counts[id] ?? 0;
}

function renderSidebarCounts() {
  for (const el of $$('[data-count]')) el.textContent = countOf(el.dataset.count);
  $('#tagTotal').textContent = S.counts.all ?? 0;
  for (const el of $$('.cat-item')) el.classList.toggle('active', el.dataset.cat === S.cat);
}

$('#catNav').addEventListener('click', (e) => {
  const item = e.target.closest('[data-cat]');
  if (!item) return;
  S.cat = item.dataset.cat;
  renderSidebarCounts();
  loadTags().catch(errToast);
});

$('#collectionList').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-cid]');
  if (del) {
    e.stopPropagation();
    if (!window.confirm('删掉这个套组？（tag 本身不会删）')) return;
    await api(`/api/collections/${del.dataset.delCid}`, { method: 'DELETE' });
    await loadState();
    toast('套组已删除');
    return;
  }
  const item = e.target.closest('[data-cid]');
  if (!item) return;
  openCollection(Number(item.dataset.cid)).catch(errToast);
});

/** 点开套组：看它的 tag + 用了这套 tag 的例图 */
async function openCollection(id) {
  const [colRes, imgRes] = await Promise.all([
    api(`/api/collections/${id}`),
    api(`/api/collections/${id}/images?limit=24`),
  ]);
  const c = colRes.collection;
  const tags = c.tags || [];
  const chip = (t) =>
    `<span class="chip" data-tagid="${t.id}" data-tagname="${esc(t.name)}" data-tagw="${t.set_weight ?? 1}">
      <span class="t">${esc(t.name)}</span><span class="w">${Math.round((t.set_weight ?? 1) * 100) / 100}</span>
    </span>`;

  // 按角色分组：本体 / 服饰 / 场景道具（全部保留，只是分开显示）
  const DROP_CATS = ['object', 'background', 'pose', 'expression', 'lighting', 'camera', 'effect', 'text'];
  const byRole = { body: [], wear: [], drop: [] };
  for (const t of tags) {
    let role = t.role;
    if (!role) role = DROP_CATS.includes(t.category) ? 'drop' : t.category === 'clothing' || t.category === 'accessory' ? 'wear' : 'body';
    (byRole[role] || byRole.body).push(t);
  }
  const roleColor = { body: '#22d3ee', wear: '#818cf8', drop: '#64748b' };
  const groupsHtml = [
    ['body', '本体'],
    ['wear', '服饰'],
    ['drop', '场景道具'],
  ]
    .filter(([k]) => byRole[k].length)
    .map(
      ([k, label]) => `<div class="taggroup">
        <div class="tg-head" ${k === 'drop' ? 'data-toggle-body="1" style="cursor:pointer"' : ''}>
          <span class="dot" style="background:${roleColor[k]}"></span>${label}<span class="n">${byRole[k].length}</span>
          ${k === 'drop' ? '<span class="hint">（点开看）</span>' : ''}
        </div>
        <div class="tg-body" ${k === 'drop' ? 'hidden' : ''}>${byRole[k].map(chip).join('')}</div>
      </div>`,
    )
    .join('');

  const shots = imgRes.images
    .map(
      (i) => `<figure class="shot" data-id="${i.id}" style="width:118px">
        <img loading="lazy" src="/api/images/${i.id}/file?thumb=1" alt="" />
        <figcaption>${Math.round((i.coverage || 0) * 100)}% 命中${i.favorite ? ' ★' : ''}</figcaption>
      </figure>`,
    )
    .join('');

  const { body, close } = openModal(
    c.name,
    `<div class="hint">${tags.length} 个 tag · <b>${imgRes.total}</b> 张图用到这套${c.kind === 'oc' ? '（已按角色的专属特征过滤，尽量不混别的角色）' : ''}</div>
     <div id="colChips" style="flex:0 0 auto">${groupsHtml}</div>
     <div class="side-title" style="padding:0">对应的例图 —— 点开看 tag</div>
     <div class="album-row" id="colShots" style="flex-wrap:wrap;overflow:visible;gap:6px">
       ${shots || '<span class="hint">库里还没有命中这套 tag 的图</span>'}
     </div>`,
    [
      { label: '关闭', onClick: ({ close: c2 }) => c2() },
      {
        label: '全部载入拼装器',
        cls: 'primary',
        onClick: () => {
          S.sel.clear();
          for (const t of tags) {
            S.sel.set(t.id, { id: t.id, name: t.name, weight: t.set_weight ?? 1, negative: t.category === 'negative' });
          }
          refreshComposer();
          close();
          toast(`已载入 ${tags.length} 个 tag`);
        },
      },
    ],
  );

  body.querySelector('#colChips')?.addEventListener('click', (e) => {
    const head = e.target.closest('[data-toggle-body]');
    if (head) {
      const g = head.nextElementSibling;
      if (g) g.hidden = !g.hidden;
      return;
    }
    const chip = e.target.closest('[data-tagid]');
    if (!chip) return;
    const tid = Number(chip.dataset.tagid);
    if (S.sel.has(tid)) S.sel.delete(tid);
    else S.sel.set(tid, { id: tid, name: chip.dataset.tagname, weight: Number(chip.dataset.tagw) || 1, negative: false });
    chip.classList.toggle('on', S.sel.has(tid));
    refreshComposer();
  });

  body.querySelector('#colShots')?.addEventListener('click', (e) => {
    const shot = e.target.closest('.shot');
    if (shot) openImage(Number(shot.dataset.id)).catch(errToast);
  });
}

$('#templateList').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-tid]');
  if (del) {
    e.stopPropagation();
    if (!window.confirm('删除这个模板？')) return;
    await api(`/api/templates/${del.dataset.delTid}`, { method: 'DELETE' });
    await loadState();
    return;
  }
  const item = e.target.closest('[data-tid]');
  if (!item) return;
  const t = S.templates.find((x) => String(x.id) === item.dataset.tid);
  if (!t) return;
  const { close } = openModal(
    `📄 ${t.name}`,
    `<div class="hint">${t.kind === 'negative' ? '负面模板' : '正向模板'}${t.note ? ' · ' + esc(t.note) : ''}</div>
     <textarea id="tplPrompt" rows="8" spellcheck="false">${esc(t.prompt)}</textarea>`,
    [
      { label: '复制', cls: 'primary', onClick: async () => { await copyText(t.prompt); toast('已复制模板'); } },
      { label: '追加到拼装器', onClick: () => { $('#posPrompt').value = [$('#posPrompt').value.trim(), t.prompt].filter(Boolean).join(', '); toast('已追加到正向提示词'); close(); } },
    ],
  );
});

/* ------------------------------ tag 网格 ------------------------------ */
function renderGrid() {
  const grid = $('#grid');
  const empty = $('#empty');
  if (!S.tags.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    empty.querySelector('p').textContent = S.q
      ? `没搜到「${S.q}」，换个关键词？`
      : '这里还空空的。把你在 NovelAI 里常用的提示词粘进来，我会自动分好类。';
    return;
  }
  empty.hidden = true;
  grid.innerHTML = S.tags
    .map((t) => {
      const color = catColor(t.category);
      const selected = S.sel.has(t.id);
      const w = Math.round((t.weight || 1) * 1000) / 1000;
      return `<div class="tagcard ${selected ? 'sel' : ''}" data-id="${t.id}" style="border-left-color:${color}">
        <span class="name" title="${esc(t.name)}${t.note ? '\n' + esc(t.note) : ''}">${esc(t.name)}</span>
        <span class="cat" style="color:${color}">${esc(catName(t.category))}</span>
        ${w !== 1 ? `<span class="meta">×${w}</span>` : ''}
        ${t.imageCount ? `<span class="meta" title="有例图">🖼${t.imageCount}</span>` : ''}
        ${t.uses ? `<span class="meta">${t.uses}次</span>` : ''}
        <div class="ops">
          <button data-act="imgs" title="看这个 tag 的例图">🖼</button>
          <button data-act="edit" title="编辑">✎</button>
          <button data-act="fav" title="收藏">${t.favorite ? '★' : '☆'}</button>
          <button data-act="del" title="删除">✕</button>
        </div>
      </div>`;
    })
    .join('');
}

$('#grid').addEventListener('click', async (e) => {
  const card = e.target.closest('.tagcard');
  if (!card) return;
  const id = Number(card.dataset.id);
  const tag = S.tags.find((t) => t.id === id);
  if (!tag) return;
  const act = e.target.closest('[data-act]')?.dataset.act;

  if (act === 'edit') return openTagEditor(tag);
  if (act === 'imgs') {
    S.imageTagFilter = { id, name: tag.name };
    switchView('images');
    return;
  }
  if (act === 'fav') {
    const r = await api(`/api/tags/${id}`, { method: 'PATCH', body: JSON.stringify({ favorite: !tag.favorite }) });
    tag.favorite = r.tag.favorite;
    renderGrid();
    await refreshCounts();
    return;
  }
  if (act === 'del') {
    if (!window.confirm(`删除 tag「${tag.name}」？`)) return;
    await api(`/api/tags/${id}`, { method: 'DELETE' });
    S.sel.delete(id);
    await loadTags();
    await refreshCounts();
    refreshComposer();
    return;
  }

  // 选中 / 取消
  if (S.sel.has(id)) S.sel.delete(id);
  else S.sel.set(id, { id, name: tag.name, weight: tag.weight ?? 1, negative: tag.category === 'negative' });
  card.classList.toggle('sel', S.sel.has(id));
  refreshComposer();
});

async function refreshCounts() {
  const d = await api('/api/state');
  S.counts = d.counts;
  S.collections = d.collections;
  S.templates = d.templates;
  S.rules = d.rules;
  renderSidebarCounts();
  renderSidebar();
}

/* ------------------------------ 编辑 tag ------------------------------ */
function openTagEditor(tag) {
  const { body } = openModal(
    '编辑 tag',
    `<label class="field">tag 名称
       <input type="text" id="edName" value="${esc(tag.name)}" />
     </label>
     <div class="row">
       <label class="field" style="flex:1">分类
         <select id="edCat">${categoryOptions(tag.category)}</select>
       </label>
       <label class="field" style="width:120px">权重
         <input type="text" id="edWeight" value="${Math.round((tag.weight ?? 1) * 1000) / 1000}" />
       </label>
       <label class="field" style="width:110px">收藏
         <select id="edFav"><option value="0" ${tag.favorite ? '' : 'selected'}>否</option><option value="1" ${tag.favorite ? 'selected' : ''}>是</option></select>
       </label>
     </div>
     <label class="field">备注（可选）
       <textarea id="edNote" rows="2">${esc(tag.note || '')}</textarea>
     </label>
     <div class="hint">权重会随 tag 一起被带进拼装器；改动名称后如果和已有 tag 撞了会被拦下来。</div>`,
    [
      { label: '取消', onClick: ({ close }) => close() },
      {
        label: '保存',
        cls: 'primary',
        onClick: async ({ close }) => {
          try {
            await api(`/api/tags/${tag.id}`, {
              method: 'PATCH',
              body: JSON.stringify({
                name: $('#edName').value,
                category: $('#edCat').value,
                weight: Number($('#edWeight').value) || 1,
                note: $('#edNote').value,
                favorite: $('#edFav').value === '1',
              }),
            });
            if (S.sel.has(tag.id)) {
              const cur = S.sel.get(tag.id);
              cur.name = $('#edName').value.trim();
              cur.weight = Number($('#edWeight').value) || 1;
              cur.negative = $('#edCat').value === 'negative';
            }
            close();
            await loadTags();
            await refreshCounts();
            refreshComposer();
            toast('已保存');
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      },
    ],
  );
  body.querySelector('#edName')?.focus();
}

/* ------------------------------ 拼装器 ------------------------------ */
function refreshComposer() {
  const items = [...S.sel.values()];
  const chips = $('#selChips');
  chips.innerHTML = items
    .map(
      (it) => `<span class="chip ${it.negative ? 'neg' : ''}" data-cid="${it.id}">
        <span class="t" title="${esc(it.name)}">${esc(it.name)}</span>
        <span class="w">${Math.round(it.weight * 100) / 100}</span>
        <button data-act="dec" title="减权重">−</button>
        <button data-act="inc" title="加权重">＋</button>
        <button data-act="flip" title="正向/负面切换">⇄</button>
        <button data-act="rm" title="移除">✕</button>
      </span>`,
    )
    .join('');
  const pos = items.filter((i) => !i.negative);
  const neg = items.filter((i) => i.negative);
  $('#posPrompt').value = pos.map((i) => fmtTag(i.name, i.weight)).join(', ');
  $('#negPrompt').value = neg.map((i) => fmtTag(i.name, i.weight)).join(', ');
  $('#composerCount').textContent = `${items.length} 个 tag`;
  $('#selCount').textContent = `已选 ${items.length}`;
  $('#bulkbar').classList.toggle('on', items.length > 0);
  renderGridSelection();
}

function renderGridSelection() {
  for (const card of $$('.tagcard')) card.classList.toggle('sel', S.sel.has(Number(card.dataset.id)));
}

$('#selChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const id = Number(chip.dataset.cid);
  const item = S.sel.get(id);
  if (!item) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'rm') S.sel.delete(id);
  else if (act === 'inc') item.weight = Math.min(4, Math.round((item.weight * 1.1 + 0.0001) * 1000) / 1000);
  else if (act === 'dec') item.weight = Math.max(0.1, Math.round((item.weight / 1.1) * 1000) / 1000);
  else if (act === 'flip') item.negative = !item.negative;
  refreshComposer();
});

$('#btnClearSel').onclick = () => {
  S.sel.clear();
  refreshComposer();
};

$('#btnSaveCollection').onclick = async () => {
  if (!S.sel.size) return toast('先选几个 tag 嘛', 'err');
  const name = window.prompt('这套 tag 叫什么？（比如「赛博朋克夜景」「兽耳少女」）', '新套组');
  if (!name) return;
  await api('/api/collections', {
    method: 'POST',
    body: JSON.stringify({ name, tagIds: [...S.sel.values()].map((i) => ({ id: i.id, weight: i.weight })) }),
  });
  await refreshCounts();
  toast(`已存为套组「${name}」`);
};

async function copyText(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

$$('.copy').forEach((btn) => {
  btn.onclick = async () => {
    const which = btn.dataset.copy === 'neg' ? '#negPrompt' : '#posPrompt';
    const text = $(which).value.trim();
    if (!text) return toast('还没拼出内容', 'err');
    if (await copyText(text)) {
      toast('已复制到剪贴板');
      const ids = [...S.sel.values()].filter((i) => (btn.dataset.copy === 'neg') === i.negative).map((i) => i.id);
      if (ids.length) api('/api/tags/use', { method: 'POST', body: JSON.stringify({ ids }) }).catch(() => {});
    } else toast('复制失败，手动选一下那段文字吧', 'err');
  };
});

/* ------------------------------ 搜索 / 排序 ------------------------------ */
let searchTimer = null;
$('#search').addEventListener('input', (e) => {
  S.q = e.target.value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadTags().catch(errToast), 180);
});
$('#sort').addEventListener('change', (e) => {
  S.sort = e.target.value;
  loadTags().catch(errToast);
});

/* ------------------------------ 批量操作 ------------------------------ */
$('#bulkCategory').addEventListener('change', async (e) => {
  const cat = e.target.value;
  if (!cat || !S.sel.size) return;
  await api('/api/tags/bulk', { method: 'POST', body: JSON.stringify({ ids: [...S.sel.keys()], patch: { category: cat } }) });
  e.target.value = '';
  await loadTags();
  await refreshCounts();
  toast(`已把 ${S.sel.size} 个 tag 改成「${catName(cat)}」`);
});

$('#bulkFav').onclick = async () => {
  if (!S.sel.size) return;
  await api('/api/tags/bulk', { method: 'POST', body: JSON.stringify({ ids: [...S.sel.keys()], patch: { favorite: true } }) });
  await loadTags();
  await refreshCounts();
  toast('已收藏');
};
$('#bulkUnfav').onclick = async () => {
  if (!S.sel.size) return;
  await api('/api/tags/bulk', { method: 'POST', body: JSON.stringify({ ids: [...S.sel.keys()], patch: { favorite: false } }) });
  await loadTags();
  await refreshCounts();
};
$('#bulkDelete').onclick = async () => {
  if (!S.sel.size) return;
  if (!window.confirm(`删除选中的 ${S.sel.size} 个 tag？`)) return;
  await api('/api/tags/bulk', { method: 'POST', body: JSON.stringify({ ids: [...S.sel.keys()], action: 'delete' }) });
  S.sel.clear();
  refreshComposer();
  await loadTags();
  await refreshCounts();
  toast('已删除');
};
$('#bulkClear').onclick = () => {
  S.sel.clear();
  refreshComposer();
};
$('#bulkAllOffline').onclick = async () => {
  const r = await api('/api/tags/reclassify', { method: 'POST', body: JSON.stringify({}) });
  await loadTags();
  await refreshCounts();
  toast(`离线重跑完成：${r.changed} 个 tag 换了分类`);
};
$('#bulkAllAi').onclick = async () => {
  const r = await api('/api/tags/ai-classify', { method: 'POST', body: JSON.stringify({}) });
  await loadTags();
  await refreshCounts();
  toast(`AI 分类完成：${r.changed} 个已归类，${r.unmatched} 个没认出来`);
};

/* ------------------------------ 粘贴导入 ------------------------------ */
function previewHtml(items) {
  const groups = new Map();
  for (const it of items) {
    const key = it.negative ? 'negative' : it.category;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const order = ['quality', 'negative', 'rating', 'artist', 'style', 'subject', 'character', 'appearance', 'expression', 'pose', 'clothing', 'accessory', 'object', 'background', 'lighting', 'camera', 'effect', 'text', 'other'];
  const sorted = [...groups.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  return sorted
    .map(([cat, list]) => {
      const color = catColor(cat);
      return `<div class="preview-group" style="color:${color}">
        <div class="ph"><b>${esc(catName(cat))}</b><span class="hint">${list.length}</span></div>
        <div class="pb">${list
          .map(
            (it) => `<span class="pv-item" data-name="${esc(it.name)}">
              <span style="color:#dbe6f6">${esc(it.name)}</span>
              ${it.weight !== 1 ? `<span class="hint">×${Math.round(it.weight * 100) / 100}</span>` : ''}
              <select data-pick="${esc(it.name)}">${S.categories
                .map((c) => `<option value="${c.id}" ${c.id === cat ? 'selected' : ''}>${esc(c.name)}</option>`)
                .join('')}</select>
              ${it.existing ? '' : '<span class="new">新</span>'}
            </span>`,
          )
          .join('')}</div>
      </div>`;
    })
    .join('');
}

function parseInto(container, items) {
  // 把预览里用户手动改过的分类收集回来
  const map = new Map();
  for (const sel of $$('select[data-pick]', container)) map.set(sel.dataset.pick, sel.value);
  return items.map((it) => ({ ...it, category: map.get(it.name) || it.category }));
}

let pasteItems = [];
function openPasteModal() {
  pasteItems = [];
  const { body } = openModal(
    '粘贴导入',
    `<div class="hint">把 NovelAI 里的整段提示词粘进来（支持 <b>{tag}</b>、<b>(tag:1.2)</b> 权重，支持 <b>Negative prompt:</b> 分段）。解析后可以逐个改分类，再入库。</div>
     <textarea id="pasteText" rows="7" spellcheck="false" placeholder="masterpiece, best quality, 1girl, solo, long hair, blue eyes, ..."></textarea>
     <div class="row">
       <button class="btn" id="pasteParse">解析预览</button>
       <button class="btn" id="pastePush">解析并直接入库</button>
       <span class="hint" id="pasteStat"></span>
     </div>
     <div id="pastePreview"></div>`,
    [
      { label: '取消', onClick: ({ close }) => close() },
      { label: '确认入库', cls: 'primary', id: 'pasteCommit', onClick: ({ close }) => commitPaste(close) },
    ],
  );

  const parse = async (autoSave) => {
    const text = body.querySelector('#pasteText').value.trim();
    if (!text) return toast('先粘点东西进来', 'err');
    const res = await api('/api/parse', { method: 'POST', body: JSON.stringify({ text }) });
    pasteItems = res.items;
    body.querySelector('#pastePreview').innerHTML = previewHtml(pasteItems);
    body.querySelector('#pasteStat').textContent = `共 ${pasteItems.length} 个 tag（正向 ${res.sections.positive} / 负面 ${res.sections.negative}）`;
    if (autoSave) await commitPaste();
  };

  body.querySelector('#pasteParse').onclick = () => parse(false);
  body.querySelector('#pastePush').onclick = () => parse(true);
  body.querySelector('#pasteText').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') parse(false);
  });
  setTimeout(() => body.querySelector('#pasteText').focus(), 40);
}

async function commitPaste(close) {
  if (!pasteItems.length) return toast('还没解析呢', 'err');
  const body = $('#modalBody');
  const items = parseInto(body, pasteItems);
  const r = await api('/api/tags', {
    method: 'POST',
    body: JSON.stringify({ tags: items.map((i) => ({ name: i.name, weight: i.weight, category: i.category })), source: 'paste' }),
  });
  close?.();
  await loadTags();
  await refreshCounts();
  toast(`入库完成：新增 ${r.added}，合并 ${r.updated}`);
}

$('#btnPaste').onclick = openPasteModal;
$('#emptyPaste').onclick = openPasteModal;

/* ------------------------------ 拖图提取 ------------------------------ */
function openImageModal() {
  let items = [];
  const { body } = openModal(
    '从图片提取 tag',
    `<div class="dropzone" id="drop">
       <span class="big">🖼</span>
       把 NovelAI 出的 PNG 拖到这里，或 <b>点我选择文件</b>
       <input type="file" id="fileInput" accept="image/png,image/*" hidden />
       <div class="hint" style="margin-top:8px">读取的是 PNG 内嵌的提示词（Comment / Description 块，含 Stealth 隐写兜底）。</div>
     </div>
     <div id="imgResult"></div>`,
    [
      { label: '关闭', onClick: ({ close }) => close() },
      { label: '确认入库', cls: 'primary', onClick: async ({ close }) => {
          if (!items.length) return toast('还没有可入库的 tag', 'err');
          const finalItems = parseInto(body, items);
          const r = await api('/api/tags', { method: 'POST', body: JSON.stringify({ tags: finalItems.map((i) => ({ name: i.name, weight: i.weight, category: i.category })), source: 'image' }) });
          close();
          await loadTags();
          await refreshCounts();
          toast(`入库完成：新增 ${r.added}，合并 ${r.updated}`);
        } },
    ],
  );

  const drop = body.querySelector('#drop');
  const input = body.querySelector('#fileInput');
  drop.onclick = () => input.click();
  input.onchange = () => input.files[0] && handleFile(input.files[0]);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('hot'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('hot'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('hot');
    const f = e.dataTransfer.files[0];
    if (f) handleFile(f);
  });

  async function handleFile(file) {
    if (!/png/i.test(file.type) && !/\.png$/i.test(file.name)) return toast('只认 PNG（NAI 出图就是 PNG）', 'err');
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(file);
    });
    const res = await api('/api/image', { method: 'POST', body: JSON.stringify({ dataUrl }) });
    items = res.items;
    const metaRows = Object.entries(res.meta || {})
      .filter(([k, v]) => v !== undefined && v !== '' && k !== 'chunks')
      .map(([k, v]) => `<div class="update-item"><span class="k">${esc(k)}</span><span class="v">${esc(String(v))}</span></div>`)
      .join('');
    body.querySelector('#imgResult').innerHTML = `
      <div class="hint">识别到 ${items.length} 个 tag ${res.meta?.stealth ? '（走的是 Stealth 隐写通道）' : ''}</div>
      ${metaRows ? `<div class="preview-group"><div class="ph"><b>图片参数</b></div><div class="pb" style="flex-direction:column;align-items:stretch">${metaRows}</div></div>` : ''}
      ${previewHtml(items)}
      <label class="field">原始正向提示词<textarea rows="3" readonly>${esc(res.prompt)}</textarea></label>
      ${res.negative ? `<label class="field">原始负面提示词<textarea rows="3" readonly>${esc(res.negative)}</textarea></label>` : ''}`;
  }
}
$('#btnImage').onclick = openImageModal;

/* ------------------------------ 画师汇总 ------------------------------ */
async function openArtistPanel() {
  const d = await api('/api/tags?category=artist&limit=500&sort=name');
  const list = (d.tags || []).slice().sort((a, b) => (b.imageCount || 0) - (a.imageCount || 0) || a.name.localeCompare(b.name));
  const picked = new Set();

  const rowsHtml = () =>
    list
      .map(
        (t) => `<label class="artist-row" data-id="${t.id}">
          <input type="checkbox" ${picked.has(t.id) ? 'checked' : ''} />
          <span class="nm">${esc(t.name)}</span>
          <span class="n">${t.imageCount || 0} 张</span>
        </label>`,
      )
      .join('');

  const { body } = openModal(
    `画师汇总 · ${list.length} 个`,
    `<div class="hint">按用到它的图数排序。勾几个可以拼成画师串存成套组。</div>
     <div class="row">
       <input type="search" id="artSearch" placeholder="过滤画师名" style="flex:1" />
       <button class="btn tiny" id="artTop">勾前 10 个常用的</button>
       <button class="btn tiny" id="artClear">清空</button>
     </div>
     <div class="artist-list" id="artistList">${rowsHtml()}</div>
     <div class="hint">已选 <b id="artCount">0</b> 个</div>`,
    [
      { label: '加入拼装器', onClick: () => applyPicked() },
      { label: '存成画师串套组', cls: 'primary', onClick: () => saveAsCollection() },
      { label: '关闭', onClick: ({ close }) => close() },
    ],
  );

  const syncCount = () => { body.querySelector('#artCount').textContent = String(picked.size); };

  function applyPicked() {
    if (!picked.size) return toast('先勾几个画师', 'err');
    for (const t of list) {
      if (picked.has(t.id)) S.sel.set(t.id, { id: t.id, name: t.name, weight: 1, negative: false });
    }
    refreshComposer();
    toast(`已加入 ${picked.size} 个画师 tag`);
  }

  async function saveAsCollection() {
    if (!picked.size) return toast('先勾几个画师', 'err');
    const name = window.prompt('这套画师串叫什么？', `画师串 · 常用${picked.size}人`);
    if (!name) return;
    await api('/api/collections', {
      method: 'POST',
      body: JSON.stringify({ name, tagIds: list.filter((t) => picked.has(t.id)).map((t) => ({ id: t.id, weight: 1 })) }),
    });
    await loadState();
    toast(`已存套组「${name}」`);
  }

  body.querySelector('#artistList').addEventListener('change', (e) => {
    const row = e.target.closest('.artist-row');
    if (!row) return;
    const id = Number(row.dataset.id);
    if (e.target.checked) picked.add(id);
    else picked.delete(id);
    syncCount();
  });

  body.querySelector('#artTop').onclick = () => {
    list.slice(0, 10).forEach((t) => picked.add(t.id));
    body.querySelector('#artistList').innerHTML = rowsHtml();
    syncCount();
  };
  body.querySelector('#artClear').onclick = () => {
    picked.clear();
    body.querySelector('#artistList').innerHTML = rowsHtml();
    syncCount();
  };
  body.querySelector('#artSearch').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const row of body.querySelectorAll('.artist-row')) {
      const nm = row.querySelector('.nm').textContent.toLowerCase();
      row.hidden = q && !nm.includes(q);
    }
  });
}
$('#btnArtist').onclick = () => openArtistPanel().catch(errToast);

/* ------------------------------ 跑图面板 ------------------------------ */
let runPollTimer = null;

async function openRunPanel(startTab = 'auto') {
  const [cfgRes, outRes] = await Promise.all([
    api('/api/run/configs').catch(() => ({ configs: [] })),
    api('/api/run/outputs').catch(() => ({ images: [] })),
  ]);

  const cards = (cfgRes.configs || [])
    .map(
      (c) => `<div class="runcard">
        <div class="rc-top"><b>${esc(c.file)}</b><span class="hint">${esc(c.model || '')}</span></div>
        <div class="rc-subs">${
          (c.subjects || [])
            .map((s) => `${esc(s.name)} ×${s.n}${s.multi ? ` <span class="rc-badge">${s.multi}人</span>` : ''}`)
            .join(' · ') || '<span class="hint">空配置</span>'
        }</div>
        <div class="rc-actions">
          <button class="btn tiny primary" data-run="${esc(c.file)}">开跑</button>
          <button class="btn tiny" data-dry="${esc(c.file)}">预演（不出图）</button>
        </div>
      </div>`,
    )
    .join('');

  const { body } = openModal(
    '🚀 跑图',
    `<div class="runtabs">
       <button class="rtab on" data-tab="auto">⚡ 自动（配方）</button>
       <button class="rtab" data-tab="custom">🎛 自定义</button>
     </div>

     <div id="runAuto">
       <div class="hint">点开就跑，配方写在 <code>data/runner*.json</code> 里。</div>
       <div class="runlist">${cards || '<span class="hint">data 目录下没有 runner*.json</span>'}</div>
     </div>

     <div id="runCustom" hidden>
       <div class="runform">
         <label class="rf-full">提示词<textarea id="rfPrompt" rows="3" placeholder="1girl, solo, white hair, ..."></textarea></label>
         <div class="rf-insert">
           <input type="search" id="rfTagSearch" placeholder="从标签库插 tag…" />
           <div class="rf-taglist" id="rfTagList" hidden></div>
         </div>
         <label class="rf-full">负面<textarea id="rfNeg" rows="2" placeholder="留空 = 用 runner.json 里的默认负面"></textarea></label>
         <div class="rf-presets">
           <span class="rf-label">尺寸</span>
           <button class="btn tiny" data-size="832x1216">竖 832×1216</button>
           <button class="btn tiny" data-size="1216x832">横 1216×832</button>
           <button class="btn tiny" data-size="1024x1024">方 1024</button>
           <span class="rf-label" style="margin-left:8px">负面</span>
           <button class="btn tiny" data-neg="heavy">重度</button>
           <button class="btn tiny" data-neg="light">轻度</button>
           <button class="btn tiny" data-neg="none">清空</button>
           <button class="btn tiny" data-quality="1">＋质量词</button>
         </div>
         <div class="rf-chars">
           <div class="rf-label">角色分段（多了会自动按位置摆）<button class="mini" id="rfAddChar" title="加一个角色">＋</button></div>
           <div id="rfCharList" class="rf-char-rows"></div>
         </div>
         <div class="rf-row">
           <label>宽<input id="rfW" type="number" value="832" step="64" min="256"></label>
           <label>高<input id="rfH" type="number" value="1216" step="64" min="256"></label>
           <label>步数<input id="rfSteps" type="number" value="28" min="1" max="50"></label>
           <label>引导<input id="rfScale" type="number" value="5" step="0.5" min="1" max="20"></label>
         </div>
         <div class="rf-row">
           <label>采样器<select id="rfSampler">
             <option value="k_euler_ancestral">Euler Ancestral</option>
             <option value="k_euler">Euler</option>
             <option value="k_dpmpp_2m">DPM++ 2M</option>
             <option value="k_dpmpp_2s_ancestral">DPM++ 2S Ancestral</option>
             <option value="k_dpmpp_sde">DPM++ SDE</option>
           </select></label>
           <label>种子<input id="rfSeed" type="number" value="0" title="0 = 随机"></label>
           <label>张数<input id="rfN" type="number" value="1" min="1" max="20"></label>
           <label class="chk"><input type="checkbox" id="rfArtist" checked> 画师串</label>
         </div>
         <div class="rf-actions">
           <button class="btn primary" id="rfGo">开跑</button>
           <button class="btn" id="rfDry">预演</button>
         </div>
       </div>
     </div>

     <div class="side-title" style="padding:10px 0 6px">刚出的图 <span class="hint" id="runOutCount"></span></div>
     <div class="runresults" id="runResults"></div>

     <div id="runstatus" class="hint" style="padding-top:6px"></div>
     <div class="side-title" style="padding:4px 0 6px">运行日志</div>
     <pre id="runlog" class="runlog">（还没开始）</pre>`,
    [
      {
        label: '停止',
        cls: 'danger',
        onClick: async () => {
          await api('/api/run/stop', { method: 'POST' }).catch(() => {});
          await refreshRunLog(body);
        },
      },
      { label: '关闭' },
    ],
  );

  // tab 切换
  const tabsEl = body.querySelector('.runtabs');
  const applyTab = (name) => {
    tabsEl.querySelectorAll('.rtab').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    body.querySelector('#runAuto').hidden = name !== 'auto';
    body.querySelector('#runCustom').hidden = name !== 'custom';
  };
  tabsEl.addEventListener('click', (e) => {
    const tab = e.target.closest('.rtab');
    if (tab) applyTab(tab.dataset.tab);
  });
  if (startTab === 'custom') applyTab('custom');

  // 自动配方
  body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-run],[data-dry]');
    if (!btn) return;
    const file = btn.dataset.run || btn.dataset.dry;
    btn.disabled = true;
    try {
      await api('/api/run/start', {
        method: 'POST',
        body: JSON.stringify({ config: file, dry: Boolean(btn.dataset.dry) }),
      });
    } catch (err) {
      errToast(err);
    }
    await refreshRunLog(body);
  });

  // 自定义
  body.querySelector('#rfGo').onclick = async () => {
    const payload = {
      prompt: body.querySelector('#rfPrompt').value.trim(),
      negative: body.querySelector('#rfNeg').value.trim(),
      width: body.querySelector('#rfW').value,
      height: body.querySelector('#rfH').value,
      steps: body.querySelector('#rfSteps').value,
      scale: body.querySelector('#rfScale').value,
      sampler: body.querySelector('#rfSampler').value,
      seed: body.querySelector('#rfSeed').value,
      n: body.querySelector('#rfN').value,
      useArtist: body.querySelector('#rfArtist').checked,
      characters: collectChars(),
    };
    if (!payload.prompt && !payload.characters.length) return errToast(new Error('先写提示词，或者加一个角色'));
    try {
      await api('/api/run/custom', { method: 'POST', body: JSON.stringify(payload) });
      await refreshRunLog(body);
    } catch (err) {
      errToast(err);
    }
  };
  body.querySelector('#rfDry').onclick = () => {
    errToast(new Error('自定义模式先不支持预演，直接开跑 1 张最省'));
  };

  // 结果图：下载 / 送工具
  renderRunOutputs(body, outRes.images || []);

  /* ---- 自定义表单的交互 ---- */

  // 尺寸预设
  body.querySelectorAll('[data-size]').forEach((b) => {
    b.onclick = () => {
      const [w, h] = b.dataset.size.split('x');
      body.querySelector('#rfW').value = w;
      body.querySelector('#rfH').value = h;
    };
  });

  // 负面预设
  const NEG_PRESETS = {
    heavy:
      'lowres, bad anatomy, bad hands, worst quality, low quality, bad quality, watermark, signature, username, artist name, logo, english text, chinese text, japanese text, text, letters, drawing, speech bubble, sign, signboard, neon sign, kanji, cluttered background, busy background, many objects, jpeg artifacts, extra digits, fewer digits, cropped, displeasing, ugly, deformed, extra limbs, missing limbs',
    light: 'lowres, bad anatomy, worst quality, low quality, watermark, signature, text, jpeg artifacts',
    none: '',
  };
  body.querySelectorAll('[data-neg]').forEach((b) => {
    b.onclick = () => {
      body.querySelector('#rfNeg').value = NEG_PRESETS[b.dataset.neg] || '';
    };
  });

  // 质量词
  body.querySelector('[data-quality]').onclick = () => {
    const ta = body.querySelector('#rfPrompt');
    const q = 'year 2025, best quality, very aesthetic, masterpiece, incredibly absurdres';
    if (!ta.value.includes('best quality')) ta.value = `${q}, ${ta.value}`.trim();
  };

  // 从标签库插 tag
  const searchEl = body.querySelector('#rfTagSearch');
  const listEl = body.querySelector('#rfTagList');
  let tagTimer = null;
  searchEl.oninput = () => {
    clearTimeout(tagTimer);
    const q = searchEl.value.trim();
    if (!q) {
      listEl.hidden = true;
      return;
    }
    tagTimer = setTimeout(async () => {
      const d = await api(`/api/tags?q=${encodeURIComponent(q)}&limit=12`).catch(() => ({ tags: [] }));
      listEl.innerHTML = (d.tags || [])
        .map((t) => `<button class="rf-tag" data-name="${esc(t.name)}">${esc(t.name)}<span class="hint">${esc(t.category)}</span></button>`)
        .join('') || '<span class="hint" style="padding:6px">没找到</span>';
      listEl.hidden = false;
    }, 220);
  };
  listEl.onclick = (e) => {
    const b = e.target.closest('[data-name]');
    if (!b) return;
    const ta = body.querySelector('#rfPrompt');
    const name = b.dataset.name;
    ta.value = ta.value.trim() ? `${ta.value.replace(/\s*,\s*$/, '')}, ${name}` : name;
    listEl.hidden = true;
    searchEl.value = '';
    ta.focus();
  };

  // 角色分段
  let charSeq = 0;
  const addCharRow = (defaultX) => {
    charSeq += 1;
    const wrap = body.querySelector('#rfCharList');
    const row = document.createElement('div');
    row.className = 'rf-char-row';
    const opts = (S.collections || [])
      .filter((c) => c.kind === 'oc')
      .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
      .join('');
    row.innerHTML = `
      <select class="rf-char-src">
        <option value="">（人设包）</option>${opts}
        <option value="__custom">手动写提示词</option>
      </select>
      <input class="rf-char-prompt" type="text" placeholder="角色提示词" hidden />
      <input class="rf-char-x" type="number" value="${defaultX}" min="0.05" max="0.95" step="0.05" title="横向位置 0~1" />
      <button class="mini danger rf-char-del" title="删掉">✕</button>`;
    wrap.appendChild(row);
    row.querySelector('.rf-char-src').onchange = (e) => {
      row.querySelector('.rf-char-prompt').hidden = e.target.value !== '__custom';
    };
    row.querySelector('.rf-char-del').onclick = () => row.remove();
  };
  body.querySelector('#rfAddChar').onclick = () => {
    const n = body.querySelectorAll('.rf-char-row').length;
    addCharRow((0.3 + n * 0.2).toFixed(2));
  };

  const collectChars = () =>
    [...body.querySelectorAll('.rf-char-row')]
      .map((row) => {
        const src = row.querySelector('.rf-char-src').value;
        const manual = row.querySelector('.rf-char-prompt').value.trim();
        const x = Number(row.querySelector('.rf-char-x').value) || 0.5;
        if (src === '__custom' && manual) return { prompt: manual, x };
        if (src && src !== '__custom') return { fromCollection: src, x };
        return null;
      })
      .filter(Boolean);

  await refreshRunLog(body);
  clearInterval(runPollTimer);
  runPollTimer = setInterval(() => {
    if ($('#backdrop').hidden) {
      clearInterval(runPollTimer);
      return;
    }
    refreshRunLog(body).catch(() => {});
    refreshRunOutputs(body).catch(() => {});
  }, 2000);
}

function renderRunOutputs(body, images) {
  const el = body.querySelector('#runResults');
  if (!el) return;
  body.querySelector('#runOutCount').textContent = images.length ? `（${images.length}）` : '';
  el.innerHTML = images.length
    ? images
        .map(
          (i) => `<figure class="outshot">
            <img loading="lazy" src="/api/run/output-file?day=${i.day}&name=${encodeURIComponent(i.name)}" alt="" />
            <figcaption>
              <a class="mini" href="/api/run/download?day=${i.day}&name=${encodeURIComponent(i.name)}" title="下载">⤓</a>
              <button class="mini" data-strip-dl="${i.day}|${encodeURIComponent(i.name)}" title="下载（去元数据）">🧹</button>
              <button class="mini" data-tool-send="watermark|${i.day}|${encodeURIComponent(i.name)}" title="送进水印">🖋</button>
              <button class="mini" data-tool-send="mosaic|${i.day}|${encodeURIComponent(i.name)}" title="送进打码">🧩</button>
            </figcaption>
          </figure>`,
        )
        .join('')
    : '<span class="hint">还没有出图</span>';

  el.onclick = (e) => {
    const sb = e.target.closest('[data-strip-dl]');
    if (sb) {
      const [sday, sname] = sb.dataset.stripDl.split('|');
      stripDownload(sday, decodeURIComponent(sname)).catch((err) => { console.error(err); alert('下载失败：' + err.message); });
      return;
    }
    const b = e.target.closest('[data-tool-send]');
    if (!b) return;
    const [tool, day, name] = b.dataset.toolSend.split('|');
    sendImageToTool(tool, day, decodeURIComponent(name));
  };
}

async function refreshRunOutputs(body) {
  const d = await api('/api/run/outputs').catch(() => null);
  if (d) renderRunOutputs(body, d.images || []);
}

/** 把一张出图送进工具页（工具页支持 ?img= 参数时直接载入） */
function sendImageToTool(tool, day, name) {
  const url = `/api/run/output-file?day=${day}&name=${encodeURIComponent(name)}`;
  openTool(tool, url);
}

async function refreshRunLog(body) {
  const s = await api('/api/run/status').catch(() => null);
  if (!s) return;
  const logEl = body.querySelector('#runlog');
  if (logEl) {
    logEl.textContent = (s.log || []).join('\n') || '（还没开始）';
    logEl.scrollTop = logEl.scrollHeight;
  }
  body.querySelectorAll('[data-run],[data-dry]').forEach((b) => {
    b.disabled = Boolean(s.running);
  });
  const statusEl = body.querySelector('#runstatus');
  if (statusEl) {
    statusEl.textContent = s.running
      ? `■ 运行中：${s.config}`
      : s.endedAt
        ? `已在 ${new Date(s.endedAt).toLocaleTimeString()} 结束（退出码 ${s.exitCode}）`
        : '';
  }
}

$('#btnRun').onclick = () => switchView('run');

/* ------------------------------ 内置工具（页面内嵌） ------------------------------ */
const TOOL_PAGES = {
  watermark: { src: '/tools/watermark/index.html', title: '🖋 水印工具' },
  mosaic: { src: '/tools/mosaic/index.html', title: '🧩 打码工具' },
};

function openTool(name, imgUrl = '') {
  const t = TOOL_PAGES[name];
  if (!t) return;
  document.body.dataset.tool = name;
  $('#toolTitle').textContent = t.title;
  const q = new URLSearchParams({ t: String(Date.now()) });
  if (imgUrl) q.set('img', imgUrl);
  $('#toolFrame').src = `${t.src}?${q}`;
  $('#toolPane').hidden = false;
  for (const sel of ['#grid', '#empty', '#imagePane', '#bulkbar']) {
    const el = $(sel);
    if (el) el.hidden = true;
  }
}

function closeTool() {
  $('#toolPane').hidden = true;
  $('#toolFrame').src = 'about:blank';
  delete document.body.dataset.tool;
  // 回到原来的视图
  switchView(S.view || 'tags').catch(() => {});
}

$('#btnWatermark').onclick = () => openTool('watermark');
$('#btnMosaic').onclick = () => openTool('mosaic');
$('#toolBack').onclick = closeTool;
$('#toolReload').onclick = () => {
  const f = $('#toolFrame');
  f.src = f.src.split('?')[0] + `?t=${Date.now()}`;
};

/* ------------------------------ 数据 / 导入导出 ------------------------------ */
function openDataModal() {
  const { body } = openModal(
    '数据 · 导入导出',
    `<div class="row">
       <a class="btn" href="/api/export?format=json" download>导出 JSON（含套组/模板/规则）</a>
       <a class="btn" href="/api/export?format=csv" download>导出 CSV</a>
       <button class="btn" id="importFileBtn">从文件导入…</button>
       <input type="file" id="importFile" accept=".json,.csv,.txt" hidden />
     </div>
     <label class="field">或者直接粘内容（JSON / CSV / 纯提示词都行）
       <textarea id="importText" rows="6" spellcheck="false" placeholder='也可以粘一整套 "masterpiece, best quality, ..." 文本'></textarea>
     </label>
     <div class="row">
       <select id="importFormat">
         <option value="auto">自动判断</option>
         <option value="json">JSON</option>
         <option value="csv">CSV</option>
       </select>
       <button class="btn primary" id="doImport">导入</button>
       <span class="hint" id="importStat"></span>
     </div>
     <hr style="border:0;border-top:1px solid var(--line-soft);margin:6px 0" />
     <div class="side-title" style="padding:0">自定义分类规则（优先于内置词库）</div>
     <div class="row">
       <input type="text" id="ruleKw" placeholder="关键词，比如 miku" style="flex:1" />
       <select id="ruleCat">${categoryOptions('character')}</select>
       <button class="btn" id="addRule">添加</button>
     </div>
     <div id="ruleList" class="update-list"></div>`,
    [
      { label: '重新分类所有「待归类」', onClick: async () => {
          const r = await api('/api/tags/reclassify', { method: 'POST', body: JSON.stringify({}) });
          await loadTags();
          await refreshCounts();
          renderRules();
          toast(`重跑完成：${r.changed} 个 tag 换了分类`);
        } },
      { label: '关闭', cls: 'primary', onClick: ({ close }) => close() },
    ],
  );

  function renderRules() {
    const list = $('#ruleList');
    list.innerHTML = S.rules.length
      ? S.rules
          .map(
            (r) => `<div class="rule-item">
              <span class="kw">${esc(r.keyword)}</span>
              <span class="cat" style="color:${catColor(r.category)}">${esc(catName(r.category))}</span>
              <button class="mini x" data-del-rule="${r.id}">删除</button>
            </div>`,
          )
          .join('')
      : '<div class="hint">还没有自定义规则。加上之后，命中的 tag 会直接进你指定的分类。</div>';
  }
  renderRules();

  $('#ruleList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-rule]');
    if (!del) return;
    await api(`/api/rules/${del.dataset.delRule}`, { method: 'DELETE' });
    const d = await api('/api/rules');
    S.rules = d.rules;
    renderRules();
  });

  $('#addRule').onclick = async () => {
    const kw = $('#ruleKw').value.trim();
    if (!kw) return;
    const cat = $('#ruleCat').value;
    await api('/api/rules', { method: 'POST', body: JSON.stringify({ keyword: kw, category: cat }) });
    $('#ruleKw').value = '';
    const d = await api('/api/rules');
    S.rules = d.rules;
    renderRules();
    toast(`规则已加：${kw} → ${catName(cat)}`);
  };

  $('#importFileBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async () => {
    const f = $('#importFile').files[0];
    if (!f) return;
    const text = await f.text();
    $('#importText').value = text.length > 200000 ? text.slice(0, 200000) : text;
    if (/\.json$/i.test(f.name)) $('#importFormat').value = 'json';
    if (/\.csv$/i.test(f.name)) $('#importFormat').value = 'csv';
  };

  $('#doImport').onclick = async () => {
    const content = $('#importText').value.trim();
    if (!content) return toast('没内容可导入', 'err');
    let format = $('#importFormat').value;
    if (format === 'auto') format = /^[[{"]/.test(content) ? 'json' : /,/.test(content) && /\n/.test(content) ? 'csv' : 'json';
    try {
      const r = await api('/api/import', { method: 'POST', body: JSON.stringify({ format, content }) });
      $('#importStat').textContent = `新增 ${r.added}，合并 ${r.updated}`;
      await loadTags();
      await refreshCounts();
      renderRules();
      toast(`导入完成：新增 ${r.added}，合并 ${r.updated}`);
    } catch (err) {
      toast(err.message, 'err');
    }
  };
}
$('#btnData').onclick = openDataModal;

/* ------------------------------ 设置 ------------------------------ */
function openSettingsModal() {
  const s = S.settings;
  openModal(
    '设置',
    `<div class="side-title" style="padding:0">AI 兜底分类（可选）</div>
     <div class="hint">内置词库认不出的 tag，可以调一个 OpenAI 兼容的接口来分类。填了才不会用到网络；不填也完全能用离线分类。</div>
     <label class="field">接口地址<input type="text" id="aiBaseUrl" value="${esc(s.aiBaseUrl || '')}" placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1" /></label>
     <div class="row">
       <label class="field" style="flex:1">模型<input type="text" id="aiModel" value="${esc(s.aiModel || '')}" placeholder="gpt-4o-mini / deepseek-chat / qwen2.5" /></label>
       <label class="field" style="flex:1">API Key<input type="password" id="aiApiKey" placeholder="${s.hasAiKey ? '已保存（留空不改）' : 'sk-...'}" /></label>
     </div>
     <hr style="border:0;border-top:1px solid var(--line-soft);margin:4px 0" />
     <div class="side-title" style="padding:0">手机访问口令（可选）</div>
     <div class="hint">设了口令之后，别人在局域网里打开也进不来。手机第一次打开时把地址里的 <b>?token=口令</b> 一起打开一次就行。</div>
     <label class="field">口令<input type="password" id="accessToken" placeholder="${s.hasToken ? '已设置（留空不改）' : '不设置 = 局域网内免密'}" /></label>
     <div class="row">
       <button class="btn" id="btnTestAi">测试 AI 接口</button>
       <span class="hint" id="aiTest"></span>
     </div>
     <hr style="border:0;border-top:1px solid var(--line-soft);margin:4px 0" />
     <div class="hint">数据库：<b>${esc(S.dbFile || '')}</b><br/>快捷键：Ctrl+K 搜索 · 点 tag 加入拼装器 · ⧉ 一键复制</div>`,
    [
      { label: '关闭', onClick: ({ close }) => close() },
      { label: '保存', cls: 'primary', onClick: async ({ close }) => {
          const patch = { aiBaseUrl: $('#aiBaseUrl').value.trim(), aiModel: $('#aiModel').value.trim() };
          if ($('#aiApiKey').value.trim()) patch.aiApiKey = $('#aiApiKey').value.trim();
          if ($('#accessToken').value.trim()) patch.token = $('#accessToken').value.trim();
          await api('/api/settings', { method: 'PUT', body: JSON.stringify({ patch }) });
          await loadState();
          toast('设置已保存');
          close();
        } },
    ],
  );

  $('#btnTestAi').onclick = async () => {
    const el = $('#aiTest');
    el.textContent = '测试中…';
    const patch = { aiBaseUrl: $('#aiBaseUrl').value.trim() || S.settings.aiBaseUrl || '', aiModel: $('#aiModel').value.trim() || S.settings.aiModel || '' };
    if ($('#aiApiKey').value.trim()) patch.aiApiKey = $('#aiApiKey').value.trim();
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ patch }) });
      await loadState();
      const r = await api('/api/ai-test', { method: 'POST', body: '{}' });
      el.textContent = `接口通了：${Object.entries(r.sample || {}).map(([k, v]) => `${k}→${v}`).join('，') || '无返回'}`;
    } catch (err) {
      el.textContent = `失败：${err.message}`;
    }
  };
}
$('#btnSettings').onclick = openSettingsModal;

/* ------------------------------ 新套组按钮 ------------------------------ */
$('#btnNewCollection').onclick = () => $('#btnSaveCollection').click();

/* ------------------------------ 视图切换 ------------------------------ */
for (const t of $$('.viewtabs .tab')) {
  t.addEventListener('click', () => switchView(t.dataset.view));
}

/* ---------------- 相似图集 ---------------- */
function setMode(mode) {
  S.imgMode = mode;
  try { localStorage.setItem('nai-img-mode', mode); } catch { /* ignore */ }
  for (const b of $$('.modes .mode')) b.classList.toggle('on', b.dataset.mode === mode);
  $('#imageGrid').hidden = mode !== 'wall';
  $('#albumList').hidden = mode !== 'album';
  $('#btnMoreImages').hidden = true;
  $('#btnMoreAlbums').hidden = true;
  $('#btnRebuildClusters').hidden = mode !== 'album';
  // 图集模式不需要搜索/排序/人物/分级筛选
  for (const sel of ['#imgSearch', '#imgSort', '#imgPerson']) $(sel).hidden = mode !== 'wall';
  $('#imgFavOnly').closest('.chk').hidden = mode !== 'wall';
  $('#chkSfw').closest('.chk').hidden = mode !== 'wall';
  $('#chkNsfw').closest('.chk').hidden = mode !== 'wall';
  $('#imgFilterClear').hidden = mode !== 'wall' || !S.imageTagFilter;
  if (mode === 'album') loadAlbums(true).catch(errToast);
  else loadImages(true).catch(errToast);
}

async function loadAlbums(reset) {
  if (reset) {
    S.clusters = [];
    S.clusterOffset = 0;
  }
  const d = await api(`/api/clusters?limit=30&offset=${S.clusterOffset}&minSize=2`);
  S.clusters = reset ? d.clusters : S.clusters.concat(d.clusters);
  S.clusterOffset = S.clusters.length;
  S.clusterStats = d.stats;
  renderAlbums();
}

function renderAlbums() {
  const wrap = $('#albumList');
  $('#imgStat').textContent = S.clusterStats
    ? `${S.clusterStats.clusters} 个图集 / 覆盖 ${S.clusterStats.images} 张图`
    : '';
  if (!S.clusters.length) {
    wrap.innerHTML = `<div class="empty"><div class="empty-emoji">🗂</div>
      <p>还没有分组。点「重新分组」，我会按提示词的相似度把同一套配方出的图归到一起。</p></div>`;
    $('#btnMoreAlbums').hidden = true;
    return;
  }
  wrap.innerHTML = S.clusters
    .map(
      (c) => `<section class="album" data-cid="${c.id}">
        <div class="album-head">
          <span class="nm">${esc(c.name || '未命名图集')}</span>
          <span class="ct">${c.size} 张</span>
          <button class="more" data-cluster-open="${c.id}">展开全部</button>
        </div>
        <div class="album-row">${c.images
          .map(
            (img) => `<figure class="shot" data-id="${img.id}">
              <img loading="lazy" src="/api/images/${img.id}/file?thumb=1" alt="" />
              <figcaption>${img.width}×${img.height}${img.steps ? ' · ' + img.steps + '步' : ''}</figcaption>
            </figure>`,
          )
          .join('')}</div>
      </section>`,
    )
    .join('');
  $('#btnMoreAlbums').hidden = S.clusters.length >= (S.clusterStats?.clusters || 0);
}

async function openCluster(id) {
  const d = await api(`/api/clusters/${id}`);
  const c = d.cluster;
  openModal(
    `图集 · ${c.name}`,
    `<div class="hint">${c.images.length} 张 · 点图看 tag</div>
     <div class="album-row" style="flex-wrap:wrap;overflow:visible">${c.images
       .map(
         (img) => `<figure class="shot" data-id="${img.id}" style="width:120px">
           <img loading="lazy" src="/api/images/${img.id}/file?thumb=1" alt="" />
           <figcaption>${img.width}×${img.height}</figcaption>
         </figure>`,
       )
       .join('')}</div>`,
    [{ label: '关闭', onClick: ({ close }) => close() }],
  );
  $('#modalBody').addEventListener('click', (e) => {
    const shot = e.target.closest('.shot');
    if (shot) openImage(Number(shot.dataset.id)).catch(errToast);
  });
}

/* ------------------------------ 例图视图 ------------------------------ */
function switchView(v) {
  S.view = v;
  for (const t of $$('.viewtabs .tab')) t.classList.toggle('on', t.dataset.view === v);
  $('#grid').hidden = v !== 'tags';
  $('#imagePane').hidden = v !== 'images';
  const rp = $('#runPane');
  if (rp) rp.hidden = v !== 'run';
  const comp = $('#composer');
  if (comp) comp.hidden = v === 'run';
  if (v === 'run') {
    $('#bulkbar').classList.remove('on');
    $('#empty').hidden = true;
    initRunView();
  } else if (v === 'tags') {
    $('#grid').hidden = false;
    renderGrid();
    $('#bulkbar').classList.toggle('on', S.sel.size > 0);
  } else {
    $('#bulkbar').classList.remove('on');
    $('#empty').hidden = true;
    if (S.imgMode === 'album') loadAlbums(true).catch(errToast);
    else loadImages(true).catch(errToast);
  }
}

/* ------------------------------ 跑图主视图 ------------------------------ */
const RP_NEG_PRESET =
  'lowres, bad anatomy, bad hands, worst quality, low quality, bad quality, watermark, signature, username, artist name, logo, english text, chinese text, japanese text, text, letters, drawing, speech bubble, sign, signboard, neon sign, kanji, cluttered background, busy background, many objects, jpeg artifacts, extra digits, fewer digits, cropped, displeasing, ugly, deformed, extra limbs, missing limbs';

let rpInited = false;
let rpPollTimer = null;
let rpCharSeq = 0;

/* ---- 表单状态本地持久化（关页面再打开还在） ---- */
const RP_STATE_KEY = 'nai-run-state';
let rpSaveTimer = null;
let rpEffortLevel = 'high';
let rpPosMode = 'auto'; // 'auto' = AI's Choice（不传坐标），'custom' = 手摆位置
let rpRefs = []; // 角色参考图：{ b64, type, strength }，不持久化（太大）

/** Position 模式：auto 时不传坐标（对齐官网 AI's Choice），custom 才用位置板 */
function rpApplyPosMode(mode, save = true) {
  rpPosMode = mode === 'custom' ? 'custom' : 'auto';
  document.querySelectorAll('.rp-pm').forEach((b) => {
    b.classList.toggle('on', b.dataset.pm === rpPosMode);
  });
  document.querySelectorAll('.rcc-pos-bwrap').forEach((el) => {
    el.classList.toggle('hide', rpPosMode !== 'custom');
  });
  // AI's Choice 下 x/y 也不显示，免得以为它在起作用
  document.querySelectorAll('.rcc-foot .xc, .rcc-foot .yc').forEach((el) => {
    el.classList.toggle('hide', rpPosMode !== 'custom');
  });
  if (save) rpSaveDebounced();
}

/** Effort 切换：medium 走 nai-diffusion-5-full-medium，锁 14 步 / Euler Ancestral */
function rpApplyEffort(level, save = true) {
  rpEffortLevel = level === 'medium' ? 'medium' : 'high';
  document.querySelectorAll('.rp-eff').forEach((b) => {
    b.classList.toggle('active', b.dataset.effort === rpEffortLevel);
  });
  const hint = $('#rpEffortHint');
  const steps = $('#rpSteps');
  const sampler = $('#rpSampler');
  if (rpEffortLevel === 'medium') {
    if (hint) hint.textContent = 'Medium：锁 14 步 / 只 Euler Ancestral / 负面不生效（要用 -3::tag:: 负权重），省约 42%';
    if (steps && !steps.disabled) { steps.dataset.prev = steps.value; steps.value = 14; steps.disabled = true; }
    if (sampler && !sampler.disabled) { sampler.dataset.prev = sampler.value; sampler.value = 'k_euler_ancestral'; sampler.disabled = true; }
  } else {
    if (hint) hint.textContent = '';
    if (steps) { steps.disabled = false; if (steps.dataset.prev) steps.value = steps.dataset.prev; }
    if (sampler) { sampler.disabled = false; if (sampler.dataset.prev) sampler.value = sampler.dataset.prev; }
  }
  if (save) rpSaveDebounced();
}

function rpCollectState() {
  const val = (sel) => {
    const el = $(sel);
    return el ? el.value : '';
  };
  const chars = [...document.querySelectorAll('#rpCharList .rcc')].map((card) => ({
    prompt: card.querySelector('.rcc-text[data-tab="pos"]')?.value || '',
    uc: card.querySelector('.rcc-text[data-tab="uc"]')?.value || '',
    src: card.querySelector('.rp-char-src')?.value || '',
    x: card.querySelector('.rp-char-x')?.value || '0.5',
    y: card.querySelector('.rp-char-y')?.value || '0.5',
    disabled: card.dataset.disabled === '1',
    name: card.dataset.customName || '',
    collapsed: card.classList.contains('collapsed'),
  }));
  return {
    pos: val('#rpPos'),
    artist: val('#rpArtistText'),
    neg: val('#rpNeg'),
    w: val('#rpW'),
    h: val('#rpH'),
    steps: val('#rpSteps'),
    scale: val('#rpScale'),
    sampler: val('#rpSampler'),
    noise: val('#rpNoise') || 'karras',
    cfgRescale: val('#rpCfgRescale') || '0',
    ucPreset: val('#rpUcPreset') || '0',
    quality: $('#rpQuality') ? $('#rpQuality').checked : true,
    smea: $('#rpSmea') ? $('#rpSmea').checked : false,
    smeaDyn: $('#rpSmeaDyn') ? $('#rpSmeaDyn').checked : false,
    dynTh: $('#rpDynTh') ? $('#rpDynTh').checked : false,
    seed: val('#rpSeed'),
    n: val('#rpN'),
    useArtist: $('#rpUseArtist') ? $('#rpUseArtist').checked : true,
    effort: rpEffortLevel,
    posMode: rpPosMode,
    chars,
  };
}

let rpPushTimer = null;

/* 表单状态也推一份到服务端（data/run-state.json）：
   浏览器 localStorage 被清掉 / 换了浏览器时还能从服务端拉回来 */
function rpPushServerState(obj) {
  clearTimeout(rpPushTimer);
  rpPushTimer = setTimeout(() => {
    try {
      fetch('/api/run/state', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state: obj }),
      }).catch(() => { /* ignore */ });
    } catch { /* ignore */ }
  }, 700);
}

function rpSaveState() {
  try {
    const obj = rpCollectState();
    obj.savedAt = Date.now();
    const next = JSON.stringify(obj);
    const prev = localStorage.getItem(RP_STATE_KEY);
    // 覆盖前留一份上一版（防止空状态把用户填的东西冲掉）
    if (prev && prev !== next && prev.length > 40) {
      localStorage.setItem(`${RP_STATE_KEY}-bak`, prev);
    }
    localStorage.setItem(RP_STATE_KEY, next);
    rpPushServerState(obj);
  } catch { /* ignore */ }
}

function rpSaveDebounced() {
  clearTimeout(rpSaveTimer);
  rpSaveTimer = setTimeout(rpSaveState, 250);
}

function rpRestoreState() {
  let s = null;
  try {
    s = JSON.parse(localStorage.getItem(RP_STATE_KEY) || 'null');
  } catch { /* ignore */ }
  if (!s) return false;
  const set = (sel, v) => {
    const el = $(sel);
    if (el && v !== undefined && v !== null && v !== '') el.value = v;
  };
  set('#rpPos', s.pos);
  set('#rpArtistText', s.artist);
  set('#rpNeg', s.neg);
  set('#rpW', s.w);
  set('#rpH', s.h);
  set('#rpSteps', s.steps);
  set('#rpScale', s.scale);
  set('#rpSampler', s.sampler);
  if (s.noise) set('#rpNoise', s.noise);
  if (s.cfgRescale !== undefined) set('#rpCfgRescale', s.cfgRescale);
  if (s.ucPreset !== undefined) set('#rpUcPreset', s.ucPreset);
  const chk = (sel, v) => { const el = $(sel); if (el && typeof v === 'boolean') el.checked = v; };
  chk('#rpQuality', s.quality);
  chk('#rpSmea', s.smea);
  chk('#rpSmeaDyn', s.smeaDyn);
  chk('#rpDynTh', s.dynTh);
  // 旧版默认把 seed 存成 '0'（= 固定种子，导致每次同一张），恢复时清空当随机
  set('#rpSeed', s.seed === '0' ? '' : s.seed);
  set('#rpN', s.n);
  if ($('#rpUseArtist') && typeof s.useArtist === 'boolean') $('#rpUseArtist').checked = s.useArtist;
  if (s.effort === 'medium' || s.effort === 'high') {
    setTimeout(() => rpApplyEffort(s.effort, false), 0);
  }
  // 老版本没有 posMode，默认 AI's Choice（以前是强制按坐标摆）
  setTimeout(() => rpApplyPosMode(s.posMode === 'custom' ? 'custom' : 'auto', false), 0);
  if (Array.isArray(s.chars)) {
    for (const c of s.chars) {
      const card = rpAddCharRow(c.x || '0.5');
      if (!card) continue;
      const pos = card.querySelector('.rcc-text[data-tab="pos"]');
      const uc = card.querySelector('.rcc-text[data-tab="uc"]');
      if (pos && c.prompt) pos.value = c.prompt;
      if (uc && c.uc) uc.value = c.uc;
      const yIn = card.querySelector('.rp-char-y');
      if (yIn && c.y) {
        yIn.value = c.y;
        yIn.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (c.disabled) {
        card.classList.add('muted');
        card.dataset.disabled = '1';
        const btn = card.querySelector('.rcc-btn.mute');
        if (btn) btn.title = '已禁用，点一下启用';
      }
      if (c.name) card.dataset.customName = c.name;
      if (c.collapsed) {
        card.classList.add('collapsed');
        const caret = card.querySelector('.rcc-caret');
        if (caret) caret.textContent = '▸';
      }
    }
    rpRenameChars();
  }
  return true;
}

function rpCharIndex(card) {
  const list = [...$('#rpCharList').querySelectorAll('.rcc')];
  return list.indexOf(card);
}

function rpRenameChars() {
  [...$('#rpCharList').querySelectorAll('.rcc')].forEach((c, i) => {
    const n = c.querySelector('.rcc-name');
    // 用户改过名的保留自定义名字，没改过的跟着序号走
    if (n) n.textContent = c.dataset.customName || `Character ${i + 1}`;
  });
}

function rpAddCharRow(defaultX = '0.5') {
  const card = document.createElement('div');
  card.className = 'rcc';
  const opts = (S.collections || [])
    .filter((c) => c.kind === 'oc')
    .map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`)
    .join('');
  card.innerHTML = `
    <div class="rcc-head">
      <span class="rcc-caret">▾</span>
      <span class="rcc-sex">♀</span>
      <span class="rcc-name" title="点一下可以改名">Character</span>
      <button class="rcc-btn up" title="上移">▲</button>
      <button class="rcc-btn down" title="下移">▼</button>
      <button class="rcc-btn mute" title="暂时禁用（内容保留，不参与这次生成）">✕</button>
      <button class="rcc-btn del" title="删除这个角色">🗑</button>
    </div>
    <div class="rcc-tabs">
      <button class="rcc-tab active" data-tab="pos">Prompt</button>
      <button class="rcc-tab" data-tab="uc">Undesired Content</button>
    </div>
    <textarea class="rcc-text" data-tab="pos" rows="4" spellcheck="false"
      placeholder="这个角色的提示词…（点 tag 库也会加到当前角色里）"></textarea>
    <textarea class="rcc-text" data-tab="uc" rows="4" spellcheck="false" hidden
      placeholder="这个角色不要的内容（可选）"></textarea>
    <div class="rcc-pos-bwrap">
      <div class="rcc-pos"><div class="rcc-pos-dot"></div></div>
    </div>
    <div class="rcc-foot">
      <select class="src rp-char-src" title="载入人设包"><option value="">人设包…</option>${opts}</select>
      <input class="rp-char-x xc" type="number" value="${defaultX}" min="0.05" max="0.95" step="0.05" title="横向位置 x" />
      <input class="rp-char-y yc" type="number" value="0.5" min="0.05" max="0.95" step="0.05" title="纵向位置 y" />
    </div>`;
  $('#rpCharList').appendChild(card);
  // 新建的卡片要跟随当前 Position 模式（AI's Choice 下不显示位置板）
  const posWrap = card.querySelector('.rcc-pos-bwrap');
  if (posWrap) posWrap.classList.toggle('hide', rpPosMode !== 'custom');
  card.querySelectorAll('.rcc-foot .xc, .rcc-foot .yc').forEach((el) => {
    el.classList.toggle('hide', rpPosMode !== 'custom');
  });
  rpRenameChars();

  // 位置可视化：拖小圆点设 x/y
  const pad = card.querySelector('.rcc-pos');
  const dot = card.querySelector('.rcc-pos-dot');
  const xIn = card.querySelector('.rp-char-x');
  const yIn = card.querySelector('.rp-char-y');
  const syncDot = () => {
    const x = Number(xIn.value) || 0.5;
    const y = Number(yIn.value) || 0.5;
    dot.style.left = `${x * 100}%`;
    dot.style.top = `${y * 100}%`;
  };
  const setFromEvent = (e) => {
    const r = pad.getBoundingClientRect();
    const x = Math.min(0.95, Math.max(0.05, (e.clientX - r.left) / r.width));
    const y = Math.min(0.95, Math.max(0.05, (e.clientY - r.top) / r.height));
    xIn.value = x.toFixed(2);
    yIn.value = y.toFixed(2);
    syncDot();
    rpSaveDebounced();
  };
  let dragging = false;
  pad.addEventListener('pointerdown', (e) => {
    dragging = true;
    try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    setFromEvent(e);
  });
  pad.addEventListener('pointermove', (e) => { if (dragging) setFromEvent(e); });
  pad.addEventListener('pointerup', () => { dragging = false; });
  pad.addEventListener('pointercancel', () => { dragging = false; });
  xIn.addEventListener('input', syncDot);
  yIn.addEventListener('input', syncDot);
  syncDot();

  // 点头部（空白处 / 卡名之外的区域）折叠这张卡
  const head = card.querySelector('.rcc-head');
  const caret = card.querySelector('.rcc-caret');
  head.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;       // 按钮不触发折叠
    if (e.target.closest('.rcc-name')) return;    // 点名字是改名
    card.classList.toggle('collapsed');
    caret.textContent = card.classList.contains('collapsed') ? '▸' : '▾';
    rpSaveDebounced();
  });

  // 点卡名直接改名（回车/失焦保存）
  const nameEl = card.querySelector('.rcc-name');
  nameEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (nameEl.getAttribute('contenteditable') === 'true') return;
    nameEl.setAttribute('contenteditable', 'true');
    nameEl.focus();
    const range = document.createRange();
    range.selectNodeContents(nameEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  const commitName = () => {
    if (nameEl.getAttribute('contenteditable') !== 'true') return;
    nameEl.removeAttribute('contenteditable');
    const txt = (nameEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (txt) card.dataset.customName = txt;
    else delete card.dataset.customName;
    rpRenameChars();
    rpSaveDebounced();
  };
  nameEl.addEventListener('blur', commitName);
  nameEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); nameEl.blur(); }
    if (e.key === 'Escape') { delete card.dataset.customName; nameEl.blur(); }
  });

  const pos = card.querySelector('.rcc-text[data-tab="pos"]');
  const uc = card.querySelector('.rcc-text[data-tab="uc"]');
  card.querySelectorAll('.rcc-tab').forEach((tab) => {
    tab.onclick = () => {
      card.querySelectorAll('.rcc-tab').forEach((t) => t.classList.toggle('active', t === tab));
      pos.hidden = tab.dataset.tab !== 'pos';
      uc.hidden = tab.dataset.tab !== 'uc';
    };
  });
  card.querySelector('.rcc-btn.up').onclick = () => {
    const prev = card.previousElementSibling;
    if (prev) {
      $('#rpCharList').insertBefore(card, prev);
      rpRenameChars();
      rpSaveDebounced();
    }
  };
  card.querySelector('.rcc-btn.down').onclick = () => {
    const next = card.nextElementSibling;
    if (next) {
      $('#rpCharList').insertBefore(next, card);
      rpRenameChars();
      rpSaveDebounced();
    }
  };
  card.querySelector('.rcc-btn.del').onclick = () => {
    card.remove();
    rpRenameChars();
    rpSaveDebounced();
  };
  card.querySelector('.rcc-btn.mute').onclick = () => {
    const off = !card.classList.contains('muted');
    card.classList.toggle('muted', off);
    card.dataset.disabled = off ? '1' : '0';
    const btn = card.querySelector('.rcc-btn.mute');
    if (btn) btn.title = off ? '已禁用，点一下启用' : '暂时禁用（内容保留，不参与这次生成）';
    rpSaveDebounced();
  };
  card.querySelector('.rp-char-src').onchange = (e) => {
    const name = e.target.value;
    if (!name) return;
    const col = (S.collections || []).find((c) => c.name === name);
    if (col) {
      // 把人设包里的 tag 填进 Prompt（保留原权重写法），追加不覆盖
      rpFillCharFromCollection(card, col);
    }
    e.target.value = '';
  };
  pos.addEventListener('input', rpSaveDebounced);
  uc.addEventListener('input', rpSaveDebounced);
  card.querySelector('.rp-char-x').addEventListener('input', rpSaveDebounced);
  return card;
}

/** 把人设包 tag 填进角色卡片的 Prompt 框 */
async function rpFillCharFromCollection(card, col) {
  const pos = card.querySelector('.rcc-text[data-tab="pos"]');
  if (!pos) return;
  try {
    const r = await fetch(`/api/collections/${col.id}`);
    const d = await r.json();
    const tags = (d.tags || d.collection?.tags || [])
      .filter((t) => !t.role || t.role === 'body' || t.role === 'wear')
      .map((t) => t.raw || t.name);
    if (!tags.length) return;
    const cur = pos.value.trim();
    pos.value = cur ? `${cur.replace(/,\s*$/, '')}, ${tags.join(', ')}` : tags.join(', ');
    rpSaveState();
  } catch { /* ignore */ }
}

/** 行内 select 改了之后同步 prompt 显隐（恢复状态时也用） */
function nudgeRpHidden() {
  /* 旧版单行布局用的，保留空实现避免旧调用报错 */
}

function rpAppend(ta, name) {
  if (!ta) return;
  const v = ta.value.trim();
  const has = v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (has.includes(name.toLowerCase())) return;
  ta.value = v ? `${v.replace(/\s*,\s*$/, '')}, ${name}` : name;
}

function rpUpdateCounts() {
  const pos = $('#rpPos').value.trim();
  const art = $('#rpArtistText').value.trim();
  const neg = $('#rpNeg').value.trim();
  const n = (s) => (s ? s.split(',').filter((x) => x.trim()).length : 0);
  const posN = $('#rpPosN');
  const artN = $('#rpArtistN');
  const posN2 = $('#rpPosN2');
  const negN = $('#rpNegN');
  if (posN) posN.textContent = n(pos);
  if (posN2) posN2.textContent = n(pos);
  if (negN) negN.textContent = n(neg);
  if (artN) artN.textContent = n(art);
}

function rpRenderTags() {
  const q = ($('#rpSearch').value || '').trim().toLowerCase();
  const cat = $('#rpCat').value;
  const list = (S.tags || [])
    .filter((t) => (!cat || t.category === cat) && (!q || t.name.toLowerCase().includes(q)))
    .slice(0, 500);
  $('#rpGrid').innerHTML =
    list
      .map(
        (t) => `<button class="rt-tag" data-name="${esc(t.name)}" data-cat="${esc(t.category)}">
          <span class="rt-n">${esc(t.name)}</span><span class="rt-c">${esc(t.category)}</span>
        </button>`,
      )
      .join('') || '<span class="hint" style="padding:12px">没找到</span>';
}

async function initRunView() {
  if (rpInited) {
    rpRenderTags();
    return;
  }
  rpInited = true;

  // 先恢复上次的表单内容（提示词/画师区/负面/参数/角色分段）：
  // 先看浏览器 localStorage，再对比服务端备份 data/run-state.json，谁新用谁
  // （浏览器缓存被清时 localStorage 是空的，服务端那份能把表单救回来）
  try {
    let localSaved = 0;
    try {
      const ls = JSON.parse(localStorage.getItem(RP_STATE_KEY) || 'null');
      if (ls) localSaved = Number(ls.savedAt) || 0;
    } catch { /* ignore */ }
    const sr = await fetch('/api/run/state');
    if (sr.ok) {
      const sd = await sr.json();
      if (sd && sd.state && (Number(sd.savedAt) || 0) > localSaved) {
        try {
          localStorage.setItem(RP_STATE_KEY, JSON.stringify({ ...sd.state, savedAt: sd.savedAt }));
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  rpRestoreState();

  // 分类下拉
  const cats = [...new Set((S.tags || []).map((t) => t.category))].sort();
  const sel = $('#rpCat');
  for (const c of cats) sel.insertAdjacentHTML('beforeend', `<option value="${esc(c)}">${esc(c)}</option>`);

  // 画师区初值
  try {
    const d = await api('/api/run/artist');
    if (d.text && !$('#rpArtistText').value) $('#rpArtistText').value = d.text;
  } catch { /* ignore */ }

  rpRenderTags();
  rpUpdateCounts();

  $('#rpSearch').oninput = () => rpRenderTags();
  $('#rpCat').onchange = () => rpRenderTags();

  $('#rpGrid').addEventListener('click', (e) => {
    const b = e.target.closest('.rt-tag');
    if (!b) return;
    const ta = b.dataset.cat === 'artist' ? $('#rpArtistText') : $('#rpPos');
    rpAppend(ta, b.dataset.name);
    rpUpdateCounts();
    rpSaveState();
    b.classList.add('added');
    setTimeout(() => b.classList.remove('added'), 400);
  });

  for (const id of ['#rpPos', '#rpArtistText']) {
    $(id).addEventListener('input', rpUpdateCounts);
  }

  // 所有表单输入都保存一份到本地
  for (const sel of ['#rpPos', '#rpArtistText', '#rpNeg', '#rpW', '#rpH', '#rpSteps', '#rpScale', '#rpSeed', '#rpN']) {
    const el = $(sel);
    if (el) el.addEventListener('input', rpSaveDebounced);
  }
  for (const sel of ['#rpSampler', '#rpUseArtist']) {
    const el = $(sel);
    if (el) el.addEventListener('change', rpSaveDebounced);
  }

  // 正向 / 负面共用一块窗口，用 tab 切
  document.querySelectorAll('.rp-tab').forEach((tab) => {
    tab.onclick = () => {
      const want = tab.dataset.ptab;
      document.querySelectorAll('.rp-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('textarea[data-ptab]').forEach((ta) => {
        ta.hidden = ta.dataset.ptab !== want;
      });
    };
  });

  // 画师方案（多套画师串，存后端 data/artist-presets.json）
  async function rpLoadArtistPresets(selectName) {
    const sel = $('#rpArtistPreset');
    if (!sel) return;
    try {
      const d = await (await fetch('/api/run/artist-presets')).json();
      const cur = selectName ?? sel.value;
      sel.innerHTML = '<option value="">（方案）</option>'
        + (d.presets || []).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}（${p.len}）</option>`).join('');
      if (cur && (d.presets || []).some((p) => p.name === cur)) sel.value = cur;
    } catch { /* ignore */ }
  }

  if ($('#rpArtistPreset')) {
    $('#rpArtistPreset').onchange = async (e) => {
      const name = e.target.value;
      if (!name) return;
      try {
        const r = await fetch(`/api/run/artist-preset?name=${encodeURIComponent(name)}`);
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '读取失败');
        $('#rpArtistText').value = d.text || '';
        rpUpdateCounts();
        rpSaveState();
      } catch (err) {
        console.warn(err);
      }
    };

    $('#rpArtistSavePreset').onclick = async () => {
      const text = ($('#rpArtistText').value || '').trim();
      if (!text) { alert('画师区是空的，先写点东西再存'); return; }
      const name = (prompt('给这套画师串起个名字（重名会覆盖）', '') || '').trim();
      if (!name) return;
      try {
        const r = await fetch('/api/run/artist-presets', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, text }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '保存失败');
        await rpLoadArtistPresets(name);
      } catch (err) {
        alert(String(err.message || err));
      }
    };

    $('#rpArtistDelPreset').onclick = async () => {
      const name = $('#rpArtistPreset').value;
      if (!name) { alert('先在下拉里选一个方案'); return; }
      if (!confirm(`删除方案「${name}」？`)) return;
      try {
        const r = await fetch('/api/run/artist-presets', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, remove: true }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '删除失败');
        await rpLoadArtistPresets('');
      } catch (err) {
        alert(String(err.message || err));
      }
    };

    rpLoadArtistPresets();
  }

  $('#rpArtistClear').onclick = () => {
    $('#rpArtistText').value = '';
    rpUpdateCounts();
    rpSaveState();
  };
  $('#rpPosClear').onclick = () => {
    const ta = document.querySelector('.rp-tab.active')?.dataset.ptab === 'neg' ? $('#rpNeg') : $('#rpPos');
    ta.value = '';
    rpUpdateCounts();
    rpSaveState();
  };
  $('#rpNegPreset').onclick = () => {
    $('#rpNeg').value = RP_NEG_PRESET;
  };

  document.querySelectorAll('[data-rsize]').forEach((b) => {
    b.onclick = () => {
      const [w, h] = b.dataset.rsize.split('x');
      $('#rpW').value = w;
      $('#rpH').value = h;
    };
  });

  // 左栏折叠（平常可以藏起来）
  function rpApplyCollapse(collapsed) {
    const left = $('#runLeft');
    const exp = $('#rpExpand');
    if (left) left.classList.toggle('collapsed', collapsed);
    if (exp) exp.hidden = !collapsed;
    try { localStorage.setItem('nai-run-left-collapsed', collapsed ? '1' : '0'); } catch { /* ignore */ }
  }
  if ($('#rpCollapse')) $('#rpCollapse').onclick = () => rpApplyCollapse(true);
  if ($('#rpExpand')) $('#rpExpand').onclick = () => rpApplyCollapse(false);
  rpApplyCollapse((() => { try { return localStorage.getItem('nai-run-left-collapsed') === '1'; } catch { return false; } })());

  // 账户余额（柱状图：优先点数 / 订阅池 / 额外购买池）
  async function rpLoadAccount() {
    const box = $('#rpAnlas');
    if (!box) return;
    box.innerHTML = '<span style="color:var(--muted)">读取余额…</span>';
    try {
      const r = await fetch('/api/run/account');
      const d = await r.json();
      if (!r.ok) {
        box.innerHTML = `<span class="bad">${esc(d.error || '读不到余额')}</span>`;
        return;
      }
      const tiers = { 0: 'Paper', 1: 'Tablet', 2: 'Scroll', 3: 'Opus' };
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const anlas = num(d.anlas);
      const anlasMax = num(d.anlasMax) || 1;
      const used = num(d.usagePercent);        // 订阅池已用 %
      const bought = num(d.purchasedPercent);  // 额外购买池已用 %
      const hrs = d.timeUntilNextPercent ? (d.timeUntilNextPercent / 3600).toFixed(1) : '?';
      const lvl = (p) => (p >= 90 ? 'bad' : p >= 70 ? 'warn' : '');

      // 优先点数剩余比例
      const leftPct = Math.max(0, Math.min(100, Math.round((anlas / anlasMax) * 100)));
      const expire = d.expiresAt
        ? new Date(d.expiresAt * 1000).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
        : '?';

      box.innerHTML = `
        <div class="acct-line">
          <span class="acct-name">优先池</span>
          <span class="acct-num">${anlas} / ${anlasMax}${d.unlimited ? ' <span class="ok">无限</span>' : ''}</span>
          <span class="acct-refresh" id="rpAcctRefresh" title="刷新">↻</span>
        </div>
        <div class="acct-bar"><i style="width:${leftPct}%"></i></div>
        <div class="acct-hint" style="margin-top:4px">${d.unlimited ? 'Opus 出图不限量；这条只管排队优先级和速度，空了也能出图。' : '这条是优先点数，用完会排队变慢。'}</div>

        <div class="acct-line">
          <span class="acct-name">订阅额度</span>
          <span class="acct-num ${lvl(used)}">已用 ${used}%</span>
        </div>
        <div class="acct-bar ${lvl(used)}"><i style="width:${used}%"></i></div>

        <div class="acct-line">
          <span class="acct-name">额外购买</span>
          <span class="acct-num ${lvl(bought)}">已用 ${bought}%</span>
        </div>
        <div class="acct-bar ${lvl(bought)}"><i style="width:${bought}%"></i></div>

        <div class="acct-foot">
          ${hrs}h 后 +1% · 训练步数 ${num(d.trainingLeft)}${num(d.trainingPurchased) ? ` +${num(d.trainingPurchased)}` : ''}<br />
          ${tiers[d.tier] || 'tier' + d.tier}${d.active ? '' : '（未激活）'} · 到期 ${expire}
        </div>
      `;
      const rf = $('#rpAcctRefresh');
      if (rf) rf.onclick = () => rpLoadAccount();
    } catch {
      box.innerHTML = '<span class="bad">余额读取失败（代理？）</span>';
    }
  }
  rpLoadAccount();

  // Token 更换
  async function rpLoadToken() {
    const st = $('#rpTokenState');
    if (!st) return;
    try {
      const d = await (await fetch('/api/run/token')).json();
      st.textContent = d.set ? `已设置 ${d.masked}` : '未设置';
      st.style.color = d.set ? '#7ee787' : '#e06c75';
    } catch {
      st.textContent = '读取失败';
    }
  }

  $('#rpTokenSave').onclick = async () => {
    const inp = $('#rpTokenInput');
    const st = $('#rpTokenState');
    const t = (inp.value || '').trim();
    if (!t) {
      st.textContent = '先粘贴 token';
      st.style.color = '#e06c75';
      return;
    }
    st.textContent = '保存中…';
    st.style.color = '';
    try {
      const r = await fetch('/api/run/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: t }),
      });
      const d = await r.json();
      if (!r.ok) {
        st.textContent = d.error || '保存失败';
        st.style.color = '#e06c75';
        return;
      }
      st.textContent = `已更新 ${d.masked}`;
      st.style.color = '#7ee787';
      inp.value = '';
    } catch {
      st.textContent = '保存失败';
      st.style.color = '#e06c75';
    }
  };

  $('#rpTokenShow').onclick = () => {
    const inp = $('#rpTokenInput');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  rpLoadToken();

  // Effort 切换按钮（逻辑在全局 rpApplyEffort，恢复状态时也要用）
  document.querySelectorAll('.rp-eff').forEach((b) => {
    b.onclick = () => rpApplyEffort(b.dataset.effort);
  });

  /* ---------- 下载齿轮菜单 ---------- */
  if ($('#rpBigDownloadGear')) {
    const menu = $('#rpDlMenu');
    const gear = $('#rpBigDownloadGear');
    const placeMenu = () => {
      if (!menu || menu.hidden) return;
      menu.style.left = '0px';
      menu.style.top = '0px';
      const r = gear.getBoundingClientRect();
      const mw = menu.offsetWidth || 210;
      const mh = menu.offsetHeight || 120;
      let left = r.right - mw;
      if (left < 8) left = 8;
      let top = r.bottom + 6;
      if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    gear.onclick = (e) => {
      e.stopPropagation();
      if (!menu) return;
      menu.hidden = !menu.hidden;
      if (!menu.hidden) { dlRefreshWmState(); placeMenu(); }
    };
    window.addEventListener('resize', placeMenu);
    window.addEventListener('scroll', placeMenu, true);
    document.addEventListener('click', (e) => {
      if (menu && !menu.hidden && !e.target.closest('.dlwrap') && !e.target.closest('#rpDlMenu')) menu.hidden = true;
    });
    ['#dlOptWatermark', '#dlOptClean', '#dlOptFake'].forEach((id) => {
      const el = $(id);
      if (el) el.onchange = () => { dlSaveOpts(); dlRefreshWmState(); };
    });
    dlLoadOpts();
    dlRefreshWmState();
  }

  /* ---------- 水印 / 打码 抽屉 ---------- */
  if ($('#rpFxDrawer')) {
    document.querySelectorAll('.fx-tab').forEach((b) => { b.onclick = () => rpFxTab(b.dataset.fx); });
    if ($('#rpFxClose')) $('#rpFxClose').onclick = rpFxClose;

    /* 打码：在大图上按住拖动就能自由画出框（文档级监听，避开子元素吞事件） */
    let lastDrawTs = 0;    const startDraw = (e) => {
      if (!mosaicBoxMode || (e.button !== undefined && e.button !== 0)) return;
      if (Date.now() - lastDrawTs < 80) return;
      const wrapEl = $('#rpBigWrap');
      if (!wrapEl || !wrapEl.contains(e.target)) return;
      if (e.target.closest('#rpWmOverlay') || e.target.closest('#rpMosaicBox')) return;
      lastDrawTs = Date.now();
      e.preventDefault();
      e.stopPropagation();
      const lr = (layoutImgBox() || wrapEl).getBoundingClientRect();
      const cOf = (ev) => ({
        x: Math.min(1, Math.max(0, (ev.clientX - lr.left) / lr.width)),
        y: Math.min(1, Math.max(0, (ev.clientY - lr.top) / lr.height)),
      });
      const a = cOf(e);
      const move = (ev) => {
        const b = cOf(ev);
        mosaicRect = {
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          w: Math.max(0.02, Math.abs(b.x - a.x)),
          h: Math.max(0.02, Math.abs(b.y - a.y)),
        };
        paintBox();
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        syncMosaicState();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    };
    document.addEventListener('pointerdown', startDraw, true);
    document.addEventListener('mousedown', startDraw, true);

    /* 窗口尺寸变化时重算蒙版定位 */
    window.addEventListener('resize', () => {
      layoutImgBox();
      if (mosaicBoxMode) paintBox();
      applyWmOverlay();
    });

    if ($('#fxWmPick')) {
      $('#fxWmPick').onclick = async () => {
        const f = await pickFile('image/png,image/webp,image/jpeg');
        if (!f) return;
        await wmPut(f);
        await dlRefreshWmState();
        applyWmOverlay();
      };
    }

    ['#fxWmScale', '#fxWmRot', '#fxWmOpacity'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.oninput = () => {
        wmSaveOpts({
          scale: Number($('#fxWmScale').value),
          rot: Number($('#fxWmRot').value),
          opacity: Number($('#fxWmOpacity').value),
        });
        wmSyncLabels();
      };
    });
    wmSyncLabels();

    if ($('#fxWmPreview')) {
      $('#fxWmPreview').onclick = async () => {
        if (!rpCurrentShot) { alert('先在中间点一张图'); return; }
        const btn = $('#fxWmPreview');
        const old = btn.textContent;
        btn.disabled = true;
        btn.textContent = '合成中…';
        try {
          await rpDownloadWith(rpCurrentShot, { watermark: true, clean: true, fake: false });
          btn.textContent = '✓ 已下载';
        } catch (e) {
          console.warn(e);
          btn.textContent = '✕ ' + String(e.message || '失败').slice(0, 10);
        }
        btn.disabled = false;
        setTimeout(() => { btn.textContent = old; }, 2200);
      };
    }

    const ms = $('#fxMosaicStrength');
    if (ms) {
      const sync = () => { if ($('#fxMosaicStrengthV')) $('#fxMosaicStrengthV').textContent = ms.value; };
      ms.oninput = sync;
      sync();
    }

    if ($('#fxMosaicBox')) {
      $('#fxMosaicBox').onclick = () => {
        if (!rpCurrentShot) { alert('先在中间点一张图'); return; }
        mosaicBoxMode = true;
        if (!mosaicRect) mosaicRect = { x: 0.25, y: 0.55, w: 0.5, h: 0.35 };
        paintBox();
        syncMosaicState();
        rpFxTab('mosaic');
      };
    }
    if ($('#fxMosaicReset')) {
      $('#fxMosaicReset').onclick = () => {
        mosaicRect = null;
        mosaicBoxMode = false;
        paintBox();
        syncMosaicState();
      };
    }
    syncMosaicState();

    if ($('#fxMosaicApply')) {
      $('#fxMosaicApply').onclick = async () => {
        if (!rpCurrentShot) { alert('先在中间点一张图'); return; }
        const btn = $('#fxMosaicApply');
        const old = btn.textContent;
        btn.disabled = true;
        btn.textContent = '处理中…';
        try {
          const img = rpCurrentShot;
          const r = await fetch(`/api/run/output-file?day=${img.day}&name=${encodeURIComponent(img.name)}`);
          if (!r.ok) throw new Error('取图失败');
          const bytes = new Uint8Array(await r.arrayBuffer());
          const out = await applyMosaicEffect(
            bytes,
            $('#fxMosaicMode').value,
            Number($('#fxMosaicStrength').value),
            mosaicBoxMode ? mosaicRect : null,
          );
          saveBytesToFile(stripPngBytes(out).out, img.name, '-mosaic');
          btn.textContent = '✓ 已下载';
        } catch (e) {
          console.warn(e);
          btn.textContent = '✕ 失败';
        }
        btn.disabled = false;
        setTimeout(() => { btn.textContent = old; }, 2200);
      };
    }
  }

  // Position 模式（AI's Choice / Custom）
  document.querySelectorAll('.rp-pm').forEach((b) => {
    b.onclick = () => rpApplyPosMode(b.dataset.pm);
  });

  // 角色参考（V5 Precise Reference）
  const RP_REF_TYPES = [
    { v: 'character', label: '角色（脸/身材）' },
    { v: 'character_mainoutfit', label: '角色 + 保持原服装' },
    { v: 'style', label: '只参考画风' },
    { v: 'character&style', label: '角色 + 画风' },
    { v: 'character&style_anyoutfit', label: '角色 + 画风（服装自由）' },
    { v: 'costume', label: '只参考服装' },
  ];

  function rpRefRender() {
    const list = $('#rpRefList');
    if (!list) return;
    const nEl = $('#rpRefN');
    if (nEl) nEl.textContent = String(rpRefs.length);
    list.innerHTML = rpRefs.map((r, i) => `
      <div class="rref" data-i="${i}">
        <img src="data:image/png;base64,${r.b64}" alt="" />
        <div class="rref-body">
          <select class="rref-type">${RP_REF_TYPES.map((t) => `<option value="${t.v}"${t.v === r.type ? ' selected' : ''}>${t.label}</option>`).join('')}</select>
          <div class="rref-row">
            <span>强度</span>
            <input type="range" class="rref-strength" min="0.2" max="1" step="0.05" value="${r.strength}" />
            <span class="rref-val">${Number(r.strength).toFixed(2)}</span>
          </div>
        </div>
        <button class="rref-del" title="移除">✕</button>
      </div>`).join('');
    list.querySelectorAll('.rref').forEach((el) => {
      const i = Number(el.dataset.i);
      el.querySelector('.rref-type').onchange = (e) => { rpRefs[i].type = e.target.value; };
      const range = el.querySelector('.rref-strength');
      const val = el.querySelector('.rref-val');
      range.oninput = () => {
        rpRefs[i].strength = Number(range.value);
        val.textContent = Number(range.value).toFixed(2);
      };
      el.querySelector('.rref-del').onclick = () => {
        rpRefs.splice(i, 1);
        rpRefRender();
      };
    });
  }

  function rpRefFileToB64(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const MAX = 1024;
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        const scale = Math.min(1, MAX / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png').split(',')[1]);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读不出来')); };
      img.src = url;
    });
  }

  if ($('#rpRefAdd')) {
    $('#rpRefAdd').onclick = () => $('#rpRefFile').click();
    $('#rpRefFile').onchange = async (e) => {
      const files = [...(e.target.files || [])];
      for (const f of files) {
        if (rpRefs.length >= 8) break;
        try {
          const b64 = await rpRefFileToB64(f);
          rpRefs.push({ b64, type: 'character', strength: 0.9 });
        } catch (err) {
          console.warn(err);
        }
      }
      e.target.value = '';
      rpRefRender();
    };
    $('#rpRefClear').onclick = () => { rpRefs = []; rpRefRender(); };
    rpRefRender();
  }

  // 角色分段
  if ($('#rpAddChar')) {
    $('#rpAddChar').onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const n = $('#rpCharList').querySelectorAll('.rcc').length;
      rpAddCharRow((0.3 + n * 0.2).toFixed(2));
    };
  }

  // 一键折叠/展开所有角色卡（角色多了滚不动时用）
  if ($('#rpCollapseAll')) {
    $('#rpCollapseAll').onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cards = [...$('#rpCharList').querySelectorAll('.rcc')];
      if (!cards.length) return;
      const anyOpen = cards.some((c) => !c.classList.contains('collapsed'));
      cards.forEach((c) => {
        c.classList.toggle('collapsed', anyOpen);
        const caret = c.querySelector('.rcc-caret');
        if (caret) caret.textContent = anyOpen ? '▸' : '▾';
      });
      rpSaveDebounced();
    };
  }

  // 折叠/展开某一组后，别让左栏滚动位置乱跳
  document.querySelectorAll('.rp-group').forEach((g) => {
    g.addEventListener('toggle', () => {
      const left = document.querySelector('.runleft');
      if (!left) return;
      requestAnimationFrame(() => {
        const max = left.scrollHeight - left.clientHeight;
        if (left.scrollTop > max) left.scrollTop = Math.max(0, max);
      });
    });
  });

  // 开跑
  $('#rpGo').onclick = async () => {
    const chars = [...$('#rpCharList').querySelectorAll('.rcc')]
      .map((card) => {
        if (card.dataset.disabled === '1') return null; // 被 ✕ 禁用的角色不参与生成
        const prompt = (card.querySelector('.rcc-text[data-tab="pos"]').value || '').trim();
        const uc = (card.querySelector('.rcc-text[data-tab="uc"]').value || '').trim();
        const x = Number(card.querySelector('.rp-char-x').value) || 0.5;
        const y = Number(card.querySelector('.rp-char-y')?.value) || 0.5;
        if (!prompt) return null;
        const base = { prompt, x, y };
        return uc ? { ...base, uc } : base;
      })
      .filter(Boolean);

    const payload = {
      prompt: $('#rpPos').value.trim(),
      artistText: $('#rpArtistText').value.trim(),
      negative: $('#rpNeg').value.trim(),
      width: $('#rpW').value,
      height: $('#rpH').value,
      steps: $('#rpSteps').value,
      scale: $('#rpScale').value,
      sampler: $('#rpSampler').value,
      noise: $('#rpNoise') ? $('#rpNoise').value : 'karras',
      cfgRescale: $('#rpCfgRescale') ? $('#rpCfgRescale').value : '0',
      ucPreset: $('#rpUcPreset') ? $('#rpUcPreset').value : '0',
      quality: $('#rpQuality') ? $('#rpQuality').checked : true,
      smea: $('#rpSmea') ? $('#rpSmea').checked : false,
      smeaDyn: $('#rpSmeaDyn') ? $('#rpSmeaDyn').checked : false,
      dynTh: $('#rpDynTh') ? $('#rpDynTh').checked : false,
      seed: $('#rpSeed').value,
      n: $('#rpN').value,
      useArtist: $('#rpUseArtist').checked,
      effort: rpEffortLevel,
      posMode: rpPosMode,
      references: rpRefs.map((r) => ({ image: r.b64, type: r.type, strength: r.strength })),
      characters: chars,
    };
    if (!payload.prompt && !chars.length) return errToast(new Error('先点几个 tag，或者加一个角色'));
    if (rpRefs.length && rpEffortLevel === 'medium') {
      return errToast(new Error('Medium 档不支持角色参考，把 Effort 切到 High 再跑'));
    }
    try {
      await api('/api/run/custom', { method: 'POST', body: JSON.stringify(payload) });
      $('#rpStop').hidden = false;
      startRpPoll();
    } catch (err) {
      errToast(err);
    }
  };

  $('#rpStop').onclick = async () => {
    await api('/api/run/stop', { method: 'POST' }).catch(() => {});
  };

  // 结果区：点缩略图换大图
  $('#rpOutList').addEventListener('click', (e) => {
    const f = e.target.closest('.outshot');
    if (f) {
      rpManualPick = true;
      rpShowShot({ day: f.dataset.day, name: f.dataset.name });
      return;
    }
  });

  await rpRefreshOutputs();
}

function startRpPoll() {
  clearInterval(rpPollTimer);
  rpPollTimer = setInterval(async () => {
    if ($('#runPane')?.hidden) {
      clearInterval(rpPollTimer);
      return;
    }
    const s = await api('/api/run/status').catch(() => null);
    if (!s) return;
    if (s.running) {
      $('#rpStatus').textContent = `跑图中… ${s.config}`;
      $('#rpStop').hidden = false;
    } else {
      $('#rpStatus').textContent = s.endedAt ? `已结束（退出码 ${s.exitCode}）` : '';
      $('#rpStop').hidden = true;
      clearInterval(rpPollTimer);
      await rpRefreshOutputs();
    }
  }, 1500);
}

async function rpRefreshOutputs() {
  const d = await api('/api/run/outputs').catch(() => null);
  if (!d) return;
  const images = (d.images || []).slice(0, 40);
  $('#rpOutCount').textContent = `${d.total} 张`;
  $('#rpOutList').innerHTML = images
    .map(
      (i) => `<figure class="outshot" data-day="${i.day}" data-name="${esc(i.name)}">
        <img loading="lazy" src="/api/run/output-file?day=${i.day}&name=${encodeURIComponent(i.name)}" alt="" />
      </figure>`,
    )
    .join('') || '<span class="hint">还没有出图</span>';

  if (!images.length) return;
  // 手动点过缩略图就尊重用户选择；否则始终跟随最新一张（跑完自动刷新）
  if (!rpManualPick || !rpCurrentShot) rpShowShot(images[0]);
}

/* ---------- 去元数据下载（纯前端，剥 PNG 的 tEXt/iTXt/eXIf/tIME，像素不动） ---------- */
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

/* PNG 用的 CRC-32 */
const CRC_TABLE = (function () {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32Bytes(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* 生成 iTXt 块：Keyword=Comment，正文 UTF-8（中文不乱码） */
function makeITXtChunk(keyword, text) {
  const enc = new TextEncoder();
  const key = enc.encode(keyword);
  const txt = enc.encode(text);
  const data = new Uint8Array(key.length + 5 + txt.length);
  let p = 0;
  data.set(key, p); p += key.length;
  data[p++] = 0;   // 关键字结束
  data[p++] = 0;   // 未压缩
  data[p++] = 0;   // 压缩方法 0
  data[p++] = 0;   // 语言标签空
  data[p++] = 0;   // 翻译关键字空
  data.set(txt, p);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out[4] = 0x69; out[5] = 0x54; out[6] = 0x58; out[7] = 0x74; // iTXt
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32Bytes(out.subarray(4, 8 + data.length)));
  return out;
}

/* 删元数据；传了 insertText 就在 IDAT 之前塞一个 iTXt(Comment) */
function stripPngBytes(buf, insertText) {
  for (let i = 0; i < 8; i++) if (buf[i] !== PNG_SIG[i]) return { out: buf, removed: 0, inserted: false };
  const keep = [[0, 8]];
  let p = 8, removed = 0, idatAt = -1;
  while (p + 12 <= buf.length) {
    const len = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
    const end = p + 12 + len;
    if (end > buf.length) break;
    if (PNG_DROP.has(type)) removed += 1;
    else {
      if (type === 'IDAT' && idatAt < 0) idatAt = keep.length;
      keep.push([p, end]);
    }
    p = end;
    if (type === 'IEND') break;
  }
  const chunks = keep.map(([s, e]) => buf.subarray(s, e));
  let inserted = 0;
  if (insertText) {
    const list = Array.isArray(insertText) ? insertText : [{ k: 'Comment', v: insertText }];
    const made = list
      .filter((x) => x && x.v != null && x.v !== '')
      .map((x) => makeITXtChunk(x.k || 'Comment', String(x.v)));
    if (made.length) {
      const at = idatAt >= 0 ? idatAt : (chunks.length ? chunks.length - 1 : 0);
      chunks.splice(at, 0, ...made);
      inserted = made.length;
    }
  }
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return { out, removed, inserted };
}

/* NovelAI 的 stealth alpha：把信息藏进 alpha 的最低位（图里只有 255/254 两种值）。
   视觉上完全看不出，但别人能从像素里还原。这里只在「alpha 仅有 254/255」时归一化成 255，
   真正有透明区域的图一律不动。 */
async function cleanAlphaIfNeeded(bytes) {
  try {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const cv = document.createElement('canvas');
    cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, cv.width, cv.height);
    const d = img.data;
    let n254 = 0, other = 0;
    for (let i = 3; i < d.length; i += 4) {
      const a = d[i];
      if (a === 255) continue;
      if (a === 254) n254 += 1; else other += 1;
    }
    if (other === 0 && n254 > 0) {
      for (let i = 3; i < d.length; i += 4) d[i] = 255;
      ctx.putImageData(img, 0, 0);
      const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
      if (blob) return { bytes: new Uint8Array(await blob.arrayBuffer()), cleaned: true, n254 };
    }
    return { bytes, cleaned: false, n254, other };
  } catch (e) {
    console.warn('alpha 检查跳过：', e);
    return { bytes, cleaned: false };
  }
}

/* ---------- 假标签：清掉真实 prompt，写入一份伪造的 NAI 元数据 ----------
   目的：就算被扒，收录进去的也是假 tag / 假 seed / 假参数。
   故意让同一张图里出现互斥描述（两个发色、两种画风），进一步污染它的检索。 */
const FAKE_POOL = {
  comp: ['1girl', 'upper body', 'cowboy shot', 'full body', 'close-up', 'from side', 'looking at viewer'],
  hair: ['silver hair', 'black hair', 'pink hair', 'red hair', 'blue hair', 'twintails', 'long hair', 'ponytail', 'drill hair', 'bob cut', 'messy hair'],
  eyes: ['blue eyes', 'red eyes', 'golden eyes', 'green eyes', 'heterochromia', 'closed eyes', 'tareme'],
  wear: ['school uniform', 'serafuku', 'sailor collar', 'hoodie', 'maid outfit', 'kimono', 'detached sleeves', 'thighhighs', 'pleated skirt', 'oversized jacket'],
  expr: ['smile', 'open mouth', 'blush', 'pout', 'smug', 'surprised', 'teary eyes', 'light smile'],
  scene: ['classroom', 'rooftop', 'beach', 'forest', 'city lights', 'night sky', 'bedroom', 'shrine', 'train interior', 'flower field'],
  light: ['cinematic lighting', 'golden hour lighting', 'warm lighting', 'rim lighting', 'volumetric lighting', 'edge lighting', 'soft lighting', 'backlighting'],
  style: ['anime CG', 'key visual', 'highly detailed CG', '2.5D', 'realistic anime style', 'semi-realistic', 'dramatic lighting', 'detailed background shading', 'flat color', 'cel shading'],
  artist: ['nakamura_ink', 'shiro_pon', 'kaze_no_iro', 'mizuki_art', 'hikari_soft', 'ringo_p', 'aoki_lines', 'tsuki_kage', 'sora_pen', 'yumeto', 'mochi_mochi', 'hanabi_7'],
};
const FAKE_UC = 'lowres, bad anatomy, bad hands, worst quality, low quality, bad quality, watermark, signature, username, artist name, jpeg artifacts, extra digits, fewer digits, cropped, displeasing';
function pickOne(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffle(arr) { return arr.slice().sort(() => Math.random() - 0.5); }

/* 照真人写法生成：画师串带权重、year、质量词堆叠、风格括弧权重、末尾括号堆叠 */
function buildFakePrompt() {
  const out = [];
  out.push(pickOne(['solo', 'solo, 1girl', '1girl, solo']));
  out.push(pickOne(FAKE_POOL.comp));
  out.push(pickOne(FAKE_POOL.hair), pickOne(FAKE_POOL.hair));
  out.push(pickOne(FAKE_POOL.eyes));
  out.push(pickOne(FAKE_POOL.wear));
  out.push(pickOne(FAKE_POOL.expr));
  out.push(pickOne(FAKE_POOL.scene));
  shuffle(FAKE_POOL.artist).slice(0, 6 + Math.floor(Math.random() * 5)).forEach((a) => {
    if (Math.random() < 0.55) out.push(`${(0.2 + Math.random() * 1.6).toFixed(2)}::artist:${a}::`);
    else out.push(`artist:${a}`);
  });
  out.push('year ' + (2022 + Math.floor(Math.random() * 4)));
  out.push('best quality, very aesthetic, masterpiece, incredibly absurdres');
  const lights = shuffle(FAKE_POOL.light).slice(0, 2);
  out.push(lights[0], lights[1], 'depth of field', 'High_contrast');
  shuffle(FAKE_POOL.style).slice(0, 5 + Math.floor(Math.random() * 4)).forEach((t) => {
    out.push(`(${t}:${(1.1 + Math.random() * 0.4).toFixed(1)})`);
  });
  if (Math.random() < 0.6) out.push(`[[[${pickOne(FAKE_POOL.artist)}]]]`);
  if (Math.random() < 0.4) out.push(`{${pickOne(FAKE_POOL.hair)}}`);
  return out.join(', ');
}
function randomB64(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  let s = '';
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/=+$/, '');
}
/* 字段、顺序、嵌套全套照抄真实 NAI V5 出图（一张真实图的 Comment 有 40+ 个字段） */
function buildFakeMeta(w, h) {
  const width = w || 832, height = h || 1216;
  const prompt = buildFakePrompt();
  const seed = Math.floor(Math.random() * 4294967295);
  return JSON.stringify({
    prompt,
    steps: 28, height, width, scale: 5.0, uncond_scale: 0.0, cfg_rescale: 0.0,
    seed, n_samples: 1,
    noise_schedule: 'karras',
    legacy_v3_extend: false,
    reference_information_extracted_multiple: [],
    reference_strength_multiple: [],
    extra_passthrough_testing: {
      prompt: null, uc: null, hide_debug_overlay: false, r: 0.0, eta: 1.0,
      negative_momentum: 0.0,
      director_reference_descriptions: null, director_reference_information_extracted: null,
      director_reference_strengths: null, director_reference_secondary_strengths: null,
      original_width: null, original_height: null, crop_top: null, crop_left: null,
      crash_hydra: false, upscale: null, straight_alpha: null, quality_boost: null,
      upscaled_enhance: null, pd_grid: null,
    },
    v4_prompt: {
      caption: { base_caption: prompt, char_captions: [] },
      use_coords: false, use_order: false, legacy_v3_extend: false, legacy_uc: false,
    },
    v4_negative_prompt: {
      caption: { base_caption: FAKE_UC, char_captions: [] },
      legacy_v3_extend: false,
    },
    director_reference_strengths: null,
    director_reference_descriptions: null,
    director_reference_information_extracted: null,
    director_reference_secondary_strengths: null,
    upscale: null,
    straight_alpha: false,
    quality_boost: false,
    sampler: 'k_euler_ancestral',
    controlnet_strength: 1.0,
    controlnet_model: null,
    dynamic_thresholding: false,
    dynamic_thresholding_percentile: 0.999,
    dynamic_thresholding_mimic_scale: 10.0,
    sm: false, sm_dyn: false,
    skip_cfg_above_sigma: null,
    skip_cfg_below_sigma: 0.0,
    lora_unet_weights: null,
    lora_clip_weights: null,
    deliberate_euler_ancestral_bug: true,
    prefer_brownian: false,
    cfg_sched_eligibility: 'enable_for_post_summer_samplers',
    explike_fine_detail: false,
    minimize_sigma_inf: false,
    uncond_per_vibe: true,
    wonky_vibe_correlation: true,
    stream: 'none',
    tag_hint_transparent_background: null,
    tag_hint_uc_preset: null,
    tag_hint_qt: null,
    version: 1,
    uc: FAKE_UC,
    request_type: 'PromptGenerateRequest',
    model_name: 'NovelAI Diffusion V5',
    model_hash: '0ADF9AB7',
    signed_hash: randomB64(64),
  });
}
function pngSizeOf(buf) {
  if (!buf || buf.length < 24) return null;
  if (String.fromCharCode(buf[12], buf[13], buf[14], buf[15]) !== 'IHDR') return null;
  return {
    w: ((buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19]) >>> 0,
    h: ((buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23]) >>> 0,
  };
}
async function fakeDownload(day, name) {
  const r = await fetch(`/api/run/output-file?day=${day}&name=${encodeURIComponent(name)}`);
  if (!r.ok) throw new Error('取图失败');
  const buf = new Uint8Array(await r.arrayBuffer());
  const sz = pngSizeOf(buf);
  const meta = buildFakeMeta(sz && sz.w, sz && sz.h);
  const promptText = JSON.parse(meta).prompt;
  return stripDownload(day, name, [
    { k: 'Comment', v: meta },
    { k: 'Description', v: promptText },
    { k: 'Software', v: 'NovelAI' },
    { k: 'Source', v: 'NovelAI Diffusion V5 0ADF9AB7' },
    { k: 'Generation_time', v: (1.8 + Math.random() * 3).toFixed(6) },
    { k: 'Title', v: 'AI generated image' },
  ]);
}

/* ---------- 水印素材：存在 IndexedDB，跨会话复用 ---------- */
function wmStore() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('nai-wm', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
async function wmGet() {
  try {
    const db = await wmStore();
    return await new Promise((res) => {
      const t = db.transaction('kv', 'readonly').objectStore('kv').get('wm');
      t.onsuccess = () => res(t.result || null);
      t.onerror = () => res(null);
    });
  } catch (e) { return null; }
}
async function wmPut(blob) {
  try {
    const db = await wmStore();
    await new Promise((res) => {
      const t = db.transaction('kv', 'readwrite').objectStore('kv').put(blob, 'wm');
      t.onsuccess = res; t.onerror = res;
    });
  } catch (e) { /* 存不下就算了 */ }
}
function pickFile(accept) {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = () => res((inp.files && inp.files[0]) || null);
    inp.click();
  });
}

/* 合成：原图铺满 + 水印贴到 (posX,posY) 位置（0~1 相对坐标，默认右下角）。
   opts: { scale(5~60 百分比), rot(-45~45 度), opacity(10~100), posX, posY }
   走 Canvas 重编码，顺带把 alpha 隐写一起洗掉。 */
async function compositeWatermark(bytes, wmBlob, opts = {}) {
  const scale = Math.min(60, Math.max(5, Number(opts.scale) || 22));
  const rot = Math.min(45, Math.max(-45, Number(opts.rot) || 0));
  const opacity = Math.min(100, Math.max(10, Number(opts.opacity) || 85)) / 100;
  const px = Math.min(1, Math.max(0, Number.isFinite(opts.posX) ? opts.posX : 0.78));
  const py = Math.min(1, Math.max(0, Number.isFinite(opts.posY) ? opts.posY : 0.94));

  const baseBmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const wmBmp = await createImageBitmap(wmBlob);
  const cv = document.createElement('canvas');
  cv.width = baseBmp.width;
  cv.height = baseBmp.height;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(baseBmp, 0, 0);
  /* 先清原图的 stealth alpha（只有 254/255 时才算），必须在贴水印之前——
     水印自带半透明，贴完再统一置 255 会把水印边缘一起毁掉 */
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const d = img.data;
  let has254 = false, otherAlpha = 0;
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    if (a === 255) continue;
    if (a === 254) has254 = true; else otherAlpha += 1;
  }
  if (has254 && otherAlpha === 0) {
    for (let i = 3; i < d.length; i += 4) d[i] = 255;
    ctx.putImageData(img, 0, 0);
  }

  const tw = Math.max(16, Math.round(cv.width * (scale / 100)));
  const th = Math.max(8, Math.round(wmBmp.height * (tw / wmBmp.width)));
  // 中心点夹在水印能完整放进去的范围内
  const cx = Math.min(cv.width - tw / 2, Math.max(tw / 2, cv.width * px));
  const cy = Math.min(cv.height - th / 2, Math.max(th / 2, cv.height * py));
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(cx, cy);
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(wmBmp, -tw / 2, -th / 2, tw, th);
  ctx.restore();

  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  if (!blob) throw new Error('合成失败');
  return new Uint8Array(await blob.arrayBuffer());
}

/* ---------- 水印参数（下载时用）---------- */
const WM_OPT_KEY = 'nai-wm-opts';
function wmOpts() {
  try {
    const s = JSON.parse(localStorage.getItem(WM_OPT_KEY) || '{}');
    return {
      scale: Number(s.scale) || 22,
      rot: Number(s.rot) || 0,
      opacity: Number(s.opacity) || 85,
      posX: Number.isFinite(s.posX) ? s.posX : 0.78,
      posY: Number.isFinite(s.posY) ? s.posY : 0.94,
    };
  } catch { return { scale: 22, rot: 0, opacity: 85, posX: 0.78, posY: 0.94 }; }
}
function wmSaveOpts(o) {
  try { localStorage.setItem(WM_OPT_KEY, JSON.stringify(o)); } catch { /* ignore */ }
}

/* ---------- 下载选项（齿轮菜单）---------- */
const DL_OPT_KEY = 'nai-dl-opts';
function dlOpts() {
  const c = (id) => !!($(id) && $(id).checked);
  return {
    watermark: c('#dlOptWatermark'),
    mosaic: c('#dlOptMosaic'),
    clean: c('#dlOptClean'),
    fake: c('#dlOptFake'),
  };
}
function dlSaveOpts() {
  try { localStorage.setItem(DL_OPT_KEY, JSON.stringify(dlOpts())); } catch { /* ignore */ }
}
function dlLoadOpts() {
  try {
    const s = JSON.parse(localStorage.getItem(DL_OPT_KEY) || '{}');
    const set = (id, v) => { const el = $(id); if (el && typeof v === 'boolean') el.checked = v; };
    set('#dlOptWatermark', s.watermark);
    set('#dlOptMosaic', s.mosaic);
    set('#dlOptClean', s.clean !== false);
    set('#dlOptFake', s.fake);
  } catch { /* ignore */ }
}
async function dlRefreshWmState() {
  const el = $('#dlWmState');
  if (el) {
    const wm = await wmGet();
    el.textContent = wm ? '已选' : '未选';
  }
  const ms = $('#dlMosaicState');
  if (ms) {
    const mode = $('#fxMosaicMode') ? $('#fxMosaicMode').value : 'mosaic';
    const nm = { mosaic: '马赛克', blur: '模糊', black: '涂黑' }[mode] || mode;
    const st = $('#fxMosaicStrength') ? $('#fxMosaicStrength').value : '16';
    ms.textContent = `${nm} ${st}${mosaicBoxMode && mosaicRect ? '·局部' : '·整图'}`;
  }
}

/* ---------- 水印 / 打码 抽屉 ---------- */
function rpFxTab(tab) {
  document.querySelectorAll('.fx-tab').forEach((b) => b.classList.toggle('active', b.dataset.fx === tab));
  document.querySelectorAll('.fx-pane').forEach((p) => { p.hidden = p.dataset.fx !== tab; });
  // 切到打码 tab 时，直接在图上拖就能画框
  mosaicBoxMode = tab === 'mosaic';
  if (mosaicBoxMode) {
    paintBox();
    syncMosaicState();
  } else {
    const b = $('#rpMosaicBox');
    if (b) b.hidden = true;
  }
}
function rpFxOpen(tab) {
  const dr = $('#rpFxDrawer');
  if (!dr) return;
  dr.hidden = false;
  dr.classList.remove('closing');
  rpFxTab(tab || 'watermark');
  dlRefreshWmState();
}
function rpFxClose() {
  const dr = $('#rpFxDrawer');
  if (!dr) return;
  dr.classList.add('closing');
  setTimeout(() => { dr.hidden = true; dr.classList.remove('closing'); }, 200);
}
function wmSyncLabels() {
  const o = wmOpts();
  if ($('#fxWmScale')) $('#fxWmScale').value = String(o.scale);
  if ($('#fxWmRot')) $('#fxWmRot').value = String(o.rot);
  if ($('#fxWmOpacity')) $('#fxWmOpacity').value = String(o.opacity);
  if ($('#fxWmScaleV')) $('#fxWmScaleV').textContent = `${o.scale}%`;
  if ($('#fxWmRotV')) $('#fxWmRotV').textContent = `${o.rot}°`;
  if ($('#fxWmOpacityV')) $('#fxWmOpacityV').textContent = `${o.opacity}%`;
  applyWmOverlay();
}

/* ---------- 与图片实际显示区重合的定位层 ---------- */
function layoutImgBox() {
  const wrap = $('#rpBigWrap');
  if (!wrap) return null;
  let box = $('#rpImgBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'rpImgBox';
    box.className = 'imgbox';
    wrap.appendChild(box);
    return box;
  }
  const img = wrap.querySelector('img');
  const wr = wrap.getBoundingClientRect();
  if (!img || !img.naturalWidth || !wr.width) return box;
  const s = Math.min(wr.width / img.naturalWidth, wr.height / img.naturalHeight);
  const dw = img.naturalWidth * s;
  const dh = img.naturalHeight * s;
  box.style.left = `${(wr.width - dw) / 2}px`;
  box.style.top = `${(wr.height - dh) / 2}px`;
  box.style.width = `${dw}px`;
  box.style.height = `${dh}px`;
  return box;
}

/* ---------- 大图上的效果蒙版（水印只用半透明块示意位置/大小）---------- */
function applyWmOverlay() {
  const wrap = $('#rpBigWrap');
  if (!wrap) return;
  layoutImgBox();
  const layer = $('#rpImgBox') || wrap;
  let ov = $('#rpWmOverlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'rpWmOverlay';
    ov.className = 'fx-mask wm-mask';
    ov.textContent = '水印';
    ov.title = '按住拖动换位置';
    ov.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      ov.classList.add('dragging');
      const lr = (layoutImgBox() || wrap).getBoundingClientRect();
      const move = (ev) => {
        const o = wmOpts();
        o.posX = Math.min(1, Math.max(0, (ev.clientX - lr.left) / lr.width));
        o.posY = Math.min(1, Math.max(0, (ev.clientY - lr.top) / lr.height));
        wmSaveOpts(o);
        ov.style.left = `${o.posX * 100}%`;
        ov.style.top = `${o.posY * 100}%`;
      };
      const up = () => {
        ov.classList.remove('dragging');
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    layer.appendChild(ov);
  }
  const o = wmOpts();
  ov.hidden = false;
  ov.style.width = `${o.scale}%`;
  ov.style.aspectRatio = '3 / 1';
  ov.style.left = `${o.posX * 100}%`;
  ov.style.top = `${o.posY * 100}%`;
  ov.style.opacity = String(0.35 + (o.opacity / 100) * 0.45);
  ov.style.transform = `translate(-50%, -50%) rotate(${o.rot}deg)`;
}

/* ---------- 下载时的元数据块 ---------- */
function fakeMetaBlocks(w, h) {
  const meta = buildFakeMeta(w, h);
  const promptText = JSON.parse(meta).prompt;
  return [
    { k: 'Comment', v: meta },
    { k: 'Description', v: promptText },
    { k: 'Software', v: 'NovelAI' },
    { k: 'Source', v: 'NovelAI Diffusion V5 0ADF9AB7' },
    { k: 'Generation_time', v: (1.8 + Math.random() * 3).toFixed(6) },
    { k: 'Title', v: 'AI generated image' },
  ];
}

function saveBytesToFile(bytes, name, suffix = '') {
  const blob = new Blob([bytes], { type: 'image/png' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = suffix ? name.replace(/\.png$/i, `${suffix}.png`) : name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
}

/* 统一的下载：按勾选项依次打码 / 贴水印 / 写假元数据 / 剥元数据 */
async function rpDownloadWith(img, opts) {
  const r = await fetch(`/api/run/output-file?day=${img.day}&name=${encodeURIComponent(img.name)}`);
  if (!r.ok) throw new Error('取图失败');
  let bytes = new Uint8Array(await r.arrayBuffer());
  const sz = pngSizeOf(bytes) || { w: 832, h: 1216 };
  let touched = false;

  if (opts.mosaic) {
    const mode = $('#fxMosaicMode') ? $('#fxMosaicMode').value : 'mosaic';
    const strength = $('#fxMosaicStrength') ? Number($('#fxMosaicStrength').value) : 16;
    const rect = mosaicBoxMode && mosaicRect ? mosaicRect : null;
    bytes = await applyMosaicEffect(bytes, mode, strength, rect);
    touched = true;
  }

  if (opts.watermark) {
    const wm = await wmGet();
    if (!wm) throw new Error('还没选水印图 —— 去右边「水印」面板选一张');
    bytes = await compositeWatermark(bytes, wm, wmOpts());
    touched = true;
  }

  if (opts.fake) {
    bytes = stripPngBytes(bytes, fakeMetaBlocks(sz.w, sz.h)).out;
    touched = true;
  } else if (opts.clean || touched) {
    // 干净：剥掉 NAI 元数据 + 清 alpha 隐写（打码/水印重编码后元数据本来就没了，这里只保证干净）
    const stripped = stripPngBytes(bytes).out;
    const a = await cleanAlphaIfNeeded(stripped);
    bytes = a.bytes;
    touched = true;
  }

  saveBytesToFile(bytes, img.name, touched ? '-dl' : '');
  return touched;
}

/* ---------- 打码 ---------- */
/* rect: {x,y,w,h} 相对坐标 0~1；不传 = 整图 */
async function applyMosaicEffect(bytes, mode, strength, rect) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const cv = document.createElement('canvas');
  cv.width = bmp.width;
  cv.height = bmp.height;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const s = Math.max(2, Math.min(80, Number(strength) || 16));

  if (!rect) {
    if (mode === 'blur') {
      ctx.filter = `blur(${s}px)`;
      ctx.drawImage(bmp, 0, 0);
      ctx.filter = 'none';
    } else if (mode === 'black') {
      ctx.drawImage(bmp, 0, 0);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, cv.width, cv.height);
    } else {
      const tw = Math.max(1, Math.floor(cv.width / s));
      const th = Math.max(1, Math.floor(cv.height / s));
      const tmp = document.createElement('canvas');
      tmp.width = tw;
      tmp.height = th;
      const tctx = tmp.getContext('2d');
      tctx.imageSmoothingEnabled = true;
      tctx.drawImage(bmp, 0, 0, tw, th);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, cv.width, cv.height);
    }
  } else {
    // 局部：只处理框内
    const rx = Math.max(0, Math.round(rect.x * cv.width));
    const ry = Math.max(0, Math.round(rect.y * cv.height));
    const rw = Math.min(cv.width - rx, Math.round(rect.w * cv.width));
    const rh = Math.min(cv.height - ry, Math.round(rect.h * cv.height));
    if (rw > 0 && rh > 0) {
      if (mode === 'blur') {
        ctx.drawImage(bmp, 0, 0);
        const tmp = document.createElement('canvas');
        tmp.width = rw;
        tmp.height = rh;
        const tctx = tmp.getContext('2d');
        tctx.filter = `blur(${s}px)`;
        tctx.drawImage(bmp, rx, ry, rw, rh, 0, 0, rw, rh);
        tctx.filter = 'none';
        ctx.drawImage(tmp, 0, 0, rw, rh, rx, ry, rw, rh);
      } else if (mode === 'black') {
        ctx.drawImage(bmp, 0, 0);
        ctx.fillStyle = '#000';
        ctx.fillRect(rx, ry, rw, rh);
      } else {
        ctx.drawImage(bmp, 0, 0);
        const tw = Math.max(1, Math.floor(rw / s));
        const th = Math.max(1, Math.floor(rh / s));
        const tmp = document.createElement('canvas');
        tmp.width = tw;
        tmp.height = th;
        const tctx = tmp.getContext('2d');
        tctx.imageSmoothingEnabled = true;
        tctx.drawImage(bmp, rx, ry, rw, rh, 0, 0, tw, th);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, 0, 0, tw, th, rx, ry, rw, rh);
      }
    }
  }

  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  if (!blob) throw new Error('处理失败');
  return new Uint8Array(await blob.arrayBuffer());
}

/* ---------- 打码框选 ---------- */
let mosaicRect = null;          // {x,y,w,h} 0~1
let mosaicBoxMode = false;      // 是否显示选框

function mosaicBoxEl() {
  const wrap = $('#rpBigWrap');
  if (!wrap) return null;
  layoutImgBox();
  const layer = $('#rpImgBox') || wrap;
  let box = $('#rpMosaicBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'rpMosaicBox';
    box.className = 'fx-mask mosaic-box';
    box.hidden = true;
    box.innerHTML = '<span class="mb-label">打码</span><span class="mb-handle"></span>';

    const startDrag = (e, kind) => {
      e.preventDefault();
      e.stopPropagation();
      const lr = (layoutImgBox() || $('#rpBigWrap')).getBoundingClientRect();
      const start = mosaicRect ? { ...mosaicRect } : { x: 0.25, y: 0.55, w: 0.5, h: 0.35 };
      const sx = (e.clientX - lr.left) / lr.width;
      const sy = (e.clientY - lr.top) / lr.height;
      const move = (ev) => {
        const x = (ev.clientX - lr.left) / lr.width;
        const y = (ev.clientY - lr.top) / lr.height;
        if (kind === 'move') {
          start.x = Math.min(1 - start.w, Math.max(0, start.x + (x - sx)));
          start.y = Math.min(1 - start.h, Math.max(0, start.y + (y - sy)));
        } else {
          start.w = Math.min(1 - start.x, Math.max(0.03, start.w + (x - sx)));
          start.h = Math.min(1 - start.y, Math.max(0.03, start.h + (y - sy)));
        }
        mosaicRect = { ...start };
        paintBox();
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        syncMosaicState();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    };

    box.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('mb-handle')) startDrag(e, 'resize');
      else startDrag(e, 'move');
    });
    box.addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('mb-handle')) startDrag(e, 'resize');
      else startDrag(e, 'move');
    });
  }
  if (box.parentNode !== layer) layer.appendChild(box);
  return box;
}

function paintBox() {
  const box = mosaicBoxEl();
  if (!box) return;
  if (!mosaicBoxMode || !mosaicRect) { box.hidden = true; return; }
  box.hidden = false;
  box.style.left = `${mosaicRect.x * 100}%`;
  box.style.top = `${mosaicRect.y * 100}%`;
  box.style.width = `${mosaicRect.w * 100}%`;
  box.style.height = `${mosaicRect.h * 100}%`;
}

function syncMosaicState() {
  const el = $('#fxMosaicState');
  if (el) {
    el.textContent = mosaicRect
      ? `框选 ${Math.round(mosaicRect.w * 100)}%×${Math.round(mosaicRect.h * 100)}%`
      : '整图';
  }
  paintBox();
}

function savePngBytes(bytes, name, blocks) {
  const out = blocks ? stripPngBytes(bytes, blocks).out : bytes;
  const blob = new Blob([out], { type: 'image/png' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/\.png$/i, '-clean.png');
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  return out.length;
}

/* 一键：假元数据 + 水印。按住 Alt 点击可换水印图。 */
async function fakeWatermarkDownload(day, name, rePick) {
  const r = await fetch(`/api/run/output-file?day=${day}&name=${encodeURIComponent(name)}`);
  if (!r.ok) throw new Error('取图失败');
  const buf = new Uint8Array(await r.arrayBuffer());
  const sz = pngSizeOf(buf) || { w: 832, h: 1216 };

  let wm = rePick ? null : await wmGet();
  if (!wm) {
    wm = await pickFile('image/png,image/webp,image/jpeg');
    if (!wm) throw new Error('没选水印图');
    await wmPut(wm);
  }
  const composed = await compositeWatermark(buf, wm);
  const meta = buildFakeMeta(sz.w, sz.h);
  const promptText = JSON.parse(meta).prompt;
  savePngBytes(composed, name, [
    { k: 'Comment', v: meta },
    { k: 'Description', v: promptText },
    { k: 'Software', v: 'NovelAI' },
    { k: 'Source', v: 'NovelAI Diffusion V5 0ADF9AB7' },
    { k: 'Generation_time', v: (1.8 + Math.random() * 3).toFixed(6) },
    { k: 'Title', v: 'AI generated image' },
  ]);
  return true;
}

async function stripDownload(day, name, metaText) {
  const r = await fetch(`/api/run/output-file?day=${day}&name=${encodeURIComponent(name)}`);
  if (!r.ok) throw new Error('取图失败');
  const buf = new Uint8Array(await r.arrayBuffer());
  const { out, removed } = stripPngBytes(buf);
  const alpha = await cleanAlphaIfNeeded(out);
  /* 写入必须放在 alpha 重编码之后，否则新块会被 Canvas 冲掉 */
  const finalBytes = metaText ? stripPngBytes(alpha.bytes, metaText).out : alpha.bytes;
  const blob = new Blob([finalBytes], { type: 'image/png' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name.replace(/\.png$/i, '-clean.png');
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  return { removed, alpha: alpha.cleaned ? alpha.n254 : 0, wrote: metaText || '' };
}

let rpCurrentShot = null;
let rpManualPick = false;

function rpShowShot(img) {
  if (!img) return;
  rpCurrentShot = img;
  const src = `/api/run/output-file?day=${img.day}&name=${encodeURIComponent(img.name)}`;
  const wrap = $('#rpBigWrap');
  // 直接塞一个 img（不依赖既有样式，避免被 background 简写覆盖）
  wrap.innerHTML = `<img src="${src}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;display:block" />`;
  const imEl = wrap.querySelector('img');
  if (imEl) {
    const relayout = () => {
      layoutImgBox();
      if (mosaicBoxMode) paintBox();
      applyWmOverlay();
    };
    imEl.onload = relayout;
    if (imEl.complete) setTimeout(relayout, 16);
  }
  $('#rpBigName').textContent = img.name;
  applyWmOverlay();
  if (mosaicBoxMode) paintBox();

  /* 统一下载：按齿轮里勾的项组合处理 */
  $('#rpBigDownload').onclick = async () => {
    const btn = $('#rpBigDownload');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⤓ 处理中…';
    try {
      const touched = await rpDownloadWith(img, dlOpts());
      btn.textContent = touched ? '⤓ 已下载' : '⤓ 已下载（原图）';
    } catch (e) {
      console.error(e);
      btn.textContent = '✕ ' + (e.message || '失败').slice(0, 12);
    }
    btn.disabled = false;
    setTimeout(() => { btn.textContent = old; }, 2400);
  };

  if ($('#rpBigFx')) $('#rpBigFx').onclick = () => rpFxOpen('watermark');

  const up = $('#rpBigUpscale');
  if (up) {
    up.onclick = async () => {
      up.disabled = true;
      const old = up.textContent;
      up.textContent = '放大中…';
      try {
        const r = await fetch('/api/run/upscale', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: img.day, name: img.name }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '放大失败');
        up.textContent = `✓ ${d.width}×${d.height}`;
        setTimeout(() => { up.textContent = old; }, 2500);
        await rpRefreshOutputs();
      } catch (e) {
        up.textContent = '✕ 失败';
        setTimeout(() => { up.textContent = old; }, 2500);
        console.warn(e);
      } finally {
        up.disabled = false;
      }
    };
  }

  const i2i = $('#rpBigImg2img');
  if (i2i) {
    i2i.onclick = async () => {
      const strengthStr = prompt('精修强度（0.1 微调 → 0.9 大改）', '0.45');
      if (strengthStr === null) return;
      const strength = Math.max(0.05, Math.min(0.95, Number(strengthStr) || 0.45));
      i2i.disabled = true;
      const old = i2i.textContent;
      i2i.textContent = '精修中…';
      try {
        const r = await fetch('/api/run/img2img', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            day: img.day,
            name: img.name,
            prompt: $('#rpPos').value.trim(),
            negative: $('#rpNeg').value.trim(),
            strength,
            noise: 0.1,
          }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || '精修失败');
        i2i.textContent = '✓ 完成';
        setTimeout(() => { i2i.textContent = old; }, 2500);
        await rpRefreshOutputs();
      } catch (e) {
        i2i.textContent = '✕ 失败';
        setTimeout(() => { i2i.textContent = old; }, 2500);
        console.warn(e);
      } finally {
        i2i.disabled = false;
      }
    };
  }
}

async function loadImages(reset) {
  if (reset) {
    S.images = [];
    S.imgOffset = 0;
  }
  const qs = new URLSearchParams({
    limit: '60',
    offset: String(S.imgOffset),
    sort: $('#imgSort').value || 'new',
    q: S.imgQuery || '',
  });
  if ($('#imgFavOnly').checked) qs.set('favorite', '1');
  if (S.imgPerson) qs.set('person', S.imgPerson);

  // SFW / NSFW 两个勾选框
  const showSfw = $('#chkSfw').checked;
  const showNsfw = $('#chkNsfw').checked;
  if (showSfw && !showNsfw) qs.set('rating', 'sfw');
  else if (!showSfw && showNsfw) qs.set('rating', 'nsfw');
  else if (!showSfw && !showNsfw) qs.set('rating', 'none');

  if (S.imageTagFilter) qs.set('tagId', S.imageTagFilter.id);
  const d = await api(`/api/images?${qs}`);
  S.images = reset ? d.images : S.images.concat(d.images);
  S.imgOffset = S.images.length;
  S.imgCounts = { ...d.counts, matched: d.counts.matched };
  $('#imgTotal').textContent = d.counts.total ?? 0;
  fillPersonOptions(d.persons || []);
  renderImages();
}

function fillPersonOptions(persons) {
  const sel = $('#imgPerson');
  const cur = S.imgPerson;
  sel.innerHTML =
    `<option value="">全部人物</option>` +
    persons
      .filter((p) => p.name)
      .map((p) => `<option value="${esc(p.name)}" ${p.name === cur ? 'selected' : ''}>${esc(p.name)}（${p.n}）</option>`)
      .join('') +
    (persons.some((p) => !p.name) ? `<option value="__none" ${cur === '__none' ? 'selected' : ''}>未识别</option>` : '');
  sel.value = cur;
}

function renderImages() {
  const grid = $('#imageGrid');
  const total = S.imgCounts.total ?? 0;
  $('#imgStat').textContent = S.imageTagFilter
    ? `含「${S.imageTagFilter.name}」的例图 ${S.imgCounts.matched ?? 0} 张 / 共 ${total}`
    : `共 ${total} 张`;
  const clearBtn = $('#imgFilterClear');
  clearBtn.hidden = !S.imageTagFilter;
  if (S.imageTagFilter) clearBtn.textContent = `✕ 清除「${S.imageTagFilter.name}」筛选`;

  if (!S.images.length) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">
        <div class="empty-emoji">🖼</div>
        <p>这里还没有例图。点上面的「＋ 扫描文件夹」，把带 NovelAI 信息的出图扫进来。</p>
      </div>`;
    $('#btnMoreImages').hidden = true;
    return;
  }
  grid.innerHTML = S.images
    .map(
      (img) => `<figure class="shot" data-id="${img.id}">
        <img loading="lazy" src="/api/images/${img.id}/file?thumb=1" alt="${esc(img.name)}" />
        <figcaption>${img.width}×${img.height}${img.steps ? ' · ' + img.steps + '步' : ''}</figcaption>
        <button class="favshot ${img.favorite ? 'on' : ''}" data-fav="${img.id}" title="收藏">${img.favorite ? '★' : '☆'}</button>
      </figure>`,
    )
    .join('');
  $('#btnMoreImages').hidden = S.imgMode !== 'wall' || S.images.length >= total;
}

$('#imageGrid').addEventListener('click', async (e) => {
  const fav = e.target.closest('[data-fav]');
  if (fav) {
    e.stopPropagation();
    const id = Number(fav.dataset.fav);
    const img = S.images.find((x) => x.id === id);
    const d = await api(`/api/images/${id}`, { method: 'PATCH', body: JSON.stringify({ favorite: !img?.favorite }) });
    if (img) img.favorite = d.image.favorite;
    fav.classList.toggle('on', Boolean(d.image.favorite));
    fav.textContent = d.image.favorite ? '★' : '☆';
    return;
  }
  const shot = e.target.closest('.shot');
  if (shot) openImage(Number(shot.dataset.id)).catch(errToast);
});

async function openImage(id) {
  const d = await api(`/api/images/${id}`);
  const img = d.image;
  const meta = img.meta || {};
  const rows = [
    ['尺寸', `${img.width}×${img.height}`],
    ['步数 / CFG', `${img.steps || '—'} / ${img.scale || '—'}`],
    ['采样器', img.sampler || '—'],
    ['种子', img.seed || '—'],
    ['模型', img.model || meta.software || '—'],
    ['目录', img.dir],
  ]
    .map(([k, v]) => `<div class="update-item"><span class="k">${k}</span><span class="v" style="word-break:break-all">${esc(String(v))}</span></div>`)
    .join('');

  const grouped = new Map();
  for (const t of img.tags) {
    if (!grouped.has(t.category)) grouped.set(t.category, []);
    grouped.get(t.category).push(t);
  }
  const order = S.categories.map((c) => c.id);
  const chip = (t) =>
    `<span class="chip" data-tagid="${t.id}" data-tagname="${esc(t.name)}" data-tagw="${t.weight ?? 1}" title="${esc(catName(t.category))}">
       <span class="t">${esc(t.name)}</span>
     </span>`;
  const tagGroupsHtml = [...grouped.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([cat, list]) => {
      const shown = cat === 'negative' ? list.slice(0, 14) : list;
      const rest = list.length - shown.length;
      return `<div class="taggroup">
        <div class="tg-head"><span class="dot" style="background:${catColor(cat)}"></span>${esc(catName(cat))}<span class="n">${list.length}</span></div>
        <div class="tg-body">${shown.map(chip).join('')}${rest > 0 ? `<span class="chip" data-expand="${cat}">+${rest}</span>` : ''}</div>
      </div>`;
    })
    .join('');

  const { body, close } = openModal(
    `例图 · ${img.width}×${img.height}`,
    `<div class="imgdetail">
       <div class="imgleft">
         <div class="imgview"><img src="/api/images/${img.id}/file" alt="" /></div>
         ${img.exists === false ? '<div class="hint" style="color:#ffb3b3">原图已经不在这个路径上了</div>' : ''}
         <div class="update-list">${rows}</div>
       </div>
       <div class="imgright">
         <div class="side-title" style="padding:0">tag（${img.tags.length}）· 点一下加进拼装器</div>
         <div id="imgChips">${tagGroupsHtml}</div>
         <label class="field">正向提示词<textarea rows="3" readonly>${esc(img.prompt)}</textarea></label>
         <label class="field">负面提示词<textarea rows="2" readonly>${esc(img.negative || '')}</textarea></label>
       </div>
     </div>`,
    [
      { label: img.favorite ? '★ 已收藏' : '☆ 收藏', onClick: async ({ btn }) => {
          const r = await api(`/api/images/${img.id}`, { method: 'PATCH', body: JSON.stringify({ favorite: !img.favorite }) });
          img.favorite = r.image.favorite;
          btn.textContent = img.favorite ? '★ 已收藏' : '☆ 收藏';
          const hit = S.images.find((x) => x.id === img.id);
          if (hit) hit.favorite = img.favorite;
        } },
      { label: '复制提示词', onClick: async () => { if (await copyText(img.prompt)) toast('已复制'); } },
      { label: '删掉这张', cls: 'danger', onClick: async ({ close: c }) => {
          if (!window.confirm('只从库里删掉这条记录，磁盘上的原图不动。确定？')) return;
          await api(`/api/images/${img.id}`, { method: 'DELETE' });
          c();
          await loadState();
          if (S.imgMode === 'album') loadAlbums(true).catch(errToast);
          else loadImages(true).catch(errToast);
          toast('已删除');
        } },
      { label: '全部加入拼装器', cls: 'primary', onClick: () => {
          for (const t of img.tags) {
            S.sel.set(t.id, { id: t.id, name: t.name, weight: t.weight ?? 1, negative: t.category === 'negative' });
          }
          refreshComposer();
          close();
          toast(`已加 ${img.tags.length} 个 tag 到拼装器`);
        } },
    ],
  );

  body.querySelector('#imgChips')?.addEventListener('click', (e) => {
    const expand = e.target.closest('[data-expand]');
    if (expand) {
      const cat = expand.dataset.expand;
      const list = grouped.get(cat) || [];
      const gp = expand.closest('.tg-body');
      gp.innerHTML = list.map(chip).join('');
      return;
    }
    const chipEl = e.target.closest('[data-tagid]');
    if (!chipEl) return;
    const tid = Number(chipEl.dataset.tagid);
    if (S.sel.has(tid)) S.sel.delete(tid);
    else S.sel.set(tid, { id: tid, name: chipEl.dataset.tagname, weight: Number(chipEl.dataset.tagw) || 1, negative: false });
    chipEl.classList.toggle('on', S.sel.has(tid));
    refreshComposer();
  });
}

$('#imgSearch').addEventListener('input', (e) => {
  S.imgQuery = e.target.value.trim();
  clearTimeout(S.imgSearchTimer);
  S.imgSearchTimer = setTimeout(() => loadImages(true).catch(errToast), 220);
});
$('#imgSort').addEventListener('change', () => loadImages(true).catch(errToast));
$('#imgFavOnly').addEventListener('change', () => loadImages(true).catch(errToast));
$('#chkSfw').addEventListener('change', () => loadImages(true).catch(errToast));
$('#chkNsfw').addEventListener('change', () => loadImages(true).catch(errToast));
$('#imgPerson').addEventListener('change', (e) => {
  S.imgPerson = e.target.value;
  loadImages(true).catch(errToast);
});
$('#btnMoreImages').addEventListener('click', () => loadImages(false).catch(errToast));
$('#imgFilterClear').addEventListener('click', () => {
  S.imageTagFilter = null;
  loadImages(true).catch(errToast);
});

for (const b of $$('.modes .mode')) b.addEventListener('click', () => setMode(b.dataset.mode));

/* 例图大小：小/中/大 */
const THUMB_KEY = 'nai-thumb-size';
function setThumb(size) {
  document.body.dataset.thumb = size;
  try { localStorage.setItem(THUMB_KEY, size); } catch { /* ignore */ }
  for (const b of $$('.sizes .sz')) b.classList.toggle('on', b.dataset.size === size);
}
for (const b of $$('.sizes .sz')) b.addEventListener('click', () => setThumb(b.dataset.size));
setThumb((() => { try { return localStorage.getItem(THUMB_KEY) || 'medium'; } catch { return 'medium'; } })());

$('#btnRebuildClusters').addEventListener('click', async () => {
  const el = $('#scanStatus');
  el.textContent = '重新分组中…';
  try {
    const d = await api('/api/clusters/build', { method: 'POST', body: JSON.stringify({ threshold: 0.65 }) });
    el.textContent = `分组完成：${d.clusters} 个图集，覆盖 ${d.images} 张，用时 ${d.ms}ms`;
    await loadAlbums(true);
    setTimeout(() => { el.textContent = ''; }, 7000);
  } catch (err) {
    el.textContent = `分组失败：${err.message}`;
  }
});

$('#btnMoreAlbums').addEventListener('click', () => loadAlbums(false).catch(errToast));

$('#albumList').addEventListener('click', (e) => {
  const open = e.target.closest('[data-cluster-open]');
  if (open) { openCluster(Number(open.dataset.clusterOpen)).catch(errToast); return; }
  const shot = e.target.closest('.shot');
  if (shot) openImage(Number(shot.dataset.id)).catch(errToast);
});

let scanning = false;
$('#btnScan').addEventListener('click', async () => {
  if (scanning) return toast('还在扫描中…', 'err');
  const def = (S.scanRoots && S.scanRoots[0]) || 'C:\\nai';
  const root = window.prompt('扫描哪个文件夹里的图？（带 NovelAI 元数据的会自动提取 tag 收进来）', def);
  if (!root) return;
  scanning = true;
  const el = $('#scanStatus');
  let added = 0;
  let batch = 0;
  try {
    for (;;) {
      batch += 1;
      const d = await api('/api/images/scan', { method: 'POST', body: JSON.stringify({ root, max: 40 }) });
      added += d.added;
      el.textContent = `扫描中：第 ${batch} 批，新增 ${added} 张，剩 ${d.remaining}`;
      if (d.processed === 0) break;
    }
    el.textContent = `扫描完成：新增 ${added} 张例图`;
    await loadState();
    await loadImages(true);
    await loadTags();
    toast(`扫描完成，新增 ${added} 张例图`);
  } catch (err) {
    el.textContent = `扫描失败：${err.message}`;
  } finally {
    scanning = false;
    setTimeout(() => { el.textContent = ''; }, 8000);
  }
});

/* ------------------------------ 启动 ------------------------------ */
function errToast(err) {
  console.error(err);
  toast(err?.message || String(err), 'err');
}

(async function boot() {
  try {
    // 侧栏（分类 / 套组）可以收起，状态记在本地
    function sideApplyCollapse(collapsed) {
      const sb = $('#sidebar');
      const ex = $('#sideExpand');
      const lay = $('#mainLayout');
      if (sb) sb.classList.toggle('collapsed', collapsed);
      if (ex) ex.hidden = !collapsed;
      if (lay) lay.classList.toggle('side-collapsed', collapsed);
      try { localStorage.setItem('nai-side-collapsed', collapsed ? '1' : '0'); } catch { /* ignore */ }
    }
    if ($('#sideCollapse')) $('#sideCollapse').onclick = () => sideApplyCollapse(true);
    if ($('#sideExpand')) $('#sideExpand').onclick = () => sideApplyCollapse(false);
    let sideHidden = false;
    try { sideHidden = localStorage.getItem('nai-side-collapsed') === '1'; } catch { /* ignore */ }
    sideApplyCollapse(sideHidden);
    // ?safe=1 → 图片统一模糊，方便在公共场合/截图时看布局
    if (new URLSearchParams(location.search).get('safe') === '1') document.body.classList.add('safe-mode');
    const thumbParam = new URLSearchParams(location.search).get('thumb');
    if (['small', 'medium', 'large'].includes(thumbParam)) setThumb(thumbParam);
    try {
      if (localStorage.getItem('nai-img-mode') === 'album') {
        S.imgMode = 'album';
        for (const b of $$('.modes .mode')) b.classList.toggle('on', b.dataset.mode === 'album');
      }
    } catch { /* ignore */ }
    await loadState();
    await loadTags();
    refreshComposer();
    const h = location.hash.toLowerCase();
    if (h === '#paste' || h === '#import') openPasteModal();
    else if (h === '#image') openImageModal();
    else if (h === '#data') openDataModal();
    else if (h === '#settings') openSettingsModal();
    else if (h === '#images' || h === '#shots') switchView('images');
    else if (h === '#albums') {
      switchView('images');
      setMode('album');
    }
    else if (h === '#peek') {
      await switchView('images');
      await loadImages(true);
      if (S.images[0]) await openImage(S.images[0].id);
    }
    else if (/^#set=\d+$/.test(h)) {
      await openCollection(Number(h.slice(5)));
    }
    else if (h === '#artists') {
      await openArtistPanel();
    }
    else if (h === '#run') {
      switchView('run');
    }
    else if (h === '#runcustom') {
      switchView('run');
    }
    else if (h === '#watermark') {
      openTool('watermark');
    }
    else if (h === '#mosaic') {
      openTool('mosaic');
    }
  } catch (err) {
    errToast(err);
  }
})();

window.__naiTaglib = { S, loadTags, loadState, refreshComposer };
