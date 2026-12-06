<p align="center">
  <a href="../../README.md">首页</a><br/>
  <strong>00 全局架构/跨层引擎/系统全景</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">00 · 全局架构 · 跨层引擎 ·系统全景</h1>

<p align="center">
  <sub>这一页讲不受页签具体分类的全局架构例如：共用底层 · 存储布局方式 · 上下文装配明细 · 混合检索与预取功能 · 工具的门控 · 每轮回合账本</sub>
</p>

> [!NOTE]
> - **对应界面**：底层架构没有具体页面 + 每轮对话下方LLM侧会多出一个「本回合记忆栏（`ForeverTurnTail`）」
> - **职责明细**：五层存储与单一写者、原子排队写、动静上下文装配、二级后台预取、BM25F + 向量 RRF 混合检索、10项工具按需门控以及检索预算
> - **对应源码**：[`index.js`](../../index.js) · [`lib/model.js`](../../lib/model.js) · [`lib/store.js`](../../lib/store.js) · [`lib/prompt.js`](../../lib/prompt.js) · [`lib/prefetch.js`](../../lib/prefetch.js) · [`lib/recall.js`](../../lib/recall.js) · [`lib/synonyms.js`](../../lib/synonyms.js) · [`lib/vector-recall.js`](../../lib/vector-recall.js) · [`lib/tool-gate.js`](../../lib/tool-gate.js) · [`lib/budget.js`](../../lib/budget.js)

<!-- 插图就绪后，把图片放进 docs/images/01-core.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/01-core.png" alt="核心架构与回合记忆栏示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心目的</h3>
<br/>

- **长期记忆不爆上下文**：区分好每个模块动静分配，不可压缩且置顶的进System Prompt，当前轮次需要但是往后轮次不太重要，可以被压缩且在中部非重点注意力区也没关系的进尾部Runtime Context；另外 L4 皮层档案**永不整篇注入**，只靠预取与检索按需拉出。
  > <details>
  > <summary>System Prompt详情（系统提示词是永远置顶且不被压缩）</summary>
  >
  > 1. <kbd>forever-genome（来源genome.md）</kbd> 对应L0基因页，负责给TA形象，注入在系统提示词，特点是模型侧没有写入和修改权限，可以放性格语气自我定位等（类似Codex那个回复风格、亲切热情程度调整的功能）
  > 2. <kbd>forever-contract-layer（来源USER.md）</kbd> 对应L1反射页，负责约束工作，注入在系统提示词，特点是模型会自行书写，你也可以手动添加（类似Codex的全局工作记忆Agents.md，其实DSH也有这个功能，至于我为什么要拆出一个独立的USER.md会在03反射页详情再讲）
  > 3. <kbd>forever-routes（来源triggers.json）</kbd> 对应L2白质页，只会注入「有哪些类别 + 代表词」的分类门牌，具体的不会注入档案路径，这个功能是和检索相关的（制作的时候参考了Claude Code的渐进式披露，分桶+预取的灵感，差异的地方会在L2白质页展开说）
  > 4. <kbd>forever-contract（来源contract.js）</kbd> 没有具体的对应页，是记忆应该「何时存、存在哪、红线」的说明
  > 5. <kbd>forever-dream（特殊）</kbd> 这个和上面几条长期注入的不同，这是一段很简短的工具指令类提示，只有在「梦境」该整理维护记忆的时候会注入一次，没到做梦时间不会注入此条
  >
  > </details>
    > <details>
  > <summary>Runtime Context详情（DSH自己的快照+Forever提供的五块）</summary>
  >
  > 1. <kbd>forever-person</kbd> 会把「当下」记录的简述注入，最多只注入2条
  > 2. <kbd>forever-gate</kbd> 临时的工具提示，主要影响按需调用功能的注入，比如做梦提示/草稿箱/技能工坊等，需要使用他们的时候会注入一次，10分钟后安静
  > 3. <kbd>forever-self</kbd> 涉及拟人化功能，心跳tick是每5秒计算一次heartSnapshot，用来算出醒着多久、心率、累不累；而renderSelfState会把这些内容压成一句不带具体数值的短描述。它会在你发出信息的那一刻进行拼装然后按轮冻结快照，这一轮内它就算更新了也只是本地状态更新不会再投递给LLM。大小非常少仅仅一句话，你可以理解成给模型的舞台剧一句话剧本。详情会在L1心跳页展开说。
  > 4. <kbd>forever-impulse</kbd> 此项正常聊天不注入不占用，涉及拟人化体验，实际作用是给TA主动开口找你的时候提高活人感的。
  > 5. <kbd>forever-prefetch</kbd> 本轮的预取清单，你发出会话的时候会在本地根据你会话的内容进行 全库撞词 + BM25F + L3语义，检索出可能相关的2~3篇内容，提供最简短的摘要放在拼装最后，模型如果判断需要正文则要 forever_read 二次取，由 agent/inbox/inserted 事件触发，全程纯本地内存，只要几微秒；具体的预取详情和使用情况会显示在每轮的本回合记忆账本中（独处室不会注入此项，独处功能涉及L1心跳，请在L1页面查看）做这个的主要原因是因为索引没放进上下文，因为文档多了会容易发生截断；所以让索引回磁盘，每轮用原话撞一次几乎零成本。
  >
  > </details>

