# FOREVER UI Design System Specification (`dsh-forever`)

> **适用范围**：`plugins/dsh-forever/client.js` 全部 9 个主视图（心跳、基因 `L0`、反射 `L1`、白质 `L2` 双皮肤、海马体 `L3`、皮层 `L4`、梦境收件箱、免疫体检、她的抽屉）与 3 个宿主扩展槽位（`settings.section` 设置页、`conversation.chat.turnTail` 回合记忆栏、`sidebar.panellist` 侧边栏 QQ 状态灯）。  
> **主题校准基线**：主校对 **白昼 (`steel-light`)** + **永夜 (`steel`)**，其余 4 套主题（`glass` / `digital` / `cyber` / `aurora`）通过根容器语义变量自动派生。

---

## 1. 设计哲学与双层治理模型（Shell vs. Stage）

FOREVER 的界面不是一套同质化后台表单，而是一个「**统一神经科学壳层 + 高辨识度记忆舞台**」的双层系统。所有 UI 规范必须严格区分 **Shell（壳层）** 与 **Stage（模块艺术白名单）**：

```
┌────────────────────────────────────────────────────────────────────┐
│  Shell · 统一外壳与共享原语（零豁免，100% 走根语义令牌）              │
│  · 顶栏(.MM_header)、网格背景(.MM_bgGrad/.MM_bgGrid)、胶囊导航(.MM_nav)│
│  · 外观抽屉(.MM_drawer)、通用卡片(.MM_panel/.MM_rCard/.MM_qqCard/.MM_itemCard) │
│  · 按钮(.MM_btn)、表单(.MM_field/.MM_saveBar)、确认条(.MM_confirmBar)   │
│  · 免疫控件(.im-*)、基因/反射常规卡片(.gn-card/.rf-plate)、设置页      │
├────────────────────────────────────────────────────────────────────┤
│  Stage · 模块艺术白名单（保留专属物理材质 / 构图 / 动效 / 衬线字体）     │
│  1. 心跳核心（beat）：圆球光核、双轨道环、Canvas 脉动波形、lub-dub 心跳  │
│  2. 基因与反射（l0/l1）：3D 光学双螺旋 DNA、凝胶电泳条、神经回路连线     │
│  3. 白质星穹/拨盘（l2）：3D 脑神经星穹、Cinzel/Snell 漂浮体、轨道拨盘    │
│  4. 海马体（l3）：35mm 齿孔底片翻卡、探照灯雾斑、LXGW WenKai 手写、铁夹便签│
│  5. 皮层（l4）：K=1.8/stack=1.5 堆叠纸页、神经枝杈 SVG、大纲标尺、阅读窗 │
│  6. 梦境（inbox）：深蓝/暖琥珀传送门、SVG 云团卡、Songti SC 全屏转场层   │
└────────────────────────────────────────────────────────────────────┘
```

### 铁律（Governance Invariants）
1. **单一真源（Single Source of Truth）**：所有色板、圆角、模糊、阴影、动效、字体令牌仅允许定义在 `.MM_root` 及其 `.MM_root[data-theme="..."]` 规则中。
2. **零变量遮蔽（Zero Token Shadowing）**：任何子模块（`.s3-page`、`.s1-page`、`.cortex-root`、`.im-root`、`.hp-root`）**禁止**重新声明 `--bg`、`--panel`、`--panel-solid`、`--text`、`--edge`、`--accent`、`--shadow-*` 等根级令牌来硬编码永夜/白昼双色（允许使用 `--local-name: var(--root-token)` 做作用域内别名前置读取）。
3. **跨画布色彩联动**：WebGL/2D Canvas 引擎通过 `getComputedStyle(mmEl)` 读取 `--neon1` / `--neon2` / `--wave-line` / `--wave-glow`（如基因 `L0` 3D DNA、反射 `L1` 神经束、心跳顶栏 ECG），严禁在 JS 渲染循环中写死不随主题变化的强调色（未命中时的安全兜底除外）。

---

## 2. 色彩与多主题系统（Color & Themes）

### 2.1 根级派生语义令牌（`.MM_root` 默认深色基底）

