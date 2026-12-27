# 🐳 NovelAI 标签库（nai-taglib）

一个本地运行的 NovelAI 标签库：**把提示词粘进来就自动分好类**，能搜索、按分类浏览、拼装成带权重的提示词一键复制；也能把硬盘里出图的内嵌提示词整批挖出来，连图带 tag 一起收进「例图」库。

![界面预览](docs/preview.png)

- 后端：Node 原生 HTTP + 内置 `node:sqlite`，**零第三方依赖**，不用 `npm install`
- 前端：原生 JS 单页，深色界面，手机也能用
- 数据：本地 SQLite（`data/tags.db`）+ 缩略图缓存（`data/thumbs/`），可导出 JSON / CSV

---

## 一、启动

双击 `start.cmd`，或者：

```bash
node server.mjs                              # 默认 http://127.0.0.1:7788
node server.mjs --port 8080                  # 换端口
node server.mjs --db D:\tags.db              # 换数据库位置
node server.mjs --scan-roots "D:\图库;E:\更多图"   # 允许扫描的根目录（分号分隔，默认 C:\nai）
```

启动后终端会打印本机地址和局域网地址。需要 Node **22.5+**（用了内置 `node:sqlite`）。

## 二、两个视图

顶部两个 tab：**标签库** / **例图**。

### 标签库

1. **粘贴导入**（`＋ 粘贴导入`）：整段提示词粘进去 → `解析预览` → 按分类堆好，每个 tag 旁的下拉框能改分类 → `确认入库`。
2. **点 tag = 加进下方拼装器**：`−`/`＋` 调权重、`⇄` 在正向/负面之间切、`⧉` 一键复制。
3. **存为套组**：选好一组 → `存为套组`，之后左侧点一下**整套载入**。
4. **点开套组**会弹出一张卡片：它的全部 tag（点单个可加减、带原权重）+ **用了这套 tag 的例图**（按命中率排，点图看详情），底部「全部载入拼装器」。命中率是 IDF 加权算的——稀有 tag 权重高，`girl`/`1girl` 这种满库都有的几乎不算数，所以穿搭类的三四个 tag 的小套组也能精准命中少量例图，不会糊出几百张。
4. 卡片右侧的 **🖼** 直接看这个 tag 的例图，**✎** 改分类/权重/备注，**★** 收藏。
5. `Ctrl+K` 聚焦搜索；可按使用次数、字母、录入时间、权重排序。

### 例图（图片集）

顶部「例图」页签里有两种看法：

**图片墙**：全部缩略图，可搜索、按导入顺序或随机、只看收藏。右上角 **小 / 中 / 大** 三档调缩略图大小（小=112px、中=168px、大=252px，选择会记住；也可以用 `?thumb=small|medium|large` 直接指定）。

图片墙还能按 **人物** 筛（下拉里列出各人物和对应的图片数），以及 **SFW / NSFW** 两个勾选框（都勾=全部，只勾一个就只显示那一类）。人物和分级的来源见下面「人物 / 分级」。

**相似图集**：把「同一套配方出的图」自动归成一组，一组一行、横向滑动。点组名旁边的「展开全部」看这一组的完整列表。
- 分组的算法：拿每张图的 tag（剔除负面词/质量词这种人人都有的）做 **IDF 加权余弦**，和已有的簇质心比，够像就并进去。用质心而不是简单两两连通，是因为画师串一共享，两两相似会一路串成半个库一个大簇（最早的版本确实把全库并成了一大坨）。
- 「重新分组」可以随时重算，阈值默认 0.65。
- 点任意一张图 → **左图右 tag**：左边是图 + 参数（尺寸/步数/CFG/采样器/种子/目录），右边是这个图的全部 tag，**按质量词 / 负面词 / 画师 / 画风 / 主体 / OC / 外貌 / 表情 / 姿势 / 服装 / 配饰 / 道具 / 场景 / 光照 / 构图… 分好组**（负面词太长会折叠成「+N」，点一下展开），点任意 tag 直接进拼装器。

### OC（原创角色）

