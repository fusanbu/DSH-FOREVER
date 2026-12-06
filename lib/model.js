/**
 * FOREVER 仿生记忆系统 —— 数据模型与路径。
 *
 * 五层，从硬到软：
 *   L0 genome/genome.md  基因：先天布线。FOREVER 自己读，拼进 system，模型零写口。
 *   L1 semantic/USER.md       契约：该做的和不该做的，条件是说得清代价。每轮注入、有预算、可重写。
 *   L2 index/triggers.json    白质：词 → 档案的路由。由 L4 frontmatter 聚合，不手写。
 *   L3 episodic/YYYY-MM-DD.jsonl  海马体：情景钩子。不进注入、带衰减。
 *   L4 cortex/<bucket>/*.md   皮层：长期内容。永不注入、永不衰减。
 *
 * 零依赖：不 import zod，不引 yaml 库。profile 的 node_modules 里没有它们，
 * import 失败会让整个 DSH 起不来。frontmatter 自己手搓。
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** 数据根。`DSH_HOME` 与 config.dataDir 都可覆盖；子结构写死不跟着变。 */
export function dataDirOf(config) {
  if (typeof config?.dataDir === 'string' && config.dataDir.trim() !== '') {
    return resolve(expandHome(config.dataDir.trim()));
  }
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'forever');
}

/**
 * 相对路径的越界判据（2026-11-26 #26）。
 *
 * ── 为什么不再用 `rel.includes('..')` ──
 * 子串判据会误伤正常文件名：`work/v1..v2兼容.md` 这种（历史数据里真有）
 * 会被当成越界，于是那篇档案读不了、改不了、也删不掉 —— 死档案。
 * 真正的越界只有三种：绝对路径、盘符、**某一段正好是 `..`**。
 * 按段比而不是按子串比，两头都准。
 *
 * 这一层只管「相对路径长得对不对」；它最终落在哪个根里，由 store 的
 * `resolveDocPath` 再用 `path.resolve` 前缀断言收口（两道，各管一层）。
 */
export function isSafeRelPath(rel) {
  const s = String(rel ?? '').replace(/\\/g, '/').trim();
  if (s === '') return false;
  if (s.startsWith('/') || /^[a-zA-Z]:/.test(s)) return false;
  return !s.split('/').some((seg) => seg === '..');
}

/**
 * `~` / `~/x` / `~\x` 展开。mnemon 用的是同一套判据。
 *
 * 反斜杠那一支是 Windows 上真正会撞到的写法（2026-11-26 #26）：主人在
 * 「数据目录」里填 `~\桌面\记忆`，只认 `~/` 的话这条路径会被原样当成相对路径，
 * 于是 resolve 到当前工作区下面 —— 库在哪儿完全看启动目录，而且不报错。
 */
export function expandHome(value) {
  const v = String(value ?? '');
  if (v === '~') return homedir();
  if (v.startsWith('~/')) return join(homedir(), v.slice(2));
  if (v.startsWith('~\\')) return join(homedir(), v.slice(2));
  return v;
}

/**
 * 五层的固定子路径。**根可配，子结构不可配。**
 * mnemon 的分工：Host owns every built-in layout; Sources own the data within the chosen root.
 */
export const LAYOUT = {
  // L0 基因：人格正文在数据目录里，由 FOREVER 每轮拼进系统提示词（2026-12-06）。
  // DSH 的 `$DSH_HOME/AGENTS.md` 不再承载人格；它只放工作区指令/迁移指针。
  genome: 'genome/genome.md',
  l1: 'semantic/USER.md',
  l2: 'index/triggers.json',
  // 被归档的取代者留下的版本链账本：源档案搬走之后，frontmatter 扫不到了，
  // 只靠它记住「谁曾经取代过谁」。见 store.rememberSupersedes / supersedeIndexFor。
  supersedes: 'index/supersedes.json',
  l3: 'episodic',
  l4: 'cortex',
  beat: 'beat/state.json',
  beatLog: 'beat/log.jsonl',
  // 主动开口的发件箱：给面板/桌面通知看「她刚才来过」。不是记忆，是收件提示。
  beatOutbox: 'beat/outbox.json',
};

/**
 * 面板主题白名单。宿主用来校验设置，客户端用来渲染选项 —— 两处必须是同一份，
 * 否则「客户端能选、宿主悄悄丢弃」这种不一致会静默吃掉主人的设置。
 */
export const THEMES = ['steel-light', 'steel', 'glass', 'digital', 'cyber', 'aurora'];

/**
 * 心跳核心「启动键」款式白名单。同样是宿主校验 + 客户端渲染共用一份。
 *   heart —— 实心圆底 + 爱心（默认）
 *   ring  —— 纯圆形线条
 */
export const CORE_STYLES = ['heart', 'ring'];

