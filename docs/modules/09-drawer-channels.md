<p align="center">
  <a href="../../README.md">首页</a><br/>
  <a href="./01-core-architecture.md">00 全局架构/跨层引擎/系统全景</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./02-heartbeat.md">01 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./03-genome-wizard.md">02 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./04-contract.md">03 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./05-white-matter.md">04 白质</a><br/>
  <a href="./06-hippocampus.md">05 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./07-cortex.md">06 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./08-dream.md">07 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>08 她的抽屉</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./10-health-deploy.md">09 免疫与部署</a>
</p>

<h1 align="center">08 · 她的抽屉与 QQ 通道：外链抽象、无头 NapCat 与拟人收发</h1>

<p align="center">
  <sub>大脑只有一份通道只是一根线 · 免装 QQ 无头部署与扫码 · 按天房间与一周整理 · 存档与看图成本隔离</sub>
</p>

> [!NOTE]
> - **对应界面**：顶栏右上角 `她的抽屉`（`ItemsPane` + 已接入的 QQ 控制台 `QqPane`） + DSH 侧边栏 `ForeverSidebarIcon` 状态灯
> - **核心职责**：让外部聊天软件无缝接入同一套 FOREVER 记忆与心跳大脑，提供自包含无头 NapCat 部署、防机器人味拟人连发节奏与多模态费用硬隔离
> - **核心源码**：[`lib/channel.js`](../../lib/channel.js) · [`lib/channel-onebot.js`](../../lib/channel-onebot.js) · [`lib/napcat.js`](../../lib/napcat.js) · [`lib/room.js`](../../lib/room.js) · [`lib/conversation.js`](../../lib/conversation.js) · [`lib/chatty.js`](../../lib/chatty.js) · [`lib/media.js`](../../lib/media.js) · [`lib/contract.js`](../../lib/contract.js) · [`client.js`](../../client.js)

<!-- 插图就绪后，把图片放进 docs/images/09-drawer-channels.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/09-drawer-channels.png" alt="她的抽屉与 QQ 无头通道全链路示意图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **同一颗大脑，不管在电脑还是手机里都能续聊**：QQ 进来的对话直接复用同一套 L0–L4 记忆与心跳状态（只在记录里标记 `source: 'qq'` / `peerId`），不另造孤岛记忆；心跳想开口时依赖 `beatDshActiveMinutes`（默认 `30 分钟`）优先判断主人是否在 DSH 电脑前，超时不在电脑前且 QQ 在线有对端时走 QQ 通道，否则回落到 DSH 本地窗口。
- **不要求电脑预先装 QQ，也绝不碰账号密码**：一键全自动拉取自包含 NTQQ 内核的 NapCat 无头版并在后台静默托管，**QQ 从不收密码**，登录纯靠扫码或本机内核快捷鉴权。
- **像真人在拿手机聊，不像机器吐长文**：入站连发先在 3~12 秒看手机窗口合批、跑长任务时中途 `steer()` 插话、超过 3 分钟垫一句万能「稍等」，出站剥离 Markdown 符号后拆成 <=60 字短气泡并**直接读取实时心率**调节首条延迟（心热秒回、心冷拉长 2.6 倍）。
- **收图永远免费存档，看图才算钱且默认关闭**：图片 URL 几分钟就失效所以本地无条件落盘保留证据；视觉模型开关默认关，关着时字节**在最上游就被拦截、根本不上传**，同时用写作契约防止模型瞎编图里有什么。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">QQ 通道全链路收发架构图</h3>
<br/>

