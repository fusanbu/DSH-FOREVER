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
> - **对应源码**：[`index.js`](../../index.js) · [`lib/model.js`](../../lib/model.js) · [`lib/store.js`](../../lib/store.js) · [`lib/prompt.js`](../../lib/prompt.js) · [`lib/prefetch.js`](../../lib/prefetch.js) · [`lib/recall.js`](../../lib/recall.js) · [`lib/synonyms.js`](../../lib/synonyms.js) · [`lib/vector-recall.js`](../../lib/vector-recall.js) · [`lib/tool-gate.js`](../../lib/tool-gate.js) · [`lib/budget.js`](../../lib/budget.js) · [`lib/genome-guard.js`](../../lib/genome-guard.js)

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
  > 1. <kbd>forever-genome（来源genome.md）</kbd> 对应L0基因页，负责给TA形象，注入在系统提示词，特点是模型侧没有写入和修改权限，可以放性格语气自我定位等（类似Codex那个回复风格、亲切热情程度调整的功能）；工具层写护栏及丢失兜底提醒详情会在02基因页展开说
  > 2. <kbd>forever-contract-layer（来源USER.md）</kbd> 对应L1反射页，负责约束工作，注入在系统提示词，特点是模型会自行书写，你也可以手动添加（类似Codex的全局工作记忆Agents.md，其实DSH也有这个功能，至于我为什么要拆出一个独立的USER.md会在03反射页详情再讲）
  > 3. <kbd>forever-routes（来源triggers.json）</kbd> 对应L2白质页，只会注入「有哪些类别 + 代表词」的分类门牌，具体的不会注入档案路径，这个功能是和检索相关的（制作的时候参考了Claude Code的渐进式披露，分桶+预取的灵感，差异的地方会在L2白质页展开说）
  > 4. <kbd>forever-contract（来源contract.js）</kbd> 没有具体的对应页，是记忆应该「何时存、存在哪、红线」的说明
  > 5. <kbd>forever-dream（特殊）</kbd> 这个和上面几条长期注入的不同，这是一段很简短的工具指令类提示，到了「梦境」该整理维护记忆的时间后会注入，做梦完成后会自动清空，平时不会注入此条
  >
  > </details>
    > <details>
  > <summary>Runtime Context详情（DSH自己的快照+Forever提供的五块）</summary>
  >
  > 1. <kbd>forever-person</kbd> 会把「当下」记录的简述注入，最多只注入2条
  > 2. <kbd>forever-gate</kbd> 临时的工具提示，主要影响按需调用功能的注入，比如做梦提示/草稿箱/技能工坊等，工具刚挂载时会在接下来的10分钟内提示她，10分钟后自动安静
  > 3. <kbd>forever-self</kbd> 涉及拟人化功能，系统每5秒在本地刷一次她的实时状态（醒着多久、心率、累不累），再用 renderSelfState 压成一句不带具体数值的短描述。它会在你发出消息的那一刻按轮冻结成快照，这一轮内本地哪怕继续更新也不会反复塞给LLM（真正决定要不要主动找你的心跳调度是每5分钟一次）。大小极小仅仅一句话，你可以理解成给模型的舞台剧潜台词。详情会在01心跳页展开说。
  > 4. <kbd>forever-impulse</kbd> 此项正常聊天不注入不占用，涉及拟人化体验，实际作用是给TA主动开口找你的时候提高活人感的。
  > 5. <kbd>forever-prefetch</kbd> 本轮的预取清单，你发出会话的时候会在本地根据你会话的内容进行 全库撞词 + BM25F + L3语义，检索出可能相关的最多3篇档案（外加最多1条余温），提供最简短的摘要放在拼装最后，模型如果判断需要正文则要 forever_read 二次取，由 agent/inbox/inserted 事件触发。除异步向量服务、下一轮并入外，其他全程纯本地内存，只要几微秒；具体的预取详情和使用情况会显示在每轮的本回合记忆账本中（独处室不会注入此项，独处功能涉及01心跳，请在01心跳页查看）做这个的主要原因是因为索引没放进上下文，因为文档多了会容易发生截断；所以让索引回磁盘，每轮用原话撞一次几乎零成本。
  >
  > </details>