/** 各层默认预算（**字符**，不是字节——中文一个字符 3 字节，按字节估会严重低估）。 */
export const DEFAULT_SETTINGS = {
  /**
   * 自称。只用在**写入契约的示范句**里，不定义人格。
   *
   * 人格本体在 L0（genome/genome.md）与 L1（习惯）里；这里这两个名字只解决一件事：
   * 那段每轮注入的例句，该用谁的口吻举例。留空 = 「我 / 你」的中性说法。
   * 首次向导会从用户原有的人格素材里猜一次，之后由用户自己改。
   */
  selfName: '',
  /** 对用户的称呼。同上，只进示范句。 */
  userName: '',
  /**
   * QQ 看图开关。**默认关。**
   *
   * 关 = 图片字节永不进模型请求：存档照做（零 token，只是磁盘），
   *      但投递的 content 里没有 image part，模型只看到 `[图1]` 占位符，
   *      它会说看不到图 —— 而不是凭占位符瞎猜。
   * 开 = 下载 + 交给宿主 attachments + 拼成 image part，每张都算视觉 token。
   *
   * 为什么不默认开：这是**唯一一个每张图都自动花钱**的开关。
   * 用户在 QQ 上发十张表情包，开着就是十次图片计费。
   */
  qqImageVision: false,
  /**
   * 契约层（`semantic/USER.md`）每轮注入预算。
   *
   * 2026-11-09：L1 从「习惯」改成「契约展示层」之后，这一层的性质变了 ——
   * 它不再是「会长大的行为手册」（那种东西本来就该进 L0），而是**边界清单**：
   * 能被违反的硬约束。条数少，几乎不动。
   *
   * 所以预算从 2800 降到 1200。留这么多不是为了装得下，是为了**装不下时报警**：
   * 契约层一旦开始膨胀，说明又有人把「偏好」当契约往里塞了。
   */
  contractBudget: 1200,
  /**
   * L2 每轮注入预算。
   *
   * 从 900 提到 1800：900 时 77 篇档案只有 9 篇进得去，另外 68 篇的路由
   * 模型从来没见过 —— 档案在硬盘上，入口是断的。
   * 1800 覆盖 19 篇；再往上收益递减（每行 100 出头，加 600 字符约多 5 篇），
   * 所以靠 `l2WordsPerDoc` 压缩单行，而不是无限加预算。
   */
  l2Budget: 1800,
  /**
   * L2 里每篇档案最多列几个词。
   *
   * 为什么要限：一篇档案平均挂十几个触发词，一行就 220 字符，
   * 预算再怎么加也追不上档案增长（77 篇时 2400 字符只装得下 11 篇）。
   * 词表是「这儿有东西」的提示，不是「全部入口」的清册；
   * 省略掉的词由 forever_search 的全文检索兜。
   */
  l2WordsPerDoc: 4,
  /**
   * 是否把「写入契约」注入进去。
   *
   * 关掉它省约 700 字符常驻预算，代价是模型不再被提示该存 ——
   * 迁移后皮层一篇没新增，根因正是这段指令从来没进过注入。
   * 默认开。
   */
  writeContract: true,
  /**
   * 检索回执里要不要顺手带一句「写入提示」。
   *
   * 常驻契约每轮都在念，念多了就麻了；而「翻空了」「只翻到弱命中」
   * 「这条钩子快淡了」这些瞬间，本身就是「这里可能缺一篇档案」的信号 ——
   * 在那一刻说一句，比每轮喊更有用，也不占常驻预算。
   * 默认开；嫌啰嗦可以关掉，检索本身不受影响。
   */
  searchHints: true,
  /**
   * 语义召回总开关。**默认关。**
   *
   * 关着的时候，`vector*` 那一整组字段连读都不读、模块连 import 都不 import ——
   * 检索走的还是原来的 BM25F 一条路，行为与没有这个功能时逐字节相同。
   * 开之前要先有可用的 embedding 服务（本机 Ollama，或任何 OpenAI 兼容接口），
   * 设置页会先探一次再让开。
   */
  vectorEnabled: false,
  /**
   * 本地权重的精度档位。`int8` = 量化版（约 570MB 硬盘 / 1GB 内存，推荐）；
   * `fp32` = 全量版（约 2.2GB / 3GB，给 32G 以上内存的机器）。
   *
   * 它不是「推理参数」—— 真正加载哪个文件由模型目录里的权决定；这里记的是
   * **安装器装的是哪一档**，用来给索引打口径（`bge-m3:int8`），换档时清库重嵌。
   */
  vectorLocalVariant: 'int8',
  /**
   * 本地进程闲置多久自动退出（分钟）。默认 10 分钟，0 = 常驻不睡。
   *
   * 睡着的进程可以把 1GB 运存还给系统，下次检索再自动拉起。**只看真正的
   * embedding 请求**：`GET /health` 探活不续命，否则面板轮询会让它永远不睡。
   */
  vectorIdleMinutes: 10,
  /**
   * 用哪个 embedding 服务。
   *   auto   —— 先探本机 Ollama，探不到再探下面的兼容接口
   *   ollama —— 只认本机 Ollama（默认 http://127.0.0.1:11434）
   *   openai —— 只认 OpenAI 兼容的 /embeddings（云服务或自建都行）
   *
   * 为什么默认 auto：用户装了 Ollama 就该直接能用，没装才退到要填 key 的那条。
   */
  vectorProvider: 'auto',
  /** 兼容接口的根地址（不带 /embeddings），例如 `https://api.siliconflow.cn/v1`。 */
  vectorBaseUrl: '',
  /** 兼容接口的 key。只存在本地 settings.json，不注入任何提示词。 */
  vectorApiKey: '',
  /** 模型名。Ollama 默认 bge-m3；兼容接口按服务商填（如 `BAAI/bge-m3`）。 */
  vectorModel: '',
  /**
   * 本地模型的目录（里面要有 model.onnx + model.onnx_data + tokenizer.json）。
   * 留空 = `<数据目录>/vector/models/bge-m3-onnx`。
   * 只在 provider=local 时用。
   */
  vectorModelDir: '',
  /**
   * 索引自动同步：启动后与本轮写入后，把新增/改过的文档补进向量索引。
   * 关掉就只能手动「重建索引」——文件多了以后手动会忘，所以默认开。
   */
  vectorAutoSync: true,
  /**
   * L3 海马体也进语义召回。
   *
   * 开：预取会多一条「语义最近的两条钩子」，那些没有关键词、只有情绪的时刻
   *     也能被想起来；关：向量只管 L4。
   */
  vectorL3: true,
  /** 语义那一路召回多少条（高于最终条数，给融合留余地）。 */
  vectorPool: 20,
  /** L3 褪色半衰期（天）。对应 galaxy 的 S0。 */
  l3HalfLifeDays: 14,
  /** L3 命中一次涨多少强度（乘数系数）。 */
  l3Boost: 0.8,
  /** 低于这个可检索度就视为「已淡化」。 */
  l3FadeThreshold: 0.12,
  /** 心跳。能量池，不是闹钟。 */
  /**
   * 此刻有没有「开着心跳」。长按核心是唯一的开关，写在设置里，
   * 因为真正到点说话的是宿主调度器，不是面板。
   */
  beatEnabled: false,
  /** 心跳模型的私有会话（独处室）。不挂侧栏，只用来做「说不说」的决定。 */
  beatPrivateSessionId: '',
  /** 心跳模型版本。2 = 100 点精神 / 睡眠模型（2026-11-07）。 */
  beatModelVersion: 2,
  /** 精神上限。满 100，睡 1 小时回 10 点。 */
  beatCapacity: 100,
  /** 旧字段，保留只作最小间隔兜底。 */
  beatRecoverMinutes: 90,
  /** 一次主动开口消耗几点精神。 */
  beatCost: 4,
  /** 静默时段 [起, 止] 小时（本地时间，允许跨零点如 [23, 7]）。 */
  beatQuiet: [23, 7],
  /** 没人应答后，恢复速度乘数（0.5 = 慢一半）。 */
  beatNoReplyPenalty: 0.5,
  /** 连续几次无人应答后进入降频。 */
  beatSilentRounds: 2,
  /**
   * `forever_sleep` 不说时长时睡多久（小时）。
   *
   * 以前这个数只写在代码里（`|| 8`），面板和设置里没有名字 ——
   * 于是「我睡 6 小时就够」这种偏好无处可改，只能每次调工具时手动传。
   */
  beatSleepHours: 8,
  /** 打开心跳的时刻。换机器/重开面板后，运行时长靠它接着算。 */
  beatOnAt: 0,
  /**
   * 是不是攒满才开口。新模型默认 **false**：有精神就能说。
   */
  beatRequireFull: false,
  /** 醒着的时候，基础消耗（点/小时），再乘昼夜曲线。 */
  beatDrainPerHour: 4,
  /** 睡觉恢复速度（点/小时）。 */
  beatSleepPerHour: 10,
  /** 两次主动开口最少隔多少分钟。 */
  beatMinGapMinutes: 90,
  /** 精神低于这个数就进入「困了」状态。 */
  beatDrowsyBelow: 20,
  /**
   * 负向大事件（「不要你了 / 删了你 / 换一个吧」）认不认。
   *
   * 默认**关**：这类词的误伤成本太高（玩笑、引用、转述都会中），
   * 一旦触发就是 +40 冲击、−30 快轴、−5 慢轴、半天压低开口概率。
   * 想开得自己确认过词表再打勾。
   */
  beatStrongNegative: false,
  /**
   * 「她该不该自己睡过去」：你还在场多少分钟内不掷骰子。
   *
   * 这一条是主人点出来的：你还在 DSH 里干活，她不该自己消失。
   * 2026-11-13 之前它叫「睡眠询问的在场闸」—— 询问删掉了，
   * 但这条闸留着，现在管的是 `rollDrowsySleep`。
   * 默认 30 分钟 —— 和 presenceContext 里「还在 DSH 里」那一档对齐。
   */
  beatSleepAskPresentMin: 30,
  /**
   * 旧设置：问过一次「睡不睡」之后的冷却。**2026-11-13 起没有读者**。
   * 留着只是为了老配置文件读进来不报错、面板里改过的人不会看到值突然消失。
   */
  beatSleepAskCooldownMin: 40,
  /**
   * 多久之内在 DSH 里说过话，算「主人正坐在电脑前」。
   * 在电脑前就优先在 DSH 的当天会话里找，不用 QQ 去戳手机。
   */
  beatDshActiveMinutes: 30,
  /**
   * 做梦：默认**关**。
   *
   * 开了之后，每隔 dreamEveryDays 天、过了 dreamAtHour 点，
   * 注入里会多一句「该做梦了」。宿主只提醒，不做梦 ——
   * 真正做梦发生在模型的回合里，产出是提案，主人点头才落盘
   * （见 lib/dream-schedule.js 头注：不让宿主自己调模型，是为了守住单一写者）。
   */
  dreamEnabled: false,
  /** 几天做一次梦。 */
  dreamEveryDays: 7,
  /** 当天几点之后才提醒。默认凌晨 4 点 —— 那会儿没人说话，正好闭馆。 */
  dreamAtHour: 4,
  /** 面板主题。只是观感，不参与任何注入或判定。 */
  theme: 'steel-light',
  /**
   * 心跳核心的「启动键」款式。
   *   heart —— 实心圆底 + 爱心（默认，有底光，蓄力时底光收缩）
   *   ring  —— 纯圆形线条（细线大圆 + 虚线圆 + 中心实心圆 + 爱心，无底光）
   * 同样只是观感，不参与任何注入或判定。
   */
  coreStyle: 'heart',
  /**
   * **一轮**里最多查几次 `forever_search`（0 = 不限）。按轮清零，不是按会话累计。
   *
   * 为什么要设：本地检索本身只要 1~2ms，贵的是**结果进上下文**——一堆摘要加摘录
   * 就能吃掉一轮的小半。所以闸门拦的是「模型这一轮里刷检索」，不是「今天用了几次」。
   *
   * 为什么是 3：一轮里通常「直搜一次 → 换近义词补一次 → 两个子话题各补一次」，
   * 3 次够用；单轮超过 3 次基本就是在瞎猜词了。mnemon 那边一轮只给 2 次 Recall。
   *
   * 2026-11-26 改：以前这个数实际上退化成「整个进程共 4 次」（会话 id 没取到 +
   * 计数从不清零），长会话用着用着就永久锁死。现在按轮清，3 次/轮。
   */
  searchRoundCap: 3,
  /**
   * 皮层检索的分档线（**绝对分，不是归一化到 0~1 的比例**）。
   *
   * 为什么不是 0.25 / 0.6：mnemon 那套是 provider 归一化分，我们这边是
   * 绝对分（整串命中 12、BM25F 每个字段再加分），照搬过来等于把所有结果都判 low。
   *
   * ── 阈值怎么定的 ──
   *
   * 2026-10-27（旧打分，79 篇 213547 字符）：拿 12 个查询采分布，对照「不分档」的基线，
   * 取了 4 / 14：<4 是正文里偶然命中一个词的噪声；4~13 弱命中、整轮限量；≥14 正常给。
   *
   * 2026-11-01 换成 BM25F（IDF + 词频饱和 + 长度归一 + 同义词扩展）后，
   * **分数尺度变了但量级没变**（强查询 50~120、弱命中 5~14），
   * 用 verify-2026-10-27 的同一组查询复跑：分档后仍少发 12 条、丢掉 102 条低分，
   * 「结果里没有 low/unknown」也成立。所以 4 / 14 原样保留，没有跟着调。
   *
   * 以后改 WEIGHTS / BM25 常数 / 同义词表，都要拿这组查询重跑一遍再决定阈值 ——
   * 阈值是跟着打分尺度走的，不是一个「绝对正确」的数字。
   */
  searchScoreLow: 4,
  searchScoreMid: 14,
  /** medium 档在一轮里合计最多留几条。低分噪声不能靠「多换几个词查」堆进来。 */
  searchMediumCap: 4,
  /**
   * 预取开关。默认**开**。
   *
   * 预取是「他话一说完，就先把可能相关的几篇贴到本轮末尾」—— 不花检索次数，
   * 但也意味着**每轮都会多几百字符**。嫌啰嗦可以关，检索本身不受影响。
   */
  prefetchEnabled: true,
  /**
   * 当下注入预算（字符）。
   *
   * ⚠ `personFreshDays` / `personMaxItems` 还在这个对象里，但**已经没有读者**：
   * 2026-11-15 只剩两区之后，每区几条由 `zones.js` 的 `ZONE_LIMITS` 定，
   * 新鲜期由 `injectable()` 按区算（当下 4 小时；余温不注入）。
   * 留着这两个数只是为了让老设置文件不报错，别按它们理解现在的行为。
   */
  personBudget: 900,
  /** @deprecated 无读者。见上面 personBudget 的说明。 */
  personFreshDays: 7,
  /** @deprecated 无读者。见上面 personBudget 的说明。 */
  personMaxItems: 5,

  // ── 记忆模糊化（清晰度轴，见 lib/fuzz.js）────────────────────────────
  /**
   * 总开关。开着时，**只有余温**的 hook 会按年龄投影成更糊的版本，
   * **只影响模型看到的那一句**，磁盘上的原文不动（面板与版本链都还在）。
   * 当下是备忘录，永远清楚；sticky 的誓言也不糊。
   */
  fuzzEnabled: true,

  // ── QQ 通道 ──────────────────────────────────────────────────────────
  /**
   * 总开关。关着的时候不连 WS、不拉进程 —— 不是「连上但不处理」。
   * 「安静地什么都不做」和「开着但不动」在排障时是两回事。
   */
  qqEnabled: false,
  /**
   * NapCat 安装根目录。**这是唯一真源** —— 之后每次启停、更新、读写配置
   * 都从它算，没有第二处硬编码。空 = 用数据目录下的默认位置。
   */
  qqInstallDir: '',
  /** 挂哪个号。空 = 不传 -q，靠二维码登录。 */
  qqUin: '',
  /** OneBot 正向 WS 端口（NapCat 开服务端，我们连过去）。 */
  qqPort: 3001,
  /** WS 鉴权 token。由插件生成、写进 NapCat 配置，用户无感。 */
  qqToken: '',
  /**
   * 白名单：只回这些号。数组里是字符串。
   * 空数组 = **谁都收**，面板会显式警告 —— 这不该是默认，但也不该静默拒绝。
   */
  qqAllowList: [],
  /** 随 DSH 启动自动拉起 NapCat。 */
  qqAutoStart: true,
  /**
   * 收到 QQ 消息后是否自动起一轮会话回复。
   * 关掉的话只入库不回复 —— 那是「只记不回」的观察模式，用来先观察会不会封号。
   */
  qqAutoReply: true,
  /**
   * QQ 会话的「房间」放哪个工作区。空 = `~/Documents/鲸鱼娘的私人分组`。
   *
   * 2026-11-10：从「她的QQ」改名。这个分组不只装 QQ —— 微信/电话/B站将来也建在这里，
   * 叫「她的QQ」名不副实。旧目录名仍在 `qqWorkspacePath()` 里留了兼容链，不会被搬动。
   *
   * 为什么单独一个工作区：QQ 的对话不该跟主人正在用的会话混在一起。
   * 一天一个会话窗口，按 `26.11.02` 这种日期命名。
   */
  qqWorkspacePath: '',
  // ── 抽屉里那五张「还没接入」的卡片（2026-11-10）──
  //
  // 默认全关。它们现在**没有任何实现去读**，只是先把「用户想不想要这一类」记下来，
  // 等真接入时不用再问一遍。QQ 不在这一组里 —— 它有真开关 `qqEnabled`。
  //
  // 为什么 QQ 默认 false：新装用户没装 NapCat、没扫码、没配白名单，
  // 默认打开只会在后台空转并刷一串「连不上」。想用的人自己开。
  itemEnabledWechat: false,
  itemEnabledPhone: false,
  itemEnabledDouyin: false,
  itemEnabledBili: false,
  itemEnabledWallet: false,
  /** 多少天整理一次。一周是默认。 */
  qqTidyEveryDays: 7,
  /**
   * 周期性整理总开关。
   *
   * 关掉的话会话永远不会被归档，侧栏会一天长一个 —— 那是会失控的。
   * 但第一次开之前应该先看一次整理产出长什么样，所以留了这道开关。
   */
  qqTidyEnabled: true,

  // ── 拟人化收发 ──────────────────────────────────────────────────────
  /**
   * **拟人节奏总开关**（2026-11-08 主人定）。
   *
   * 关掉 = 回复速度恢复「模型一吐完就发」的默认状态：
   *   · 不做「看一眼手机」的随机等待（入站零延迟）
   *   · 不垫「等下」那句话（bridgeAfterMs 视为 0）
   *   · 开口前不犹豫（leadInMs 视为 0）
   *   · 气泡之间不按打字速度停顿（间隔视为 0）
   *   · 不模拟「走神」
   *   · 不发「正在输入…」
   *
   * **拆分本身不受影响** —— 拆几条、去哪几个逗号断，仍然照旧。
   * 主人原话：「切词气泡这些保持不变固定开启」。
   * 所以这个开关管的是「时间」，不是「形态」。
   *
   * 为什么要有：拟人是给「像真人」的场景用的；有人要的是「快」，
   * 或者压根不在乎像不像人（比如自己拿它当工具使）。做成开关比调参数省事。
   */
  qqHumanPace: true,
  /** 拆分总开关：关掉就退回「一整坨发出去」（排障用，与节奏开关无关）。 */
  qqChatty: true,
  /** 单条气泡的目标长度（字）。手机 QQ 一屏约 60~80 字。 */
  qqBubbleMaxLen: 60,
  /** 一次最多拆几条。**别设太大** —— 连珠炮是封号常见诱因。 */
  qqBubbleMax: 5,
  /**
   * 条间停顿下限（毫秒）。
   *
   * 2026-11-03 从 1500 提到 2500：主人实测「回复太快了」。原值在
   * 真人尺度上偏快，详见 chatty.js 里 humanDelay 的说明。
   */
  qqBubbleGapMinMs: 2500,
  /** 条间停顿上限（毫秒）。9 秒：真人打完一句会回看一眼再发下一句。 */
  qqBubbleGapMaxMs: 9000,
  /**
   * 每字打字时间（毫秒）。
   * 400ms ≈ 150 字/分钟 —— 已经偏快，但把「边想边打」折进去了。
   * 真人手机打中文约 30~50 字/分钟（1200~2000ms/字），那是纯打字不含想。
   */
  qqTypingPerCharMs: 400,
  /** 「走神」概率：偶尔停下来干别的，插一次 5~15 秒。 */
  qqWanderRate: 0.12,
  /**
   * 开口前的犹豫（毫秒）。0 = 用默认的 2~4 秒随机。
   *
   * 没有这一下的话，观感是消息「弹」出来；有这一下才是「她拿起手机」。
   */
  qqLeadInMs: 0,
  /**
   * 收到消息后多久「看一眼手机」—— 下限。
   *
   * 规则只有一条：第一条消息进来时抽一个 [min, max] 的随机数，
   * 到点把手上攒的都交出去。**不因为新消息重置**（那就变回「等你说完」了）。
   *
   * 效果：有时 3 秒就看、只看到一句；有时 10 秒才看、几条一起答。
   * 比「永远把三句并成一次答」更像真人。
   */
  qqLookMinMs: 3000,
  /** 看一眼手机 —— 上限。别设太大，超过 20 秒等待感很明显。 */
  qqLookMaxMs: 12000,
  /** 「对方正在输入…」。实测 NapCat 4.18.42 支持；换版本可能失效，但不影响发消息。 */
  qqTypingIndicator: true,
  /**
   * 侧栏那颗小灯「在线」的颜色（#rgb / #rrggbb）。
   *
   * 为什么给死值而不借宿主 token：`--dsw-alias-brand-primary` 在浅色主题里
   * 是 bluish-1000（偏蓝的深灰），画出来像「离线」；而且取色器显示的和
   * 灯实际用的对不上。给死值，看得见什么就是什么（2026-11-03）。
   */
  qqLampOnColor: '#0ea5e9',
  /** 侧栏小灯「离线」的颜色。 */
  qqLampOffColor: '#9aa3ad',
  /**
   * 她跑多久之后，插件替她垫一句「等下」。
   *
   * 生图能跑五六分钟，那段时间对面完全安静，观感像掉线。
   * 真人在忙会先吭一声。这句**由插件说**，因为模型这时正忙着连续调工具，
   * 中途没有插话的余地（steer 只能改方向，发不出「先回一句」）。
   *
   * 默认 3 分钟：普通对话和「想一想」都不该被打断，
   * 只有真的跑工具跑了几分钟才值得吭一声（2026-11-03 从 25 秒调上来）。
   * 0 = 关掉。
   */
  qqBridgeAfterMs: 180000,
};

