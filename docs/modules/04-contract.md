<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>03 反射</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">03 · 反射页：L1 行为契约与写入纪律</h1>

<p align="center">
  <sub>无家可归且说得清代价的行为边界 · 1200 字预算与丢行账本 · 20 份自动备份 · 跨层写入契约</sub>
</p>

> [!NOTE]
> - **对应界面**：反射页（`ContractPane`，大白话命名：`行为规则`）
> - **核心职责**：管理 `semantic/USER.md` 行为契约（`order: 205`），通过预算裁剪、20 份自动备份、回声查重与独立的跨层写入契约（`order: 208`）守住边界不膨胀、不与功能正文打架
> - **核心源码**：[`lib/contract.js`](../../lib/contract.js) · [`lib/store.js`](../../lib/store.js) · [`lib/prompt.js`](../../lib/prompt.js) · [`lib/model.js`](../../lib/model.js) · [`lib/tools.js`](../../lib/tools.js) · [`lib/dream.js`](../../lib/dream.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/04-contract.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/04-contract.png" alt="L1 行为契约与写入纪律双契约示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **硬边界说清代价，不为偏好凑数**：L1 从早期的「习惯」收紧为「行为契约」——只收跨所有功能通用、不属单个功能、能说出不这么做具体代价的硬规矩（含带例外条件的「该做」条款），废除 `[!]` 钉住语法，避免 100 条偏好把真正致命的红线淹没。
- **预算透明且不欺骗**：默认 `1200` 字符常驻配额连标题一并计入；条数溢出时不会悄悄截断装作发全，而是实时把丢失条数记进 `lastDrop.l1` 并在免疫页留档；界面红/黄/绿三档仪表盘随时预警。
- **整改自动留底，行级改写防踩踏**：每次模型通过 `forever_contract` 追加或整篇重写前先自动备份 `USER.md.bak-*`，**只保留最近 20 份**防止磁盘塞爆；反射页前端改删使用行号 + 原文比对乐观锁，文件被外部改过即报错刷新。
- **记住规则的同时记住何时该动笔**：`lib/contract.js` 在 `order: 208` 注入极简「写入契约」，把各层的具体写法放回工具描述、自己只守边界、红线与 `L0/L1` 权限，使模型既知道怎么记，又不重复浪费常驻 token。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">双契约协作与防护链路</h3>
<br/>

```mermaid
flowchart LR
    subgraph L1Flow["L1 行为契约 · 反射页管理"]
        DISK["semantic/USER.md · 唯一数据真源"]
        LOCK["withL1Lock 串行锁 + writeTextAtomic"]
        BAK["写入前备份 · USER.md.bak-* 只留最近 20 份"]
        RENDER1["renderContractLayer order 205 · 默认 1200字"]
        DROP["超预算跳过并计 lastDrop.l1 · 预览传 track=false"]
        ECHO["dream / 健康扫描 scanContractEcho · 查重 >=50%"]
    end

    subgraph WriteFlow["写入契约 · 系统静态注入"]
        WCODE["lib/contract.js · 称呼剥离 {} <=24字"]
        RENDER2["renderWriteContract order 208 · 分界与红线"]
        VISION{"QQ 开着 且 看图关?"}
        GUARD["追加 [图N] 看不见别猜"]
    end

    DISK --> RENDER1
    RENDER1 --> DROP
    DISK --> ECHO
    LOCK --> BAK
    LOCK --> DISK
    WCODE --> RENDER2
    VISION -->|"是"| GUARD --> RENDER2
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">3.1 L1 行为契约准入四判据与淘汰机制</h3>
<br/>

FOREVER 里有两份名称相近但职责截然不同的「契约」：一份是用户和模型共同维护的 **L1 行为契约**（`semantic/USER.md`，`order: 205`），另一份是插件内置的 **写入契约**（[`lib/contract.js`](../../lib/contract.js)，`order: 208`）。对于 L1 行为契约，2026-11-09 确立了明确的准入口径：

> [!NOTE]
> 2026-12-06 起，准入判据的「给模型看的版本」收口在 `forever_contract` 的工具说明（常驻工具表，写入时必看）；`semantic/USER.md` 的 HTML 注释只留一行指针，不再放大段维护说明。写入契约也只保留「什么时候值得记」的触发，细则不在两处重复。

1. **条件① · 无家可归**：不属于某一个具体功能的说明书（像 L3 寿命、做梦流程、QQ 规范这类有各自模块的文件与工具说明，一律不准抄进 L1，防止两边各改一半造成分裂）。
2. **条件② · 跨所有功能通用**：无论用户处于聊天、排障、检索还是写码场景都要成立。
3. **条件③ · 能说清不这么做的具体代价**：该做的和不该做的都能写（不再只局限于「违反就是错」的禁令），判断依据不是「这样更好」，而是**「不这么做会出什么具体的事」**；说不清代价的只是说话风格或偏好，归 L0 `genome/genome.md`。
4. **条件④ · 正向条目必带例外条件**：写「该做」的条目时必须写成 **`默认 X，除非 Y`**（如「先查再答，除非翻的是本会话刚写过的东西」），没有例外的做法只是空头口号。

- **同步淘汰与回声守卫**：旧版在条目前加 `[!]` 的「钉住」标记已从 `parseContractLine` 与 `renderContractLayer` 中彻底删除，因为整份 L1 本身就只应保留硬边界。此外，[`lib/dream.js`](../../lib/dream.js) 的 `scanContractEcho` 会把 `USER.md` 每一条（分词长度 `>= 4`）与插件 25 个源码文件及说明的 2 字滑窗做对比，只要重叠率 `>= 50%` 即标出提醒，避免功能规则流落到 L1 导致双处脱节。

> [!NOTE]
> **L1 页会旁路显示全局 `AGENTS.md`**：它不属于 L1，但模型绕开 `forever_contract` 把规则写进那里时，主人至少得看得见。只读分组只在「AGENTS.md 为空/纯空白」或「与固定迁移指针逐行相等」时隐藏 —— 判据是全文匹配（`isGenomePointer`），不是「行数 ≤2 且含关键词」：多一行、改一个字都属于用户写的规则，必须原样展示并标明来源。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">3.2 预算裁剪、丢行记账与自动备份</h3>
<br/>

- **1200 字预算与无声截断防护（[`lib/prompt.js`](../../lib/prompt.js) `renderContractLayer`）**：
  - 静态段 `forever-contract-layer` 注册于 `order: 205`，`interpolate: false`。渲染前先用 `stripCommentsKeepLines` 去除 HTML 注释（保持行号 `id: L<idx>` 不漂移），解析 `##`~`####` 作为分组头、跳过一级 `#` 标题，并将每条统一规范为 `- ` 开头。
  - 默认上限 `contractBudget = 1200` 字符（允许配置区间 `200..20000`），**外层 `# 契约（...）` 标题与空行也计入预算**。按文件原本顺序遍历，超出剩余预算的条目跳过并在 `track !== false` 时计入 `lastDrop.l1` 与 `lastIds.l1`。
  - 前端每 15 秒轮询 `/api/forever/overview` 预览渲染时显式传递 `{ track: false }`，保证面板预览绝不会污染真实对话注入的丢行峰值账本（`appendInject`）。
- **串行锁与备份策略（[`lib/store.js`](../../lib/store.js)）**：
  - **并发序列化**：所有 L1 写操作（`writeContract`、`appendContract`、行级修改 `_editLineAt` 与行级插入 `_addLineAt`）均通过 `withL1Lock`（`withLock('l1', fn)`）串行排队，再用 `writeTextAtomic` 原子替换落盘。
  - **模型改写自动保留 20 份备份（`const KEEP = 20`）**：每次调用 `writeContract`（整体重写）或 `appendContract`（追加）覆盖非空文件前，`_writeContractUnlocked` 都会生成带毫秒级时间戳的快照 `semantic/USER.md.bak-YYYYMMDD-HHMMSS-mmm`（避免同秒内连写覆盖），随后 `_pruneBackups()` 按文件名排序清理最旧副本，**只留最近 20 份**。
  - **界面行级编辑乐观锁**：反射页前端的「改 / 删」走 `/api/forever/contract` 调用 `_editLineAt`，同时比对原始行及去注释后的内容与前端传入的 `expect` 是否一致；若文件已被别处改动立即抛出异常并触发前端刷新，防止覆盖错行（前端单行增删改走 `tidyLines` 整理空行直接落盘，不额外产出 `.bak-*` 整篇备份）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">3.3 写入契约（order: 208）与比例守卫</h3>
<br/>

早先迁移完成后皮层曾出现「有工具但零新增」的空转现象，因为常驻上下文里没有任何文本告诉模型**什么时候应该调工具**；而 L3 在 2026-10-27 也曾把「刚刚写了 L4」写成废话钩子。[`lib/contract.js`](../../lib/contract.js) 的 `renderWriteContract` 在 `order: 208`（紧挨当下之后）用极简篇幅补齐了这一环：

- **2026-11-09 去重瘦身设计**：原先 L3 四区天条与 L4 准入细则同时写在写入契约与工具描述里，经分词器统计词重合高达 78%~92%。瘦身后把各层写法全部归还 `forever_encode` / `forever_consolidate` 工具描述，**`renderWriteContract` 只留工具里不会念的元边界**：
  1. 记忆不会自动攒，被问到过去的事先调用 `forever_search` 再答，不凭空编造。
  2. 分界：L4 写「事」，L3 只记「当下」（几小时内过时的事）与「我们」（余温一句）。
  3. 红线：**只收明说的**（「他这周加班」收，「他好像有点烦」不收），攒 `我认为{user}……` 这类揣测比不记更糟。
  4. L1 契约与 L0 只读声明（`L0 基因不许写，那是{user}的，模型侧没有这个工具`），其中 `{selfName}` / `{userName}` 来自设置并用 `namesOf` 剥离 `{}` 且截断至 `24` 字符。
  5. **条件式 QQ 无图防猜**：仅当 `qqEnabled === true && qqImageVision !== true` 时才多注入一句：`[图N] = 对方发了图，但你看不到内容（看图开关关着）。直接说看不见，别猜。` 平时开关未落入该状态时不占 1 个字符预算。
- **比例守卫而非写死字符**：由于 L1/L2/L3 长度都会随库生长，`tests/verify-inject.mjs` 采用**不超过四段常驻总和 52%** 的动态比例守卫；代码中 `settings.writeContract === false` 仅作开发排障对照开关，界面不提供关闭入口。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">3.4 反射页交互与工具接口</h3>
<br/>

- **反射页（`client.js` `ContractPane`）**：
  - 左侧粘滞 Canvas `grMountReflexNeuralCables` 绘制随规则条数变化的反射神经弧线，悬停右侧某条 `ARC` 规则卡即对应点亮那条回路。
  - **三档健康仪表盘（`rf-gauge`）**：展示 `chars / budget` 占比，`<50%` 显示 `克制健康 · 瞬时注入零负担`、`50%~85%` 提醒 `警惕偏好混入 · 请审视每一条的代价`、`>=85%` 红灯告警 `接近截断阈值 · 溢出条款将被静默丢弃`。
  - **写前三问引导 + 代价视觉拆解**：顶部折叠录入框提供 `跨所有功能通用`、`无法写成代码硬拦截`、`说得出违背的代价` 三个自检胶囊与分组选择；底部规则卡经 `grSplitRuleAndCost` 按 ` —— ` 或中文 `：` 自动拆出 `规则主体` 与 `代价 / 依据` 胶囊，故意放过英文半角 `:` 以避免把 Windows 盘符路径（如 `D:\...`）误切开。

- **工具 `forever_contract` 与接口表**：

| 入口 | 动作 / 方法 | 说明与防呆约束 |
| :--- | :--- | :--- |
| `forever_contract` | `read` | 读取 `semantic/USER.md` 原文、字符数与 `contractBudget` |
| `forever_contract` | `append` | 在末尾追加一条非空边界，写前自动备份（保留最近 20 份） |
| `forever_contract` | `replace` | 合并去重时整篇覆盖写回，写前自动备份旧档，说明中明确警告「非必要不用」 |
| `/api/forever/contract` | `GET / POST` | 面板行级 `list` / `add` / `update` / `delete`；修改与删除校验 `expect` 原文防并发覆盖，所有写请求仅限 `POST` 并清检索回放缓存 |

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./03-genome-wizard.md">← 上一页：02 基因</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./05-white-matter.md">下一页：04 白质 →</a>
</p>