- **命中稳准、拒绝对空编造**：用户消息进收件箱时在本地微秒级撞词预取并贴在上下文末尾（不破坏前缀 Prompt Cache）；模型主动查询则走 **BM25F 全文 + 查询侧同义词 + 可选向量 RRF 融合**；无结果时显式区分「真没找到 / 查询次数已用完未执行 / 本会话已回放」，避免模型因看不出区别而产生幻觉
- **并发长跑不丢档且过程透明**：严格贯彻单一写者原则与同路径排队原子写，避免心跳轮询读到半截 JSON；对话下方「本回合记忆栏」会实时显示本轮系统预取与模型实际查、读写等行为。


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
        SEC["静态 Section 204~209 · 本地每5秒检测刷新"]
        CTX["动态 Context 880~900 · 末尾按会话分槽（forever-self 按轮冻结快照）"]
    end

    L0 --> SEC
    L1 --> SEC
    L2 --> SEC
    L3 --> CTX
    PF --> CTX
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">0.1 五层记忆的架构说明（五层仿生存储、单一写者与原子并发写）</h3>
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
<h3 align="center">0.2 动静分离的上下文装配与预算记账</h3>
<br/>

每轮回复前，FOREVER 都会把她需要的信息放进上下文（模型这一次能看到的内容）。有些信息很少变，比如「她是谁」「你们约定了什么」；有些只对眼前这句话有用，比如「她刚想起哪篇档案」。这两类内容放在不同的位置。

**经常要用、很少变化的内容放在前面**，写入系统提示词（System Prompt）。如果连续两轮的开头相同，模型服务就有机会复用前面已经处理过的部分，这叫**前缀缓存（Prompt Cache）**。**跟着对话变化的内容放在后面**，作为本轮上下文（Runtime Context）。比如你从「写报告」聊到「上周改过的人格」，这轮找到的档案变了，前面的人格和工作约定仍可以沿用。

下表的数字是装配顺序（`order`）。同一位置里，数字小的先放。

| 放在哪里 | 顺序 | 名称 | 她会看到什么 |
| --- | ---: | --- | --- |
| System Prompt | 204 | `forever-genome` | 你设定的人格（L0基因）原文，包括她是谁、平时怎么说话。 |
| System Prompt | 205 | `forever-contract-layer` | 你们已经定下的 L1 工作约定/边界，例如交付物默认放在哪个目录。 |
| System Prompt | 206 | `forever-routes` | L2 白质提供的简短目录，包括档案分类和每类的代表词。参考Claude Code的渐进式披露，预取功能在上下文尾部拼装实现 |
| System Prompt | 208 | `forever-contract` | 写记忆时的判断标准，例如什么事情值得长期保存、该写进哪一层？比如L3情境还是L4文档？ |
| System Prompt | 209 | `forever-dream` | 到了整理记忆的时间后会注入，提醒她做一次梦；做梦完成后清空，平时这一段为空。 |
| Runtime Context | 880 | `forever-person` | 最近 4 小时内仍有效、未被完成的 L3「当下」，最多只会放两条短句。让她能接上刚才的事，能记得你要去吃饭、休息，跨会话也不会遗忘，占用量极低 |
| Runtime Context | 885 | `forever-gate` | 有临时工具可用时（就是按需调用，比如梦境就是需要了才会写入，平常不占），告诉她现在可以做什么。 |
| Runtime Context | 890 | `forever-self` | 这是心跳+双轴心情的舞台剧潜台词，很短。需要体现心情或精神变化时，会给她这一轮送一句简短的状态描述。 |
| Runtime Context | 895 | `forever-impulse` | 主动开口找你时，FOREVER会给出这次想开口的缘由。不污染用户消息历史，普通聊天时这一段为空，仅主动找你的时候会触发一次。 |
| Runtime Context | 900 | `forever-prefetch` | 参考Claude Code的渐进式披露的另一半构成，会根据你刚说的话找到的记忆线索自动递过来最多3篇档案（外加最多1条余温，仅是摘要，模型按需读取）。独处室会跳过这一段。 |

