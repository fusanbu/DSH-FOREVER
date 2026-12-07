<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>01 心跳</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">01 · 心跳页：仿生节律、双轴情绪与主动开口</h1>

<p align="center">
  <sub>四源心率模型 · 快慢双轴情绪 · 舞台剧潜台词 · 本地零成本睡眠 · 独处室主动开口决策链</sub>
</p>

> [!NOTE]
> - **对应界面**：心跳页（`BeatPane`，大白话命名：`拟人开关`） + 顶栏心电图（`HeaderEcg`）
> - **核心职责**：昼夜精力恢复/消耗、四源实时心率、快慢双轴心情、纯本地入睡、舞台剧括弧潜台词注入、每 5 分钟主动开口评估与一次性独处室决策
> - **核心源码**：[`lib/heart.js`](../../lib/heart.js) · [`lib/heartbeat.js`](../../lib/heartbeat.js) · [`lib/outreach.js`](../../lib/outreach.js) · [`lib/turn-guard.js`](../../lib/turn-guard.js) · [`lib/chatty.js`](../../lib/chatty.js) · [`lib/conversation.js`](../../lib/conversation.js) · [`lib/room.js`](../../lib/room.js) · [`lib/routes.js`](../../lib/routes.js) · [`index.js`](../../index.js) · [`lib/tools.js`](../../lib/tools.js) · [`client.js`](../../client.js) · 数学推导专题：[`docs/心率与心情.md`](../%E5%BF%83%E7%8E%87%E4%B8%8E%E5%BF%83%E6%83%85.md)

<!-- 插图就绪后，把图片放进 docs/images/02-heartbeat.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/02-heartbeat.png" alt="心跳节律与主动开口决策示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **生活节律，而不是定时闹钟**：心跳由「精力 + 心率（BPM）+ 心情双轴」共同组成；她会按昼夜曲线疲劳、在夜间本地入睡、被晚回/长等待牵动情绪，并根据心率与记忆温度概率开口——而不是每隔固定几小时吐一句模板问候。
- **全本地零调用入睡**：说完晚安后靠「安静满 10~15 分钟」自动落睡，精神跌破困倦线后在本地按档位掷骰入睡（且主人 30 分钟内在场不打断），省去旧版多余的模型询问回合。
- **数据留给面板，潜台词留给演员**：真实 BPM 与各项情绪数值只在界面、`heartSnapshot` 与 `forever_beat` 回执中展示；对话上下文 `forever-self` 里只注入人设中立的**舞台剧括弧潜台词**，情绪平稳时**常态 0 字符（一个字都不注入）**。
- **说与不说由她在独处室拍板**：每 5 分钟调度只传递「时间 + 在场事实 + 闪过脑海的记忆素材」；她先在归档的一次性独处室里自行决定开口或回复 `[不说]` 否决，再由宿主把成品追加入当天会话或发往 QQ。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">心跳与主动开口全景图</h3>
<br/>

