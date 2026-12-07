<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>07 梦境</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">07 · 梦境页：闭馆巡检、7+2 巡检与提案终审闭环</h1>

<p align="center">
  <sub>零后台偷跑排期 · 海的梦 7 大检测器 + 2 项 L1 契约提醒 · 人的梦草稿箱 · 成品提案与版本锚终审落盘</sub>
</p>

> [!NOTE]
> - **对应界面**：梦境页（`DraftPane`，大白话命名：`做梦复盘`；导航角标聚合待审草稿 + 提案 + 工坊技能总数）
> - **核心职责**：把周期性「自我巡检（海的梦）」与用户随手「存进记忆（人的梦）」统一收拢为先产成品提案、再由人点头由宿主落盘的零静默污染写链
> - **核心源码**：[`lib/dream.js`](../../lib/dream.js) · [`lib/dream-schedule.js`](../../lib/dream-schedule.js) · [`lib/dream-report.js`](../../lib/dream-report.js) · [`lib/inbox.js`](../../lib/inbox.js) · [`lib/proposals.js`](../../lib/proposals.js) · [`lib/store.js`](../../lib/store.js) · [`lib/tools.js`](../../lib/tools.js) · [`lib/tool-gate.js`](../../lib/tool-gate.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/08-dream.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/08-dream.png" alt="梦境双传送门与提案终审闭环示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **自动揪出时间久了悄悄腐烂的静默错误**：跨层陈旧相对时间、撞词静默失效、文档内容重复、档案引用的插件工具或源码名失效、L1 与功能正文相互打架……都能在闭馆巡检时一次扫清。
- **记忆提案只能由模型递件，绝不能私自偷改记忆库**：在记忆整理链路（`forever_dream` 与 `forever_inbox`）里**没有让模型直接 `apply` 提案的通道**——不论来源是巡检还是草稿箱，模型写完的「成品正文/改法」只能变成提案挂进云团卡片，由人点「确定」才由宿主一字不差直接写入磁盘。（工坊技能页的 `forever_skill adopt` 属于独立的技能包落盘出口，需显式传入 `confirm: true` 并在覆盖同名技能前 `.bak` 备份，详见 [06 · 皮层页](07-cortex.md)。）
- **绝不错杀被并发改过的新版本**：更新、打补丁、换词、合并与删档提案均支持锚定目标的 `updatedAt` 或 `version`；只要确认瞬间发现磁盘版本已被改过，整条提案立即判 `stale` 作废，绝不用旧提案盖掉新内容。
- **每场梦都有账可查**：扫了什么、每个检测器跑了多少条/耗时多少、提了哪几条、为什么跳过另外几条，全部追加落盘在 `dreams/YYYY-MM-DD.jsonl`。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">梦境双入口与提案终审闭环图</h3>
<br/>

```mermaid
flowchart LR
    subgraph Sea["海的梦 · 周期闭馆巡检"]
        SCHED["dreamDueAt · 到点且 >=5篇 -> 注入 forever-dream order 209"] -->|"按需挂载 forever_dream 24h"| SCAN["scanDreams · 7 大检测器 + 2 项 L1 提醒 + ledger"]
        SCAN --> DLOG["dreams/YYYY-MM-DD.jsonl · 扫描/关联/跳过账本"]
        SCAN -->|"forever_dream propose + 强制 evidence"| PROP["proposals/YYYY-MM-DD.jsonl · op=settle 防误折叠"]
    end

    subgraph Human["人的梦 · 回合草稿箱"]
        TAIL["回合下方 存进记忆 · 3 种 intent"] --> INBOX["inbox/YYYY-MM-DD.jsonl · 0 注入 0 预算"]
        INBOX -->|"按需挂载 forever_inbox 24h"| IPROP["forever_inbox propose + 强制 draftIds"]
        IPROP --> PROP
    end

    subgraph Gate["唯一写入闭环 · 人工终审"]
        PROP --> UI["DraftPane 审阅成品 · 超 240字可展开全文"]
        UI -->|"确定 -> POST proposals/apply"| ANCHOR{"版本锚校验 updatedAt / version?"}
        ANCHOR -->|"过期 / 同名冲突"| STALE["标 stale 拒绝落盘"]
        ANCHOR -->|"一致"| APPLY["宿主直接施工 7 类动作 -> 按需重建 L2 -> 清搜索回放缓存"]
        UI -->|"取消 -> POST proposals/reject"| REJ["标 rejected 保留原草稿"]
    end
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">7.1 闭馆做梦排期与按需唤醒（零后台偷跑）</h3>
<br/>

FOREVER **坚决不允许宿主私自在后台单独拉起模型做梦**（那样会直接破坏单一写者与人为终审铁律）。[`lib/dream-schedule.js`](../../lib/dream-schedule.js) 只在加载磁盘层（`loadDiskLayers`，跟随每 5 秒检查的 `diskCache` 脏失效周期）时纯本地计算一个布尔信号 `dreamDueAt`：

1. **四道触发门槛**：① `dreamEnabled === true`（默认关闭，需手动开启）；② `cortex/` 下非归档 `.md` 档案 `>= 5` 篇（防止新装空库误提醒）；③ 距上次入梦 `>= dreamEveryDays`（默认 `7` 天，可调 `1..90`）；④ 当前时钟已过当天的 `dreamAtHour` 点（默认凌晨 `4` 点闭馆时段，`0..23`）。
2. **到点才付钱的说明书**：只有满足四门槛时，[`index.js`](../../index.js) 才会在静态区 `forever-dream`（`order: 209`）写入 `# 该做梦了` 简明流程（含只做 3~5 条高价值提案、不许直接改库、可读报告）；平时不到点或做梦完成后下次刷新自动清空为 `0 字符`。
3. **按需工具门控（[`lib/tool-gate.js`](../../lib/tool-gate.js)）**：`forever_dream` 与 `forever_inbox` 均设为 **`24 小时`** TTL，`forever_skill` 为 **`60 分钟`** TTL；当 `dueDream === true`、草稿箱 `drafts > 0` 或用户在对话中提到 `做梦` / `闭馆` / `整理记忆` / `草稿` / `存进记忆` 等触发词时立即动态挂载，并通过 `forever-gate`（`order: 885`）提醒模型（绝不为省几百字符而撤掉任何日常读写记忆的工具）；系统排期期限 `until` 与用户主动唤出期限 `userUntil` 严格分离，不会互相冲掉。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">7.2 7 大检测器 + 2 项 L1 契约提醒与审计账本</h3>
<br/>

[`lib/dream.js`](../../lib/dream.js) 将「**检测**」与「**判断**」彻底拆开：检测器只给客观线索和证据、不做任何改动建议；每个检测器跑在独立 `try/catch` 中互不连坐，并在 [`lib/dream-report.js`](../../lib/dream-report.js) 生成的 `dreams/YYYY-MM-DD.jsonl` 里逐项写入 `{ detector, scanned, found, ms, failed? }` 审计流水——从而把「真的扫了 0 问题」与「检测器根本没跑」清晰区分开：

| 检测器 | 扫的对象与真实问题 | 精确判定算法与冷启动/降噪护栏 |
| :--- | :--- | :--- |
| **`stale-episode`** | L3 当下便签中的过时相对时间（「明天」「下周」隔两天就是错的） | 仅扫未关闭且 `zone !== 'moment'` 的条目；要求写入超过 `minAgeDays = 1` 天且正则匹配 `REL_TIME`（跳过余温以免误伤回忆氛围），按滞留天数降序排列 |
| **`dead-route`** | 白质触发词存在但长期一次都未被搜索撞中 | **冷启动保护**：仅当 `usage` 账本已覆盖 **`coverageDays >= 7` 天**（`DEAD_ROUTE_MIN_DAYS`）时才扫描；按目标 `rel` 聚合，全词死掉的档案优先排最前 |
| **`route-conflict`** | 多篇抢同一触发词导致后写者入口静默失效 | 消费 `buildRoutes().conflicts`；按先扫描路径字典序胜出原则列出 `winner` 与被遮蔽的 `losers`（在 `forever_dream` 中为只读线索） |
| **`duplicate-doc`** | 讲同一件事却分散在不同文档造成分裂或漏读 | 忽略归档与已显式建过 `supersedes` 链的文档对；计算 `0.4*trigDice + 0.4*bodyTokenJaccard + 0.2*titleBigramJaccard + (共词? 0.05 : 0)`，`>= 0.12`（`L_DUP_MIN_SCORE`）按高分取前 `15` 对 |
| **`contract-echo`** | L1 契约条目与插件说明书/源码说明重复导致两处脱节 | `tokenize >= 4` 的 L1 条目对比 `CODE_CORPUS_FILES`（25 份插件源码 + README，scan 时强制读最新 `{ fresh: true }`），滑窗重叠 `>= 50%` 上报（前 `10` 条，在 `forever_dream` 为只读，须回 `forever_contract` 处置） |
| **`dead-assertion`** | 曾写对的档案提到已被改名或删除的本插件工具/文件名 | 严守命名空间收窄：`TOOL_TOKEN` 只查**实时注册 `toolNames`**（防注释残留「已删除旧工具」保活），`FILE_TOKEN` 只查 `OWN_FILES` 清单（41 个去重核心文件）并直接调 `existsSync` 问磁盘（前 `20` 篇） |
| **`orphan-hook`** | 仍未转存且挂着 `refs`、但对应档案已被大幅重写导致脱节的 L3 钩子 | 与 `decay.findOrphans`（管濒淡无出处）互补；针对 `refs` 仍指向真实存在的档案，计算 `tokenize` 词交集占钩子比例，`< 8%`（`0.08`）按最低重叠取前 `10` 条 |

> [!NOTE]
> 2026-12-06 起，`scan` 还会多给两条 **L1 契约只读线索巡检（`leads`）**：
> - **可能改口（`scanContractDrift`）**：词元 `>= 4` 的 L1 条目与后来的 L4 档案或未收工钩子词元重叠 `>= 45%`（`minRatio = 0.45`，最多 `5` 条），提示后来的说法可能已经不一样；
> - **可能是一次性（`scanContractOneshot`）**：条目里带「这次 / 今天 / 暂时」等限定词（最多 `10` 条），提示像一次任务被写成了长期约定。
>
> 两条**只作为当次 `forever_dream(action: "scan")` 回执中的 `leads` 线索提示**——不进 `candidates`、不写入 `proposals/`、**也不写进 `dreams/*.jsonl` 台账**；判断留给梦里的模型，若真要改动 L1 须自行调用 `forever_contract`。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">7.3 草稿箱与提案制写链（7 种动作 + 版本锚）</h3>
<br/>

- **人的梦草稿箱（[`lib/inbox.js`](../../lib/inbox.js)）**：每回合对话下方 `ForeverTurnTail` 提供 `记住这件事`（`capture`）/ `这是规矩`（`rule`）/ `这段留着`（`archive`）三枚接住按钮。记录只追加进 `<dataDir>/inbox/YYYY-MM-DD.jsonl`（带会话指针 `sessionId`/`since` 或正文 `<=4000` 字），**不进注入、不进检索、不占任何预算**。`findDraftsByIds` 直接全量扫描日文件，修掉了历史超过 100 条分页后旧草稿点不掉的问题。
- **双锁准入提案账本（[`lib/proposals.js`](../../lib/proposals.js)）**：提案全部落盘于 `<dataDir>/proposals/YYYY-MM-DD.jsonl`（正文上限 `40,000` 字、标题 `160` 字；队列查询 `listProposals` 扫描最近 **`31` 天**，而确认执行或落盘检索的 `findProposalById` 会扫描全量历史每日账本）。来源分 `draft`（强制要求绑定非空 `draftIds` 防模型凭空写档案）与 `dream`（强制带归一化 `evidence`：`episode` / `doc` / `route` 三选一）。状态变更行强制带 **`op: 'settle'`** 标志，防止与 `patch-body` 提案自带的 `{ before, after }` `patch` 负载混淆而被提前折叠消失。
- **7 种提案动作与施工版本锚校验（`POST /api/forever/proposals/apply` → [`lib/store.js`](../../lib/store.js)）**：
  *(注：`forever_inbox(update)` 与 `duplicate-doc` 副文档会在提交提案时自动读取磁盘 `updatedAt` 锚定；其余 `forever_dream` 提案由模型显式传入 `beforeUpdatedAt` 或 `episodeVersion`，当锚定值 `> 0` 时 `lib/store.js` 执行严格相等校验，传入 `0` 则跳过锚校。)*

| 动作 `action` | 对应梦境/草稿动作 | 施工前必须通过的版本锚 / 护栏 | 宿主直写操作（确认后零模型介入） |
| :--- | :--- | :--- | :--- |
| **`create`** | 人的梦新建档案 | 检查目标路径 `<bucket>/<slug>.md` 不能撞重名，否则判 `exists` 拒绝覆盖 | 写入 L4 成品文档 → 重建 L2 路由 → 标对应草稿 `done` |
| **`update`** | 人的梦更新已有档案 | 提交时自动读盘锚定，施工对比档案当前 `updatedAt === base.updatedAt` | 原样写回 `body` / 元数据 → 重建 L2 |
| **`episode`** | `stale-episode` / `orphan-hook` 改写过期 L3 钩子 | 对比 `live.version === evidence.version`（若 `> 0`） | 调用 `updateEpisodeById` 追加 `version + 1`（**仅改写 `hook` 提示句，不修改 `refs`**；不重建 L2） |
| **`retrigger`** | `dead-route` 仅替换唤醒触发词 | `evidence.kind === 'route'` 且校验 `beforeUpdatedAt` | 只更新 frontmatter `triggers`，**正文一字不动** → 重建 L2 |
| **`patch-body`** | `wrong-doc` / `dead-assertion` 局部精准修一句 | 校验 `beforeUpdatedAt` 且 `patch.before` 在正文中**精确只出现 1 次** | 原地精确替换 `patch.before -> patch.after`（不重建 L2） |
| **`delete-doc`** | `dead-doc` 无用归档（`forever_dream` 支持搬走清理） | 校验 `beforeUpdatedAt` | 软删除移入 `archive/YYYY-MM-DD/<rel>`（重名自动追加毫秒后缀防覆写，可随时找回）→ 重建 L2 |
| **`merge`** | `duplicate-doc` 多篇重复合并 | 主文档 `rel` 与自读盘锚定的 `cleanup` 副文档清单**全部**通过存在性与 `updatedAt` 预校验后才动手 | 先在 `index/supersedes.json` 记下取代链映射并重写主篇 → 副篇逐一移入 `archive/` → 重建 L2 |

  若确认时发现任何一篇被并发改动过，`apply` 立即拒绝写入并将提案结算为 `stale`；成功施工后统一调用 `forgetReplays()` 作废全会话检索回放缓存。点击 `取消`（`/proposals/reject`）则将提案记为 `rejected`，并原封不动保留来源草稿。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">7.4 梦境双传送门舞台与工具清单</h3>
<br/>

- **梦境舞台（`client.js` `DraftPane`）**：
  - 首页陈列两扇实时绘制 Canvas 粒子与线条的艺术传送门 `DreamPortalCard`：**「海的梦」（深蓝上浮气泡）**与**「人的梦」（暖琥珀群星连线）**——使用 `IntersectionObserver`（`rootMargin: '120px'`）与 `document.hidden` 离屏省电暂停；点击门扉时由 `document.body` 挂载全屏径向过渡层 `runDreamTransition`（入梦 `1280ms` / 醒来 `1080ms`，`0.46` 进度点切页，`Songti SC` 衬线标题）。
  - 子页面内每条草稿与提案装进由 `ResizeObserver` 自适应绘制的 **SVG 云团框 `DreamCloudCard`**；提案只放成品正文，超过 `240` 字自动折叠并提供「展开全文（N 字）」（不用模型摘要替人看内容）；多条草稿合入同一提案时，完整提案卡片只挂在首条草稿下，其余标示 `已并入提案 <id>`。
  - **首页传送门下方紧挨着「技能工坊（`WorkshopCard`）」**：待采纳的技能提案、海的梦巡检提案与人的梦草稿共同汇入同一个待审出口与导航栏角标。
- **工具动作清单（[`lib/tools.js`](../../lib/tools.js)）**：
  - **`forever_dream`（按需 24h）**：`scan`（实跑 7 检测器 + 2 项 L1 只读线索 + 开启一场梦得 `dreamId`）/ `propose`（支持 `stale-episode`、`dead-route`、`wrong-doc`、`dead-doc`、`duplicate-doc`、`dead-assertion`、`orphan-hook`；明令拒收 `route-conflict` 与 `contract-echo`）/ `skip`（记下跳过原因）/ `report`（回看最近做梦审计汇总）。
  - **`forever_inbox`（按需 24h）**：`list`（查看草稿箱）/ `propose`（为草稿提交 `create` / `update` 成品提案，带触发词少于 3 个或含泛词检测提醒）/ `proposals`（按 `limit` 列出当前 `pending` 待审提案，schema 不暴露 `status` 筛选）/ `done` / `dismiss`（标记完结或丢弃草稿）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./07-cortex.md">← 上一页：06 皮层</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./09-drawer-channels.md">下一页：08 她的抽屉 →</a>
</p>