| 令牌名 | 定义 | 职责与适用范围 |
|---|---|---|
| `--panel-soft` | `color-mix(in srgb, var(--panel-solid) 76%, transparent)` | 次级嵌套区块、列表项、卡片内底衬（浅色主题在 `steel-light` 独立校准） |
| `--accent` | `var(--neon1)` | 语义主强调色 |
| `--accent-soft` | `color-mix(in srgb, var(--neon1) 14%, transparent)` | 选中态背景、徽章轻底 |
| `--accent-glow` | `color-mix(in srgb, var(--neon1) 34%, transparent)` | 激活轮廓与焦点光晕 |
| `--warm` | `var(--neon4)` | 暖色高亮 / 追忆徽章 / 共振态 |
| `--warm-soft` | `color-mix(in srgb, var(--neon4) 14%, transparent)` | 暖色胶囊轻底 |
| `--ok` / `--ok-soft` | `#34d399` / `rgba(52,211,153,.14)` | 健康、成功、已巩固状态（白昼校准为 `#059669` / `.11`） |
| `--warn` / `--warn-soft` | `#fbbf24` / `rgba(251,191,36,.14)` | 警告、临界、待处理（白昼校准为 `#d97706` / `.11`） |
| `--danger` / `--danger-soft` | `#ff6b78` / `rgba(255,107,120,.14)` | 危险、删除、错误状态（白昼校准为 `#dc2626` / `.10`） |
| `--shadow-sm` | `0 2px 10px rgba(0,0,0,.35)` | 常态卡片、浮标、工具栏投影 |
| `--shadow-md` | `0 18px 42px -14px rgba(0,0,0,.65)` | 悬浮卡片、35mm 底片、梦境传送门投影 |
| `--shadow-lg` | `0 28px 68px -16px rgba(0,0,0,.80)` | 模态窗、抽屉、悬停抬升状态 |
| `--surface-highlight` | `inset 0 1px 0 rgba(255,255,255,.06)` | 卡片顶部 1px 高光描边 |

### 2.2 双主校主题全量词表（Primary Calibration Pair）

| 令牌名 | 白昼 (`steel-light` · 主校亮色) | 永夜 (`steel` · 主校暗色) | 说明 |
|---|---|---|---|
| `--bg` / `--bg2` | `#eef1f6` / `#e3e8f0` | `#0b0d10` / `#14171c` | 主画布与底栏渐变背景 |
| `--panel` | `rgba(255,255,255,.80)` | `rgba(15,22,34,.64)` | 毛玻璃标准面板底 |
| `--panel-solid` | `#ffffff` | `#111827` | 实底弹窗、下拉框、读卡容器 |
| `--panel-soft` | `rgba(241,246,253,.90)` | 继承 `color-mix(..., 76%, transparent)` | 嵌套内胆、表格行底 |
| `--edge` / `--edge-strong` | `rgba(15,35,66,.11)` / `rgba(37,99,235,.34)` | `rgba(226,232,240,.12)` / `rgba(96,165,250,.44)` | 细边框 / 激活态边框 |
| `--neon1`（主强调） | **`#2563eb`** | **`#60a5fa`** | 主按钮、滑块、DNA/神经线主色 |
| `--neon2`（次荧光） | `#0ea5e9` | `#93c5fd` | 激活心电、状态点、二次呼吸光 |
| `--neon3` / `--neon4` | `#64748b` / `#d97706` | `#94a3b8` / `#fbbf24` | 辅助灰 / 暖琥珀追忆色 |
| `--text` / `--text-dim` / `--text-mute` | `#0f172a` / `#475569` / `#64748b` | `#edf2f7` / `#94a3b8` / `#64748b` | 三级文字对比阶梯 |
| `--grid` | `rgba(15,35,66,.032)` | `rgba(255,255,255,.024)` | 背景 72px 网格线 |
| `--glow` | `0 8px 28px rgba(37,99,235,.14)` | `0 0 24px rgba(96,165,250,.26)` | 核心唤醒发光投影 |
| `--shadow-sm` | `0 4px 14px -2px rgba(15,23,42,.06)` | 继承暗色基准 | 浅色冷青低噪投影 |
| `--shadow-md` | `0 14px 36px -12px rgba(15,35,66,.12)` | 继承暗色基准 | 浅色卡片悬停抬升 |
| `--shadow-lg` | `0 26px 56px -16px rgba(37,99,235,.18)` | 继承暗色基准 | 浅色模态与强突出 |
| `--surface-highlight` | `inset 0 1px 0 rgba(255,255,255,.95)` | 继承暗色基准 | 白昼卡片顶部瓷感高光 |