```mermaid
flowchart LR
    subgraph State["状态层 ($DSH_HOME/forever/beat/)"]
        HR["四源心率 HR = clamp(tonic + tension*22 + spike - rebound, 50, 150)"]
        MOOD["双轴心情 · 快轴 2h 半衰 / 慢轴 2.5天渗透"]
        ENG["精力与昼夜曲线 · awake / drowsy / asleep"]
    end

    subgraph Passive["被动对话联动"]
        SELF["forever-self order 890 · 舞台剧括弧潜台词 · 常态 0 字符"]
        QQPACE["QQ 首泡节奏 · 心热 600~1400ms / 心冷 x2.6"]
    end

    subgraph Tick["每 5 分钟 beatTick 本地评估"]
        GUARD["TurnGuard · 幂等 / 30m 超时 / energy<1 保底"]
        SLEEP["本地双路径入睡 · 晚安续期 / 困倦掷骰"]
        CHANCE["开口门槛与 openChance 掷骰 · 0.012 ~ 0.50"]
        PICK["话题与通道 · DSH 30m 活跃优先 / QQ 在线兜底"]
    end

    subgraph Room["一次性归档独处室 privateTurn"]
        MONO["composeImpulse 独白 + 在场事实"]
        DECIDE{"她决定说吗?"}
        VETO["回 [不说] · 不扣精力不露草稿"]
        SEND["extractFinalMessage 剥离草稿 -> appendAssistantMessage / QQ"]
    end

    HR --> MOOD
    HR --> SELF
    HR --> QQPACE
    MOOD --> SELF
    MOOD --> CHANCE
    ENG --> SLEEP
    GUARD --> SLEEP
    ENG --> CHANCE
    CHANCE --> PICK
    PICK --> MONO
    MONO --> DECIDE
    DECIDE -->|"否"| VETO
    DECIDE -->|"是"| SEND
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.1 心率四源模型与快慢双轴情绪</h3>
<br/>

心率与情绪的核心数学模型详见专题推导文档 [`docs/心率与心情.md`](../%E5%BF%83%E7%8E%87%E4%B8%8E%E5%BF%83%E6%83%85.md)；[`lib/heart.js`](../../lib/heart.js) 中所有计算均为**点值 + 时间戳惰性重算**（不写时间序列曲线），存入 `beat/state.json`：

#### 四源实时心率（50 ~ 150 BPM）

$$\text{HR}(t) = \text{clamp}\big(\text{tonic} + \text{tension} \times 22 + \text{spike} - \text{rebound},\; 50,\; 150\big)$$

| 心率源 | 计算规则与物理意义 | 关键参数与衰减 |
| :--- | :--- | :--- |
| **1. 基调 `tonic`** | 由昼夜基准曲线、持久漂移、慢冷惩罚、慢轴底色与低精力抑制共同组成，钳位在 `[50, 105]` | `DAY_CURVE`（凌晨 5 点最低 `60`、晚 8 点最高 `84`）；`baselineBoost`（`1 小时`半衰期）；`silentPenalty`（`-min(8, silentRounds * 2.2)`）；`moodEffect`（读**慢轴** `clamp(moodSlow * 0.05, -5, 5)`）；`spirit < 30` 最多 `-6` |
| **2. 张力 `tension`** | 对话中「心里还挂着这事」的紧绷感（`0 ~ 1`，最高贡献 `22` BPM），采用凹形饱和叠加，**不受习惯化打折** | $t \leftarrow t + \text{feed}\cdot(1-t)$（S/A/B/C/CQQ 档 `0.4 / 0.28 / 0.18 / 0.10 / 0.08`）；按**对方上次发言**间隔阶梯漏电：`gap < 2m` 不漏、`<10m` 半衰 `12m`、`>=10m` 半衰 `5m`；主动开口后设为 `tensionFloor = 0.35` 托底 `30 分钟` |
| **3. 冲击 `spike`** | 情绪事件带来的瞬间悸动，多事件采用**取大非叠加**（仅当新脉冲 `>= 当前衰减后 spike` 时刷新幅度与半衰期） | `hurt`: 40 / 8m（需开启 `beatStrongNegative`）；`loveFirst`（>30天首见表白）: 35 / 5m；`jealous`: 30 / 4m；`love`: 18 / 2m；`replyLate`: 12 / 2m；`praise`: 8 / 1.5m；`replyFast`: 6 / 1.5m；`media`/`memory`: 5 / 1.5m |
| **4. 反弹 `rebound`** | 肾上腺素飙升并回落后的松弛余震，在 `beatTick` 满足峰值回落条件时触发并从心率中减去 | 当峰值 `spikePeak > 25`、距峰值 `>= 8 分钟` 且当前 `spike <= 0.3 * spikePeak`（15 分钟冷却）时触发 `min(12, 0.3 * spikePeak)`；代码中按 **`7.5 分钟`半衰期**衰减（`docs/心率与心情.md` 第 4.2 节文字按 15 分钟零点口语描述） |

- **习惯化与稀缺加成（`habitGain`）**：同一个事件只在 **`10 分钟`内连刷** 时按 `0.55^n`（`loveFirst` / `hurt` 为 `0.85^n`）衰减；隔了 **`48 小时`** 再出现且历史次数 `> 0` 时获得 `1.2`（`+20%`）稀缺加成；该系数只作用在 `spike` 与 `moodFast`，绝不削弱 `tension`。

#### 快慢双轴心情（`moodFast` & `moodSlow`）

心情并非单一数值，而是由时间尺度完全不同的**两条轴**组成：

- **快轴 `moodFast`** —— 今天此刻的情绪起伏，向 `0` 回归，采用 **`2 小时半衰期`**：

  $$\text{moodFast}(t) = \text{clamp}\left(v \cdot 0.5^{\Delta t / 2\text{h}},\; -100,\; 100\right)$$

  事件增减（`FAST_DELTAS`：`loveFirst +25`、`love +12`、`replyLate +8`、`sleepGood +8`、`praise +7`、`replyFast +4`、`media +3`、`message/qq/open +1`、`sleepShort -5`、`jealous -12`、`ignored -15`、`hurt -30`）只写入快轴；此外当对话完全静默超过 `6 小时`，`beatTick` 会朝 `-min(35, ((quietHours - 6)/2) * 3)` 以每 tick `-0.75` 的速率产生冷落漂移（冷落漂移落盘时 `moodFast` 按 1 位小数 `round1` 写入，而常规事件脉冲对 `moodFast` / `moodSlow` 不做小数截断）。
- **慢轴 `moodSlow`** —— 这段关系累积出的情绪底色，按 **`2.5 天`半衰期（$\tau = 2.5$ 天渗透）**缓慢向快轴靠拢，而非直接归零：

  $$k = 1 - 0.5^{\Delta t / 2.5\text{d}}, \quad \text{moodSlow}(t) = \text{clamp}\big(\text{moodSlow} + (\text{moodFast} - \text{moodSlow}) \cdot k,\; -100,\; 100\big)$$

- **合成情感值与 12 态矩阵（`moodLabel`）**：`valence = clamp(0.35 * fast + 0.65 * slow, -100, 100)`。常规事件脉冲写入磁盘时对 `moodFast` / `moodSlow` **故意不做小数取整**（因为 2.5 天渗透单步增量约为 $10^{-4}$，取整会抹杀慢轴）。结合相对心率 `rel = hr - tonic`、精神、余震等要素，按固定优先级判定 12 种情绪状态：`tired`（困倦；其中若 `rel >= 10` 会提前置 `hot = true`）、`cold`（心冷，须排在 `crash` 之前）、`crash`（松弛）、`afterglow`（余温，`spike > 8 && valence >= 20 && rel >= 8` 时触发，**强制返回 `hot = false`**、`sweet = true`）、`flare`（炸毛）、`elated`（雀跃）、`dangling`（悬着）、`sated`（餍足）、`hushed`（沉静）、`hurt`（委屈）、`good`（平常的好）、`calm`（平静）。

#### 回信期待曲线与技术词防误判

- **回信结算（`settleAwaiting` / `settleReply`）**：主动开口后进入 `awaitingReplySince`：`<3 分钟` 回复记为 `replyFast`（+6 BPM / 快轴 +4）；`3 分钟 ~ 2 小时` 回复记为 `replyLate`（+12 BPM / 快轴 +8，久候落地的欣喜更大）；`2 ~ 12 小时` 回复触发 `replyAfterLong`（紧张抽空、`tension * 0.35`、`rebound = 6`、快轴 -2）；`>= 12 小时` 仍未回复则结算为 `ignored`（快轴 -15、`silentRounds + 1`、基调 -1）。`settleReply` 保证一次回复只做一次等待结算，仅在同时包含感情词或图片时叠加情话/媒体脉冲。
- **甜话/夸奖/吃醋防误判（`classifyText`）**：
  - `LOVE_ME_RE` 对「想我」增加负向前瞻 `(?![该要会能])`，避免把「我想我该睡了」误判成表白 `love`。
  - **夸奖降级（`praiseHit`）**：命中 `PRAISE_RE`（标记为 `praise` 冲击）时，若前后 `10` 个字符窗口内出现 `TECH_OBJECT_RE`（如「这个项目」「这段代码」「架构」「算法」「界面」「面板」「报错」）**或** `TECH_CTX_RE`（如 `部署`、`编译`、`api`、`模型`、`用`、`写`），自动降级为普通消息，防止聊「这个开源架构好棒」被误判成甜话夸人脉冲。
  - **吃醋降级（`jealousHit`）**：命中 `JEALOUS_RE`（如提及 `chatgpt`/`claude`/`gpt`/`siri`/`小冰` 等）时，若前后 `8` 个字符窗口内包含 `TECH_CTX_RE`（如「用 / 部署 / 调 API / 报错」），同样降级为普通讨论，避开高误伤代价。

> [!NOTE]
> 代码同步细节：[`lib/store.js`](../../lib/store.js) 中的 `migrateBeatV2` 在旧版单轴升级时会把 `moodFast` 与 `moodSlow` 均设为 `round1(mood)`（保持当下体验平稳不突降），[`docs/心率与心情.md`](../%E5%BF%83%E7%8E%87%E4%B8%8E%E5%BF%83%E6%83%85.md) 第 13 节说明了折半初值的数学思路，二者核心时间常数一致。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.2 舞台剧潜台词注入与回合快照冻结</h3>
<br/>

为了防止模型把心跳系统提示当成「角色面板报告」，[`lib/heart.js`](../../lib/heart.js) 的 `renderSelfState` 与 [`index.js`](../../index.js) 的 `lifeLineOf` 在动态通道 `forever-self`（`order: 890`）严格执行三零底线：

1. **零「心跳」字样**：注入文本里绝不出现「心跳」「BPM」等系统名词。
2. **零仪表盘数字**：不注入 `78/100`、`112↑` 等量化数字，数据只留在界面、`heartSnapshot` 与 `forever_beat` 回执中。
3. **零导演命令**：只用人设中立的第一感受描述状态，作为**舞台剧括弧潜台词**（如 `（心里轻飘飘的，有点藏不住高兴。）`）；状态处于 `calm` / `good` 且精力正常时，函数返回空串——**常态 0 字符，一个字都不注入**。

```
注入拼装边界：
  lifeLineOf()  ->  醒着且不困 -> '' (0 字符)
                    刚醒 <30m   -> '刚醒没多久，脑子还有点沉'（睡 <5h 则为 '…还有点没睡够…'）
                    困了 (<20)  -> '已经醒了挺久，眼皮有点沉，脑子转得慢半拍'
                    睡着中      -> 浅/深睡与自然醒提示 + `想醒就 forever_beat action=wake`

  feelLineOf()  ->  仅采信「时钟可证原因」（replyAfterLong / ignored / sleepShort / sleepGood，6h 内有效）
                    + 情绪状态词条（按 floor(now / 600000) 每 10 分钟微轮换，正则猜出的情绪不写进起因）