```mermaid
flowchart LR
    QQ["手机 / 桌面端 QQ 私聊"] <-->|"NTQQ 无头内核"| NC["NapCat · 127.0.0.1:3001 WS / 6099 WebUI"]
    NC -->|"Bearer 32位随机Token · 只认私聊"| OB["OneBot 11 客户端 · 自环过滤 / 500条幂等 / 白名单"]
    OB -->|"图片永远下载落盘"| MEDIA["media/YYYY-MM-DD/ · 0 token · 流式 12MB 封顶"]
    OB -->|"按对端分桶 3~12s 不重置合批"| DEB["InboundDebouncer · 防一句一轮回"]
    DEB -->|"忙时非纯图消息 steer() 插话 · 含图开视觉则排队"| BRG["ConversationBridge · 读当天房间 YY.MM.DD"]
    BRG -->|"qqImageVision 关则不上游传图"| LLM["DSH 会话大模型 · 与 DSH 共用同一颗记忆大脑"]
    LLM -->|"stripMarkdown + splitReply <=60字/5泡"| CHT["chatty 拟人节拍 · 心热 600~1400ms / 心冷 x2.6"]
    CHT -->|"extractLocalImages 白名单出站发图"| NC
    BEAT["主动心跳 HeartbeatRouter"] -->|"DSH 超 30m 闲置且 QQ 在线 -> 否则回落 DSH"| BRG
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">8.1 「她的抽屉」定位与通道抽象层</h3>
<br/>

- **顶栏独立入口 `她的抽屉`（`client.js` `ItemsPane`）**：抽屉里放置了代表现实交互载体的 6 个卡片入口——`微信`（`wechat`）、`QQ`（`qq`）、`电话`（`phone`）、`抖音`（`douyin`）、`B站`（`bili`）与 `钱包`（`wallet`）。目前**只有 `QQ`（`ITEM_READY = new Set(['qq'])`）真正接通了后台通道、协议进程与控制台**；其余 5 项均是界面上可提前体验拨动偏好开关（存储独立 `itemEnabled*` 布尔配置）的预留骨架，后续扩新通道只需新增实现类，不需要改动任何核心记忆层逻辑。
- **零依赖通道路由抽象（[`lib/channel.js`](../../lib/channel.js)）**：定义统一的 `CHANNEL_STATE` 状态机（`disconnected` / `connecting` / `online` / `degraded`）与内置 **`LocalChannel`** 抽象类（类上预留了最多 `200` 条的内存 `outbox` 缓存）。在当前实际心跳投递链路里，[`index.js`](../../index.js) 通过 `heartbeatChannel()` 判断走 `'qq'` 还是 `'dsh'`：一旦外部 QQ 掉线或未配对端，立即回落到 `'dsh'` 并通过 `appendAssistantMessage` 把那句主动话直接写入当天 DSH 会话，同时经由 `pushBeatOutbox` 向浏览器面板推桌面通知，绝不因外部软件断连弄丢一次主动开口。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">8.2 无头 NapCat 自动部署、扫码登录与安全防线</h3>
<br/>

[`lib/napcat.js`](../../lib/napcat.js) 与 [`lib/channel-onebot.js`](../../lib/channel-onebot.js) 全程零第三方依赖（基于 Node 内置全局 `WebSocket` 与原生 `fetch`/`tar`）：

- **自包含一键安装与无损回滚更新**：直接拉取 GitHub `NapNeko/NapCatQQ` 最新 `NapCat.Shell.Windows.Node.zip`（内含 NTQQ 内核与自带 `node.exe` 运行时，本机无需安装桌面 QQ），先校验 `sha256` 摘要，再解压到并列版本目录 `<installDir>/v<tag>`（默认 `<dataDir>/channel/qq/napcat`）；升级时只迁移 `napcat/config/` 配置目录并保留旧版本目录作秒级回滚。启动直接走 `node.exe index.js` 配合 `windowsHide: true` 与 `NAPCAT_DISABLE_PIPE=1`，不使用会闪窗和读注册表的 `launcher.bat`。
- **绝对不碰 QQ 密码与零密码框保证**：**QQ 从不收密码**，这一条在工程和物理实现上都有明确守卫——NapCat 依靠实时抓取的本地二维码（`napcat/cache/qrcode.png` 校验生成时间 `mtimeMs >= startedAt` 且严格限制在安装目录内防路径欺骗 + `https://txz.qq.com/p?k=...` 解码链接）或可选的纯数字本机快捷 `qqUin` 登录。扫码成功后通过 `onLogin(uin)` 自动补写账号专属 `onebot11_<uin>.json` 并回填 `qqUin`。整套前端 `client.js` 与 QQ 相关界面里**没有任何 `type="password"` 输入框**（由 `tests/verify-docs.mjs` 与 `tests/verify-items.mjs` 自动化检查源码零存在）。
- **四层本地网络与进程防护**：
  1. **全本地回环绑定 + 强鉴权**：安装自动把 NapCat WebUI 强改监听 `127.0.0.1:6099`（封堵出厂默认 `::` 暴露局域网的风险），OneBot WS 服务端同绑 `127.0.0.1:<qqPort>`（默认 `3001`）并配 `32` 位随机十六进制 `Bearer Token`（遭遇 `1403` Token 错误立刻熔断 `DEGRADED` 不死循环）。
  2. **私聊防护、去重与白名单门控**：只接 `post_type === 'message' && message_type === 'private'`（不接群聊），依次执行 **自环过滤**（忽略 `user_id === self_id`）、**500 条 `message_id` 滑窗幂等去重**。`qqAllowList` **非空时严格只放行允许名单内的 QQ 号**（陌生人消息直接丢弃且**不将全文写入磁盘日志**）；**留空（`[]` 默认值）时允许全部私聊消息通过**，因此 `QqPane` 在白名单为空或检测到误填 Bot 自身 QQ 号（`ch.selfId`）时会专门弹出黄条告警。消息段经 `flattenMessage` 解析 **OneBot v11 JSON 消息段数组**（`text`/`face`/`image`/`record`/`video`/`file`/`at`/`reply`），将图片按序编为 `[图1]`、`[图2]`（与提取数组下标对齐）并顺手提取被引用消息 `reply` 的前 `100` 字上下文；另可通过 `qqAutoReply` 关闭自动回复切为仅接收观察模式，开启时若未关闭 `qqTypingIndicator` 会在思考前发送 `set_input_status` 正在输入状态。
  3. **有限退避与防风控看门狗**：WS 断线按 `1s -> 2s -> 4s -> 8s -> 16s -> 30s`（±20% 抖动）最多重连 `10` 次（约 3 分钟）即放弃 `stopped`，防止空端口死转；同时每 `3` 分钟用 `get_status` 探测静默掉线，一旦确认掉登录超过 `5` 分钟或启动超过 `15` 分钟仍未登录成功，立即关停 NapCat 进程并停 WS（日志记 `qq-stopped`），防止通宵循环 `prelogin` 触发腾讯风控升级。
  4. **进程归属校验防误杀**：启动时通过 800ms TCP 探测端口复用已运行的实例；执行停机 `stop()` 前必须经 PowerShell `Win32_Process` 比对确认目标 PID 的路径或命令行属于 `installDir` / `deploy.json`，才安全调用 `taskkill`，避免误杀端口 `3001` 上的其他本地开发服务。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">8.3 按天房间管理、回合桥接与拟人化收发节奏</h3>
