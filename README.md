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

体验过其他记忆/RAG插件后以下问题没法全部同时解决，所以我做了FOREVER这个记忆管理系统
<br/>
<br/>
<br/>
**① 可视化太差，记忆成了黑盒也不好管理**
> 所以我把记忆做成**L0–L4 五层分离**，带各自的UI页来处理只读、查阅以及部分增删功能

**② 单纯靠向量 / 单纯靠BM25**
> 所以我做了个默认使用BM25F来检索的记忆系统，有需求的话可以一键自动部署本地向量模型变**混合引擎**：白质(索引)全量撞词 + BM25F + 同义词降权 + 向量 RRF（`k=60`）+ 三态空防止把『预算用完没查』误当成『不存在』

**③ 要么省token有记忆库但是无法跨越会话拟人，要么能跨越会话但是全塞在每轮注入的热记忆撑爆token和上下文**
> 所以我用**当下记忆 + 长期余温 + 工作知识库**：来解决跨会话问题、拟人记忆（长/短期）问题、长期可靠的工作文档问题

**④ 静默错误根本无法得知、无法纠正**
> 所以我追加了做梦功能，考虑到token使用问题LLM只会在该记录的时候记录和改写版本链，按期固定做梦一次，对当前的记忆库进行死断言/索引撞词/死路由/档案相似/边界规则和工具说明有回声/钩子过期等等..并且会把修正的问题变成提案以单个梦境的方法可视化，用户只需要看改了什么为什么改，然后选择是否通过

**⑤ 记忆使用很不清晰，健康和回执缺失**
> 所以我做了记忆健康，实时显示一定时间内的检索次数与命中多少？打开阅读过几次？哪几篇？写入次数、响应耗时（含95分位+中位耗时）、注入是否丢行？多少文档没被使用过？空手率如何？同时在每轮对话下方附带本轮记忆使用/写入详情

**⑥ 少了点仪式感没有交互不够有意思**
> ~~呃或许这才是我的第一源动力...P~~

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
  <sub>以单轮「DSH 本次对话」为核心，展示 9 个动静注入槽位来源、后台预取链路、10 工具门控读写回流与核心数学公式</sub>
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
