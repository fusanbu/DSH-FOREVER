<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <strong>05 海马体</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">05 · 海马体页：当下与余温双区、三阶模糊与记忆衰减</h1>

<p align="center">
  <sub>当下 4 小时自动退场 · 余温三阶自然模糊 · 誓言 3 倍慢糊 · 一天最多一条择优覆盖 · 暗房 35mm 翻卡追忆</sub>
</p>

> [!NOTE]
> - **对应界面**：海马体页（`EpisodePane`，大白话命名：`特殊记忆`）
> - **核心职责**：管理 `episodic/YYYY-MM-DD.jsonl` 中的情景记忆钩子，区分「接住上一刻」的当下与「只留心意」的余温，执行艾宾浩斯巩固衰减与三阶渐进模糊演化
> - **核心源码**：[`lib/zones.js`](../../lib/zones.js) · [`lib/decay.js`](../../lib/decay.js) · [`lib/fuzz.js`](../../lib/fuzz.js) · [`lib/prefetch.js`](../../lib/prefetch.js) · [`lib/store.js`](../../lib/store.js) · [`lib/tools.js`](../../lib/tools.js) · [`lib/prompt.js`](../../lib/prompt.js) · [`lib/routes.js`](../../lib/routes.js) · [`index.js`](../../index.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/06-hippocampus.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/06-hippocampus.png" alt="L3 海马体双区与三阶模糊暗房示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **当下接得住上一刻，且绝不长期霸占上下文**：诸如「我去吃饭了」「晚点测试那段」只活 **4 小时**，**最多 2 条**进入常驻注入并带「几分钟前」时间锚；时间标签**每分钟从内存重算**，到期自动退场，不写坏磁盘、也不浪费常驻配额。
- **余温会像人类一样慢慢变模糊，但点开就能找回原话**：关于「我们」的一句话余温平时**不注入**，而是随时间经历「**原话 `exact` → 模糊画面 `mid` → 只剩余韵 `echo`**」**三阶**渐变；本会话里被追问时会逐级回清，且「誓言」会以 **3 倍慢速**沉淀，磁盘原文永远完好。
- **一天只留最动人的一瞬，拒绝流水账**：同一天若已记过一条余温、晚上又遇到更值得留的话，`forever_encode` 会把新旧两句并排摆出让模型确认覆盖（`overwrite`），保证**一天最多一条**而不互相拼接塞爆。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">海马体双区生命周期与三阶模糊图</h3>
<br/>

```mermaid
flowchart LR
    ENC["forever_encode 写入 episodic/YYYY-MM-DD.jsonl"] -->|"zone = present"| PRES["当下 present · 上下文寿命 4 小时"]
    PRES -->|"renderPersonTrack order 880 · context"| INJ["最多 2 条进注入 · 900字预算 · 每分钟从内存重算时间"]
    PRES -->|"超过 4h / replaces 更新 / 转存归档"| EXPP["自动退场 · 不再注入"]

    ENC -->|"zone = moment · 一天最多一条 / overwrite 替换"| MOM["余温 moment · 永不常驻注入 · 靠检索/预取/心跳想起"]
    MOM --> T0["阶 0 原话 exact · 0~14 天"]
    T0 -->|"clarityDays = rawDays / stickyMul"| T1["阶 1 模糊画面 mid · 14~60 天"]
    T1 --> T2["阶 2 只剩余韵 echo · 60 天+"]
    T2 -->|"非 sticky 且 >=180 天"| T3["附加记不清尾句"]
    T2 -.->|"会话内追问 asks+1"| T1
    T1 -.->|"再次追问"| T0
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">5.1 双区设计、双时间轴与每分钟内存走表</h3>
<br/>

自 2026-11-15 起，L3 彻底裁撤了容易沦为流水账的日记/待办等旧区（历史配置中的 `personFreshDays` 与 `personMaxItems` 仅作防报错兼容字段保留，已无读取方），仅保留 `ZONES = ['present', 'moment']` 两区，并以 `localDay` 本地日历落盘在 `<dataDir>/episodic/YYYY-MM-DD.jsonl`：

- **只追加不改行（`reinforceEpisode` / `updateEpisodeById`，[`lib/store.js`](../../lib/store.js)）**：所有修改/加固都在 `withL3Lock` 串行锁里先按 `id` **重新折叠出最新版**，再往原日文件末尾追加带 `version + 1`、`supersedes` 与 `lastTouchedAt` 的新纪录（**绝不修改创建锚点 `at`**）；读取时按 `id` 折叠取最高版本。
  - **旧快照不参与合并（2026-12-05 补）**：调用方手里的快照只用来取 `id`。搜索加固、转存收工这类“我读的时候还是 vN”的写入，不会再拿 vN 的内容去 +1 —— 否则中间有人更正过，同号旧话会把更正盖回去。需要版本锚的梦境提案传 `expectVersion`，锁里对不上直接 `stale`。
  - **并发命中不会只记一次（2026-12-05 补）**：搜索加固的 `hits` / `strength` 也在锁里的最新版上算。两个会话同时想起同一条时，各自读到 hits=0 也不会各写一个 1 —— 第二个会拿最新值 +1，最后是 2。这里管的是**加固计数不丢**；余温的「追问逐级清晰」是另一套（`ledger.bumpAsk` / `asksOf`），别把两者混成一个验收。

| 分区 | 定位与体量约束 | 注入行为（`lib/zones.js`） | 演化与退场 |
| :--- | :--- | :--- | :--- |
| **当下 `present`** | 几小时内会过去的事（「出门拿外卖」「今晚跑压测」）；支持 `until` 传入 `HH:MM`（若早于当前时刻自动顺延次日同点）或 `YYYY-MM-DD`；若含 **13 个相对时间词**（`今晚/今夜/明晚/明天/明早/晚上/夜里/半夜/下午/傍晚/晚点/待会/等会`）且漏填 `until` 会返回 `needsUntil: true` 软提醒 | **唯一允许注入的 L3 分区**：限定 `4 小时` 内且**最多 2 条**进入 `forever-person`（`order: 880` 的 runtime context，`personBudget = 900` 字） | 仅可被同区 `replaces`（支持传 `>=6` 字符 ID 或注入里的 7 位短号 `shortIdOf`）更新；每 5 秒刷新检测 `minuteKey` 变化后**每分钟从内存重算** `刚刚`/`N 分钟前` 并到点退场，**零磁盘写且注入不加固 `hits`** |
| **余温 `moment`** | 关于「我们」的一句话（严格限制 `<= 60` 字；写入时可生成 `<=80` 字 `mid` 与 `<=120` 字 `echo`，且**严禁对余温传 `replaces`**） | **不注入**（`ZONE_LIMITS.moment = 0`），只通过 `forever_search`、后台双通道预取与心跳 `pickTopic` 浮现 | **一天最多一条**；随时间经历**三阶渐进变模糊**；即便后续用 `forever_consolidate` 生成了 L4 档案也不会关闭（保持 `open !== false`） |

- **双时间轴区分（`lib/zones.js`）**：
  - **上下文寿命（`expiresAt`）**：决定 `present` 是否还能进入动态上下文（`forever-person`, `order: 880`）（默认 `at + 4 小时`，可由 `until` 指定）。
  - **事实有效期（`validUntil`）**：判定该句话陈述的事实在当下是否仍然为真（纯日期 `YYYY-MM-DD` 按本地 `23:59:59.999` 结算）；已过期但未关闭的条目不会悄悄消失，而是在展示与召回时显式加标 `〔已过时〕`。
  - **注入排序优先级（`compareForInjection`）**：`sticky === true` 优先 → 事实未过时优先 → `daysSince` 降序 → 最新创建 `at` 降序。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">5.2 三阶渐进模糊演化、誓言慢糊与原话追忆</h3>
<br/>

[`lib/fuzz.js`](../../lib/fuzz.js) 把「**清晰度演化**」做成了独立于艾宾浩斯遗忘之外的正交轴。旧版靠标点逗号强行剪删分句的 `chainFuzz` 已被整套删除——现在的**三阶渐进模糊**由模型在写入那一刻顺手定好文风（**原话 `exact` → 模糊画面 `mid` → 只剩余韵 `echo`**）随钩子一同落盘，运行期只在投影展示给模型或暗房正面时切换，**磁盘上的原话 `hook` 永不篡改**：

1. **清晰度天数公式（`effDaysOf`）**——锚定创建时刻 **`ep.at`**（刻意不看检索刷新的 `lastTouchedAt`），**不再乘 hits**：

   $$\text{clarityDays} = \frac{\text{rawDays}}{\text{stickyMul}}, \quad \text{stickyMul} = \text{sticky} ? 3 : 1$$

   - **hits 只管牢固**：检索加固次数（`hits`）只进强度 / 可检索度 / 排序（见 5.3），**不进这个公式**。一条记忆被谁想起过、想起多少次，都不改变没问过它的新会话看到的清晰档位——时间到了哪一档，就显示哪一档。
   - **誓言 `sticky` 慢速沉淀**：只要 `sticky === true`，`stickyMul = 3`——走 **`3 倍慢速`** 慢慢沉淀，绝不被遗忘曲线判成暗淡，且超过 180 天时也**不会**被追加那句失忆尾缀。

> [!NOTE]
> **后端模糊计算与前端雾斑视觉小差异说明**：后端 [`lib/fuzz.js`](../../lib/fuzz.js) 输出给模型的 `spoken` 清晰度分档严格使用 `clarityDays = rawDays / (sticky ? 3 : 1)`（不含 `hits`）；而前端暗房 `EpisodePane.fogOf`（[`client.js`](../../client.js)）目前视觉样式卡片分组仍沿用了 `(1 + 0.4 * Math.min(hits, 10)) * (sticky ? 3 : 1)`，二者文本本身仍直接展示后端传来的 `spoken`。

2. **三阶边界与过渡安全网**：

| 阶段 | 字段 | 清晰度天数范围 | 实际呈现规则（`shapeMoment`） |
| :--- | :--- | :--- | :--- |
| **阶 0 · 原话** | `exact` | `0~14 天`（含当天） | 当天（`dayGap === 0`）直接返回 `hook` 原文；隔日起由 `maskWhen` 剥离「今晚/昨天」等过时时间词并在句首加 `（fuzzyWhen(at, now)）`（如 `（上周）`） |
| **阶 1 · 模糊画面** | `mid` | `14~60 天` | 输出写入时备好的 **`模糊画面` `mid`**（缺省时回退 `echo` / `maskWhen(hook)+fuzzyWhen`）；用 `0~14 天 / 14~60 天 / 60 天+` 阶梯无缝衔接 |
| **阶 2 · 只剩余韵** | `echo` | `60 天+` | 输出写入时备好的 **`只剩余韵` `echo`**（缺省时回退 `mid` / `maskWhen(hook)+fuzzyWhen`）；非 `sticky` 条目若 `effDays >= 180` 且正文未含类似表述，在末尾轻声补一句「`，具体怎么说的有点记不清了`」 |

3. **时间词剥离保护（`maskWhen`）、追问回清（`asks` 回退）与预取防重**：
   - `maskWhen` 采用最长优先匹配清除过时日期与相对时间词（防止「这周末」删剩「末」），且仅在分句句首清理 `现在 / 刚刚 / 马上`（不会误伤「一直活到现在」）。
   - 一条余温在本会话的 `forever_search` 里只对命中的 **前 3 条（`hits.slice(0, 3)`）** 调用 `ledger.bumpAsk(sid, id)` 计 `+1` 并进行强度加固；同时**后台预取 `computePrefetch` 每次递出余温时也会按本轮 ID 去重调用 `ledger.bumpAsk`**（防止先以余韵浮现后、主人追问第一次还是同档模糊）。计数在**下一次展示**时生效：`shapeEpisode` 用 `idx = max(0, idx - boost)` 把它退回 `mid` 甚至 `exact`，实现「第一次问只给模糊画面 → 追问就全部想起来」。计数只在该会话内存里，换会话或插件重载清零；全局 `hits` 不参与回退，否则新会话会继承别人的追问。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">5.3 艾宾浩斯遗忘曲线与当天择优覆盖（overwrite）</h3>
<br/>

- **艾宾浩斯衰减数学模型（[`lib/decay.js`](../../lib/decay.js)）**：
  - 基准半衰期 `S0 = 14 天`（`l3HalfLifeDays`，范围 `1..365`），初始强度 $S = S_0 \cdot (1 + \max(0, \text{hits}))^{1.2}$。
  - 可检索度：$R(t) = \exp\!\left(-\frac{\text{days}}{\max(0.5,\, S \cdot \text{decayMul})}\right)$（`days` 从 `lastTouchedAt` 起算，`sticky === true` 强制返回 $R = 1$；其中新写入条目的 `decayMul` 恒为 `1`，仅 2026-11-06 前遗留的 `track === 'milestone'` 历史条目取 `decayMul = 4`）。
  - 检索命中强化遵循「间隔效应」（越快忘掉时被重新提起，增强幅度越大）：

    $$S_{\text{next}} = S \cdot \left(1 + \beta \cdot (1 - r)\left(1 + \frac{\ln(1 + \text{hits})}{8}\right)\right), \quad \beta = \text{l3Boost} = 0.8$$

  - **淡化判定、脱节钩子巡检与检索预取双通道**：
    - 当 `!sticky && r < l3FadeThreshold (0.12)` 时标记为 `dim`；自 2026-11-09 起 `dim` **不再拦截当下注入**，而是服务于 **`forever_stats`、`findOrphans`（`/api/forever/orphans`，扫描已淡化 `dim` 且未转存 `consolidatedAt`、无 `refs` 或引用皮层路径缺失的脱节钩子）**与健康页统计；而心跳 `pickTopic` **专门排除已 `dim` 的条目**，只从未淡尽的 `!dim && fade < r < 3*fade` 里捞起快淡掉的话题。若需更正过期钩子文案，由梦境 `stale-episode` 产出提案并经 `Store.applyEpisodeProposal`（在 L3 锁内校验 `expectVersion`）追加版本。
    - **L3 预取与 `forever_search`**：后台预取 `matchEpisodes`（[`lib/prefetch.js`](../../lib/prefetch.js)）仅扫描未收工余温，先剥除设置里的人名与高频对话虚词 `DIALOGUE_STOP`，按查询串上的**非重叠命中区间块**打分（`<4` 字 `1` 分、`>=4` 字 `2` 分，防相邻 bigram 重叠双计；命中同义概念连说补 `+1`、同义扩展 `+0.6`，总分 `>= 2` 取 `1` 条），并在开启向量时从按会话隔离的 **`semanticSlots`（`2 分钟 TTL`）** 并入上一轮异步语义候选（最多 `+1` 条）；主动 `forever_search`（L3）则过滤 `isLive` 钩子，横跨 `hook / mid / echo / gist / tags / refs` **6 字段**按整串 `+10` / 原词 `+1` / 扩展 `+0.6` 计分，输出含 `at` 写入锚点与 `note`/`when` 双时间标签，并对 Top 3 触发回清与巩固加固。
- **`forever_encode` 当天余温择优覆盖（`overwrite`，[`lib/tools.js`](../../lib/tools.js)）**：
  - **严格遵循一天最多一条**：若当天已经写过 `moment`，再次调用 `forever_encode(zone: 'moment')` 且未带 `overwrite: true` 时，工具不会再追加第二条或拼接流水账，而是直接返回 `{ ok: false, needsChoice: true, existing, proposed }`，把旧句和新句并排摆在模型面前比较。
  - 模型确认新的一句更值得留并传入 `overwrite: true` 后，工具会顺着原条 `id` 调用 `reinforceEpisode`（`version + 1`），**显式覆盖 `hook`、`mid`、`echo`，并清空旧的 `gist` 与未传新值的 `validUntil`**（防止 14 天后冒出上午被弃掉那句话的模糊画面），同时保留原有 `sticky` 标记。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">5.4 海马体暗房界面与关键参数总表</h3>
<br/>

- **暗房双视图舞台（`client.js` `EpisodePane`）**：
  - **`回忆余温`（默认激活 · 35mm 底片翻卡）**：每条余温渲染为带真实齿孔编号（`EXP #NN · YYYY.MM.DD`）的微斜胶片拍立得，通过 `/api/forever/assets/lxgw-wenkai.ttf` 离线提供 `LXGW WenKai Local` 手写字体，正文叠双层雾斑并随鼠标探照灯（`--mx / --my`）局部照亮当前模糊文本；**单击或键盘 `Enter` / `Space` 直接 3D 翻面（`Escape` 翻回正面）**（翻转状态由 React `Set` 保持，不受 15 秒轮询重置）显示磁盘中毫发无损的原话 `ORIGINAL`、版本与可检索度，带 `复制原文` 与 `↻ 全部翻回` 按钮；`sticky` 条目只读显示 `· 誓言`（界面故意不提供直接拨动誓言的开关）。
  - **互斥检索切换（`✦ 追忆`）**：默认只搜当前正面展示的模糊文本 `spoken`；点亮 `✦ 追忆` 后改为直搜磁盘原文 `hook`，命中背面原话的胶片会在正面亮起 `✦ 追忆命中` 提示。
  - **`当下便签`（铁夹悬丝墙）**：顶部实况条实时打印这一轮注入的 `# 当下` 原文，下面按 4 小时寿命进度轨列出每枚悬丝便签的状态（`在注入` / `可注入` / `已退场`）。

- **海马体核心参数与工具摘要**：

| 项 | 默认值 / 作用域 | 说明 |
| :--- | :--- | :--- |
| `personBudget` | `900` 字符（`100..10000`） | 动态上下文 `forever-person`（`order: 880`）的当下注入预算上限 |
| `l3HalfLifeDays` | `14` 天（`1~365`） | 艾宾浩斯记忆检索强度基线 $S_0$ |
| `l3Boost` | `0.8`（`0~3`） | 检索命中时的间隔强化系数 $\beta$ |
| `l3FadeThreshold` | `0.12`（`0.01~0.9`） | 判定 `dim` 濒淡的检索度阈值 |
| `fuzzEnabled` | `true` | 开启/关闭余温 `moment` 投影模糊化；关闭时始终显示清晰文本 |
| `vectorL3` | `true` | 向量总开关开启时，同步把 L3 情景钩子纳入异步语义索引与预取槽位（`MIN_SCORE.l3 = 0.50`） |
| `forever_encode` | 常驻工具 | 写 `present`（支持 `until` / `replaces`）或 `moment`（≤60 字、同天支持 `overwrite`、`mid`/`echo`、仅余温支持 `sticky`，禁止对余温使用 `replaces`） |

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./05-white-matter.md">← 上一页：04 白质</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./07-cortex.md">下一页：06 皮层 →</a>
</p>