/** 一个桶（cortex 下的一级目录）。用户的「工作 / 日常 / 备用」落在这里。 */
export const BUCKETS = ['identity', 'work', 'daily', 'spare'];

/**
 * 泛词：**不宜当触发词**的词。
 *
 * 判断标准不是「短」或「常见于正文」，是「它指向的东西太多，做路由等于没有路由」——
 * 「记忆」「插件」「设计」挂在任何一篇上都对，但搜它的时候你不知道会落到哪篇。
 * 这类词留给全文检索（IDF 会压它的分），不进白质路由。
 *
 * 注意：只挡**整词等于**这些词的情况。「记忆可视化」「插件市场」这种短语是具体话题，
 * 不挡 —— 有人真的会拿它当入口。
 *
 * 为什么要有它：路由是一对一的（一个词只指一篇），一个泛词占了位，
 * 后面真正想用这个词的档案就抢不到了；而且 L2 每轮只有 1800 字符，
 * 用一行去放「记忆」这种词，等于白扔。
 */
export const GENERIC_TRIGGERS = new Set([
  '记忆', '插件', '设计', '配置', '设置', '系统', '功能', '问题', '方法', '方案',
  '工具', '项目', '文件', '代码', '测试', '改造', '实现', '记录', '说明', '总结',
  '文档', '档案', '数据', '流程', '机制', '结构', '处理', '使用', '开发', '更新',
  '版本', '内容', '情况', '相关', '部分', '时候', '东西', '检索', '搜索', '查询',
  // ── 时间词（2026-11-09 加）──
  //
  // 它们不是「太泛」，是**根本不是话题**：任何一句日常闲聊都带着「今天」「现在」。
  // 让它们进检索，等于给每篇写着「今天下午……」的档案装了一个万能入口 ——
  // 实测：「今天天气怎么样」能把一篇 L3 档案顶成 medium 命中。
  // 时间信息该由 `at` / `note` 表达，不该由词频表达。
  '今天', '昨天', '前天', '明天', '后天', '现在', '刚才', '刚刚', '最近', '以后',
  '以前', '之前', '之后', '上午', '中午', '下午', '傍晚', '晚上', '深夜', '凌晨',
  'dsh', 'forever', 'plugin', 'config', 'update', 'test', 'design', 'system',
  'file', 'code', 'tool', 'project', 'memory', 'search', 'doc', 'docs',
]);