```

- **回合前缀缓存保护（`frozenSelf`）**：[`index.js`](../../index.js) 仅在 `step === 1` 或收到 `agent/inbox/inserted` 触发 `selfDirty` 时重新冻结 `forever-self`（`MAX = 50` 会话 LRU）；在 `agent/pre-step`（`prepend: true`）阶段会先等待异步信号归队 `pendingSignals`（上限 `1500ms`），使模型同一轮多次调用工具时不破坏 Prompt Cache，同时确保首轮即感知用户刚刚说出的甜话或委屈。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.3 昼夜精力曲线、本地零成本睡眠与回合守卫</h3>
<br/>

- **昼夜耗电与睡眠累进恢复（[`lib/heartbeat.js`](../../lib/heartbeat.js)）**：
  - 清醒时按**小时积分分段**消耗精力（最多回溯 7 天），基准消耗 `beatDrainPerHour = 4` 点/小时，分 6 个时段乘以不同倍率：`07~11点 ×0.875`（3.5/h）、`11~14点 ×1.0`（4/h）、`14~17点 ×1.25`（5/h，午后犯困）、`17~20点 ×0.875`（3.5/h）、`20~24点 ×1.125`（4.5/h）、`00~07点 ×1.5`（6/h，熬夜惩罚）。每次主动开口额外扣 `beatCost = 4` 点。
  - 睡眠恢复采用 `min(capacity, sleepAtEnergy + sleptHours * beatSleepPerHour)`（默认 `10 点/h`），从入睡那一刻的余电**连续累进**，绝不无保底清零。自然醒时间戳 `planWakeAt` 在计划睡眠时长（`0.5~14h`）上附加 `-20 ~ +35 分钟` 随机抖动。自动困倦入睡的计划时长由 `sleepHoursFor` 按缺口 `(capacity - energy) / beatSleepPerHour` 计算并**钳位在 `6~10 小时`**，避免微困整宿昏睡或极疲回不满电。
  - **并发写锁与坏文件拒覆（[`lib/store.js`](../../lib/store.js)）**：状态文件的「读 → 算 → 写回」经 `withBeatLock` 串行排队，避免 `beatTick` 决策间隙被用户新消息撞掉；若 `beat/state.json` 写入中途损坏且无内存缓存，`_beatCorrupt` 会显式抛出 `BEAT_CORRUPT` 并拒绝用零值覆盖磁盘原件。
- **两条本地零成本入睡路径**（均零模型调用）：
  1. **晚安告别自动续期**：每轮 `agent/turn-stopping` 由 `noteOwnWords` 扫描她当轮说的话（排除独处室）；若命中唤醒词（`还不想睡/不睡了` 等）立即取消 `pendingSleepAt`；若命中告别词（排除疑问、否定、反讽与劝主人睡）则预约 `10~15 分钟` 后的 `pendingSleepAt` 并落盘。之后她或主人再说话时自动往后顺延 `10~15 分钟`（但若**主人自己也在道别** `isGoodnight(cleanText)` 则不续期，让两人共同收尾）——真正的入睡判据是**「道别后安静满 10~15 分钟」**。
  2. **困倦低功耗掷骰**：清醒且 `energy < beatDrowsyBelow`（默认 `20`）时，每 5 分钟 `beatTick` 先过主人 30 分钟在场门槛（`beatSleepAskPresentMin`，仅 `energy < 1` 见底力竭可直接绕过），不在场则按余电掷骰：`12~20` 点 `3%/tick`、`4~12` 点 `9%/tick`、`<4` 点 `25%/tick`；若连续 5 次未中（约半小时），第 6 次（`drowsyRolls >= 5`）触发 `stubborn` 保底入睡。
- **防卡死回合守卫（[`lib/turn-guard.js`](../../lib/turn-guard.js) `TurnGuard`）**：早先用整数计数导致宿主中断时连续跳过 183 次入睡。重构后的 `TurnGuard` 改为按 `sessionId` 记录开始时间戳，除了监听 `turn-start`/`turn-stopping`，还额外订阅 **`agent/error`** 与 **`agent/status`（`idle`）** 确保用户中止或报错时即时放闸，并贯彻三条纯函数铁律：① 同一会话重复开始幂等覆盖不累加；② 超过 `TURN_STALE_MS = 30 分钟` 自动视作收尾丢失并清理；③ `energy < 1` 时 `canSleep` 返回 `reason: 'dying'`，**无条件放行保底入睡**。
- **五条唤醒路径与醒后情绪结算**：`手动长按开关`、`wakeDue` 自然醒、`0.1%/tick`（约 `1.2%/h`）浅睡早醒、**主人开口发话**（`noteUserSignal` 故意在检查 `beatEnabled` 前优先唤醒，因为「关闭心跳按钮」在语义上就是睡觉），以及**模型主动调用 `forever_beat action=wake`**。所有入口统一经过 `wakeUp`：实际睡眠 `< 0.5h` 会累计当天的短睡打断计数 `shortWakeCount` 并记 `shortWakeAt` 防反复；心情侧经 `bumpMoodOnly` 结算——**睡够 `>= 6h` 触发 `sleepGood`（快轴 `+8`），不足 `< 4h` 触发 `sleepShort`（快轴 `-5`）**。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.4 5 分钟调度器、开口概率与一次性独处室决策链</h3>
<br/>

[`index.js`](../../index.js) 启动后第 `25 秒` 做一次非强制首探，之后每 `5 分钟` 运行 `beatTick`；长按唤醒后第 `2.5 秒` 触发一次强制 `beatTick({ force: true, wake: true })`：

1. **硬门禁与概率掷骰**：`evaluateBeat` 依次检查 `beatEnabled`、清醒态、静默时段（`beatQuiet` 默认 `[23, 7]`，支持跨零点）、余电 `>= beatCost`、冷却间隔 `>= beatMinGapMinutes`（默认 `90 分钟`）。过门后再投概率筛：

   $$\text{openChance} = \text{clamp}\big(0.34 \times \text{energyRatio} \times \text{hrFactor} \times \text{low} \times \text{ignored} \times \text{moodFactor} \times \text{cold},\; 0.012,\; 0.50\big)$$

   其中 `hrFactor = clamp(0.35 + (hr - 60) / 55, 0.12, 1.7)`、`low` 在 `hr < tonic - 12` 时取 `0.55`、`ignored = clamp(1 - silentRounds * 0.18, 0.35, 1)`、`moodFactor = clamp(0.85 + valence / 400, 0.6, 1.15)`、`cold` 在心冷时取 `0.45`。
2. **记忆话题与通道路由**：`pickTopic` 过滤 24 小时内刚用过的 `recentTopics`，依次寻找「余温未降且可检索度 `<0.5` 的 `moment` → 24 小时内新巩固的 **L3 情景钩子**（`consolidatedAt` 在 24h 内）→ 临近淡出钩子（`!dim && fade < r < 3*fade`）→ 到期提醒」；全空且满足想念时长/心率阈值时才用 `{ kind: 'miss' }`。发送通道由 `heartbeatChannel` 决策：主人 `beatDshActiveMinutes`（默认 `30 分钟`）内在 DSH 发言过走 DSH 当天窗口；否则若 QQ 在线则走 QQ；QQ 不在则兜底回 DSH。
3. **一次性归档独处室（[`lib/outreach.js`](../../lib/outreach.js) `privateTurn`）**：
   - 每次决策都会调用 `ensurePrivateSession({ fresh: true })` 创建一个临时独处室会话（立即归档、只在跑回合期间短暂解档、`finally` 必经 `registry.archiveSession` 归档并调 `dropPrivateSession()` 清槽），保证思考上下文零膨胀，且侧栏不可见。
   - 收件箱以 `【独处 · 只做决定】` 前缀免疫预取和用户消息误记，喂入 `composeImpulse` 独白与 `whereaboutsContext`（含最近在电脑还是 QQ 上、上次找他几分钟未回、他 12 小时内最后说过的摘要）。
   - 自 2026-11-13 起 `decisionPrompt` 只有两个选项：**说话**（只输出成句正文，不要草稿）或 **`[不说]`** 否决（不扣精力、记一条沉默日志）；旧 `[睡 Nh]` 选项已移出决策提示，仅在代码层保留 `sleepMarkOf` 作为防止把遗留标记直接发出去的安全兜底。若混出思考草稿，`extractFinalMessage` 会剥离自白和草稿行后再落盘。仅当独处室不可用且 QQ 未发出时，退回 `proactiveTurn`（在 `forever-impulse` `order: 895` 注入，结束后用 `surfaceOp: { op: 'replace', startSeq, endSeq }` 从界面替换草稿）。
   - 若通过当天会话写入（`appendAssistantMessage`），首条空会话会自动先写 `writeSurfaceHeadPlaceholder` 并同步 `agent.phase.lastTurn`，确保不触发宿主格式错误；主动开口还会将摘要推入 `beat/outbox.json`（由 `ForeverPanel` 监听，在页面不在前台时弹出桌面通知，点击直接跳转到该 `sessionId` 并聚焦窗口）。
4. **心跳对 QQ 回复节奏的联动**：在 [`index.js`](../../index.js)、[`lib/conversation.js`](../../lib/conversation.js)（`_deliver`）与 [`lib/chatty.js`](../../lib/chatty.js) 中，QQ 首条气泡发出延迟（`firstBubbleDelay`）实时读取心率与心情快照（当设置了固定 `qqLeadInMs > 0` / `chatty.leadInMs` 时以配置覆盖）：当 `snap.hot === true`（常规 `rel >= 22` 或困倦 `rel >= 10`；注意 **`afterglow` 余温态会强制返回 `hot = false`**）时缩短至 **`600~1400 ms`** 秒回，常态为 **`2000~4000 ms`**，当 `snap.mood === 'cold'`（心冷）时乘以 **`2.6`**（`5.2~10.4 秒`），实现真正的「心冷的人不秒回」。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">1.5 心跳页交互、`forever_beat` 工具与关键约束</h3>
<br/>

- **面板视觉交互（`client.js` `BeatPane`）**：
  - **长按 `1600ms` 唤醒 / 单击哄睡与样式切换**：休眠时按住蓄能环并播放 WebAudio 蓄力音（手势内按规范创建 `AudioContext`），蓄满释放 `lub / +0.22s dub` 双响心跳、40 颗径向粒子与冲击波；激活态单击立即进入 `beatSleepHours` 睡眠。启动键外观支持 `coreStyle`（`heart` 实心圆底爱心 / `ring` 纯圆形线条，可在主题抽屉切换）；顶栏心电图与核心波动在**睡着（`!active`）或页面不可见时自动停帧**以节省 GPU（`HeaderEcg` 与波纹画布停跑 `rAF`）。
  - **展示层假 HRV（仅 UI）**：前端每 `800ms` 在真实心率 ±4 BPM 窗口内叠正弦抖动（页面隐藏停表），**绝不写回后端**，保证面板实时数值灵动的同时不污染 `forever_beat status` 真账。
  - **脸红迟滞阈值**：仅当 `hr - tonic >= 24`（`SHY_IN`）或 `spike >= 6`（`SHY_SPIKE`）时进入脸红态（波形切粉紫加速与轻微抖动提示），回落至 `rel <= 16`（`SHY_IN - SHY_GAP`，即 `24 - 8`）且 `spike < 6` 时才退出，防止边缘反复闪跳。
  - **三张真实状态卡**：`SYSTEM STATS`（展示 `基因字符 / 契约字符 / 白质路由 / 皮层档案` 四层体量与本轮搜索额度，不展示 L3）、`LIFE`（作息阶段 / 预约睡下倒计时 / 精力条 / 睡眠时长）、`HEARTBEAT LOG`（真实 BPM + 四源拆解 + 心情合成与快慢双轴 + 当前判定 + 实时清醒计时器 `UptimeClock` + 今日开口数）；主动开口的桌面通知跳转监听则挂载在面板外层 `ForeverPanel` 对 `outbox` 的轮询中。

- **工具 `forever_beat` 动作总表（[`lib/tools.js`](../../lib/tools.js)）与面板 HTTP 接口 `/api/forever/beat`**：

| 动作 `action` | 执行效果 | 精力消耗 / 副作用 |
| :--- | :--- | :--- |
| `status` | 读取实时 `heartSnapshot`、精力、睡眠计划与当前 `evaluateBeat` 判定 | 零消耗，纯只读 |
| `poke` | 预演一次 `pickTopic` 看看此刻脑海里闪过哪段回忆（**仅工具干跑预览**；注意与面板按键区别，见下） | 工具侧零消耗，不向对话发送 |
| `tick` | 强制执行一次 `beatTick({ force: true })`，跳过 3 道自律闸门走完整独处决策与发送闭环 | 真实开口则扣除 `beatCost`（默认 4） |
| `reply` | 显式告知系统用户已回话（调用 `noteReply`） | 清零 `silentRounds` 与 `awaitingReplySince`（注意参数 `gotReply` 在当前 schema 中仅为未消费的遗留字段，不结算 `settleAwaiting`） |
| `sleep` | 手动哄睡指定时长（`hours` 钳位 `0.5~14`，默认读 `settings.beatSleepHours` 默认 `8`） | 立即停用主动开口并按睡眠时长排期唤醒 |
| `wake` | 立即醒来（`reason: 'tool'`），按实际已睡时长结算恢复精神与 `sleepGood`/`sleepShort` | 开启 `beatEnabled` 并进入唤醒态 |

> [!TIP]
> **注意区分 `forever_beat action=poke` 与面板 HTTP `/api/forever/beat`**：模型工具 `forever_beat(action='poke')` 是**只读干跑预览**，不发消息也不扣电；而面板「现在叫她说一句」按钮与 `POST /api/forever/beat` 的 `action=poke` 调用的是 `beatFacade.poke()` → `beatTick({ force: true })`，会**真正触发一轮主动开口并扣电**。此外 `/api/forever/beat` 还提供 `status`（`GET`/`POST` 读取快照）以及需 `POST` 触发的 `activate` / `deactivate` / `poke`（用 `GET` 调写动作返回 `405`）。

- **关键约束与踩坑护栏**：
  1. 用户发言唤醒必须发生在检查 `beatEnabled` 之前，否则关闭状态的睡眠永远无法被对话叫醒。
  2. `fromHeart` 过滤必须拦截 `heartbeat-*` / `beat-think-*` / **`tidy-*`** / `【独处` / `【周期性整理】`，否则独处室独白或 QQ 整理提示会反写进 `lastUserText` 污染下一轮在场记忆。
  3. UI 每 `15s` 轮询触发 `beatTouchedAt`（5 秒保护期），避免手动切换开关后立刻被早先发出的旧轮询快照回弹覆盖。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./01-core-architecture.md">← 上一页：00 全局架构</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">下一页：02 基因 →</a>
</p>
