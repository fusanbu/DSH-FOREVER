<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>04 白质</strong><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">04 · 白质页：L2 分类门牌、本地预取与双视觉皮肤</h1>

<p align="center">
  <sub>宿主唯一聚合 · 系统「分类门牌」· 微秒级全量撞词预取 · 轨道拨盘与脑神经星穹双皮肤</sub>
</p>

> [!NOTE]
> - **对应界面**：白质页（`RoutePane`，大白话命名：`索引详情`）
> - **核心职责**：将散落在 L4 皮层各篇 frontmatter 的 `triggers` 聚合为 `index/triggers.json`，拆分为「常驻分类门牌」与「本地全量预取」两条正交通道，并提供双套交互视觉拓扑
> - **核心源码**：[`lib/model.js`](../../lib/model.js) · [`lib/store.js`](../../lib/store.js) · [`lib/prompt.js`](../../lib/prompt.js) · [`lib/prefetch.js`](../../lib/prefetch.js) · [`lib/tools.js`](../../lib/tools.js) · [`lib/recall.js`](../../lib/recall.js) · [`lib/usage.js`](../../lib/usage.js) · [`lib/routes.js`](../../lib/routes.js) · [`index.js`](../../index.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/05-white-matter.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/05-white-matter.png" alt="L2 白质分类门牌与双视觉皮肤示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **门牌体量与档案篇数彻底脱钩**：系统提示只每类发一行「**分类门牌**」，不再把几百篇档案路径与触发词塞进常驻提示词，因此即使长期档案涨到数百篇也不会撑爆上下文预算。
- **精确命中由本地零开销代码接管**：用户发话进入收件箱的瞬间，[`lib/prefetch.js`](../../lib/prefetch.js) 直接在内存里**撞全量触发词**，命中的极少数篇仅将标题与 ≤60 字摘要贴在消息末尾，不破坏前缀 Prompt Cache、不花推理 token。
- **所见即真相，禁止手写脱节路由**：白质文件只能由宿主从 L4 档案实时聚合生成，面板支持跨组共振路径查找、从前端直接定位到皮层原文，以及原地移除撞词或重建路由。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">白质双通道与索引聚合图</h3>
<br/>

```mermaid
flowchart LR
    L4["L4 皮层档案 frontmatter triggers · 推荐 3~8 词"] -->|"两遍扫描去泛词 + 先扫先得"| IDX["index/triggers.json · 宿主唯一聚合"]
    IDX -->|"通道 A · order 206 · renderRoutes"| SIGN["系统提示 L2 分类门牌 · l2Budget 1800字 · 只报分类与代表词"]
    IDX -->|"通道 B · agent/inbox/inserted"| PRE["lib/prefetch.js 本地预取 · 同步撞全量触发词 -> BM25F 兜底"]
    PRE -->|"最多 3 篇标题 + 60字摘要 · 独处室屏蔽"| TAIL["动态末尾 context forever-prefetch order 900"]
    IDX -->|"可视映射"| UI["RoutePane 双皮肤 · 轨道拨盘 dial / 脑神经星穹 brain"]
    UI -->|"点击原文 / 删除词条"| L4
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">4.1 从「词表」到「分类门牌」的范式演进</h3>
<br/>

早先白质层曾试图把「每篇档案的触发词清单」直接灌进常驻系统提示；当档案涨到数十上百篇时，单凭关键词就会消耗数万字符，只好截断甚至轮转。从 2026-11-05 起，系统将两件原本互相冲突的工作拆开（[`lib/prompt.js`](../../lib/prompt.js) `renderRoutes`）：

- **常驻端（`forever-routes`，`order: 206`）只发「分类门牌」**：
  - 按顶级分类桶（无桶归入 `根`）聚合非归档档案，按分类内档案数降序排列，输出格式如 `- dsh（28 篇）：分发版 / 工作台 / 健康页 / 空手率 +105`。
  - **刻意隐藏具体档案路径**：门牌只告诉模型「库里有哪些分类、每类大概管什么方向」，要拿具体条目必须走预取或调用 `forever_search`，避免重新退化成把上万本藏书名全挂在图书馆门口。
  - **代表词精选与预算账本**：每类筛选通过 `looksLikeTopic` 校验的词（过滤含 `. _ / \ -`、过短 `<2`、过长 `>10` 或**纯非中文且长度 `>8`** 的文件名/代码标识符，使其留在本地预取而不占系统词），优先挑选类内多篇共现、中文短词与接近 3 字长度的词，每类截取 `l2WordsPerDoc`（默认 `4` 个，可在配置里调 `1..20`）。默认总预算 `l2Budget = 1800` 字符（`200..20000`），标题、前言与尾注均占预算；超限分类计入 `lastDrop.l2`，尾注会明确写出库中真实总篇数与分类数（同样在前端 15 秒轮询预览传 `{ track: false }` 隔离真账）。
  - 因此**不再有**「按天轮换」机制，这一旧做法已被彻底**淘汰**——只要分类目录数稳定，常驻注入体积就几乎保持恒定。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">4.2 触发词规范、泛词过滤与撞词冲突</h3>
<br/>

- **磁盘位置与单一写者**：路由文件落在 `<dataDir>/index/triggers.json`（[`lib/model.js`](../../lib/model.js)），结构为 `{ generatedAt, routes: { [normKey]: { rel, title, bucket, updatedAt, holders } } }`。**禁止人工或模型手写该文件**，它随时都会被宿主从 L4 重建覆盖。
- **统一词键归一化（`normKey`）**：剪除首尾空白、转小写，并将「中文汉字相邻处的空格」抽干（例如 `QQ 通道` 与 `QQ通道` 等价），同时保留英文单词之间的空格（`web server` 与 `webserver` 保持区分）。建索引、本地预取、主动检索与回放账本共用同一 `normKey` 实现。
- **泛词表 `GENERIC_TRIGGERS`（`76` 个精准词）**：内置 `40` 个泛化中文名词（如 `记忆`、`插件`、`设计`、`配置`、`系统`、`问题` 等）、`20` 个时间泛词（`今天`、`昨天`、`最近`、`刚才` 等）及 `16` 个英文泛词（`dsh`、`forever`、`plugin`、`config`、`test`、`docs` 等）。**只有精确等于泛词的条目才被挡在白质路由之外**（专名复合词如 `记忆可视化` 会放行）；被过滤的词依然可以通过 BM25F 全文检索命中（交由 IDF 自动压低权重）。
- **两遍聚合与「先扫先得」碰撞规则（`ForeverStore.buildRoutes`，[`lib/store.js`](../../lib/store.js)）**：
  - 每篇档案推荐填写 `TRIGGER_MIN = 3` 到 `TRIGGER_MAX = 8` 个触发词（面板接口 `/api/forever/triggers` 单词上限 `40` 字、每篇上限 `40` 词）。
  - 第一遍扫描所有未归档 L4 档案，统计每个非泛词真实的跨档案共享篇数 `holders`；第二遍按相对路径 `rel` 字典序建立 `1 对 1` 映射——**如果两篇声明了同一个非泛词，排在前面的档案赢得该路由，后扫描到的那篇该入口静默失效**，同时冲突记录写入 `conflicts`（供 `forever_consolidate` 回执警示与梦境 `route-conflict` 巡检）；凡本身有触发词却最终一条未保留（`triggers.length > 0 && kept === 0`，不论因全为泛词还是撞词全输）的档案记入 `noRoute`（同时 `forever_stats` 通过 `triggerHygiene` 单独汇报泛词数及全泛词导致 `noRoute` 的篇数）。
  - **版本链重定向（2026-12-05 补）**：被 `supersedes` 指向的旧档，其触发词入口在聚合完成后改指版本链末端（`A←B←C` 的词指向 C）。旧档本身仍留在皮层、全文检索还能搜到，只是不再占着白质门牌；末端被归档或找不到时 `forever_search` L2 直达会退回原目标、记分打 `0.35` 折（`35` 分），**保留 `tier: 'high'`** 同时标 ⚠，且 `l2+l4` 混搜时将已取代旧档统一排在现行 L4 档案之后，绝不把旧口径当当前答案。
  - **归档不抹掉「曾被取代」（2026-12-05 补）与命中词账本**：新版被归档时，`archiveDoc` 把这条边写进 `index/supersedes.json`；重建索引、重启后仍认得。旧档可查，但标「已过时：取代它的《X》已归档，目前没有确认的新版」；明确把新版恢复回 cortex 后，新版重新成为当前答案。此外 [`lib/usage.js`](../../lib/usage.js) 在每条 `usage/*.jsonl` 检索记录里顺手记入最多 `8` 个去重命中词 `routeKeys`，供 `forever_stats` / 梦境核验哪些白质词真正响过。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">4.3 本地微秒级预取与全量重建触发点</h3>
<br/>

用户发来一条非心跳消息（忽略 `heartbeat-*`、`beat-think-*`、`tidy-*`、`【独处`、`【周期性整理】` 及独处室会话 `isPrivateScope`）并触发 `agent/inbox/inserted` 时，[`lib/prefetch.js`](../../lib/prefetch.js) 会同步跑一遍热缓存 `prefetchCache`（由 `diskCache` 按需刷热，无变化时零磁盘 IO；若冷启动原料未备齐，则走 `queuePrefetch` 异步读盘并靠槽内递增 `seq` 丢弃过时计算），在当前会话分槽（上限 `50` 会话，[`index.js`](../../index.js)）中填好末尾上下文 `forever-prefetch`（`order: 900`）：

1. **第一级：同步撞全量触发词（`matchRoutes`，默认门槛 `4` 分，最多推 `3` 篇）**：
   - 将用户原话（截前 `2000` 字）走 `normQuery` 归一：中文词走连续子串匹配，非中文词要求左右字母数字词边界（避免 `ui` 误撞进 `build`）。
   - **稀有度加权计分**：基础分按词长给 `2` 分（2 字）/ `3` 分（3 字）/ `4` 分（`>=4` 字）；若该词全库只在 `holders === 1` 这一篇档案里出现过，额外加 **`+2` 稀有度加成**（比如单个 `3` 字专名 `3+2=5` 分即可越过门槛 `4`）。
2. **第二级：BM25F 全文兜底（`prefetchHits`）与输出规则**：
   - 仅当触发词撞词返回 `0` 篇，且把原话里泛词剥干净后仍剩余 **`>= 2` 个有效实词**（排除「好的」「看看」等短闲聊）时才会启用。
   - 调用 `searchDocs` 后只采信 `high` / `medium` 档，并复核命中的档案字段（`title + description + triggers + body`）里确有原词或扩展同义词命中。`renderPrefetch` 对命中的档案**仅贴位置与 ≤60 字 `description` 摘要**（若 `rel` 中已含标题则只列路径免重复；触发词命中时附带最多 **3 个** `〔撞到：…〕`，BM25F 全文兜底不附撞词；同时一并拼出 L3 通道命中的余温 `- 忽然闪过：…`），绝不附带正文。
3. **`forever_search` 中的 L2 直达匹配（[`lib/tools.js`](../../lib/tools.js)）**：
   - 主动查 `l2` 层时对路由表做宽松双向包含匹配（`k.includes(q) || q.includes(k)` 或分词互含），命中后先经 `terminalRelOf` 重定向到版本链末端、按 `rel` 先去重再截断 `limit`，直接以 `score = 100`、`tier = 'high'`、`hitIn: ['route']` 排在全文检索结果之前（仍只给摘要与 ±90 字正文 `excerpt`，需全文继续走 `forever_read`）。
4. **四类全量重建触发时机（`buildRoutes` + `saveRoutes`）**：① 插件启动与切换 `dataDir` 搬家时；② 调用 `forever_consolidate` 写入皮层新档后；③ 在梦境页点「确定」应用新建 / **更新正文（`update`）** / 重写触发词 / 合并 / **原地归档**提案后；④ 前端面板修改档案正文/触发词、皮层原地归档或手动点击「重建白质路由」（`POST /api/forever/rebuild`）后。（注：设置页 `ForeverSettings` 隐藏了底层的 `l2WordsPerDoc` 与 `prefetchEnabled`，如需微调可通过配置文件或 `/api/forever/config` 下发。）

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">4.4 双视觉皮肤（轨道拨盘 & 脑神经星穹）与跨页联动</h3>
<br/>

`RoutePane`（[`client.js`](../../client.js)）借用 `.MM_center` 全出血舞台，仅在版本/体量签名变化或切换皮肤时重建画布，并通过 `localStorage['dsh-forever.wmSkin']` 互斥加载两套完全不同的拓扑皮肤：

| 视觉皮肤 | 交互与视觉结构 | 原地管理与独特能力 |
| :--- | :--- | :--- |
| **Skin 01 · 轨道拨盘（`dial`，默认，§12）** | 360° 双环机械星盘，右上拨片可整盘切换 `正向`（皮层文档 → 白质词）或 `反向`（白质词 → 皮层文档）模式；支持飞轮惯性旋转（0.96 圈动画）、滚轮/拖拽/方向键/Esc 与 `#s1SearchInput` 搜索下拉 | WebAudio 按当前 **`ac.sampleRate` 运行时实时合成**机械棘轮脉冲（默认静音 🔇）；底部左栏输出实时遥测，右栏绘制 `CORTEX FILE MAP`（按正文长度 `<2k` 绿 / `2k~3.6k` 白 / `3.6k+` 红一格一档着色，**点击小格飞转定位外圈拨盘到该篇，点击右侧浮卡 `#s1TraceCard` 内按钮打开皮层阅读**） |
| **Skin 02 · 概念脑神经星穹（`brain`，§11）** | 左侧极简控制台 `#s3Sidebar` + 右侧 100% WebGL 3D 大脑神经元星穹（自动适配 6 套主题亮暗色）；除词→档路由外还生成同标签/跨档提及的 **文档间桥接边**，共享邻接图支持毫秒级 **BFS 最短神经路径查找** | **左侧控制台 `#s3Sidebar`** 提供 `详情概览` / `路径查找` 双标签、高亮 `✦ 跨组共振`、直跳皮层原文，并提供原地 **`删除这个词条`**（通过 `/api/forever/triggers` 清理所有持有档案的 frontmatter）与底部 **`其他` 菜单**（含 `重建白质路由`、`6.8 秒呼吸脉冲` 与 `慢速巡航`） |

- **皮层双向直达**：在皮层页点击某篇档案任意触发词胶囊时，面板会立即切换至白质页并通过一次性 `focusTerm(word)` 把相机聚焦到该词节点（随后清除聚焦状态，避免下次手动切页被抢镜头）；若该词因属泛词或未重建而尚不在 `routes.entries` 中，则顶部弹轻提示 `「白质里还没有「…」这条路由」`。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./04-contract.md">← 上一页：03 反射</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./06-hippocampus.md">下一页：05 海马体 →</a>
</p>