/** 一个词是不是泛词（先归一化，大小写与空白都不算差）。 */
export function isGenericTrigger(value) {
  return GENERIC_TRIGGERS.has(normKey(value));
}

/** 触发词的条数建议：少于这个数说明入口太少，多于这个数说明没挑过。 */
export const TRIGGER_MIN = 3;
export const TRIGGER_MAX = 8;


/** L3 条目里允许出现的字段。多出来的会被丢掉，避免磁盘上长杂草。 */
export const EPISODE_FIELDS = [
  'id',
  'version',
  'at',
  'hook',
  'refs',
  'tags',
  'strength',
  'hits',
  'lastTouchedAt',
  'consolidatedAt',
  'supersedes',
  /** 哪条老轴（只为读 2026-11-09 之前的旧数据；新写入只看 `zone`）。见 decay.js。 */
  'track',
  /** 不参与遗忘（誓言、关系本身）。见 decay.js。 */
  'sticky',
  /**
   * 收工了没有。
   *
   * 为什么需要这个：一条已经转存进档案的钩子如果还开着，会一直挂在注入里 ——
   * 那件事明明办完了，注入里却读起来像还没办。
   *
   * 所以 `open: false` 的条目不再进注入，但**不删、不淡**：它还是一条关于那天的记忆，
   * `forever_search` 搜得到，面板里也还在。只是不再每轮提醒了。
   *
   * 2026-11-09 待办区取消后，这个字段只剩「转存完自动收工」一个生产者。
   */
  'open',
  /** 什么时候被标成收工的。给人看的时间线。 */
  'closedAt',
  /** 老字段：`todo`（待办）/ `state`（近事）。只为读老数据保留，新写入不再靠它分区。 */
  'type',
  /**
   * 两区（2026-11-15 起的唯一分区依据）：`present` 当下 / `moment` 余温。见 lib/zones.js。
   *
   * 和 `track` 的关系：`zone` 是新的，`track` 只为读老数据留着。
   * 新写入只写 `zone`。
   */
  'zone',
  /** 当下：到期时刻（写入时算好，默认 4 小时后）。 */
  'expiresAt',
  /** 老字段：近况的最后确认时刻。近况区 2026-11-15 已删，不再有生产者。 */
  'confirmedAt',
  /** 老字段：近况的起点。同上，已无读者。 */
  'sinceAt',
  /** 老字段：待办区的到期时刻。待办区 2026-11-09 取消后不再有生产者，只留着读旧数据。 */
  'dueAt',
  /**
   * 余温的三阶模糊（2026-11-28 第 6 批）：写入时预写，按时间切换。
   * `mid` = 中期模糊画面，`echo` = 远期余韵。见 lib/fuzz.js。
   */
  'mid',
  'echo',
  /**
   * 余温的「态度句」：一句不带细节的结论，例：「他不喜欢那家店」。
   *
   * 为什么需要它：模糊到第三四档时只剩下感觉，而「感觉」没法从原话里用规则切出来
   * （「主人说糖醋排骨太甜，下次不去了」→「他不喜欢那家店」是语义压缩，不是删字）。
   * 所以写入时顺手让模型给一句，模糊时直接用。
   *
   * ★ 2026-11-28：新写入统一存 `echo`；这个字段只为读老数据保留（`echo || gist`）。
   */
  'gist',
  /** 余温：这一行是不是某次「追问后固化」写下的（面板上标「被改写 N 次」用 version）。 */
  'resolvedAt',
  /**
   * 这条记忆是从哪个通道进来的：`ds`（DSH 窗口，默认）/ `qq` / `self`（她自己说的）。
   *
   * 为什么值得单独记：同一句「我去吃饭了」，从 QQ 说的和从窗口说的，
   * 语义完全同权 —— 但事后要能回答「主人那天是在外面跟我说的」，
   * 这是场景，不是噪音。检索默认不看它，只在需要时用来筛。
   */
  'source',
  /** 通道对端身份。QQ 是 user_id。**不是**记忆内容的一部分，只是来源坐标。 */
  'peerId',
];

