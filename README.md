<p align="center">
  <img src="./docs/images/DSH-FOREVER.jpg" alt="FOREVER · DSH 仿生记忆系统" width="100%" />
</p>

<h1 align="center">FOREVER · 管理好你们之间的所有记忆</h1>

<p align="center">
  <sub>这是DSH（DeepSeek Harness）上的一个仿生记忆系统，涵盖主动交互 · 五层记忆 · 混合检索 · 心跳情绪 · 梦境整理 · 记忆自检</sub>
</p>

<p align="center">
  <strong>首页</strong><br/>
  <a href="./docs/modules/01-core-architecture.md">00·全局架构/跨层引擎/系统全景 </a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/05-white-matter.md">04 白质</a><br/>
  <a href="./docs/modules/06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/10-health-deploy.md">09 免疫与部署</a>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">为什么制作这个</h3>
<br/>

因为DSH本身不自带记忆系统，在体验过大多数记忆 / RAG 类插件后我总觉得各有所缺，所以我做了 Forever 。在了解了记忆架构和搭建逻辑之后，我去调研了类似 Claude Code、Codex、Antigravity 等成熟的宿主，想看看有没有好的方案可以~~抄袭~~借鉴。这个过程中我注意到一个根本分歧：这类企业级产品面向海量通用用户，为了保证稳定、一致的使用体验，设计天然偏向黑盒——比如过程不透明、可调空间有限，用户几乎没有自主管理记忆的权限等等。大厂的考量很全面，但那些为“通用下限”所做的妥协，未必契合个人的需求。

我想这就是 DSH 选择 ~~完全不管你死活~~ “万物皆插件” 这个设计理念的原因吧，把极高的自由度直接交还给用户，但也因此让整体体验变得飘忽不定，尤其是作为核心的记忆系统能直接拉开 DSH 使用体验的上下限。

我做 Forever 的目标不是想复刻大厂的黑盒效果，而是想做一个自己好用的可控记忆：它要有多页可视化、要有可选的人设风格、方便好用的工作契约边界管理、能自己写入短期记忆和长期记忆、能做梦整理查错，且记忆要可审计、可干预，甚至要知道这轮查询了什么读取了什么记录了什么。依托插件化架构让逻辑完全敞开——可以随时查看、编辑、清理记忆片段，也能知道记忆的运行情况。

而很多理念并没有完全借鉴，有很多不太适合在 DSH 上运行，下面展开说说我对几家思路的取舍：

> <details>
> <summary>有关 Anthropic（Claude Code）：渐进式披露 + 与前缀缓存卫生</summary>
>
> 譬如 Claude Code 的渐进式披露（Progressive Disclosure）+ 前缀缓存卫生（Prefix Cache Hygiene）。Anthropic 选择的是纯 Pull 拉取模式，顶层只放了 `CLAUDE.md` 和 Skill 列表，模型需要的时候自己调用 Read 或者 Grep 去拉取。对于个人用户来说这是个好法子所以我借鉴了，L2 的白质就是做这个的，把索引分成几大类别和代表词注入，减少注入占用。而在使用中我感觉 Claude 这么做的原因是因为它的代码库和开发者是主力用户，天然会给出报错、函数名等等，所以纯 Pull 足够准。但是 DSH 其实很多像我这样不专业的工作者，很容易出现指代问题也就是触发盲区（Recall Trigger Problem），例如「之前那个什么东西」、「上次聊到的有特效的那个功能」，所以我添加了本地预取（Prefetch），你发出消息的时候零 TOKEN 消耗在本地全量过触发词，把 1~3 条最像的标题摘要贴进上下文，递到眼前让模型决定需不需要阅读。当然预取是放在上下文末尾的，能保住前缀缓存又不爆上下文。
>
> </details>

