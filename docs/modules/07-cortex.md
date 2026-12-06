<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>06 皮层</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">06 · 皮层页：L4 长期档案库、版本链与记忆工坊</h1>

<p align="center">
  <sub>永不常驻注入的长期知识库 · 写前查重与 supersedes 取代链 · BM25F 按需深查 · S 轴技能工坊</sub>
</p>

> [!NOTE]
> - **对应界面**：皮层页（`CortexPane` §20，大白话命名：`知识库`） + 技能工坊卡片（`WorkshopCard`，统一挂载在**梦境页底部**待审区）
> - **核心职责**：以分桶 Markdown 持久沉淀长期事实/规范/排障文档，保障检索排序与版本演进，并由并行的 S 轴工坊把实践经验提炼为可安装技能
> - **核心源码**：[`lib/store.js`](../../lib/store.js) · [`lib/recall.js`](../../lib/recall.js) · [`lib/synonyms.js`](../../lib/synonyms.js) · [`lib/workshop.js`](../../lib/workshop.js) · [`lib/tools.js`](../../lib/tools.js) · [`lib/tool-gate.js`](../../lib/tool-gate.js) · [`lib/routes.js`](../../lib/routes.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/07-cortex.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/07-cortex.png" alt="L4 皮层布罗德曼区阅读舞台与版本取代链示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **存几百篇也零常驻负担**：L4 档案**永不整篇注入**系统提示，平时只靠 L2 分类门牌占几十个字符位置，只有本地预取撞中或模型主动检索并决定调用 `forever_read` 时才把那几千字正文读进当前回合。
- **不静默覆盖、旧版本靠取代链退后**：`forever_consolidate` 落盘前先做标题与触发词查重提示，撞到同名档案直接拒绝覆盖；新档可通过 `supersedes` 显式声明取代旧档，既保留历史档案不误删，又自动把旧档排序分打成 `0.35` 倍靠后并加注警示。
- **把高维知识沉淀成独立技能（S 轴）**：`forever_skill` 记忆工坊（明确为平行的 **S 轴 `S1`**，而非记忆第五层）把有据可查的工作方法写成提案，经人工点击「采纳」后备份旧版并落盘为 DSH 原生可用技能。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">L4 皮层档案流转与工坊并行架构</h3>
<br/>

```mermaid
flowchart LR
    subgraph L4Axis["记忆主轴 · L4 皮层长期知识库"]
        CON["forever_consolidate · 写前查重 / 触发词体检"] -->|"拒绝同名覆盖"| MD["cortex/<bucket>/<slug>.md · JSON Frontmatter"]
        MD -->|"触发聚合"| L2["自动重建 L2 triggers.json"]
        MD -->|"按需查询"| REC["BM25F + 同义词 0.45 + 向量 RRF -> forever_read"]
        MD -->|"显式版本链"| SUP["supersedes 旧档得分 x0.35 并标 ⚠"]
        UI4["CortexPane 阅读/编辑/归档 · baseUpdatedAt 乐观锁"] -->|"软删搬移"| ARC["archive/YYYY-MM-DD/<rel>"]
        UI4 -->|"修改正文"| MD
    end

    subgraph SAxis["并行技能轴 · S1 记忆工坊 (非 L5)"]
        EVD["L3 / L4 仅作引用证据 (不自动回测)"] -.->|"按需唤出 forever_skill"| PROP["workshop/proposals/<slug>-p_<id>.md"]
        PROP -->|"人工确认 adopt"| BAKS["workshop/versions/<slug>-<ts>.md 旧版备份"]
        BAKS --> SKL["$DSH_HOME/skills/<slug>/SKILL.md"]
    end
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">6.1 分桶目录规范、手写 Frontmatter 与原子写</h3>
<br/>

- **分桶目录与路径防逃逸（[`lib/store.js`](../../lib/store.js)）**：
  - 全部皮层文档放在 `<dataDir>/cortex/<bucket>/<slug>.md`；默认 `identity` 与 `work` 为受保护内置桶，[`deleteBucket`](../../lib/store.js) 拒绝删除内置桶，对自定义中文/英文桶在删除前还会递归检查 `_listFilesDeep` 确保桶内连同隐藏或非 `.md` 文件在内已彻底清空。
  - `sanitizeBucketName`（上限 `32` 字符）与 `slugify`（上限 `60` Unicode 码点，安全保留 Emoji 不截半个代理对，兜底 `doc-<ts36>`）均会滤除非法路径字符与控制符，并对 Windows 保留设备名（`CON/PRN/AUX/NUL/COM1-9/LPT1-9`）自动加下划线前缀。
  - `isSafeRelPath` 按路径段检查 `..`（因此像 `v1..v2兼容.md` 这类正常文件名不会被误拦）配合 `path.resolve` 前缀锚定防止越权读写。
- **零依赖 YAML 子集与原子并发写**：
  - [`lib/model.js`](../../lib/model.js)（`parseFrontmatter`）与 [`lib/store.js`](../../lib/store.js)（`serializeDoc`）实现手写无依赖 frontmatter 解析序列化：**所有字段值统一走 `JSON.stringify` / `JSON.parse`**，彻底避免引号、反斜杠、逗号数组反复读写导致转义翻倍的问题；标准字段为 `title`、`description`、`triggers`、`tags`、`supersedes`（自动去除自引用）、`source`、`status`（`active` / `archived`）、`updatedAt`，其余自定义键在编辑时原样保留。
  - `updateDoc` 写盘前通过 `fmFingerprint`（忽略 `updatedAt`）判断正文与元数据是否毫无变化，无变动直接返回 `changed: false`；凡落盘修改必经 `writeTextAtomic` 临时文件 + 退避改名。
  - **L4 读改写也排队（2026-12-05 补）**：`createDoc` / `updateDoc` / `archiveDoc` / `patchDocBody` 都按文档绝对路径走同一把进程内串行锁。`writeTextAtomic` 只保证“不读到半截文件”，挡不住两个写者同时“读整篇 → 改字段 → 整篇写回”；锁把这段读改写串起来。`updateDoc(rel, patch, { baseUpdatedAt })` 在锁里比对版本锚，面板与提案的“读快照 → 保存”不再有检查与写入之间的窗口，对不上返回 `stale` 且一个字不写。Windows 下锁 key 会折大小写（`work/a.md` 与 `WORK/a.md` 是同一个文件），实际文件名保持原样。
- **软删归档与局部精修锁**：
  - 皮层文档删档不作物理销毁，而是调用 `archiveDoc` 迁至 `<dataDir>/archive/<YYYY-MM-DD>/<rel>`（目标冲突时追加 `-<ts>` 防 Windows `EPERM`）并立即重建 L2；`patchDocBody` 执行局部替换时要求 `before` 原文在正文中**精确只出现一次**（`0` 次报 `not-found`，`>=2` 次报 `ambiguous` 拒改）；前端与提案写回均校验 `baseUpdatedAt` 版本锚。
  - **归档前把版本链留底（2026-12-05 补）**：新版被归档、文件搬出 cortex 后，它的 frontmatter 就扫不到了。`archiveDoc` 会先把「这篇取代了谁」写进 `index/supersedes.json` 账本；`buildRoutes` 与 `forever_search` 再把账本并回 supersede 索引。于是旧档仍然可查，但会标「已过时：取代它的《X》已归档，目前没有确认的新版」，拿 35 分而不是 100（且 L2+L4 同搜时现行档案自动排在过时旧档前面）。明确把新版恢复回 cortex 后，frontmatter 重新说了算，新版回到当前答案。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">6.2 写前查重、supersedes 取代链与 BM25F 检索引擎</h3>
<br/>

- **四大写入准则与写前查重（`forever_consolidate`，[`lib/tools.js`](../../lib/tools.js)）**：
  - 写入判据聚焦四类长效知识：**排障得出结论（根因/验证/坑点）、多步骤交接背景、定下口径规范、可复用操作流程**，并要求填写出处 `source`；归档 `episodeId` 在归档后若不是 `moment` 则自动封闭（`open: false`），两次 `reinforceEpisode` 串行衔接防止版本号撞车。
  - 新建档案前实时遍历全量 `listCortex()` 计算标题分词 Jaccard 相似度（`titleSim`）与归一化 `triggers` 共用数（`shared`）；当 `titleSim >= 0.35` 或 `shared.length >= 2` 时按 `0.7 * titleSim + 0.3 * min(1, shared/3)` 排序，将最相似的前 3 篇放进回执 `similar` 提示——**只提示不替人自动合并**。
  - 需要注意：**`forever_consolidate` 仅负责新建档案**，撞到同名路径直接报冲突拒绝；更新旧档案正文请走面板编辑弹窗，或由草稿箱 / 梦境提案流程（`update` / `patch-body` / `merge`）推进。
- **`supersedes` 版本取代链与 BM25F 按需检索（[`lib/recall.js`](../../lib/recall.js)）**：
  - **显式取代链**：只要新文档在 frontmatter 写了 `supersedes: ['work/old.md']`，全库扫描 `buildSupersedeIndex` 即建立 `旧档 -> 新档` 指向（`A <- B <- C` 自动串起，旧档本身永不删除、也能过及格门槛，但排名分数固定乘以 **`SUPERSEDED_PENALTY = 0.35`** 靠后排列并附注 `⚠ 已被「新标题」取代`）。
  - **BM25F 全文打分**：实测 `91` 篇约 `240KB` 规模下纯内存全量扫描仅耗时 **`2~8ms`**，免去维护另一套倒排索引同步不一致的风险。对 `title / triggers / description / rel / tags / body` 六字段计算词频饱和（`k1=1.2, b=0.75`）与精确整串加成（`12 / 10 / 7 / 6 / 5 / 4`），中文采用 2 字滑窗并保留 `A不B / A没B` 三字否定结构；[`lib/synonyms.js`](../../lib/synonyms.js) 仅在查询侧扩展同义词并按 **`EXPAND_WEIGHT = 0.45`** 降权防冲垮专有词；结果按 `tierOf`（`<4` `low` 丢弃、`4~13` `medium` 每轮最多收 `4` 条、`>=14` `high`）筛选后只回标题摘要，判定值得深究时再调用 `forever_read`（读取不含 frontmatter 的纯正文，同步写入 `usage` 精读账本并点亮回合预取条高亮）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">6.3 皮层阅读舞台（CortexPane §20）</h3>
<br/>

皮层前端引擎 `window.CORTEX`（[`client.js`](../../client.js) §20）以极低重绘开销构建了一套神经科学阅读台：

- **布罗德曼功能区与近 7 天唤醒轨迹**：自动将内置与常用桶映射到脑区徽章（如 `dsh` → `BA·01`、`memory` → `BA·02`、`identity` → `BA·03`、`work` → `BA·04`、`qq回忆`/`一些在QQ的回忆` → `BA·05`，新自建桶从 `BA·06` 顺延着色）；左侧顶部设 `最近更新`（7 天内）虚拟组，目录点圆点大小随 `bodyChars` 对数缩放；打开面板时异步拉取 `GET /api/forever/health?days=7` 的 `readRels` / `hitRels`，把近一周真正在对话里**读过/命中过**的档案标为 `近期唤醒` 并展示读取次数与主力触发词。
- **1px 无缝桥接 SVG 轮廓与锥体神经元树突**：选中某篇目录项时，`buildUnifiedPerimeter` 计算连续路径将左侧选中的导航条丝滑并入右侧阅读卡片（配合底部 1.5 倍叠纸棱线）；阅读框右上角 Canvas/SVG 按每个脑区独立种子生成会呼吸的锥体神经元树突与双向游走突触液滴。
- **大纲标尺、白质直跳与安全原地编辑**：右侧提取文章 `h2`（罗马数字 `I..XII`）与 `h3`（圆点）生成带碰撞避让的折叠大纲标尺；文章顶部 `triggers` 胶囊点击直跳白质页焦点聚焦（无触发词时诚实提示为空）；正文由无依赖 `markdownHtml` 严格转义 HTML 并仅放行 `http(s)://` 链接；右上角提供按需懒加载正文后的 `编辑`（带 `baseUpdatedAt` 乐观锁并同步重建 L2）与 `归档` 确认弹窗。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">6.4 技能工坊（S 轴 S1，非 L5）与按需工具 forever_skill</h3>
<br/>

- **为什么工坊属于平行 S 轴（[`lib/workshop.js`](../../lib/workshop.js)）**：工坊产出的是 DSH 全局可用的工作技能（`$DSH_HOME/skills/<slug>/SKILL.md`），它**不进入系统记忆注入、不参与衰减、不入记忆检索**，因此不是「第五层记忆 L5」。它仅把 L3 钩子和 L4 档案当作**引用证据 `evidence` 数组**（而非自动化回测套件），从高密度复盘里抽象出可执行规范。
- **严格鉴权与无损流转**：`assertSkillName` 校验证名格式并配合 `isInsideSkills` 阻止目录越界；`forever_skill` 的 `propose` 只写 `<dataDir>/workshop/proposals/<slug>-p_<id>.md`（`status: proposed`，要求正文 `>= 20` 字），**永不擅自写入 `skills/`**。
- **人工终审采纳（挂载于梦境页底部 `WorkshopCard`）**：用户可在梦境页底部工坊列表中按需点开 `预览全文`，点击 `采纳写入技能`（或经明确授权后由 `forever_skill action=adopt confirm=true` 执行）时，系统会先按精确 `id` 校验提案仍为 `proposed`，将旧版技能备份至 `<dataDir>/workshop/versions/<slug>-<ts>.md`，再原子覆盖正式 `SKILL.md` 并将提案标为 `adopted`；拒绝同样只更新状态留痕不删档。
- **按需门控挂载（[`lib/tool-gate.js`](../../lib/tool-gate.js)）**：`forever_skill` 平时不常驻工具表，仅当对话中提及 `/技能|skill|工坊|proposal/i` 时自动挂载 **`60 分钟`**（区别于 `forever_dream` / `forever_inbox` 的 24 小时 TTL）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./06-hippocampus.md">← 上一页：05 海马体</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./08-dream.md">下一页：07 梦境 →</a>
</p>