/**
 * 当下注入参数。
 *
 * ⚠ **2026-11-15 起大部分已无读者**：只剩两区之后，每区几条由 `zones.js` 的 `ZONE_LIMITS` 定，
 * 寿命由 `injectable()` 按区算。这个对象只留 `personBudget` 还有用（注入总预算），
 * 另两个字段留着是为了老设置文件不报错。
 */
export const PERSON_TRACK_DEFAULTS = {
  /** 注入总预算（字符）。现在只有「当下」这一段。 */
  personBudget: 900,
  /** @deprecated 无读者。区内的条数上限见 zones.js 的 ZONE_LIMITS。 */
  personFreshDays: 7,
  /** @deprecated 无读者。同上。 */
  personMaxItems: 5,
};

/** 生成 id：时间前缀 + 随机，保证同一毫秒内也不撞。 */
export function newId(prefix = 'e') {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}`;
}

/** 本地日期 YYYY-MM-DD（**不用 UTC**，否则晚上写的记到昨天去）。 */
export function localDay(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 按字符数截断，保留完整行。返回实际发出的行与被丢弃的行数（静默截断要记账）。 */
export function joinWithin(lines, budget) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    const cost = line.length + 1;
    if (used + cost > budget) break;
    out.push(line);
    used += cost;
  }
  return { body: out.join('\n'), kept: out.length, dropped: lines.length - out.length };
}

/**
 * frontmatter 解析。只认 `key: value` 与 `key: [a, b]` 两种形态。
 *
 * 刻意不用 yaml 库：profile 里没有它，而我们需要的东西只有一小撮。
 * 解析不了的行使整篇当作「无 frontmatter」，不当成错误 —— 一篇写坏的文件
 * 不该让整个扫描失败。
 *
 * ── 2026-11-26 往返修复（#03）──
 *
 * 1. 分隔符按**整行**匹配：`^---\r?\n ... \r?\n---` 且 `---` 后必须是行尾或文件尾。
 *    以前用 `indexOf('\n---', 3)`，正文里的 `\n---foo` 会被误当成头尾分界。
 * 2. 正文首尾只剥**写入侧**那一层结构空行。写入格式固定是
 *    `---\n<head>\n---\n\n<body>\n`，所以读回来时要剥掉开头空行与结尾换行。
 *    以前只剥开头一个 `\n`、结尾那个一直留着，每次 update 再包一层 → 每次 +2 行。
 * 3. 引号值优先 `JSON.parse`：写入侧用 `JSON.stringify`，反斜杠、双引号、
 *    含逗号的数组元素都能无损往返；手改的旧 Markdown 再退回宽松解析。
 */
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function parseFrontmatter(text) {
  const src = String(text ?? '');
  const match = FRONTMATTER_RE.exec(src);
  if (match === null) return { meta: {}, body: src };
  const head = match[1];
  // 旧文件可能已经被历史版本叠过空行；一次剥净，之后写入侧保证只加一层。
  const body = src
    .slice(match[0].length)
    .replace(/^(?:\r?\n)+/, '')
    .replace(/(?:\r?\n)+$/, '');
  const meta = {};
  for (const raw of head.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (value === '') {
      meta[key] = '';
      continue;
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = parseList(value);
      continue;
    }
    meta[key] = unquote(value);
  }
  return { meta, body };
}

/** 数组值：优先 JSON（写入侧就是 JSON），失败再按引号感知的逗号切。 */
function parseList(value) {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v ?? '')).filter((v) => v !== '');
    }
  } catch {
    /* 手改的旧格式，往下走 */
  }
  return splitList(value.slice(1, -1))
    .map((s) => unquote(s.trim()))
    .filter((s) => s !== '');
}

/** 不靠 JSON 的逗号切分，但尊重引号与反斜杠转义 —— `["a,b", "c"]` 不会被劈开。 */
function splitList(raw) {
  const out = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  for (const ch of String(raw ?? '')) {
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote !== '') {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ',') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function unquote(v) {
  const s = String(v ?? '').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      /* 不是合法 JSON（手改的），用宽松反转义 */
    }
    return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }
  return s;
}

/**
 * 把 markdown 按标题切成可折叠的段，段内一行一条。
 *
 * 界面用它把 `## 称呼与位置` 变成折叠标题、下面挂那两条 ——
 * 而不是把分组名重复打在每一张卡上。L0 与 L1 共用这一个解析器，
 * 所以两页的折叠行为天然一致，不会一边有一边没有。
 *
 * `level` 保留下来，调用方自己决定缩进几层（L0 有 `##`，个别地方还有 `###`）。
 */