- 分类里单独有 **OC角色**（粉色圆点）。它和「角色IP」分开：角色IP 放 arknights/cosplay 这类别人的作品，OC角色 放你自己的人设。
- `tools/build-oc.mjs` 会扫 OC 根目录（默认 `成图\OC`，可用 `--root=目录` 指定）下的一级子目录（如 `角色A` / `角色B` …），
  - 每个角色生成一个同名**套组**（该角色出现率 ≥60% 的 tag，只收外貌/服装/配饰/道具/表情这些，不含画师串）→ 选好了一键取出人设
  - 组里带中文的 tag（自定义的人设描述，比如「红色蝴蝶结」「长发」）自动标成 **OC角色** 分类
- 想改随时在 tag 卡片上点 ✎ 换分类。

> 小技巧：地址后面加 `?safe=1` 所有图片会变模糊（截图、外放时用）。

### 从 txt 导入 OC 人设

手里有写好的 OC 提示词（一整段 tag）时，直接导入成人设包：

```bash
node tools/import-oc-files.mjs "D:\oc\角色A.txt" "D:\oc\角色B.txt"      # 先看
node tools/import-oc-files.mjs "D:\oc\角色A.txt" ... --apply             # 写库
```

- 每个文件一段，空行分段 → 一个文件多段就拆成 `角色A · 形态1` / `角色A · 形态2` 这样的多个套组
- tag 的原权重原样保留（`{{tag1,tag2}}` → 1.1025，`(some_tag:1.2)` → 1.2）
- 专有特征判定：只在这一个 OC 文件里出现、而且不是词库里就有的通用词（`bangs`/`red eyes` 这种不算）→ 标成 **OC角色** 分类
- 同名套组会被覆盖更新，改了 txt 重跑就行
- 目录里有 `api.txt` 这种放密钥的文件会被自动跳过（按内容识别）
- 导入完再跑一次 `node tools/tag-oc-roles.mjs --apply`：让 AI 给每个 tag 打上 **本体 / 服饰 / 场景道具** 的角色，展示时分组（本体和服饰展开，场景道具默认折叠、点标题才展开）——**一个 tag 都不会删**，只是分开摆
- 点开人设包时，例图会要求命中这个角色的专属特征（`oc` 分类的 tag 至少命中 70%），尽量不混进别的角色

### 人物 / 分级

每张例图会预先算出两个字段（`node tools/build-image-meta.mjs --apply`）：

- **person**（属于哪个角色）：先看 OC 人设包——用它的「专属特征 tag」（`oc` 分类）数命中，命中最多的那个人物胜出（杂项套组不参与）；没有 OC 特征就再看画面里有没有 `character` 分类的角色 tag（如 `角色名 (作品名)` 这种）
- **rating**（SFW / NSFW）：有 `general`/`safe` → SFW；有 `nsfw`/`explicit`/`sensitive` → NSFW；都没写就按成人向词命中数量兜底。


### 画师汇总

顶栏的 `🎨 画师` 面板：把库里所有画师 tag 按「用到它的图数」排出来，可以搜索过滤、勾前 10 个常用的，勾完能「加入拼装器」或直接「存成画师串套组」。

### 角色 / 画师分类清理

批量导入后这两类最容易脏，`tools/fix-char-artist.mjs` 处理了几种情况：

| 问题 | 处理 |
|---|---|
| `dragon girl` / `mesugaki` / `trap` / `assertive male` 这类类型词被当成角色 | → 主体人数 |
| `char1:` ~ `char7:`（NAI 多角色语法残留） | 删掉 |
| `some_artist` 这种没写 `artist:` 前缀的画师名 | → 画师（判据：它在提示词里前后两个位置内有没有 `artist:` 的 tag，九成都在画师串里才算） |
| `some_artist` 和 `artist:some_artist` 两条并存 | 合并成一条 |
| `somechar(work)` 和 `somechar (work)` | 括号空格差异，按归一 key 合并 |

`tools/merge-char-alias.mjs` 还能合并「裸名 vs 角色名 (作品)」，但要求裸名的图 90% 都落在带作品名的那个里，不够像就不动（比如裸名和带作品名的图不完全重合，就保留两条）。

### 穿搭组合

同一张图里的 `clothing` + `accessory` tag 算一身衣服。`tools/build-outfits.mjs` 会把常一起出现的归成「穿搭」套组（写在侧栏「穿搭」分组里，点一下整套套进拼装器）：

- 先按完全相同的组合签名分组，再把重叠度 ≥0.8 的合并（只跟簇的代表签名比，避免像连通分量那样越并越散）
- 组合至少 2 个 tag、至少 4 张图，取前 24 组
- 裸露类词被排除，它们不算穿搭