### 2.3 其余 4 套派生主题与 `THEME_SWATCH` 代表色
- **`glass` (DeepSeek)**：`--bg:#10162a` · `--neon1:#8ab4ff` · `--neon2:#a8c6ff` · `--neon3:#7fe7d0` · `--font:var(--font-sans)`
- **`digital` (数字生命)**：`--bg:#040810` · `--neon1:#00aaff` · `--neon2:#00ff9d` · `--font:var(--font-mono)`
- **`cyber` (霓虹)**：`--bg:#0a0414` · `--neon1:#ff2e88` · `--neon2:#00f0ff` · `--font:var(--font-mono)`
- **`aurora` (生命线)**：`--bg:#041018` · `--neon1:#00ffc8` · `--neon2:#7dffd4` · `--neon3:#9b8cff` · `--font:var(--font-mono)`

外观抽屉里的 6 张色卡使用 JS 常量 `THEME_SWATCH`（因色卡本身位于全局渲染而非六个独立 `.MM_root` 容器内），其中 `steel-light` 与 `steel` 必须与上表 `#2563eb` / `#60a5fa` / `#0f172a` / `#edf2f7` 严格同步。

### 2.4 宿主页外插槽兜底契约（Out-of-Root Contract）
以下两个组件挂载在 `.MM_root` 外部的 DSH 宿主 DOM 中：
1. **`.MM_tail*`（回合记忆栏 `ForeverTurnTail`）**：所有引用 `--edge`、`--neon1`、`--neon2`、`--text`、`--text-dim`、`--text-mute`、`--font-mono`、`--r-sm`、`--t-fast` 的属性**必须提供宿主 `--dsw-alias-*` + 字面量双层兜底**，例如：
   - `color: var(--text-dim, var(--dsw-alias-text-secondary, rgba(128,128,128,.88)))`
   - `border-radius: var(--r-sm, 8px)`
   - `transition: color var(--t-fast, .16s)`
2. **`.MM_sideLampWrap` / `.MM_sideLamp`（侧边栏 QQ 状态灯）**：严格**禁止使用任何 `--neon*` 或 `--text-*` 面板变量**，仅允许使用 `--MM_lamp`（用户配置覆写）+ `--dsw-*` 宿主 Token + 字面量兜底，保持尺寸 `6px × 6px`。

---

## 3. 排版系统与字号阶梯（Typography & Scale）

### 3.1 标准字体族（严禁在普通组件重声明 `Microsoft YaHei UI` 等分叉栈）
- **通用无衬线 `--font-sans`**：`'Inter','PingFang SC','Microsoft YaHei',system-ui,sans-serif`
- **通用等宽 `--font-mono`**：`'SF Mono','JetBrains Mono','Fira Code',Consolas,monospace`
- **舞台白名单专属字体**（仅限各自舞台使用）：
  - 海马体手写体 `--font-hand`：`LXGW WenKai Local`（内置离线字体 `api/forever/assets/lxgw-wenkai.ttf`）→ `'LXGW WenKai','Kaiti SC','STKaiti','KaiTi','FangSong',serif`
  - 梦境全屏转场：`'Songti SC','Noto Serif SC','STSong',Georgia,serif`
  - 白质星穹：`'Cinzel','Cormorant Garamond','Songti SC',serif` 与 `'Snell Roundhand','Sacramento','Brush Script MT',cursive`

### 3.2 13 档标准字号阶梯（已清零小数奇葩值与 `font-size !important`）

| 阶梯值 | 用途定位 |
|---|---|
| `10px` | 极小角标（`.MM_navCt.alert`、`.MM_secArrow`、白质遥测小字、基因位点标签） |
| `11px` | 辅助元信息、Mono 时间戳、标签、抽屉小标题、表格表头（由原 `10.2–11.8px` 收敛） |
| `12px` | 正文次级说明、按钮、输入标签、表格单元格、搜索框、回合记忆栏（由原 `12.2–12.6px` 收敛） |
| `13.5px` | 模块核心正文基准字号、导航条目、卡片正文（由原 `13/13.2/13.8px` 收敛） |
| `15px` | 卡片/模态标题、核心主标题 `FOREVER`、分区标题（由原 `14/14.5/15.5px` 收敛） |
| `17px` | **白名单专属**：海马体底片与便利贴手写正文（由原 `16.5/17.5/18px` 收敛为清晰单一手写阶） |
| `18px` | 二级模块/弹窗标题、Markdown 阅读 `h2`、品牌 `MM_name`、免疫瓦片主数字 |
| `20px` | 模块主头（`.MM_modHead h2`）与心率 BPM 数字 |
| `22px` | 皮层页主标题 `.cortex-root h1` |
| `26px` | 免疫 KPI 卡片 Hero 数字（`.im-kpiNum`） |
| `28px` / `30px` / `34px` | 梦境传送门标题 / 大倒计时数字 / 梦境全屏转场大字 |

