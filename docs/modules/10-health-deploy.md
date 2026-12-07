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
  <a href="./09-drawer-channels.md">08 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <strong>09 免疫与部署</strong>
</p>

<h1 align="center">09 · 免疫页、设置中心与部署运维指南</h1>

<p align="center">
  <sub>长期检索账本 · 8 格实时自检矩阵 · 可选向量栈与防爆内存生命周期 · 零依赖安装与隐私边界</sub>
</p>

> [!NOTE]
> - **对应界面**：免疫页（`HealthPane`，大白话命名：`系统自检`） + 宿主设置节（`ForeverSettings`）
> - **核心职责**：持续度量记忆系统的检索成效与空间健康度，提供两段式无损目录搬家、三道信任栅栏 API 安全、可按需卸载的本地/远程向量推理引擎及 UI 设计系统规范
> - **核心源码**：[`lib/usage.js`](../../lib/usage.js) · [`lib/routes.js`](../../lib/routes.js) · [`lib/settings-home.js`](../../lib/settings-home.js) · [`lib/vector.js`](../../lib/vector.js) · [`lib/vector-index.js`](../../lib/vector-index.js) · [`lib/vector-local.js`](../../lib/vector-local.js) · [`lib/vector-models.js`](../../lib/vector-models.js) · [`lib/vector-provider.js`](../../lib/vector-provider.js) · [`lib/vector_server.py`](../../lib/vector_server.py) · [`repair-vector-env.ps1`](../../repair-vector-env.ps1) · [`VECTOR.md`](../../VECTOR.md) · [`DESIGN.md`](../../DESIGN.md) · [`package.json`](../../package.json) · [`cordis.patch.yml`](../../cordis.patch.yml)

<!-- 插图就绪后，把图片放进 docs/images/10-health-deploy.png 并取消下面注释 -->
<!-- <p align="center"><img src="../images/10-health-deploy.png" alt="免疫体检面板、向量生命周期与数据目录总览图" width="92%" /></p> -->

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">核心效果</h3>
<br/>

- **不再盲调参数，成效每日摊在明面**：长期账本记录检索空手率、P50/P95 耗时、高命未精读文档与每日丢行峰值；免疫页不用等闭馆做梦，打开即扫完 7 大健康项与版本取代链。
- **默认零依赖即装即用，向量全按需懒加载**：不装 Python 向量依赖也能靠内置 BM25F 秒级检全库；开启本地 `bge-m3` 后 10 分钟闲置自动休眠退回内存、3 秒守望防孤儿进程，不再吃爆运存或卡住关机。
- **数据目录搬家不裂档、安全护栏物理化**：引导指针 + 原子配置链防止改目录后「设置在新家、L1~L4 在旧家」分裂；全界面零 `type="password"` 密码框，且所有后台写操作必须过本地信任栅栏与 `POST` 校验。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">免疫自检、向量生命周期与安全运维架构</h3>
<br/>