命令：`node tools/build-outfits.mjs`（先列出来看）→ 加 `--apply` 写库。想调松紧就改脚本顶部的 `MIN_IMAGES` / `MERGE_OVERLAP` / `TOP`。

### tag 归一化

`1girl` / `1 girl` / `1Girl` 这种写法差异会被当成**同一个 tag**：
- 入库时统一按归一 key 去重（下划线→空格、大小写无关、数字和字母之间的空格忽略：`1 girl` → `1girl`，但 `2.5D` 不会被拆）
- 搜索时同样归一，搜 `1 girl`、`long_hair` 都能命中
- 历史数据用 `tools/merge-dupes.mjs --apply` 合并过一次（并回了 3 组、重写了 40 条 key）

## 三、「自动分标签」怎么工作

三层，优先级从高到低：

| 层 | 说明 |
|---|---|
| 1. 自定义规则 | 界面上加的「关键词 → 分类」，永远优先，比如 `miku → 角色IP` |
| 2. 内置词库 | 约 600 条高频词 + 正则（人数、`by xxx`、`artist:`、`year 2024`）+ 结构启发式（以 hair/eyes 结尾 → 外貌、含 background → 场景…） |
| 3. AI 兜底（可选） | 只把「其他」里的 tag 发给 OpenAI 兼容接口（OpenAI / DeepSeek / ollama 都行） |

内置分类 19 个：质量词、负面词、分级、画师、画风、主体人数、角色IP、外貌、表情、姿势动作、服装、配饰、道具物品、场景背景、光照氛围、构图镜头、特效、文字标识、其他。

认不出来的先丢「其他」，攒一批后在「数据」里点 `重新分类所有「待归类」` 或 `AI 兜底分类`。

## 四、提示词解析支持到什么程度

从真实出图里踩出来的语法都覆盖了：

| 写法 | 解析结果 |
|---|---|
| `{tag}` / `[tag]` / `((tag))` | 权重 1.05 / 0.95 逐层叠加 |
| `(tag:1.3)` / `-1::feet::` | 显式权重、负权重（负权重自动归「负面词」） |
| `0.85::artist:xxx::`、`0.83::artist:xxx`（缺结尾 `::`） | NAI V4 权重语法 |
| `::0.5::tag`、`[[artist:x]]::` | 前后位置乱掉的 V4 写法 |
| `\(cosplay\)` | 字面括号，不参与权重 |
| `1.2::a::, b::c::`、`a, b::c` | 按 `::` 拆分 |
| `(a, b, c)` / `((a, b))` | 括号组内多个 tag 各自拆开 |
| 全角 `，`、`、`、`；`、`|`、字面 `\n` | 都当分隔符 |
| `Negative prompt:` / `Undesired content:` | 之后的内容全归负面词 |
| 末尾 `Steps: 28, Sampler: …` | 识别为参数并丢弃 |
| 成段英文/中文作文 | 判定为描述句，不当 tag 入库 |

PNG 里读提示词的顺序：`tEXt/zTXt/iTXt` 的 `Comment`（NAI V3/V4 JSON）→ `Description` / `parameters`（其它工具）→ **Stealth PNG Info**（藏在 alpha 通道最低位，会暴力扫 zlib 流）。

> 图被微信/Discord/图床转存过的，元数据会被剥掉，这种救不回来——程序会把它们记进 `image_skips` 免得反复重扫。

## 五、手机访问

1. 手机和电脑连同一个 Wi-Fi
2. 打开终端打印的 `http://<局域网IP>:7788`
3. 想限制访问：`设置 → 手机访问口令`，之后用 `http://<IP>:7788/?token=你的口令` 打开一次

打不开通常是 Windows 防火墙没放行该端口的入站连接。

## 六、自动跑图（NovelAI API）

双击 `跑图.cmd`，按 `data/runner.json` 的配置批量出图，存到配置里 `outDir` 指定的目录（按日期分子目录），跑完自动收进标签库（能被搜到、能看 tag）。

```json
{
  "token": "pst-...",                 // NAI 设置里生成的 Persistent API Token
  "proxy": "http://127.0.0.1:7897",   // 本机代理（Clash 默认端口）
  "model": "nai-diffusion-4-5-full",
  "width": 832, "height": 1216, "steps": 28,
  "artistString": "0.55::artist:aaa::, 1.2::artist:bbb::, …",
  "subjects": [
    { "name": "角色A", "fromCollection": "角色A", "n": 2 },
    { "name": "自由发挥", "prompt": "1girl, solo, 白裙, 海边", "n": 4 }
  ]
}
```