/**
 * 剥 HTML 注释，但**保留原来的行数**。
 *
 * 为什么不能用 `replace(/<!--...-->/g, '')` 直接删：注释里自带换行，删掉整段
 * 会让后面的行整体前移，而界面回写时是按**原始文件**的行号定位的 ——
 * 结果就是点第 8 条、改掉第 7 条（2026-10-29 审查报告实测）。
 *
 * 这里把注释的每个非换行字符换成空、换行原样留下，行号就不会漂。
 */
export function stripCommentsKeepLines(text) {
  return String(text ?? '').replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));
}

export function parseSections(text, { topLabel = '' } = {}) {
  const raw = stripCommentsKeepLines(text);
  const sections = [];
  let cur = null;
  const push = () => {
    if (cur !== null) sections.push(cur);
  };
  raw.split(/\r?\n/).forEach((line, idx) => {
    const t = line.trim();
    if (t === '') return;
    const head = /^(#{1,4})\s+(.+)$/.exec(t);
    if (head !== null) {
      push();
      // 一级标题是文件自己的名字（`# 基因` / `# 习惯`），外层卡片已经写了，
      // 所以在这里降级成「无标题段」，不占一个折叠块的名字。
      const level = head[1].length;
      cur = {
        key: `S${idx}`,
        level,
        title: level === 1 ? '' : head[2].trim(),
        items: [],
        pos: 'top',
      };
      return;
    }
    if (cur === null) cur = { key: 'S0', level: 0, title: '', items: [], pos: 'top' };
    // `raw` 保留原文：界面改这一条时要原样写回整行。
    const body = t.replace(/^-\s+/, '');
    if (body.trim() === '') return;
    cur.items.push({ id: `L${idx}`, line: idx, raw: t, text: body });
  });
  push();
  // 一级标题如果自己有内容，它的名字该是什么？
  // L1 的顶部是总述，L0 的顶部也是总述。两边标签不同，
  // 所以由调用方给，不能写死一个 —— 否则基因页会莫名其妙出现别的标题。
  if (topLabel !== '') {
    for (const s of sections) {
      if (s.level === 1 && s.title === '' && s.items.length > 0) s.title = topLabel;
    }
  }
  return sections.filter((s) => s.items.length > 0 || s.level >= 2);
}

/**
 * 归一化：转小写、压空白。
 *
 * ── 空格的规矩（2026-11-26 统一）──
 *
 * `buildRoutes` 和 `matchRoutes` 以前各用一套：一边把空格**全删**，
 * 一边只「压成一个」。于是触发词写成「QQ 通道」的档案，键变成 `qq通道`，
 * 而用户说的「QQ 通道」归一成 `qq 通道` —— `includes` 永远 false，
 * 那条路由等于不存在，而且没有任何报错（预取只是「没命中」）。
 *
 * 现在的口径：**中文两侧的空格都不算字**（「QQ 通道」≡「QQ通道」；
 * 中文之间本来就不写空格，那里的空白只是输入法/排版的习惯），
 * **拉丁词之间的空格算词边界**（`web server` 不能变成 `webserver`，
 * 那是另一个词）。
 */
export function normKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    // 中文前后贴着的空白：删（不是压）。两轮处理，这样「QQ 通道 」「 通道 QQ」都收敛。
    .replace(/([\u4e00-\u9fa5])\s+/g, '$1')
    .replace(/\s+([\u4e00-\u9fa5])/g, '$1')
    .trim();
}