**规则**：新增任何 Shell 组件字号**必须**从 `10 / 11 / 12 / 13.5 / 15 / 18 / 20 / 26` 之中选用，**严禁**出现 `10.4px`、`12.5px`、`14px` 或 `font-size: ... !important`。

---

## 4. 圆角、毛玻璃与层次（Radii, Blur & Elevation）

### 4.1 五档圆角令牌（`--r-*`）
- `--r-xs: 4px` — 微标签、复选框、滚动条滑块、底片齿孔修饰（`2px` 仅限底片物理齿孔）
- `--r-sm: 8px` — 按钮、输入框、小徽标、下拉菜单项、折叠栏、详情内胆
- `--r-md: 12px` — **通用标准面板与卡片统一圆角**（`.MM_panel`、`.MM_rCard`、`.MM_qqCard`、`.MM_itemCard`、`.im-panel`、`.gn-card`、`.rf-plate`、`.cortex-root` 搜索与弹窗）
- `--r-lg: 16px` — 模块主舞台外壳、设置抽屉主体、工坊外框（如白质 `.s1-wrap` / 梦境工坊容器）
- `--r-pill: 999px` — 药丸胶囊（`.MM_nav`、`.MM_status`、`.im-chip`、`Toast` 提示）
- **白名单几何例外**：圆形核心 (`50% !important` 配合 `clip-path: circle(50%)` 与 `aspect-ratio: 1/1` 确保绝对正圆)、海马体 35mm 底片卡 `11px`、悬丝便签 `5px 5px 12px 12px`、书夹 `5px 5px 2px 2px`、皮层折叠底边 `0 0 13px 13px / 0 0 15px 15px`、梦境大拱门 `28px`。

### 4.2 三档毛玻璃模糊令牌（`--blur-*`）
全站所有 `backdrop-filter` **仅允许使用以下 3 个令牌**（已消除原先 `4px..20px` 9 档散落）：
- `--blur-sm: 8px` — 轻浮动标牌、小型徽章与梦境背景轻柔化
- `--blur-md: 12px` — 顶栏 `.MM_header`、导航栏 `.MM_navRail`、设置吸底栏 `.MM_saveBar`、皮层浮层与常规毛玻璃卡片
- `--blur-lg: 18px` — 设置抽屉 `.MM_drawer`、白质追踪详卡 `.s1-trace-card`、海马体 35mm 底片正面 `.dk-face`

---

## 5. 动效、核心心跳与无障碍规范（Motion, Vital Beat & A11y）

### 5.1 统一动效令牌
- **缓动曲线**：`--ease-out: cubic-bezier(.22, 1, .36, 1)`（轻柔微回弹阻尼曲线）
- **三档时长**：
  - `--t-fast: 160ms` — 按钮 hover、输入框边框、焦点轮廓、小标签切换
  - `--t-med: 260ms` — 卡片边框高亮、面板过渡、抽屉滑入、导航滑块
  - `--t-slow: 420ms` — 主题底色切换、暗影渐变、梦境传送门 3D 视差

### 5.2 系统 `prefers-reduced-motion: reduce` 分级策略（关键设计决策）
1. **常规环境与饰品动画**：`prefers-reduced-motion: reduce` 下统一停止背景流动（`.MM_bgGrad`、`.MM_bgGrid`、`.MM_vignette`）、UI 过渡呼吸（`.MM_navSlider`、`.MM_drawerNavBtn`、`.MM_flow`、`.MM_spinIc`、`.MM_breathe`）、抽屉/确认条入场、基因 DNA/反射微粒辅助动画、皮层枝杈与海马体悬丝摇曳。
2. **生命心跳核心永久豁免**：心跳页正中的圆球/环线与心脏双峰跳动（`.MM_coreBtn` 触发 `MM_coreBeat`、`.MM_heart` 触发 `MM_heartBeat`、`.MM_orbit` 旋转环、`.MM_coreRingOuter/.MM_coreRingDash`、`MM_shock` 激活冲击波以及 Canvas 波形 `.MM_coreWave`）属于 FOREVER 核心生命体征反馈（非纯装饰动效），**不在 `prefers-reduced-motion` 下静默**；仅当页面切入后台不可见（`.MM_root[data-hidden="1"]`）时才按省电协议统一暂停循环与动画。

