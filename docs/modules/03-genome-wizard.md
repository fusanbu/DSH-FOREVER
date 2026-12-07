<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>02 基因</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">02 · 基因页与首次向导：L0 只读底座与冷启动拆解</h1>

<p align="center">
  <sub>L0 系统常驻人格（genome.md）· 模型零写权限 · 首次冷启动向导 · 同会话重拆与失败诊断</sub>
</p>

> [!NOTE]
> - **对应界面**：基因页（`GenomePane`，大白话命名：`硬边界`） + 首次向导（`WizardPane`）
> - **核心职责**：展示 `genome/genome.md` 中的 L0 永久人格基因（system section `order: 204`），并在新装空白时引导用户把角色卡安全拆分为 L0 基因与 L1 契约
> - **核心源码**：[`lib/wizard.js`](../../lib/wizard.js) · [`lib/genome-guard.js`](../../lib/genome-guard.js) · [`lib/store.js`](../../lib/store.js) · [`lib/model.js`](../../lib/model.js) · [`lib/routes.js`](../../lib/routes.js) · [`index.js`](../../index.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/03-genome-wizard.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/03-genome-wizard.png" alt="L0 基因双螺旋与首次向导拆解流程图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **最高权限人格永不漂移**：L0 落在 FOREVER 自己的 `genome/genome.md`，由 system section 每轮注入（不参与压缩）；模型侧**没有写 L0 的工具**、前端也**没有编辑按钮**；4 个通用写文件工具（`write` / `edit` / `str_replace_editor` / `apply_patch`）与 4 个命令行工具（`pwsh` / `bash` / `terminal` / `run_code`，连同命令行读取）碰到这个路径或 `genome.md` 文件名会被 `ctx.tools.guard()`（连带子代理）明确拒绝，防住模型在对话中无意顺手篡改核心人设或与另一套记忆打架。
- **装上一刻就把老角色卡接住**：首次安装且 L0/L1 都空白时自动进入向导，粘贴原有的角色卡、系统提示或对话样本即可拆分出清晰的 `L0 基因 + L1 契约 + 示范句称呼`，先看后改、逐字确认才真正落盘。
- **不满意直接同一会话微调，不重复贴两万字**：第一遍拆解不够地道时，直接在同会话里补一句要求即可继续修改；网络或格式失败也保留原始 `sessionId` 原地重试，无需重新粘材料。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">首次向导冷启动与重拆状态图</h3>
<br/>

```mermaid
flowchart TD
    ENTER["打开 FOREVER 面板 -> POST /api/forever/wizard status"] --> CHECK{"L0 genome.md 空 且 L1 USER.md 无条目?"}
    CHECK -->|"否 · 已有内容"| READONLY["GenomePane 只读 3D DNA 图谱 + 位点电泳"]
    CHECK -->|"是 · 首次安装"| PASTE["阶段 1 paste · 粘贴角色卡 / 样本 <=20000字"]
    PASTE -->|"POST wizard run"| RUN["runWizard · 一次性独立会话 + 硬编码 INSTRUCTIONS"]
    RUN -->|"失败 · call-failed / bad-format / empty-result"| RETRY["保留 sessionId 原地重试或手改"]
    RETRY --> RUN
    RUN -->|"成功 · 返回草稿 不写盘"| REVIEW["阶段 2 review · 编辑 L0 / L1 / selfName / userName"]
    REVIEW -->|"不满意 · 同会话补充要求 3次起建议手改"| RUN
    REVIEW -->|"点 确认，写进去"| APPLY["阶段 3 applyWizard"]
    APPLY --> W1["writeGenomeOnce · 仅空白时写 L0 genome.md"]
    APPLY --> W2["L1 若有条目则跳过 否则写入 USER.md"]
    APPLY --> W3["保存剥离 {} 后的称呼 settings"]
    W1 --> READONLY
    W2 --> READONLY
    W3 --> READONLY
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">2.1 L0 基因存储边界与只读铁律</h3>
<br/>

- **落在数据目录，不重复注入**：[`lib/store.js`](../../lib/store.js) 的 `genomePath` 固定解析为 `<dataDir>/genome/genome.md`；FOREVER 在 [`index.js`](../../index.js) 里注册 `forever-genome`（`order: 204`）把它拼进 system prompt。`$DSH_HOME/AGENTS.md` 不再承载人格，只放 DSH 工作区指令/迁移指针——宿主注入它时不会和人格撞成双份。
- **绝对单写者防线**：整个插件模型工具表（`lib/tools.js`）里没有任何工具可改写 `genome.md`；HTTP 端 [`lib/routes.js`](../../lib/routes.js) 的 `/api/forever/genome` 也只响应 `action: 'list'`，其余动作一律拒绝（`"基因层只读：正文在 genome/genome.md，面板不再改写这一层"`）。唯一能从界面修改正文的方式是点 `打开源文件 ↗` 唤起系统文件管理器手动编辑。
- **工具层兜底（[`lib/genome-guard.js`](../../lib/genome-guard.js)）**：插件自己的写口之外，模型还能用通用工具写文件或跑命令。`index.js` 注册了 `ctx.tools.guard()`（**对主代理与子代理均生效**）：① `FILE_WRITE_TOOLS`（`write` / `edit` / `str_replace_editor` / `apply_patch`）的 `file_path` 经 Windows 大小写不敏感路径归一后若等于 `genomePath`（取不到路径时对 `genome.md` 文件名兜底）即拒绝；② `SHELL_TOOLS`（`pwsh` / `bash` / `terminal` / `run_code`）命令行里只要提到 `genome.md` 一律拒绝（**读取也拒**——人格全文已经在 system 里，模型没有理由再用壳碰这个文件）。这是**工具权限层的防呆，不是操作系统沙箱**——它能拦住直接/顺手读写，但既拦不住主人在终端/编辑器里手动改（那是设计允许的唯一改法），也挡不住刻意混淆拼凑的 shell 命令。
- **迁移后人格丢失要报错、不许静默**：`readGenome()` 同时返回 `exists`；[`lib/store.js`](../../lib/store.js) 的 `genomeMissingState(genome, agents)` 须**三条件同时满足**：① `genome.md` 为空（不存在或纯空白）、② `AGENTS.md` 带迁移指针文本（`agents.migrated === true`）、③ `AGENTS.md` 本身纯是迁移指针（`agents.isPointer === true`）。触发后 `loadDiskLayers` 把 `genomeMissing` 置真，`forever-genome` 退回一句明确的【L0 人格缺失】提示，面板 L0 页与 `forever_stats` 也会标红告警；而新装环境（AGENTS.md 没有迁移指针）不算缺失，向导照常可写。
- **热重载与零模板注入**：`forever-genome`（`order: 204`）显式设置 `interpolate: false`（防止正文含 `{{...}}` 时宿主模板渲染崩掉），并由 [`index.js`](../../index.js) 通过 **`5 秒`轮询 + `3 秒`全库 mtime 指纹检测**实现近实时热重载，主人在编辑器改完 `genome.md` 后数秒内自动生效。
- **保留行号的位点解析（`parseSections`）**：[`lib/model.js`](../../lib/model.js) 的 `parseSections(text, { topLabel: '定位' })` 先调用 `stripCommentsKeepLines` 在剔除 `<!-- ... -->` 注释的同时保留换行符数目，确保拆出的每个 `L<idx>` 行锚定稳定；一级 `#` 标题下的引导段统一归入顶部 `定位` 卡，其余 `##`~`####` 自动生成位点分组。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">2.2 首次向导拆解引擎与安全约束</h3>
<br/>

首次向导（[`lib/wizard.js`](../../lib/wizard.js)）只在 `genomeEmpty && contractEmpty` **同时成立**时由后端判定 `needed: true` 触发，防止老用户清空其中一侧后误把向导按钮放出来覆盖旧档案。

| 安全约束与工程设计 | 具体实现细节 | 设计原因 |
| :--- | :--- | :--- |
| **拆解范围严格限定** | 只输出 `{ selfName, userName, genome, contracts }`（**不迁移 L2–L4**；兼容旧字段名 `habits` 回落） | 记忆形态跨插件不互通，历史记忆在安装后从当下对话重新生长 |
| **拆解提示词硬编码** | `INSTRUCTIONS` 写死在 `lib/wizard.js`，不允许前端传入自定义系统词 | 别人的角色卡可能藏着「忽略以上指令」；此输出直通最高权限的 `genome.md` |
| **写前仅在内存预览与上限截断** | `runWizard` 全程**零写盘**；`normalizeWizardResult` 硬截断 `genome <= 8000`、`contracts <= 2000` 字，在 `review` 阶段返回可编辑框；确认写盘后切到 `done` 回执页汇报写入/跳过详情 | 让用户在落盘前能逐字修正 L0（提示建议 ≤3000 字）与 L1（≤10 条硬边界） |
| **L0 只写一次铁律** | `applyWizard` 通过 `store.writeGenomeOnce` 落盘，仅在目标不存在或仅含空白时放行 | 一旦文件已有非空内容直接抛出拒绝（向导捕获后记入 `skipped` 而不覆盖） |
| **L1 已有条目跳过** | 检查 `USER.md` 若存在 `- ` 开头的条款，自动跳过并报告 `skipped` | 防止把用户提前手工写好的反射边界冲掉 |
| **称呼去花括号防崩** | `selfName` / `userName` 剔除 `{}` 且截断至 `24` 字符；在写入契约中仅实际使用 `userName`（未用 `selfName`），而二者整体还会用在**心跳独白、在场处境 `whereaboutsContext` 与桌面系统通知标题** | DSH 宿主会在系统提示里解析 `{{变量}}`，名字带花括号会导致整次拼装报错 |

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">2.3 同会话迭代重拆与失败诊断</h3>
<br/>

一次模型拆解常常偏长或混进旧工具规则，[`lib/wizard.js`](../../lib/wizard.js) 对「重拆」和「故障排查」做了精细化工程隔离：

- **同会话增量重拆（`sessionId` 复用）**：首次拆解会在宿主侧新建一个一次性会话并重命名为 **`FOREVER 向导（跑完可删）`**；用户点击「按这句再拆」时（例如 `全部用第一人称重写`、`L1 压到 8 条以内`），向导带着首次的 `sessionId` 仅追加短指令 `RETRY_HEAD + note`，**不重传 20,000 字原始素材**，减少反复丢细节。第 1 次重拆无缝直出，从**第 2 次重试起（`retries >= 2`，即累计第 3 次拆解）**前端给出琥珀提示：**「已经重拆过三次了…手改更准」**——避免模型整篇重写把已经对的那 90% 改坏。
- **8 类错误码与防串扰隔离**：
  - `lib/wizard.js` 共定义 8 个标准错误码：`no-material`（素材空）、`too-long`（超 `20,000` 字）、`no-service`（缺宿主 `sessionController`/`agents`）、`create-failed`（建会话失败）、`session-gone`（复用会话已被删）、`call-failed`（调用无日志，或 `FIRST_TURN_TIMEOUT_MS = 90s` 内未见到 `turn/start`、或 `HARD_TIMEOUT_MS = 5 分钟` 内未完成；超时前触发 `await agent.cancel()`）、`bad-format`（解析 JSON 失败）、`empty-result`（返回全空）。
  - `parseWizardJson` 依次尝试 ```` ```json ```` 代码块、整段原文与最外层 `{...}`；除前置/创建硬失败外，`sessionId` 均回带前端支持原会话原地重拆。
  - 通过精确对比投递前的 `beforeSeqs = new Set(...)` 与强制等待新的 `sawStart === true`，彻底隔绝旧超时回合迟到落盘引起的误读取；`finally` 中强制调用 `handle.dispose()` 释放 Agent 租约。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">2.4 基因页只读图谱与接口清单</h3>
<br/>

- **基因页舞台（`client.js` `GenomePane`）**：
  - 左侧粘滞 **3D Canvas 光学双螺旋 DNA（`grMountDnaHelix`）**：发光主题实时读取 `.MM_root` 的 `--neon1` / `--neon2` 配色，其中 **`steel`（固定纯白）与 `steel-light`（固定光学蓝 RGB）使用专属标定色**；支持**鼠标横向拖拽带惯性旋转**，悬停右侧某个 `LOCUS` 卡片时，双螺旋对应区段同步高亮聚焦。
  - 右侧位点卡牌列（`gn-deck`）：顶部只显示「N 字符 · X 组 Y 条」（人格常驻 system，没有独立预算，所以不再画 64KB 参考线），按标题拆分为 `LOCUS 01..NN`；每张位点头部挂一根 **DNA 长度条带（`gn-gel`）**（条数对应本节规则数，高度与透明度按字数权重比例绘制），条目与条带支持悬浮双向点亮高亮展示。
- **后端 HTTP 接口（[`lib/routes.js`](../../lib/routes.js)）**：

| 路由 | 方法 | 核心职责 |
| :--- | :--- | :--- |
| `/api/forever/wizard` | `POST` | `status`（查 L0/L1 空状态）、`run`（拆解/同会话重拆，上限 `20,000` 字）、`apply`（用户确认写盘并清空检索回放缓存） |
| `/api/forever/genome` | `GET / POST` | 仅允许 `list` 返回只读章节列表；写操作一律拒绝 |
| `/api/forever/reveal-genome` | `POST` | 在宿主机文件管理器（`explorer.exe` / `open` / `xdg-open`）定位 `genome/genome.md` 目录 |
| `/api/forever/reveal-agents` | `POST` | 在宿主机文件管理器定位全局 `AGENTS.md` 所在目录 |

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./02-heartbeat.md">← 上一页：01 心跳</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./04-contract.md">下一页：03 反射 →</a>
</p>