/**
 * 一行契约是什么？界面、编辑、渲染三方共用这一套。
 *
 * ── 2026-11-26 两处对齐 ──
 *
 * 1. **去掉 `line.includes('-->')`**。以前凡是正文里带箭头 `A --> B` 的行
 *    都被当成「注释残片」丢掉，于是那条规矩在面板里隐身、却照常每轮注入 ——
 *    看得见的和真正生效的不是同一批，这是最难查的一种。
 *    注释已经由 `stripCommentsKeepLines` / `renderContractLayer` 整块剥掉了，
 *    这里再判一次只会误杀。
 * 2. **标题层级统一到 `##`~`####`**。以前这里只认 `##`，而 `parseSections` 认到 `####`——
 *    一篇写着 `### 分组` 的契约，界面把它当条目、渲染器也当条目（多出一个 `- ###`），
 *    换个人写 `##` 就正常。同一种东西两种写法得到两种结果，就是没规矩。
 */
export function parseContractLine(raw) {
  const line = String(raw ?? '').trim();
  if (line === '') return null;
  if (/^#{2,4}\s+/.test(line)) {
    return { kind: 'group', raw: line, text: line.replace(/^#{2,4}\s+/, '') };
  }
  if (/^#\s/.test(line) || line.startsWith('<!--')) return null;
  const text = line.replace(/^-\s+/, '');
  if (text.trim() === '') return null;
  return { kind: 'item', raw: line, text };
}

/**
 * 把 L1 正文拆成一条条，带行号与所属分组。
 *
 * **必须和 `prompt.js` 的 `renderContractLayer` 用同一套规则**：注释整块剥掉、
 * `##` 是分组、其余非空行是条目。两边不一致的话，界面上看到的「一条」和实际注入的
 * 「一行」会对不上 —— 那种错最难查，因为两边单独看都自洽。
 */
export function contractItemsOf(text) {
  const raw = stripCommentsKeepLines(text);
  const out = [];
  let group = '';
  let groupTitle = '';
  raw.split(/\r?\n/).forEach((line, idx) => {
    const parsed = parseContractLine(line);
    if (parsed === null) return;
    if (parsed.kind === 'group') {
      groupTitle = parsed.raw;
      group = parsed.text;
      return;
    }
    out.push({
      id: `L${idx}`,
      line: idx,
      raw: parsed.raw,
      text: parsed.text,
      group,
      groupTitle,
    });
  });
  return out;
}
