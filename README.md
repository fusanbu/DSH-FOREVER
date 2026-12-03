<p align="center">
  <img src="./docs/images/banner.svg" alt="FOREVER · DSH 仿生记忆系统" width="100%" />
</p>

<h1 align="center">FOREVER · dsh-forever</h1>

<p align="center">
  <sub>运行在 DSH（DeepSeek Harness）上的仿生记忆与主动交互系统 · 五层记忆 · 混合检索 · 心跳情绪 · 梦境整理 · QQ 多通道</sub>
</p>

<p align="center">
  <strong>首页</strong>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/01-core-architecture.md">01 核心架构</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/02-heartbeat.md">02 心跳</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/03-genome-wizard.md">03 基因</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/04-contract.md">04 反射</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/05-white-matter.md">05 白质</a><br/>
  <a href="./docs/modules/06-hippocampus.md">06 海马体</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/07-cortex.md">07 皮层</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/08-dream.md">08 梦境</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/09-drawer-channels.md">09 她的抽屉</a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="./docs/modules/10-health-deploy.md">10 免疫与部署</a>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">为什么是 FOREVER</h3>
<br/>

| 传统记忆 / RAG 插件 | FOREVER 仿生记忆系统 |
| :--- | :--- |
| 记忆攒多后直接塞爆上下文，或按固定条数硬截断 | **L0–L4 五层分离**：长期皮层档案永不整篇常驻，只注入门牌、硬契约与 4 小时内「当下」 |
| 单纯靠向量相似度匹配，专名/黑话容易被邻居词淹没 | **混合引擎 + 后台预取**：白质全量撞词 + BM25F + 同义词降权 + 向量 RRF（`k=60`）+ 三态空结果防幻觉 |
| 只是被动问答工具，不聊就不动、记忆永远不会淡化 | **活体节律 + 梦境闭馆**：本地零成本作息判定、快慢双轴情绪、L3 三阶模糊与提案制整理闭环 |

<br/>
<p align="center"><img src="./docs/images/DSH-FOREVER.jpg" alt="" width="100%" /></p>
<h3 align="center">系统全景</h3>
<br/>

```mermaid
flowchart LR
    U["用户对话 / QQ 通道"] --> PF["后台预取与混合检索"]
    L0["L0 基因 · L1 反射 · L2 门牌 · L3 当下"] --> SEC["常驻系统提示 Section"]
    PF --> CTX["轮次动态上下文 Context"]
    L4["L4 皮层档案 (永不常驻注入)"] -.->|"按需检索命中"| PF
    BEAT["心跳节律与双轴情绪"] --> CTX
    BEAT -.->|"独处决策主动开口"| U
    DREAM["梦境巡检与草稿提案"] -->|"人工确认后落盘"| L4
```

<p align="center">
  <sub>详细存储布局、动静上下文装配表、混合检索与 10 工具门控机制见 <a href="./docs/modules/01-core-architecture.md">01 核心架构 →</a></sub>
</p>

<br/>
<p align="center"><img src="./docs/images/divider.svg" alt="" width="100%" /></p>
<h3 align="center">模块导览</h3>
<br/>

> 本说明采用**按页翻阅结构**：点击下方任意模块即可进入对应页面，每页顶部导航栏与底部翻页条均可直接切页。

| 模块 | 对应界面 | 核心说明范围 | 入口 |
| :--- | :--- | :--- | :--- |
| **01** | 全局底层 / 回合记忆栏 | 五层存储与原子写、动静装配、混合检索与后台预取、10 工具门控与预算账本 | [进入阅读 →](./docs/modules/01-core-architecture.md) |
| **02** | 心跳页 | 昼夜节律、本地零成本睡眠、快慢双轴情绪、在场感知与主动开口决策链 | [进入阅读 →](./docs/modules/02-heartbeat.md) |
| **03** | 基因页 / 首次向导 | L0 常驻人格底座、冷启动角色卡拆解、同会话迭代重拆与失败诊断 | [进入阅读 →](./docs/modules/03-genome-wizard.md) |
| **04** | 反射页 | L1 行为契约准入规则、自动备份、预算裁剪保护与写入纪律约束 | [进入阅读 →](./docs/modules/04-contract.md) |
| **05** | 白质页 | L2 「分类门牌」聚合逻辑、泛词过滤、撞词规避与触发词索引重建 | [进入阅读 →](./docs/modules/05-white-matter.md) |
| **06** | 海马体页 | 当下 `present` 与余温 `moment` 双区管理、三阶渐进模糊演化与原话追忆 | [进入阅读 →](./docs/modules/06-hippocampus.md) |
| **07** | 皮层页 | L4 分桶文档规范、写前查重、`supersedes` 取代链、原地编辑/归档与工坊 | [进入阅读 →](./docs/modules/07-cortex.md) |
| **08** | 梦境页 | 闭馆做梦调度、海的梦（7 大检测器巡检）与人的梦（草稿箱）终审闭环 | [进入阅读 →](./docs/modules/08-dream.md) |
| **09** | 她的抽屉 / QQ 页 | 外部通道架构、NapCat / OneBot 11 无头部署、扫码登录与按需看图省钱 | [进入阅读 →](./docs/modules/09-drawer-channels.md) |
| **10** | 免疫页 / 设置中心 | 免疫自检、检索账本、多模型路由、本地/远程向量部署、安装与隐私边界 | [进入阅读 →](./docs/modules/10-health-deploy.md) |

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
  <a href="./docs/modules/01-core-architecture.md">开始阅读：01 核心架构 →</a>
</p>