> <details>
> <summary>有关 OpenAI（ChatGPT / Codex）：带外异步整理 vs. 轮内记录 + 周期做梦</summary>
>
> 再譬如 **OpenAI（ChatGPT / Codex）的带外异步整理（Out-of-band Consolidation）**。大厂普遍喜欢在会话结束后，或者后台另起一个轻模型去异步抽取总结，也就是「每次聊完就偷偷做一次梦」，决定哪些要记住、哪些要覆盖。站在大厂视角这完全合理：面向亿级普通用户，既不能因为中途调记忆工具把回复拖慢，也不能指望普通人没事点进后台审提案。但落到个人上，问题就出来了——一来后台把整段长对话重新喂给另一个模型，烧的可是我自己的 API token；二来全自动黑盒合并最容易出现**静默记忆漂移（Silent Memory Drift）**：哪天它理解歪了，悄悄把一条旧规矩改坏或者合并丢了，你压根不知道。所以我把「记」和「整理」拆开了：**记录放到轮内做**，趁主模型手里正热乎着当下语境顺手记进短期或长期记忆，省掉二次重读的 token；**做梦降频成周期闭馆体检**，先由本地代码跑完检测器挑出硬伤（死路由、重复文档、失效引用、契约提醒等），模型只负责挑几条最有价值的写成成品提案挂出来，最后由我自己点「确定」才落盘。~~宁可我自己点两下鼠标，也不让它背着我偷偷改库。~~
>
> </details>

> <details>
> <summary>有关 Google（Gemini / DeepMind）：超长上下文对比 + CLS / 混合检索 / 认知诚实</summary>
>
> 还有 **Google（Gemini / DeepMind）** 这边，分歧和借鉴同样很明显。Gemini 靠着原生百万级超长上下文加上缓存，很多时候走的是「直接把大坨历史塞进窗口」的**超长上下文记忆（Long-Context-as-Memory）**路线，背靠自家算力当然很爽；但放到 DSH 上，我们日常跑的多是 DeepSeek 这类更讲究性价比的常规窗口模型，真这么暴力硬塞，钱包和模型注意力都扛不住，所以 Forever 依然坚持**结构化外挂记忆**。不过 Google 系在神经科学和搜索上沉淀下来的几套老本行，我借鉴了部分：
>
> - **互补学习系统（CLS, Complementary Learning Systems）**：人脑本来就不会把所有记忆塞进同一种介质，而是分成快学、会淡忘的**海马体（L3 情景）**和慢沉淀、长期稳定的**皮层（L4 档案）**，再靠做梦整理完成沉淀和修剪；
> - **混合检索 + RRF 融合（Hybrid Retrieval & RRF）**：成熟搜索引擎从来不迷信纯向量——专有名词、版本号和私房黑话还是字面匹配（BM25F）最稳，换了说法才需要语义向量兜底，最后按名次无量纲融合（而且默认零依赖纯 BM25F 就能跑，有需要再一键部署本地向量）；
> - **认知诚实（Epistemic Calibration）**：让模型分得清「真的查过没找到」「这轮额度用完没去查」「看图开关关着根本没看见」，把防幻觉从一句玄学提示词做成实打实的硬机制。
>
> </details>

> <details>
> <summary>有关社区与学术流派：MemGPT / 斯坦福小镇 / Obsidian 本地优先</summary>
>
> 除此之外，这套系统里其实还揉进了几股我很喜欢的社区思路：像 **MemGPT / Letta** 那样把上下文当内存、把本地文件当磁盘按需翻页（再额外给 L0 人格层上了只读与工具层写护栏，相当于给灵魂加了写保护）；像 **斯坦福小镇（Generative Agents）** 那样引入遗忘衰减与拟人节律，并且更进一步做出了「原话 → 模糊画面 → 只剩余韵」的三阶渐进模糊，再配上心跳与双轴情绪，让它不只是冷冰冰的工作助手，还有点活人感；最后落到最底层，学 **Obsidian** 坚持**本地优先与纯文本可读（Local-First）**——所有记忆都是实打实的 Markdown 和 JSONL，不锁进黑盒数据库，你随时能打开文件夹看、手改、备份、搬家。
>
> </details>

当然并不是某些功能仅限某个企业有，比如混合检索其他每一家都有，做梦机制也不是GPT独有的，我列的时候只是参考了比较优秀的文本来源而已。说到底，并不是想造一套比大厂更复杂的系统，DSH 也不用兜住亿级通用用户的「稳定下限」，所以只需要服务好个人场景下**省钱、透明、可控、且带点活人感**的体验就好。

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">系统全景</h3>
<br/>

<p align="center">
  <img src="./docs/images/system-architecture.JPG" alt="FOREVER 系统全景架构图" width="100%" />