**“预算”在这里指能带多少字符。** 默认情况下，L1 约定可用 1200 字符；L2 目录可用 1800 字符，每类最多列 4 个代表词；L3「当下」可用 900 字符。如果一条约定这轮放不下，它仍保存在文件里。FOREVER 会记下有多少条没带上，方便你在免疫页查看。打开面板预览时，预览有自己的计算，不会覆盖这份记录。

<details>
<summary>实现细节：本地刷新、预算设置和模板符号</summary>

FOREVER 每 5 秒检查是否需要更新本地准备好的内容，装配上下文时再取用。L1、L2 和 L3 对应的设置分别是 `contractBudget`、`l2Budget` 和 `personBudget`。面板预览使用 `track: false`，保留实际渲染时记录的省略条数（`lastDrop`）和入选条目（`lastIds`）。

这些区块都关闭了模板替换（`interpolate: false`）。例如档案里恰好写了 `{{项目名}}`，宿主会按原文传递。装配位置见 [`index.js`](../../index.js)，条目挑选和预算计算见 [`lib/prompt.js`](../../lib/prompt.js)。

</details>

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">0.3 她怎么想起一件事（后台预取与混合检索）</h3>
<br/>

假设你问她：「上次改人格的时候，那段系统提示词叫什么？」这句话没有日期，也没写档案名。FOREVER 有两次机会帮她找到答案。

**第一次，在她回答前，先递几条线索（预取）。** 收到你的消息后，FOREVER 会拿原话去对照 L2 目录里的触发词。比如你给那篇档案加过「人格迁移」，说到这个词就有机会找到它。如果触发词没对上，但你的话里有足够具体的词，系统还会到 L4 档案的标题、摘要和正文里找。命中后，她先看到的是档案名、路径和一小段摘要。她觉得有关，可以直接打开原文；这轮聊的是别的事，也可以跳过。

预取也会看看 L3 有没有一条相关的「余温」。如果启用了按意思寻找相似记忆的功能（向量检索），这部分可以在后台继续找：这轮先正常回复，结果赶上同一会话的下一轮、且仍在有效期内，就能补进来。

**第二次，由她主动查证（`forever_search`）。** 如果手头的线索太少，她可以换个说法再搜，比如「L0 人格迁移」。系统会按关键词出现的位置和相关程度给档案排序（BM25F），也会考虑同义词。开启向量检索后，如果按字面找出的结果太少或相关性较低，还可以补上用词不同、意思相近的档案。找到候选后，她用 `forever_read` 打开正文，就可以从原始记录里读到区段名 `forever-genome`。

<details>
<summary>实现细节：哪些线索能入选，关键词和向量如何一起排序</summary>

- **预取先筛掉泛词。** L4 触发词有命中门槛，只挂在一篇档案上的专名会获得额外分数。触发词没命中时，原话至少要有两个有效词才尝试全文检索，入选档案还要通过相关词复核。L3 另行匹配一条「余温」；后台的语义结果按会话保存，有效期 2 分钟。[预取实现](../../lib/prefetch.js)
- **关键词按字段计分。** BM25F 分别考虑标题、摘要、触发词、标签、路径和正文。中文会拆成相邻的双字词片，并保留「打不开」这类含否定的短语。查询扩展出来的同义词按原词的 0.45 倍计分。已有明确取代关系的旧档案会降权，便于先看到现行版本。[关键词检索](../../lib/recall.js) · [同义词表](../../lib/synonyms.js)
- **两种搜索按名次合并。** 字面结果已达到请求条数、且最高分至少为 12 时，直接使用字面结果。需要补查向量时，两份结果按各自排名合并（倒数排名融合，RRF，`k = 60`）。向量服务暂时不可用时，仍然可以返回关键词命中。[混合排序](../../lib/vector-recall.js)
- **档案改过才重算向量。** 系统用内容指纹（SHA-1）判断哪些文本变了，只为变动项重新计算；更换模型或精度后会重建索引。每条送去计算的文本上限为 L4 6000 字符、L3 1000 字符。[向量索引](../../lib/vector-index.js)

</details>

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">0.4 她有哪些工具，这轮用了哪些（工具门控、检索预算与回合记忆栏）</h3>
<br/>