- **命中稳准、拒绝对空编造**：用户消息进收件箱时在本地微秒级撞词预取并贴在上下文末尾（不破坏前缀 Prompt Cache）；模型主动查询则走 **BM25F 全文 + 查询侧同义词 + 可选向量 RRF 融合**；无结果时显式区分「真没找到 / 查询次数已用完未执行 / 本会话已回放」，避免模型因看不出区别而产生幻觉
  > <details>
  > <summary>暂无展开</summary>
  >
  > 暂无
  >
  > </details>
- **并发长跑不丢档且过程透明**：严格贯彻单一写者原则与同路径排队原子写，避免心跳轮询读到半截 JSON；对话下方「本回合记忆栏」会实时显示本轮系统预取与模型实际查、读写等行为。
  > <details>
  > <summary>暂无展开</summary>
  >
  > 暂无
  >
  > </details>


<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">全景架构图</h3>
<br/>

```mermaid
flowchart LR
    subgraph Storage["五层存储与单一写者 ($DSH_HOME/forever)"]
        L0["L0 基因 · genome.md · 只读"]
        L1["L1 反射 · semantic/USER.md · 契约与20份备份"]
        L2["L2 白质 · index/triggers.json · 宿主自动聚合"]
        L3["L3 海马体 · episodic/*.jsonl · 只追加 当下+余温"]
        L4["L4 皮层 · cortex/*/*.md · 长期档案"]
        L4 -.->|"聚合分类门牌与触发词"| L2
    end

    subgraph Engine["跨层检索引擎"]
        PF["本地后台预取 · 撞词 + BM25F + L3语义"]
        HS["主动混合检索 · BM25F + 同义词0.45 + 向量RRF"]
        L2 --> PF
        L4 --> PF
        L3 --> PF
        L2 --> HS
        L4 --> HS
        L3 --> HS
    end

    subgraph Prompt["上下文装配 · Prompt Cache 动静隔离"]
        SEC["静态 Section 204~209 · 本地每5秒刷新，装配冻结快照"]
        CTX["动态 Context 880~900 · 末尾按会话分槽"]
    end

    L0 --> SEC
    L1 --> SEC
    L2 --> SEC
    L3 --> CTX
    PF --> CTX
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.1 五层记忆的架构说明（五层仿生存储、单一写者与原子并发写）</h3>
<br/>

会尽量简单的讲在哪用到，参与遗忘与否，谁可以动这个功能，具体的工具调用和保护在各自详情页内再展开描述，此处不赘述。（如L2白质路由受`l2Budget`保护、L3海马体的写入顺序是写入顺序是锁内重折叠再加固等等）而记忆数据根目录默认固定在 `$DSH_HOME/forever`（见 `lib/model.js` 的 `dataDirOf`，可通过设置中的 `dataDir` 自定义），与代码仓库完全解耦。每一层只允许唯一写者写入：

| 层级 | 名称 | 磁盘位置 | 什么时候用到 | 会随时间淡忘吗 | 单一写者/谁来维护 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L0** | **基因** | `genome/genome.md` | 每轮都会带上，决定她是谁、怎么说话。即使长对话被压缩也不受影响 | 不会 | 仅用户本人可改，首次设置时，向导可以帮你写入空白的人格文件。|
| **L1** | **反射（契约）** | `semantic/USER.md` | 每轮都会带上，是工作契约/边界。例如“做好文件不用备份”、“什么格式的东西你需要保存到哪个目录” | 不会 | 她可以用 forever_contract 来自己记下约定，你也可以直接在L1页面编辑。 |
| **L2** | **白质（路由）** | `index/triggers.json`（含归档取代留底 `index/supersedes.json`） | 每轮都会带上，一份简短的记忆目录，列出档案分类和代表性的关键词。遇到相关话题时，她就知道可以去哪里找。 | 不会，目录会随档案更新 | **模型写成L4档案的时候会自动聚合！** |
| **L3** | **海马体（情景）** | `episodic/YYYY-MM-DD.jsonl` | 拟人感的一部分，帮她接上刚才发生的事做到可以跨越会话和时间，最近4小时内标为“当下”的事件，最多带入两条短句；标为“余温”的记忆留待回想不会主动注入。 | 会，有三阶渐进模糊+遗忘曲线 | 通过forever_encode来记录。已有记忆也会被更新或加深。 |
| **L4** | **皮层（档案）** | `cortex/<bucket>/*.md` | **永不主动注入**会自己决定这次有没有值得长期留下的内容。聊到相关话题时再按需调用 | 不会 | 会自动把工作记忆整理成档案。你也可以在面板中直接修改标题、触发词和正文。（另外保存修改信息的时候 frontmatter 统一走 JSON 序列化防转义翻倍） |

*另为防止心跳的 5 秒轮询、前端刷新以及模型写盘会撞车读到 0 字节的半截文件或者并发丢写，用[`lib/store.js`](../../lib/store.js) 实现了多层并发保护 ：
1. **同路径异步串行队列（`writeChains`）与 L4皮层 读-改-写锁（`withDocPathLock`）**：然后在 Windows 下统一按路径小写折键排入串行链（不改动磁盘实际文件名大小写），来确保建档判重、版本锚校验以及原子替换之间没有竞争窗口。
2. **临时文件 + 指数退避原子替换（`renameOverwrite`）**：会先写入同目录带进程号、时间戳和随机串的 `.tmp` 文件，然后再原子 `rename` 覆盖目标文件；如果遇到 Windows 句柄占用的 `EPERM` / `EBUSY` / `EACCES` 时，会自动按 `10ms / 25ms / 50ms` 来退避重试。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.2 动静分离的上下文装配与预算记账</h3>
<br/>

在 `index.js` 与 `lib/prompt.js` 中，注入上下文按「是否会破坏模型前缀 Prompt Cache」拆成静态与动态两条通道，且全部注入块均显式声明 `interpolate: false`，防止记忆正文中的 `{{...}}` 或 `${...}` 触发宿主模板插值报错：

| 注入位置 | Order | 块名 | 对应内容与实现机制 |
| :--- | :--- | :--- | :--- |
| **静态 `section`**（每 5 秒刷新） | `204` | `forever-genome` | L0 人格（`genome/genome.md`），只读；不参与压缩，变化时整段 system 重算 |
| **静态 `section`**（每 5 秒刷新） | `205` | `forever-contract-layer` | L1 行为契约，按行解析分组，默认上限 `1200` 字符（含外层标题），超预算条数记入 `lastDrop.l1` |
| **静态 `section`**（每 5 秒刷新） | `206` | `forever-routes` | L2 **分类门牌**（`renderRoutes`），默认上限 `1800` 字符、每类最多列 `4` 个代表词（`l2WordsPerDoc`），只报「有哪些类」而不列具体档案路径 |
| 静态 `section` | `208` | `forever-contract` | 写入契约：界定 L3 两区、L4 准入边界与红线（不占超额预算，可开关） |
| 静态 `section` | `209` | `forever-dream` | 仅在到达做梦周期且未关闭时非空，提示模型按需调用 `forever_dream` |
| **动态 `context`**（末尾按会话分槽） | `880` | `forever-person` | L3 当下 `present`（`renderPersonTrack`），默认上限 `900` 字符，只留 `4 小时` 内最多 `2 条`；时间标签每分钟从内存重算，且**注入不触发加固**（已从静态 `207` 挪至末尾动态槽，避免每分钟刷新作废前缀缓存） |
| **动态 `context`**（末尾按会话分槽） | `885` | `forever-gate` | 临时按需工具刚挂载时提示一次，10 分钟后自动安静 |
| 动态 `context` | `890` | `forever-self` | 心跳与双轴心情的舞台剧括弧潜台词（`frozenSelf` 按回合冻结快照，**常态 0 字符**） |
| 动态 `context` | `895` | `forever-impulse` | 心跳主动开口那一轮的冲动上下文，按会话分槽 `pendingImpulses`，不作为用户消息污染历史 |
| 动态 `context` | `900` | `forever-prefetch` | 本轮预取清单，按会话分槽 `prefetchSlots`（上限 50 会话），独处室轮次（`isPrivateScope`）自动屏蔽 |

> [!TIP]
> **预览不污染真账**：前端面板每 15 秒轮询 `/api/forever/overview` 时向 `renderContractLayer` / `renderRoutes` / `renderPersonTrack` 传入 `{ track: false }`，只渲染不改写 `lastDrop` 与 `lastIds`，保证 `forever_stats` 与免疫页看到的丢行账本是真实对话注入时的记录。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.3 跨层混合检索与二级后台预取引擎</h3>
<br/>

Forever 把「无感浮现」与「主动深查」拆成两条互补管线，同时覆盖 **L2 路由、L3 余温、L4 皮层**：

1. **消息入箱自动预取（`lib/prefetch.js`）**：每当非心跳用户消息触发 `agent/inbox/inserted`：
   - **L4 同步通道**：先在本地用原句（`normKey` 统一去空格归一）**撞全量触发词**表 `triggers.json`（跳过泛词，只挂在 1 篇档案上的专名享有 `+2` 稀有度加成，门槛 `4` 分）；若未撞上且原句去掉泛词后仍有 `>= 2` 个实词，再降级跑一次 BM25F 全文检索并用「原词 + 同义词」复核 `title + description + triggers + body` 防长文档水词混入。命中后只将**标题 + ≤60 字摘要 + 路径**贴到 `forever-prefetch`，绝不直接塞全文。
   - **L3 同步 + 异步双通道**：同步调用 `matchEpisodes` 动态剥去设置里的人名（`selfName`/`userName`）与对话虚词 `DIALOGUE_STOP`，按查询串非重叠区间聚块打分（≥4 字长块 `2` 分，短块 `1` 分，同义词重述 `+1`，单同义词 `+0.6`，门槛 `2` 分），捞出 1 条最相关余温（经三阶模糊后展示并自动触发一次 `bumpAsk` 计数，下轮追问即退回清晰一档）；同时异步发起 `vectorService.searchL3`（带 2 分钟 `SEMANTIC_TTL_MS` 与会话隔离槽 `semanticSlots`），**下一轮**预取自动并入，做到零网络阻塞。
2. **主动混合检索（`forever_search`，`lib/recall.js` / `lib/synonyms.js` / `lib/vector-recall.js`）**：
   - **BM25F 为主**：零外部分词依赖，中文采用 **2 字滑窗**（自动保留 `A不B`/`A没B` 三字否定中缀如 `睡不着`/`打不开`，并过滤纯助词窗与高频虚词双字组），≤3 字母英文走词边界校验避免 `ui` 撞进 `build`；查询侧通过 `SYNONYM_GROUPS` 扩展同义词，且扩展词贡献乘以 `EXPAND_WEIGHT = 0.45` 防止泛词邻居反客为主；按标准 `BM25`（`k1 = 1.2, b = 0.75`）对 6 个字段（`title / description / triggers / tags / rel / body`）加权计分；经 `tierOf`（默认 `4 / 14`）过滤 `low` 与 `unknown` 低分噪声；显式声明 `supersedes`（含已归档取代者的留底账本 `index/supersedes.json`）的旧版本排序分乘 `0.35` 靠后保留并标 `⚠`，且 L2+L4 同搜时现行有效档案自动排在降权旧档之前。
   - **向量为副 + RRF 融合（`k = 60`）**：`lib/vector-service.js` 在 `vectorEnabled = false` 时做到**零动态 `import`**；开启后仅当字面检索未填满 `limit` 或最高分 `< 12` 时才触发向量召回（支持 `standby` 懒唤醒与异常静默降级）。检索结果先过滤 `archived` / 越界分桶再 `slice` 截断；若首批滤空且仍有候选，按 `vectorPool` 翻倍后翻至上限 `100` 条，翻满仍空则诚实提示「这次查的范围里没找到」。索引以 `vectors.jsonl`（base64 编码 `Float32Array`）+ SHA1 内容哈希增量同步，换模型/换精度档位自动清空整库重建；文本截断上限 L4 `6000` / L3 `1000` 字符，最低余弦及格分 L4 `0.45` / L3 `0.50`；最终用 **RRF（Reciprocal Rank Fusion，`k = 60`）** 只按名次融合，规避 BM25F 量纲分与余弦相似度无法直接相加的问题。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.4 10 工具按需门控、检索预算与回合记忆栏</h3>
<br/>

- **7 常驻 + 3 按需工具门控（`lib/tool-gate.js`）**：为了每轮节省非核心工具的 schema token，10 个 `forever_*` 工具分为常驻主干与按需挂载两组：

| 工具名 | 挂载模式 | 核心职责 |
| :--- | :--- | :--- |
| `forever_search` | 常驻 | 检索 L2 白质路由、L4 皮层（BM25F/混合）与 L3 海马体钩子（命中自动加固） |
| `forever_read` | 常驻 | 按路径读取一篇皮层档案正文（不含 frontmatter） |
| `forever_encode` | 常驻 | 往 L3 写一条当下 `present` 或余温 `moment`（支持 `mid`/`echo` 与当天 `overwrite`） |
| `forever_consolidate` | 常驻 | 将 L3 钩子提炼写入 L4 档案或 L1 契约，并标记原钩子已转存 |
| `forever_contract` | 常驻 | 读取、追加或整体重写 L1 契约层 |
| `forever_stats` | 常驻 | 查看五层体量、注入预算、丢行统计与濒临淡化钩子 |
| `forever_beat` | 常驻 | 查询心跳精神/心率/心情状态、触发低功耗催促（`poke`）与记录回话 |
| `forever_inbox` | **按需（24h）** | 梦境「人的梦」草稿箱：整理用户点「存进记忆」接住的草稿并交由人确认 |
| `forever_dream` | **按需（24h）** | 闭馆做梦整理：扫描库内重复/失效/过期线索并提交提案 |
| `forever_skill` | **按需（60m）** | 记忆工坊技能自进化：查看/读取技能或提交技能修改提案 |

  按需工具由**排期到点（`dueDream`）、草稿箱非空（`drafts > 0`）、用户口头提及（`TRIGGERS` 正则）**三信号动态注册，并将自动周期期限 `until` 与用户点名期限 `userUntil` 严格分离，确保 5 秒后台轮询不会把用户刚唤出的工具立刻卸掉。

- **检索预算账本与三态空结果（`lib/budget.js`）**：`SearchLedger` 以**宿主轮次编号变化（`noteTurn`）**为节点重置每轮查询次数（`searchRoundCap` 默认 `3` 次/轮）与弱命中额度（`searchMediumCap` 默认 `4` 条/轮），防止同一轮用户连发多条消息重复领额度；同会话内相同「查询词 + 排序后的 `layers` + `limit`」走 `replay` 直接回放不扣次，任意写入操作调用 `clearReplays()` 全局作废所有会话缓存；空结果显式区分 `miss` / `budget` / `replay`。
- **回合记忆栏（`ForeverTurnTail`，`client.js`）**：结合宿主 `noteTurn` 精准记录的每轮时间窗，独立轮询展示本轮「系统预取了什么（被 `forever_read` 读取过的档案会高亮标记）」与「模型实际调用了哪些记忆读写工具」，并在每轮下方提供一键「存进记忆」入口。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">单回合执行流水线时序图</h3>
<br/>

```mermaid
sequenceDiagram
    participant U as 用户消息
    participant H as 宿主收件箱与Hook
    participant PF as 预取与混合检索引擎
    participant LLM as 模型 (7常驻 + 3按需工具)
    participant Tail as 回合记忆栏 UI

    U->>H: 发送消息 (agent/inbox/inserted)
    H->>PF: 同步执行 L4 撞词/BM25F + L3 聚块匹配
    H--)PF: 异步计算 L3 语义 (存入下轮 semanticSlots)
    PF-->>LLM: 写入末尾 context (forever-prefetch, 不破前缀缓存)
    LLM->>LLM: 读取静态 L0/L1/L2门牌 + 动态 L3当下/末尾预取
    opt 需要深入查证
        LLM->>PF: 调用 forever_search (SearchLedger 判重与扣轮次额度)
        PF-->>LLM: 返回命中摘要 / 或区分 miss, budget, replay
        LLM->>PF: 调用 forever_read 读皮层正文 (点亮预取标记)
    end
    LLM-->>U: 输出回复
    LLM-->>Tail: ForeverTurnTail 按 turn 窗口拉取本轮事件与预取清单
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="../../README.md">← 上一页：首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./02-heartbeat.md">下一页：02 心跳 →</a>
</p>