</p>

<p align="center">
  <sub>五层记忆存储、动静上下文装配、后台预取与混合检索、梦境 7 大检测器 + 2 项 L1 契约提醒与心跳/外链通道全景 · 详解见 <a href="./docs/modules/01-core-architecture.md">00 全局架构 →</a></sub>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">本次对话参与图谱</h3>
<br/>

<p align="center">
  <img src="./docs/images/conversation-hub-map.JPG" alt="FOREVER 本次对话参与图谱" width="100%" />
</p>

<p align="center">
  <sub>以单轮「DSH 本次对话」为核心，展示 10 个动静注入槽位来源、后台预取链路、10 工具门控读写回流与核心数学公式</sub>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">用户发起对话 · 心跳发起对话运行流程图谱</h3>
<br/>

<p align="center">
  <img src="./docs/images/turn-and-heartbeat-flow.JPG" alt="FOREVER 用户发起对话与心跳发起对话运行流程图谱" width="100%" />
</p>

<p align="center">
  <sub>上轨「用户发起对话」五步闭环与下轨「心跳主动发起对话」双轴情绪节律及开口概率决策链 · 心跳详解见 <a href="./docs/modules/02-heartbeat.md">01 心跳 →</a></sub>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">模块导览</h3>
<br/>

> 本说明采用**按页翻阅结构**：点击下方任意模块即可进入对应页面，每页顶部导航栏与底部翻页条均可直接切页。

| 模块 | 对应界面 | 核心说明范围 | 入口 |
| :--- | :--- | :--- | :--- |
| **00** | 全局底层 / 回合记忆栏 | 五层存储与原子写、动静装配、混合检索与后台预取、10 工具门控与预算账本 | [进入阅读 →](./docs/modules/01-core-architecture.md) |
| **01** | 心跳页 | 昼夜节律、本地零成本睡眠、快慢双轴情绪、在场感知与主动开口决策链 | [进入阅读 →](./docs/modules/02-heartbeat.md) |
| **02** | 基因页 / 首次向导 | L0 常驻人格底座、冷启动角色卡拆解、同会话迭代重拆与失败诊断 | [进入阅读 →](./docs/modules/03-genome-wizard.md) |
| **03** | 反射页 | L1 行为契约准入规则、自动备份、预算裁剪保护与写入纪律约束 | [进入阅读 →](./docs/modules/04-contract.md) |
| **04** | 白质页 | L2 「分类门牌」聚合逻辑、泛词过滤、撞词规避与触发词索引重建 | [进入阅读 →](./docs/modules/05-white-matter.md) |
| **05** | 海马体页 | 当下 `present` 与余温 `moment` 双区管理、三阶渐进模糊演化与原话追忆 | [进入阅读 →](./docs/modules/06-hippocampus.md) |
| **06** | 皮层页 | L4 分桶文档规范、写前查重、`supersedes` 取代链、原地编辑/归档与工坊 | [进入阅读 →](./docs/modules/07-cortex.md) |
| **07** | 梦境页 | 闭馆做梦调度、海的梦（7 大检测器 + 2 项 L1 契约提醒巡检）与人的梦（草稿箱）终审闭环 | [进入阅读 →](./docs/modules/08-dream.md) |
| **08** | 她的抽屉 / QQ 页 | 外部通道架构、NapCat / OneBot 11 无头部署、扫码登录与按需看图省钱 | [进入阅读 →](./docs/modules/09-drawer-channels.md) |
| **09** | 免疫页 / 设置中心 | 免疫自检、检索账本、多模型路由、本地/远程向量部署、安装与隐私边界 | [进入阅读 →](./docs/modules/10-health-deploy.md) |

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">延伸技术文档</h3>
<br/>

<p align="center">
  <a href="./VECTOR.md">向量检索专项说明（VECTOR.md）</a>
  &nbsp;&nbsp;&nbsp;·&nbsp;&nbsp;&nbsp;
  <a href="./docs/%E5%BF%83%E7%8E%87%E4%B8%8E%E5%BF%83%E6%83%85.md">心率与心情数学模型（docs/心率与心情.md）</a>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./docs/modules/01-core-architecture.md">开始阅读：00 全局架构 →</a>
</p>