- `fromCollection` 会去标签库取那个套组的提示词（只取**本体 + 服饰**，场景道具不进去），并带上原权重
- 也可以直接写 `prompt`；每个配方各自 `n` 张，顶层 `n` 是默认值
- 想先看拼出来的提示词、不烧点数：`node tools/run-nai-batch.mjs --dry`
- 网络抖（代理 SSL 握手失败）会自动重试 3 次

注意：token 存在本地 json 里，等于账号访问权，别把 `data/runner.json` 发人。API 按点数计费。

### 跑图主界面

顶栏第一个 tab 就是 **跑图**（也可以直接 `#run`）。整个页面变成一个工作台：

- **顶部参数条**：竖/横/方尺寸、宽高、步数、引导、采样器、种子、张数、画师串开关、▶ 开跑
- **提示词区**（竖排三块）：**画师区**（自动预填你 `runner.json` 里指定的画师串文件，可编辑）、正向、负面（带预设按钮）；下面是角色分段
- **tag 列表**（下半屏）：分类下拉 + 搜索框，**点一个 tag 就直接进提示词**——`artist` 分类的进画师区，其他进正向，重复的不会加第二次
- **刚出的图**：缩略图带 `⤓` 下载、`🖋` 送水印、`🧩` 送打码

跑的时候下面的日志和状态条会实时刷新。原来的「配方」弹窗（自动模式）还留着，随时能切。

### 网页版跑图面板

顶栏 **🚀 跑图**，两种模式：

**⚡ 自动**：列出 `data/` 下所有 `runner*.json` 配方（含角色和人数），点「开跑」直接跑、「预演」只看提示词。

**🎛 自定义**：跟在线工作台一样的表单——提示词、负面、宽高、步数、引导、采样器、种子、张数、要不要带画师串。额外还有：

- **从标签库插 tag**：表单里的搜索框直接查库里的全部 tag，点一下就追加进提示词
- **尺寸预设**：竖 832×1216 / 横 1216×832 / 方 1024 一键切
- **负面预设**：重度 / 轻度 / 清空，还可以一键加质量词
- **角色分段**：`＋` 加角色，每个角色选人设包（或手写提示词）+ 横向位置 0~1，多人图自动按位置摆。只给角色不给总提示词也能跑

填完点「开跑」，直接出图（配置会写成 `data/runner-custom.json`）。

下面有「刚出的图」区域：缩略图 + 三个按钮

- `⤓` 下载单张
- `🖋` 直接送进水印工具（自动载入这张图）
- `🧩` 直接送进打码工具（自动载入这张图）

日志实时刷在底部，能中途停止。跑完自动入库 + 清元数据，和双击 cmd 完全一样。

### 内置小工具

顶栏还有两个入口，都是**在标签库页面内**直接打开（不弹新窗口）：侧栏和拼装器让位、工具铺满整个内容区，左上角「← 返回标签库」回到原视图。两个工具都是纯前端，图片不出本机。

- **🖋 水印**：批量加水印 / 改尺寸 / 打包 ZIP（JSZip 已本地化，断网也能用）
- **🧩 打码**：马赛克 / 高斯模糊 / 纯色遮挡，带 PIXIV 合规检测（模型和 wasm 都在本地 `public/tools/mosaic/`，不联网）

深链：`#watermark` / `#mosaic` 直达工具页，`#run` 直达跑图面板。

## 七、数据与备份

- `data/tags.db`：所有 tag、例图记录、套组、模板、规则（SQLite，WAL）。`data/` 默认被 `.gitignore` 忽略，不要把数据库、token 和自己的缩略图提交进仓库。
- `data/thumbs/`：缩略图缓存，删掉会自动重建。
- `⇅ 数据 → 导出 JSON`：tag + 套组 + 模板 + 规则，换电脑用 `导入` 恢复（例图是路径引用，不随导出走）。
- 例图只存**路径引用**，不复制原图；原图被移动/删除后，详情里会提示「原图已不在磁盘上」。

## 八、目录结构