```mermaid
flowchart LR
    subgraph Health["免疫体检流 (/api/forever/health)"]
        USG["usage/YYYY-MM-DD.jsonl · search/read/consolidate/inject峰值"] --> SUM["summarizeUsage 7/14/30/90天 + P50/P95/空手率/未读"]
        DET["7大梦境检测器实时扫 + superseded + 向量清单只读核对"] --> HP["HealthPane 仪表盘 + 8格体检 + 超大档案预警"]
        SUM --> HP
    end

    subgraph Config["配置与信任栅栏"]
        SET["ForeverSettings 10大分组 · dirty局部补丁"] -->|"POST + 三道信任栅栏 / 401·403 / 405"| RT["lib/routes.js HTTP API"]
        RT -->|"先写引导指针再写完整配置"| HOME["$DSH_HOME/forever/settings.json -> dataDir/settings.json"]
    end

    subgraph Vec["按需语义向量引擎 (默认关 -> 0 import)"]
        VS["vector-service · 字面 >=12短路 / RRF k=60"] --> PROV["4后端路由 · local / auto / ollama / openai"]
        PROV -->|"local ONNX bge-m3"| PY["vector_server.py 127.0.0.1:11435"]
        PY -->|"10m闲置休眠 / 3s父进程守望 / stopLocalServer必停"| MEM["按需唤醒 · 零驻留常耗"]
    end
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">9.1 免疫页与长期检索账本（HealthPane & lib/usage.js）</h3>
<br/>

对话下方的 `ForeverTurnTail` 是会话重启即清的当轮快照；[`lib/usage.js`](../../lib/usage.js) 则以**只追加 JSONL** 落盘在 `<dataDir>/usage/YYYY-MM-DD.jsonl`（**永不注入、不参与检索、失败静默不拦检索**）：

- **四类轻量事件与高水位防洪记账**：
  1. `search`：记录截取前 200 字的 `query`、命中状态（`hit`/`replay`/`miss`/`budget`/`empty`）、去重 `routeKeys`（至多 8 个，用来给 `dead-route` 判死活）、前 5 篇 `docs` 与耗时 `ms`，**不存用户原话与正文**。
  2. `read` / `consolidate`：记录精读 `rel` 与正文字符数 / 新建档案标题。
  3. `inject`（`appendInject`）：针对每 5 秒刷新一次的注入，只在当天某层丢行数**突破今日最高峰值**时追加一行 `{ l1, l2, person }`（一天通常 0~3 条，只记丢了几个数字而不存提示词内容）。
- **免疫页（`HealthPane`）六大体检区块**（默认 `14` 天窗口，可切 `7 / 14 / 30 / 90` 天，内置快捷锚点与 `?`/`i` 解读浮层）：
  - **账本与趋势 KPI**：展示检索总次数与空手率（`emptyRate >= 40%` 亮黄告警）、命中/回放/超预算/未中拆分，以及 **`replayRate`（回放命中率）**与 **`avgFiltered`（均次被门限过滤条数）**；响应延迟 **均值 + 中位 `P50` + `P95` 分位**；写入量与最近 N 天发生过丢行的天数与三层峰值；精读率、Top3 命中集中度、建了却从未被读过的沉睡档案数 `neverRead`，以及可展开的每日明细趋势表。
  - **查询热点四榜**：Top 5「空手最多的问题」「高频查询」「命中最多文档」（命中进前 5 但不在精读前 5 时打上 **`高命未精读`** 标）与「实际精读最多文档」。
  - **记忆体检 8 格矩阵**：前端一打开即在后端只读实跑全部 **7 个正式梦境检测器** + **`已过时取代链（superseded）`**（注：2 项 L1 契约只读线索只出现在 `forever_dream scan` 回执 `leads`，不进入体检面板；`dead-route` 细分为 `整篇全死` / `部分词未响` / `全部`；`orphan-hook` 合并了 `findOrphans` 与 `scanOrphanHooks`；面板的 `superseded` 当前按 `buildSupersedeIndex(docs)` 从正文元数据统计，未并入 `index/supersedes.json`）。
  - **预算、心跳、向量与空间预警**：三层注入配额展示 **L0 字符+节数 / L1 占空比进度条（`>=75%` 黄 / `>=90%` 红）/ L2 路由总规模+预算上限 / 单轮检索上限**；单列 **「心跳节律与通道配额」实时卡片**（精神力条、当前主动开口次数、睡眠进度、`outboxTotal` / `outboxDsh`、QQ 通道连接与 `channel` 存储占空）；只读核对 `vector/manifest.json` 覆盖率与缺失条目（**绝不唤醒休眠中的本地 Python 模型**）；显示做梦排期进度与最近一场梦的逐检测器 `scanned / found / ms` 台账；统计磁盘目录占用与 `.bak` 备份数/字节（`backupCount`/`backupBytes`），在 **`channel`（QQ 通道缓存目录）**达 `>= 100MB` 或 `>= 500` 文件时预警，并列出 `>= 8000` 字建议拆薄的超大 L4 档案前 5 篇。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">9.2 设置中心、两段式目录搬家与信任栅栏</h3>
<br/>

- **设置中心（`client.js` `ForeverSettings`，宿主槽 `settings.section` `order: 34`）**：分成外观、称呼、存储、注入预算、检索、语义召回、海马体、记忆模糊化、睡眠 / 心跳、做梦共 **10 组表单**；吸底保存条基于前端 **`dirty` Set** 只发送用户真正改过的字段补丁（防止把后台正在变化的睡眠/心跳字段回写盖旧），同时提供 `重新读取`、`重建白质路由`、`放弃未保存修改` 以及语义召回区自带 **`立即休眠`**、带 `800ms` 进度轮询的下载/取消进度条、`pythonDeps` 依赖探测与页面内非阻塞 **`MM_confirmBar`** 行内确认条。
- **模型路由边界澄清**：
  - **对话模型由宿主统一管理**：[`lib/routes.js`](../../lib/routes.js) 是插件自身的 `/api/forever/*` HTTP 服务端路由，并非聊天大模型网关；每逢插件侧新建/冷恢复会话（如向导、独处室、QQ 桥接），均主动读取宿主的 `agentDefaultModel.currentSelection()` 填入 `agentOptions`，保障不同模型切换下 `{{model}}` 模板稳定生效。
  - **多后端路由用于向量嵌入**：[`lib/vector-provider.js`](../../lib/vector-provider.js) 针对嵌入接口提供 **`local`（本机 Python ONNX，`LOCAL_BATCH_SIZE = 4`）/ `auto` / `ollama` / `openai`** 四模路由；[`lib/vector-service.js`](../../lib/vector-service.js) 的 `providerKeyOf` 监控 7 个相关配置项，任一变动即自动重置生效提供方。
- **两段式配置链与无损数据目录搬家（[`lib/settings-home.js`](../../lib/settings-home.js)）**：
  - 为打破「设置里存着 `dataDir`，而加载设置又要先知道 `dataDir`」的先鸡先蛋死结，系统固定保留 `$DSH_HOME/forever/settings.json` 作为**引导指针入口**——一旦用户修改自定义 `dataDir`，落盘时会**先**在默认目录写单字段指针 `{ "dataDir": "..." }`，再在目标目录写完整设置（且加载时故意忽略目标文件内的 `dataDir` 防止目录来回跳）。
  - `migrateDataDir` 搬家时主动拒绝互为父/子目录，目标已含 `cortex/` 或 `semantic/` 时直接安全挂载不覆盖；否则使用自研 `copyTree` 整棵复制完毕后才通过 `rebindStore` 热切换store 并重建 L2 与索引。
- **三道 HTTP 信任栅栏（[`lib/routes.js`](../../lib/routes.js)）**：所有 `/api/forever/*` 请求依次经受 ① 宿主 `connection.requestRejection(req)`（使用安全的 `ctx.get('connection', false)` 避开 cordis 代理异常，不通过返回 `401`/`403`）→ ② 本地兜底校回环地址、`Origin` 同源及 `Sec-Fetch-Site !== 'cross-site'`（不通过一律 **`403`**）→ ③ 主要写路由均带 `{ write: true }` 严格强制 `POST`（非 POST 返回 `405` 防 CSRF）且限制请求体 `<= 1 MB`（注：`/api/forever/config`、`/api/forever/vector?action=reindex` 与 `/api/forever/qq/bind` 三条接口当前未显式标 `{ write: true }`）。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">9.3 可选向量检索部署、防爆内存生命周期与环境修复</h3>
<br/>

向量检索的完整设计说明可配合阅读 [`VECTOR.md`](../../VECTOR.md)；其工程铁律是**默认关（`vectorEnabled: false`）且永不阻塞或拖垮主检索**：

- **零依赖基准 + 混合融合规则（[`lib/vector.js`](../../lib/vector.js) / [`lib/vector-index.js`](../../lib/vector-index.js)）**：
  - 插件启动时只引入轻量外观/门面壳（`vector-service` / `vector-models` / `vector-local`，零模型/索引 IO）；重型的 **`vector-provider` / `vector-index` / `vector-recall` 采用动态 `import()`**，关闭状态下连模块都不触发加载，做到零内存零请求。开启后仅在 BM25F 字面检索未填满条目或最高分 `< 12` 时才触发向量嵌入；最终用 **RRF（`k = 60`）** 仅按名次跨路融合（先过滤 `archived` 与越界分桶再截断，首批滤空且仍有候选时按 `vectorPool` 翻倍后翻至上限 `100` 条，翻满仍空则在回执说明「这次查的范围里没找到」）。
  - **严格常量门槛与截断**：L4 最低余弦门槛 **`0.45`**（`clipText` 上限 **`6000` 字符**，取 `title + description + body`），L3 门槛 **`0.50`**（上限 **`1000` 字符**，仅索引鲜活钩子，可通过 `vectorL3` 单独开关）。向量缓存写入 `<dataDir>/vector/manifest.json` + `vectors.jsonl`（SHA1 增量同步 + 90 秒后台清扫，可删可重建）；**一旦更换模型或更换 `int8`/`fp32` 精度档位（如 `bge-m3:int8` ↔ `bge-m3:fp32`），`clearIndex` 会自动清空旧空间向量并整库重建**。
- **一键单副本本地部署（[`lib/vector-models.js`](../../lib/vector-models.js)）**：管理 `<dataDir>/vector/models/bge-m3-onnx`，内置 `INT8`（约 560MB 磁盘 / 0.9GB 运存，推荐）与 `FP32`（约 2.2GB 磁盘 / 2.5~3.5GB 运存）二选一；下载优先走 `FOREVER_HF_ENDPOINT` / `hf-mirror.com` 并自动回退 `huggingface.co`，采用 `.staging-*` 校验完整性后再与 `.trash-*` 原子换名，断网失败原模型毫发无伤。
- **防爆 5GB 运存的三道进程生命周期（[`lib/vector-local.js`](../../lib/vector-local.js) & [`lib/vector_server.py`](../../lib/vector_server.py)）**：
  1. **闲置自动休眠与轻量限制（默认 `10 分钟`，可配 `0~120m`）**：[`lib/vector_server.py`](../../lib/vector_server.py) 只绑定 `127.0.0.1:11435`，截取最大长度 `MAX_LEN = 1536` 并禁用不断增长的 CPU memory arena / pattern（`enable_cpu_mem_arena = False`, `enable_mem_pattern = False`）；[`lib/vector-local.js`](../../lib/vector-local.js) 搜索可用 Python 时自动过滤 Windows Store 的 `WindowsApps` 假桩。规定**只有真正的 `POST /v1/embeddings` 请求会续命**；面板轮询与只读 `GET /health` 绝不延长休眠倒计时，到点即自退释放内存。
  2. **3 秒父进程守望**：Python 子进程每 3 秒通过 Windows `OpenProcess` 确认 DSH 主进程仍在；宿主意外退出或崩溃时子进程 3 秒内跟随自退，绝不留僵尸进程。
  3. **`stopLocalServer` 与端口反查兜底**：关闭向量开关、切离 `local`、改休眠时间或精度档位、停用/卸载插件或主进程退出时，均调用 **`stopLocalServer()`**，携带当前 Node 进程每次启动随机生成的 24 位十六进制 `X-Vector-Token` 发起 `POST /shutdown` 停掉进程，若复用上次遗留进程导致旧 Token 失效，还会走 `killPortOwner()` 端口反查强杀兜底。
- **DSH 升级后环境修复（[`repair-vector-env.ps1`](../../repair-vector-env.ps1)）**：DSH 更新重铺自带 Python 运行时会清空手动安装的 `onnxruntime` 与 `tokenizers`。此时只需在插件根目录执行（默认会同时核对 `$homeDir/forever/vector/models/bge-m3-onnx` 默认模型目录）：

```powershell
powershell -ExecutionPolicy Bypass -File .\repair-vector-env.ps1
```

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">9.4 UI 双层设计系统（Shell vs. Stage）</h3>
<br/>

全站前端规范沉淀于 [`DESIGN.md`](../../DESIGN.md)，实行严格的「**统一神经科学壳层（Shell）+ 模块艺术舞台白名单（Stage）**」双层治理：

- **双主校 6 套主题**：以 `白昼 (steel-light)` 与 `永夜 (steel)` 为核心校准基准，派生 `glass` / `digital` / `cyber` / `aurora` 共 6 套全站点皮肤；禁止任意子模块阴影覆盖根语义令牌（`.im-*`、`.gn-*`、`CORTEX`、`SKIN1/SKIN3` 均经静态扫描门禁实现 `TokenShadows === 0` / `GhostRules === 0`）。
- **两套分页命名风格与外观抽屉**：主面板页签顺序为 **心跳 / 基因 / 反射 / 白质 / 海马体 / 皮层 / 梦境 / 免疫**（大白话：`拟人开关 / 硬边界 / 行为规则 / 索引详情 / 特殊记忆 / 知识库 / 做梦复盘 / 系统自检`），独立入口为 `她的抽屉`。右上角「外观与主题」抽屉除切换神经学/大白话命名（`localStorage['dsh-forever.naming']`，不改后台与提示词术语）与主题色板外，还同时管理核心球风格（`heart` / `ring`）与白质展示皮肤（`dial` / `brain`）。
- **分级降帧与无障碍豁免**：`prefers-reduced-motion` 下静默环境网格与饰品过渡动画，而心跳核心双峰跳动属于核心体征反馈获得豁免，仅在页面隐藏后台时通过 `[data-hidden="1"]` 统一暂停 rAF 省电。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">9.5 快速安装、数据目录树、备份与隐私边界</h3>
<br/>

- **零运行依赖安装（[`package.json`](../../package.json) & [`cordis.patch.yml`](../../cordis.patch.yml)）**：插件要求 `node >= 20`、除了 `peerDependencies`（`@deepseek-ai/cordis`）外**零第三方业务依赖**；`cordis.patch.yml` 将 `{ id: forever, name: dsh-forever }` 注入 DSH 主束后即可随宿主热加载。
- **固定存储拓扑（默认 `$DSH_HOME/forever`，可配根不可随意改子目录）**：

```text
$DSH_HOME/
├── AGENTS.md                  # DSH 全局工作区指令（人格迁走后只留迁移指针）
├── skills/<slug>/SKILL.md    # S 轴工坊采纳落盘的正式技能
└── forever/                     # 默认 dataDir（可搬家；默认位置保留引导 pointer）
    ├── genome/genome.md       # L0 基因正文（迁移至 dataDir 内；插件只读，向导仅空白写一次）
    ├── settings.json         # 全量设置（或搬家后的单字段 dataDir 指针）
    ├── semantic/USER.md      # L1 契约正文 + 最多 20 份 USER.md.bak-*（KEEP = 20）
    ├── index/triggers.json   # L2 白质路由（宿主从 L4 聚合，禁止手改）
    ├── index/supersedes.json # 已归档取代者的版本链留底账本（重建索引仍保留过时标记）
    ├── episodic/*.jsonl      # L3 海马体（当下 present + 余温 moment，只追加）
    ├── cortex/<bucket>/*.md  # L4 皮层长期知识库（分桶 Markdown）
    ├── archive/YYYY-MM-DD/   # L4 软删除归档备份
    ├── inbox/ & proposals/   # 人的梦草稿箱 & 待确认成品提案
    ├── dreams/ & usage/      # 做梦审计报告 & 检索与丢行长期账本
    ├── beat/                 # state.json / log.jsonl / outbox.json
    ├── workshop/             # proposals/ 待审技能 & versions/ 旧技能备份
    ├── vector/               # manifest.json / vectors.jsonl / models/bge-m3-onnx
    ├── media/YYYY-MM-DD/     # QQ 入站媒体本地存档（0 token，不进记忆）
    └── channel/qq/           # napcat/ 无头协议端 & room.json 按天房间状态
```

- **备份、卸载与密码隐私红线**：
  - **三线备份留痕**：L1 在模型追加/重写前自动生成带毫秒后缀的 `.bak-*` 并由 `KEEP = 20` 修剪只留最近 20 份；L4 删除均迁往 `archive/` 不物理销毁；S1 技能覆盖前将旧版存入 `workshop/versions/`。
  - **零密码框硬保证**：**QQ 从不收密码**（全程扫码或内核快捷登录），整套前端 `client.js` 中**不存在任何 `type="password"` 输入框**（专门由回归测试守卫）；全界面唯一使用遮掩样式的框是设置页的「第三方向量接口 API Key」（`vectorApiKey`），它与 QQ 毫无关系、绝不进入任何提示词，采用普通 `type="text"` 配合 CSS 圆点（`WebkitTextSecurity: 'disc'`）遮挡，仅在请求 `openai` 兼容 embedding 接口的请求头中使用。
  - **无损卸载**：关闭或卸载 `dsh-forever` 时自动触发 `stopLocalServer()` 与 QQ 进程停机，绝不会删掉 `$DSH_HOME/forever` 中的记忆遗产，随时重装即可接回全部档案与配置。

<br/>
<p align="center"><img src="../images/divider.svg" alt="" width="100%" /></p>

<p align="center">
  <a href="./09-drawer-channels.md">← 上一页：08 她的抽屉</a>
  &nbsp;&nbsp;&nbsp;｜&nbsp;&nbsp;&nbsp;
  <a href="../../README.md">返回首页</a>
</p>