**FOREVER 有 10 个记忆工具。** 日常聊天常用的 7 个随时可用，另外 3 个在用得上时才提供给模型（工具门控）。例如你只是问一篇旧档案，她有搜索和阅读工具就够了；你说「做个梦，整理一下记忆」，梦境工具才需要出现。这样平常每轮可以少带几份工具说明。

| 什么时候可用 | 工具 | 她可以做什么 |
| --- | --- | --- |
| 常驻 | `forever_search` | 按话题查找相关的情景记忆和长期档案。 |
| 常驻 | `forever_read` | 按路径打开一篇长期档案，阅读正文。 |
| 常驻 | `forever_encode` | 把眼前发生的事记为 L3「当下」，或留下一条「余温」。 |
| 常驻 | `forever_consolidate` | 把值得长期保留的内容整理成 L4 档案；符合约定条件的，也可以转入 L1。 |
| 常驻 | `forever_contract` | 查看、追加或整理你们的 L1 工作约定。 |
| 常驻 | `forever_stats` | 查看各层记忆的数量、上下文预算和哪些情景记忆正在淡化。 |
| 常驻 | `forever_beat` | 负责查看心情、精力和心跳状态并记录回应，同时也控制入睡、叫醒或试跑一次心跳检查的相关功能。 |
| 按需 | `forever_dream` | 整理记忆时，找出可能重复、失效或过期的内容，提出整理建议。 |
| 按需 | `forever_inbox` | 处理你点「存进记忆」留下的草稿，整理后交给你确认。 |
| 按需 | `forever_skill` | 查看技能，或向技能工坊提交修改建议。 |

除了你直接点名，到达梦境排期也会启用梦境工具，草稿箱里有待处理内容也会启用草稿工具。用口头请求唤出的梦境和草稿工具可以保留 24 小时，技能工具可以保留 1 小时。前面提到的 10 分钟只是提醒文字的显示时间，提示消失后，工具仍可能可用。[工具门控实现](../../lib/tool-gate.js)

**她说“没找到”时，可以看看这次到底查了没有。** 默认每轮最多主动搜索 3 次，相关性中等的结果合计最多带回 4 条。额度随宿主进入新一轮而重置。同一会话中，查询词、搜索范围和条数都相同，还可以复用上次的结果。工具会区分三种情况：

| 返回状态 | 对这次回答意味着什么 |
| --- | --- |
| 未命中（`miss`） | 这次确实查过，在所选范围内没有找到足够相关的内容。 |
| 额度用完（`budget`） | 这次搜索没有执行，库里有没有仍然未知。 |
| 复用结果（`replay`） | 直接返回上次相同查询的结果，不再扣一次额度。记忆更新后，相关写入流程会清除查询回放。 |

**对话下方的「本回合记忆栏」可以看见两件事：系统给她递了什么线索，她实际做了什么。** 比如人格迁移的档案出现在预取清单里，表示她看到了一个可查的出处；如果她随后用 `forever_read` 打开它，栏里还会标出这篇已读。想把这次对话中的内容留下时，也可以在这里点「存进记忆」，送进草稿箱。[检索账本](../../lib/budget.js) · [回合记忆栏](../../client.js)

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">一条消息从发出到回复（单回合时序图）</h3>
<br/>

```mermaid
sequenceDiagram
    participant U as 你
    participant H as DSH
    participant M as FOREVER 记忆库
    participant A as 她
    U->>H: 上次改人格时，那段提示词叫什么？
    H->>M: 用原话找相关档案和情景记忆
    M-->>H: 返回可用线索
    H->>A: 带上系统提示词和本轮线索
    opt 还需要找档案
        A->>M: forever_search 搜索相关记录
        M-->>A: 返回搜索结果和状态
    end
    opt 需要核对档案原文
        A->>M: forever_read 打开档案
        M-->>A: 返回正文
    end
    A-->>U: 根据查到的内容回答
    Note over U,A: 本回合记忆栏显示预取线索和实际工具调用
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="../../README.md">← 上一页：首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./02-heartbeat.md">下一页：01 心跳 →</a>
</p>