```
nai-taglib/
├── server.mjs            HTTP 服务 + REST API + 静态文件
├── start.cmd             Windows 一键启动
├── lib/
│   ├── parse.mjs         提示词解析 / 权重语法 / 拼装
│   ├── classify.mjs      词库 + 正则 + 启发式分类
│   ├── db.mjs            SQLite 建表与查询
│   ├── png.mjs           PNG 元数据 + Stealth 隐写
│   ├── png-thumb.mjs     零依赖 PNG 解码 / 缩放 / 编码（缩略图）
│   ├── csv.mjs           CSV 读写
│   └── ai.mjs            OpenAI 兼容接口兜底分类
├── public/               前端（index.html / style.css / app.js）
├── tools/
│   ├── import-images.mjs 批量扫描导入某目录
│   ├── build-oc.mjs      从 \OC\ 目录生成角色人设套组 + 标 OC tag
│   ├── ai-classify-all.mjs 用已配置的 AI 把「其他」批量归类
│   ├── clean-tags.mjs    揪出/清理不是 tag 的脏数据
│   ├── audit-tags.mjs    用当前解析器复查全库，报告可疑 tag
│   ├── scan-report.mjs   只统计不写库：某目录有多少图带元数据
│   ├── check-stealth.mjs 抽查「无元数据」的图能不能靠隐写救回来
│   ├── inspect-oc.mjs    看某个目录下的图共享哪些 tag
│   ├── where-tag.mjs     查某个 tag 出现在图的正面还是负面
│   └── seed-demo.mjs     塞点演示数据看界面
├── test/smoke.mjs        端到端自测（32 项断言）
└── data/                 你的数据
```

## 九、命令行工具

```bash
node tools/import-images.mjs D:\图库     # 批量导入（需要服务在跑）
node tools/audit-tags.mjs                  # 体检：还有没有解析歪的 tag
node tools/scan-report.mjs D:\图库       # 只统计元数据覆盖率
node tools/check-stealth.mjs 20            # 抽查被跳过的图能否隐写救回
node test/smoke.mjs                        # 端到端自测
```

## 十、接口速查

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/state` | 分类、计数、套组、模板、规则、设置、例图数 |
| GET | `/api/tags?q=&category=&sort=&limit=` | 查 tag（含每条例图数） |
| POST | `/api/tags` | `{text}` 解析入库，或 `{tags:[{name,weight,category}]}` |
| PATCH/DELETE | `/api/tags/:id` | 改 / 删 |
| POST | `/api/tags/bulk` | 批量改分类、收藏、删除 |
| POST | `/api/tags/reclassify` \| `/api/tags/ai-classify` | 重跑离线分类 / AI 兜底 |
| POST | `/api/parse` | 只解析预览 |
| POST | `/api/build` | 拼提示词 |
| POST | `/api/image` | 传一张图 → 提取 tag（不入库） |
| GET | `/api/images?limit=&offset=&q=&tagId=&favorite=` | 例图列表 |
| GET | `/api/images/:id` | 例图详情 + 关联 tag |
| GET | `/api/images/:id/file[?thumb=1]` | 原图 / 缩略图 |
| PATCH/DELETE | `/api/images/:id` | 收藏 / 删除记录 |
| POST | `/api/images/scan` | `{root,max}` 扫描导入一批 |
| GET | `/api/clusters` | 图集列表（每簇带前 14 张预览） |
| POST | `/api/clusters/build` | 重新聚类，`{threshold}` 默认 0.65 |
| GET | `/api/clusters/:id` | 某个图集的全部图片 |
| GET/POST | `/api/collections`、`/api/templates`、`/api/rules` | 套组 / 模板 / 自定义规则 |
| GET | `/api/collections/:id/images` | 这套 tag 命中的例图（IDF 加权，`?threshold=0.6`） |
| PUT | `/api/settings` | AI 配置、访问口令 |
| GET | `/api/export?format=json\|csv` · POST `/api/import` | 导入导出 |

## 十一、常见问题

- **扫描很慢**：第一次要读几千张图的元数据（缓存待办列表后每批只需 1~2 秒）。重复运行时已处理过的会直接跳过。
- **图片显示不出来**：原图被移动/删了，或路径不在允许的扫描根目录里。
- **缩略图第一次加载慢**：缩略图是按需生成的，看过一次就缓存了。
- **端口被占用**：`node server.mjs --port 8090`。
- **开机自启**：把 `start.cmd` 的快捷方式丢进 `shell:startup`。