<br/>

- **按天开窗的独立工作区（[`lib/room.js`](../../lib/room.js) `RoomKeeper`）**：
  - 房间账本独立存于 `<dataDir>/channel/qq/room.json`，默认挂载独立工作区 `~/Documents/鲸鱼娘的私人分组`（若新目录尚未建而旧版目录仍在，按 **`鲸鱼娘的私人分组` → `她的QQ` → `肥鱼QQ`** 只读兼容链顺延沿用旧目录以免丢失既有 `qqSessionId` / `/api/forever/qq/bind` 会话映射），每天按本地日期生成一个名为 **`YY.MM.DD`**（如 `26.11.02`）的会话窗口；跨零点自动开新房，并检查会话若已归档即换新窗、同时自愈收编同天历史重复窗。
  - **满 N 天自动闭环整理（默认 `7` 天）**：`tidyTimer` 每小时巡检并在达标时（或用户点击「现在整理一次」）由模型自己读取最多 `7` 个旧房对话摘录，跑一次 `【周期性整理】` 回合将重要经历写入皮层 `一些在QQ的回忆` 分桶（故意留空 `triggers` 以可搜但不占 L2 词表），随后调用 `archiveSession` 隐藏旧窗而不删原始会话文件。
- **看手机合并连发与中途插话（[`lib/conversation.js`](../../lib/conversation.js) & [`lib/chatty.js`](../../lib/chatty.js)）**：
  - **分对端 `InboundDebouncer`**：收到某位好友第一句话时开启一个 **`qqLookMinMs ~ qqLookMaxMs`（默认 `3~12 秒`）不重置随机定时器**（最多攒 50 句），模拟「瞄到消息再等几秒等对方说完一串话」后整批送给大模型。
  - **轮询会话日志、忙时 `steer()` 与边跑边说**：通过 `agents.resume`（注入宿主默认模型 `agentDefaultModel` 防 `{{model}}` 异常，并在提示中约束 QQ 场景禁止弹 `ask_user_question`）投递并在 `400ms` 步长下安全轮询 `snapshotEvents()`（软超时 `15 分钟`、硬上限 `1 小时`），支持每产出一句完整的非草稿 `assistant/message` 就借助 `flushNew` **边跑工具边分泡发出**；如果她正跑在一轮长回复里，同一对端发来无视觉图片的补充消息会自动调用 `agent.steer()` 直接插进当前推理步骤（而含图片且开启 `qqImageVision` 的新批次会主动跳过 `steer()` 并入待发队列，队列上限 **`20` 批**，防丢附件）；流式刷出的文本经 `looksLikeDraft` 过滤内部草稿，运行超 `qqBridgeAfterMs`（默认 `180 秒`）会自动吐出一句不连续重复的万能垫话（如 `嗯……稍微等等。`）。
  - **剥标拆泡与心率联动节拍**：`qqChattyNow()` 每轮现读实时设置（改完立即生效、无需重启 QQ）；`stripMarkdown` 清理 `**粗体**` / `# 标题`（保护代码块 ` ``` `）；`splitReply` 按句读分句并**保护括号/引号成对不被拆断**，每泡上限 **`60` 字**、每轮最多发 **`5` 条气泡**（超出则均匀合并防刷屏风控），`cleanBubbleEdges` 剔除边角逗号分号等杂标并保留 `！？…`；首泡延迟（`firstBubbleDelay`，若显式设正值 `qqLeadInMs` 则直接覆盖）直读实时心情心率（心热 `600~1400ms`、常态 `2~4s`、心冷 **`×2.6`**），续泡时长按文字长度与逐泡渐慢因子 `orderFactor = min(1.6, 1 + i × 0.25)` 非线性拟合并带 12% 走神停顿。关闭 `qqHumanPace` 可瞬间将全部等待计时归零以便排障，同时仍保留分泡排版（`qqChatty`）。
  - **本机出图路径白名单（`isAllowedImagePath`）**：仅当回复里的本地图片路径位于当前工作区、`$DSH_HOME/attachments`、`$DSH_HOME/forever/media` 或系统临时目录内时才打包作 QQ 图片发送；越界系统盘/桌面路径直接保留纯文本地址防泄密，且发图失败不拦截后续文字投递。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">8.4 QQ 多模态成本隔离与侧栏状态灯</h3>
<br/>

[`lib/media.js`](../../lib/media.js) 与 [`lib/contract.js`](../../lib/contract.js) 将图片「本地留证」与「模型视觉花钱」做了物理一刀切：

| 环节 | 触发时机与开销 | 安全护栏与降级策略 |
| :--- | :--- | :--- |
| **1. 图片下载存档** (`downloadImages`) | **无条件永远执行**，**0 token** 成本；保存至 `<dataDir>/media/YYYY-MM-DD/<msgId>_<index>.<ext>` | 因为 QQ 图片 CDN URL 几分钟就过期必须即刻落盘；仅认 `http:`/`https:` 协议、超时 `8 秒`、流式读取超 **`12 MB`** 立刻断流；下载报错内部全部吞掉，文本消息照常 100% 投递 |
| **2. 多模态送审看图** (`qqImageVision`) | 默认 **关闭（`false`）**，开启后按张算视觉 token | **拦截点在最上游**（`ConversationBridge._buildContent`）：开关关着时不调 `prepareMedia` / `attachments.saveImage`，**零字节图片进入宿主或模型请求** |
| **3. 盲视诚实约束** (`renderWriteContract`) | 仅在 `qqEnabled && !qqImageVision` 时动态注入 | 即使不看图，正文仍保留 `[图1]`、`[图2]` 编号占位，同时契约注入 **`[图N] = 对方发了图，但你看不到内容（看图开关关着）。直接说看不见，别猜。`**——杜绝模型顺着占位符胡编画面内容 |

- **面板遥测、保存竞态保护与侧栏状态灯**：`QqPane` 每 2 秒（后台标签页静默停止）同步登录态、工作队列深度、最近 12 条日志及媒体库占用（`图 N 张 / X MB`，提前把千兆级别聊天图摆在明处），并通过 `canSaveRef` 门闩确保配置未加载完成（`settings === null`）时绝不误写入覆盖默认文件。挂载于 DSH 主侧边栏的心形入口（`ForeverSidebarIcon`，`sidebar.panellist`）每 8 秒探测同一状态真源点亮 `6px × 6px` 状态小灯（支持自定义开/关颜色且严格与面板主题 CSS 变量隔离，只读宿主 `--dsw-*` 变量）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./08-dream.md">← 上一页：07 梦境</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="./10-health-deploy.md">下一页：09 免疫与部署 →</a>
</p>