### 5.3 键盘焦点可及性（Keyboard Focus）
- 所有 `.MM_root` 原生可交互元素通过 `:focus-visible` 统一获得 `outline: 2px solid var(--neon1); outline-offset: 2px`。
- 所有自定义样式作用域（`.im-*`、`.gn-*`、`.rf-*`、`.hp-root`、`.cortex-root`、`.s1-*`、`.s3-*`）内的按钮、卡片入口、输入框与开关均显式声明 `:focus-visible` 高亮圈，鼠标点击不触发，键盘 `Tab` 浏览 100% 可见。

---

## 6. 响应式布局断点（Responsive Breakpoints）

全站 CSS `@media` 响应式宽度切换**严格收敛为 3 档**（配合容器内组件自适应 `@container`）：

| 断点 | 作用范围 | 行为规范 |
|---|---|---|
| `1100px` | 宽屏 → 中等分栏 | 统计行 `.MM_statsRow`、基因双栏 `.gn-split`、免疫 4 列 KPI（→ 2 列）与梦境工坊双栏收拢 |
| `860px` | 桌面 → 平板/窄窗口 | 导航栏折行居中、白质星穹/拨盘窄排微调、基因对照网格由 2 列转 1 列、反射规则表紧凑布局、梦境双门与抽屉网格单列化 |
| `640px` | 窄屏 / 侧边紧凑模式 | 顶栏内边距与心电图隐藏（`.MM_ecg`）、抽屉按钮文字隐藏、免疫 KPI 收成单列、表单行 `.MM_field` 改为单列堆叠 |

**容器查询（Container Queries）**：海马体舞台 `.dk-stage` 独立启用 `container-type: inline-size`（断点 `600px / 680px / 960px`），确保底片 2 列网格与便签 3 列晾晒栏只看自身可用宽度而不误判整个窗口尺寸。

---

## 7. 工程护栏与验收门禁（Engineering Guardrails）

任何对 `plugins/dsh-forever/client.js` 的样式修改，合入前必须满足以下机器可检门禁：

1. **禁止反引号**：`const CSS` / `SKIN3_CSS` / `SKIN1_CSS` / `CORTEX_CSS` / `IMMUNE_CSS` / `GENE_REFLEX_CSS` / `HIPPO_CSS` 模板字符串内部（含注释！）**严禁出现反引号 `` ` ``**，否则将提前闭合 JS 模板字面量导致整个前端模块语法崩溃。
2. **禁止裸样式泄漏与僵尸规则**：所有样式必须挂在 `.MM_root` / `.im-*` / `.gn-*` / `.rf-*` / `.hp-root` / `.cortex-root` / `.s1-*` / `.s3-*` 或 `.MM_tail*` / `.MM_sideLamp*` 作用域下；删除 JSX 类名时必须同步清理对应 CSS，不得遗留死规则。
3. **脚本扫描验收门禁**（运行 `scan-inventory.ps1`）：
   - `TokenShadows === 0`（子模块零变量遮蔽）
   - `GhostRules === 0` & `GhostMM === 0`（零死规则与僵尸类）
   - `FontSizeImportant === 0`（零字号 `!important`）
   - `Breakpoints === 3`（仅 `640px / 860px / 1100px`）
   - `Blurs === 3`（仅 `var(--blur-sm/md/lg)`）
4. **插件自动化套件契约**：修改涉及其断言点时（例如 `verify-ui-v7.mjs`、`verify-idle-power.mjs`、`verify-sidebar-lamp.mjs`、`verify-dream-ui.mjs`、`verify-cortex-sort.mjs`），必须同步运行校验；严禁破坏 `.MM_tail*` 宿主 fallback、`.MM_sideLamp` 的 `--dsw-*` 隔离以及省电 `[data-hidden="1"]` 钩子。
