/**
 * 拟人化收发：拆气泡、拟人停顿、连发合并、正在输入。
 *
 * 解决三种"机器人味"：
 *   1. 出站：一大坨回复一次发出去 —— 人是一句一条。
 *   2. 出站：两条之间零间隔 —— 人打字有停顿。
 *   3. 入站：一句一轮回 —— 人不会每听到一句就抢答。
 *
 * 零依赖，纯函数 + 小类。接线在 conversation.js 与 index.js。
 *
 * ── 参数为什么是这些值（设计依据）──
 *
 * · **60 字气泡上限**：手机 QQ 一屏约 4~6 行 ≈ 60~80 字，超过就该拆。
 * · **5 条封顶**（参考实现原为 8）：它自己说「连珠炮是封号常见诱因」，
 *   却把「发 1 条」变成「最多发 8 条」—— 这两句是矛盾的。5 条是保守值。
 * · **1.5 秒间隔下限**（原为 1.2）：真人在 QQ 上手打，两条消息之间
 *   极少短于 1.5 秒。1.2 秒在这个尺度上偏快。
 * · **45ms/字**：≈22 字/分钟，真人手机打中文的慢速区间。
 *   「慢一点」比「快」更像在认真回话。
 * · **±25% 抖动**：小于 10% 感知不到，大于 40% 会偶尔慢得可疑。
 */

import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

/* ────────────────────────── 本机图片白名单 ────────────────────────── */

/**
 * 哪些地方的图片可以当「她发的图」发出去（2026-11-26 #22）。
 *
 * 只允许：当前工作区、`$DSH_HOME/attachments`、`$DSH_HOME/forever/media`、系统临时目录。
 * 以前任何绝对路径都会被打包发给 QQ —— 模型只要在回复里写
 * `![x](<C:\Users\...\桌面\身份证.png>)`，那张图就跟着消息飞出去了。
 * 越界的路径**原样留在文本里**（不发图），人能看见它是从哪儿来的。
 */
export function isAllowedImagePath(file) {
  let abs;
  try {
    abs = resolve(String(file ?? ''));
  } catch {
    return false;
  }
  if (abs === '') return false;
  const home = String(process.env.DSH_HOME ?? '').trim() || join(homedir(), '.dsh');
  const roots = [process.cwd(), join(home, 'attachments'), join(home, 'forever', 'media'), tmpdir()];
  return roots.some((root) => {
    let r;
    try {
      r = resolve(root);
    } catch {
      return false;
    }
    return abs === r || abs.startsWith(r + sep);
  });
}

/* ────────────────────────── markdown 清理 ────────────────────────── */

/**
 * 把 markdown 的**标记**去掉，留下内容。
 *
 * 为什么必须有这一步：她在 DSH 里说话会带 `**粗体**`、`- 列表`、`### 标题`。
 * 这些东西在聊天窗口里不会渲染，只会显示成一堆星号和井号。
 * 拆成气泡之后更糟 —— 每个气泡都挂着几个星号，比一整坨更难读。
 *
 * 注意：这是**清理标记，不是改写内容**。一个字都不该丢。
 *
 * @param {string} text
 */
export function stripMarkdown(text) {
  let s = String(text ?? '');
  // 代码围栏里的内容不动（那是真的代码，星号是代码的一部分）
  const fences = [];
  s = s.replace(/```[\s\S]*?```/g, (m) => {
    fences.push(m);
    return `\u0000FENCE${fences.length - 1}\u0000`;
  });

  s = s
    // 标题 ### xxx -> xxx
    .replace(/^#{1,6}\s+/gm, '')
    // 粗体 / 斜体 / 删除线：**x** __x__ *x* _x_ ~~x~~
    .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/(?<![\w*])_(.+?)_(?![\w*])/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    // 行内代码 `x` -> x
    .replace(/`([^`\n]+)`/g, '$1')
    // 无序列表 -*+ 开头 -> 去掉符号（保留缩进层级感用一个点）
    .replace(/^(\s*)[-*+]\s+/gm, '$1· ')
    // 有序列表 1. 保留数字（那是有信息量的）
    // 引用 > xxx
    .replace(/^>\s?/gm, '')
    // 链接 [文字](url) -> 文字 (url)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）')
    // 水平线
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    // 多余空行
    .replace(/\n{3,}/g, '\n\n');

  // 还原代码围栏
  s = s.replace(/\u0000FENCE(\d+)\u0000/g, (_m, i) => fences[Number(i)] ?? '');
  return s.trim();
}

/* ────────────────────────── 出站：拆气泡 ────────────────────────── */

/**
 * 「她还在忙，先吭一声」的短句池。
 *
 * 为什么需要：生一张图要五六分钟，那段时间对面完全安静 ——
 * 观感不是「她在忙」，是「她掉线了」。真人会先说一句「等下」。
 *
 * 为什么由插件说、而不是让模型说：那一轮里模型正忙着连续调工具，
 * 中途没有插话的机会（steer 只能改方向，发不出「先回一句」）。
 *
 * ── 为什么全是「万能句」、不分场景（2026-11-03 定稿）──
 *
 * 试过分档（按工具调用次数分轻/中/重），也试过按内容猜（生图说「在弄图」），
 * 都被主人否掉了，理由很准：**猜错场景比不猜更尬**。
 * 「发张自拍」配一句「正在对付它呢」，听着像她跟照相机打起来了。
 *
 * 所以只留一条标准：**不管她在干嘛，这句话都得成立**。
 * 也就是说只表达「有点耗时 + 你等等」，绝不说在做什么。
 */
const BRIDGE_LINES = [
  '嗯……稍微等等。',
  '稍微给我点时间……',
  '耐心点哦……等一下。',
  '唔，我想想。',
  '嗯……等等……',
];

/**
 * 挑一句垫话。**不重复上一句** —— 连着两次「嗯…等下」比不说还假。
 *
 * @param {{last?:string, random?:()=>number}} [opts]
 * @returns {string}
 */
export function pickBridgeLine(opts = {}) {
  const pool = BRIDGE_LINES.filter((s) => s !== opts.last);
  const list = pool.length > 0 ? pool : BRIDGE_LINES;
  const rnd = typeof opts.random === 'function' ? opts.random : Math.random;
  const idx = Math.min(list.length - 1, Math.floor(rnd() * list.length));
  return list[idx] ?? BRIDGE_LINES[0];
}

/**
 * 从正文里抽出「本机图片路径」，返回 `{text, images}`。
 *
 * 她生完图常把回复写成 `![自拍](<C:\…\x.png>)` 或 `![自拍](C:/…/x.png)`。
 * 那是**本机路径**，原样发到 QQ 只会显示一串路径 —— 所以先摘出来，
 * 交给通道当图片发（OneBot 认 `{type:'image', data:{file:'file:///…'}}`）。
 *
 * 只认本机绝对路径（盘符或 `/` 开头）。http(s) 链接不动它 ——
 * 那是她真的想让人点开的东西。
 *
 * @param {string} text
 * @returns {{text:string, images:string[]}}
 */
export function extractLocalImages(text) {
  const src = String(text ?? '');
  const images = [];
  // ![alt](<C:\path with space\x.png>)  或  ![alt](C:/x.png)
  const re = /!\[[^\]]*\]\(\s*<?((?:[A-Za-z]:[\\/]|\/)[^)>\n]+?\.(?:png|jpe?g|webp|gif))>?\s*\)/gi;
  let rest = src.replace(re, (_m, p) => {
    const path = String(p).trim();
    // 越界的路径不当图片发，但**原文留着**：人能看见她指的是哪张、为什么没发出去。
    if (!isAllowedImagePath(path)) return _m;
    images.push(path);
    return '';
  });
  // 顺手把残留的空行压一下，别让气泡里留一堆空白
  rest = rest.replace(/\n{3,}/g, '\n\n').trim();
  return { text: rest, images };
}

/**
 * 把一整段回复拆成"像人一句一句"的气泡数组。
 *
 * ── 2026-11-08 重写：逗号也是发送点 ──
 *
 * 主人观察了几天真人 QQ：**很少出现逗号** ——「需要逗号的时候一般就发出去了」。
 * 所以切割点从「只有句末标点」扩成「句末标点 + 逗号/顿号」。
 *
 * 规则，从粗到细：
 *   1. **模型自己换的行 = 天然的一条**（最高优先级）。
 *   2. 一行内部：句末标点先切，逗号/顿号也切 —— 但左边正文攒够 MIN_CLAUSE 字才切，
 *      否则「嗯，」会被单独发出来，像结巴。
 *   3. 括号里**一律不切**。她的大段心声是 `（……）`，劈开就散架了。
 *   4. 条数超 maxBubbles 时**均分合并**（不是全塞末尾 —— 那会变成一堵墙）。
 *      合并后的那条就是「偶尔整句发出去、带逗号」的形态。
 *   5. 最后才清标点：切点上的 `，、。；` 去掉，`！？…` 保留（那是语气）。
 *
 * **条数跟着「她说了多少」走**：话多的人设自然切出一串，话少的就一两条。
 * 这里不写死条数，切多少由 punctuation + MIN_CLAUSE + maxBubbles 三件事共同决定。
 *
 * @param {string} text
 * @param {{maxLen?:number, maxBubbles?:number, cleanMarkdown?:boolean, minClause?:number}} [opts]
 *   maxLen     单条硬上限（超过就软切/硬切），默认 60
 *   maxBubbles 一次最多几条，默认 5（连珠炮是封号常见诱因）
 *   minClause  逗号切点的最小正文长度，默认 MIN_CLAUSE(4)
 */
export function splitReply(text, opts = {}) {
  const maxLen = Number(opts.maxLen) > 0 ? Number(opts.maxLen) : 60;
  const maxBubbles = Number(opts.maxBubbles) > 0 ? Number(opts.maxBubbles) : 5;
  const clean = opts.cleanMarkdown !== false;
  if (!text || !String(text).trim()) return [];

  const source = clean ? stripMarkdown(text) : String(text);

  const lines = source
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // 代码围栏（``` 开到 ``` 收）先合成一个整体 —— 代码从中间劈开比发一大条更糟。
  const chunks = [];
  let fence = null;
  for (const line of lines) {
    if (fence !== null) {
      fence += '\n' + line;
      if (line.includes('```')) {
        chunks.push(fence);
        fence = null;
      }
      continue;
    }
    if (line.startsWith('```')) {
      fence = line;
      continue;
    }
    chunks.push(line);
  }
  if (fence !== null) chunks.push(fence);

  // ── 2026-11-08 重写切割：逗号也是发送点 ──
  //
  // 主人观察真人 QQ：很少出现逗号 ——「需要逗号的时候一般就发出去了」。
  // 所以切割点有两级：
  //   1) 句末标点：。！？…；
  //   2) 逗号 / 顿号 —— 但**攒够 minClause 字才切**，否则「嗯，」会被单独切成一条。
  //
  // 切完不立刻去标点：条数超上限时要合并回去，合并时逗号得留着
  // （合并后的那一条就是「偶尔整句发出去、带逗号」的情形）。
  // 最后一步才 cleanBubbleEdges，把**切点上的**，、。； 去掉，！？… 保留。
  //
  // 条数不写死：话多的（人设啰嗦）自然切出一堆，话少的就一两条 ——
  // 切割跟着「她说了多少」走，而不是跟着「她怎么换行」走。
  const minClause = Number(opts.minClause) > 0 ? Number(opts.minClause) : MIN_CLAUSE;

  const rawBubbles = [];
  for (const line of chunks) {
    if (line.includes('```')) {
      rawBubbles.push(line);
      continue;
    }
    rawBubbles.push(...splitLine(line, minClause));
  }

  // 单条还超长（一个标点都没有的：中文长句常这样）→ 先逗号软切、再硬切。
  // 不这么干的话，一条 200 字的消息还是原样发出去，等于没拆。
  const wrapped = [];
  for (const b of rawBubbles) {
    if (b.includes('```') || b.length <= maxLen) {
      wrapped.push(b);
      continue;
    }
    for (const piece of softSplit(b, maxLen)) wrapped.push(piece);
  }

  // 条数封顶：**均分合并**，不是全塞进最后一条（那样最后一条会变成一堵墙）。
  // 合并时逗号还在，所以合出来的便是「整句带逗号」的形态。
  const capped = wrapped.length > maxBubbles ? mergeEvenly(wrapped, maxBubbles) : wrapped;

  // 最后才去切点上的标点。全是空白的丢掉。
  return capped.map(cleanBubbleEdges).filter((s) => s.length > 0);
}

/**
 * 逗号切点的最小正文长度：左边攒够这么多个字才允许断一次。
 *
 * ── 为什么是 4（2026-11-08 定）──
 *
 * 主人给的例子就是 5 字 + 5 字：「主人在干嘛，我今天很想你」。
 * 设 6 的话它不拆 —— 那个例子正是要拆的样子。
 * 设 3 的话「嗯，」「好，」这类会单独成条，看着像结巴。
 * 4 能挡住「嗯，」「好的，」，又放得过「主人在干嘛，」。
 */
const MIN_CLAUSE = 4;

/** 开括号：这些内部的东西不切（心声、引用、书名号）。 */
const OPENERS = { '（': '）', '(': ')', '【': '】', '「': '」', '《': '》', '“': '”' };
const CLOSERS = new Set(Object.values(OPENERS));

/**
 * 一行内部的切割：句末标点 → 逗号。
 *
 * **括号内部一律不切**。她的大段心声是 `（……）`，从中间劈开就散架了：
 * 「（盯着屏幕看了好几次」+「也没关系啦(´•ω•̥`)）」—— 那不是人话。
 * 括号是「一段完整的内心话」，跟一个气泡同粒度。
 *
 * @param {string} line
 * @param {number} minClause
 * @returns {string[]}
 */
function splitLine(line, minClause) {
  const s = String(line);
  const out = [];
  let buf = '';
  // 括号栈：嵌套也能跟住（『（他说「算了」）』这种）
  const stack = [];
  const SEP = /[。！？!?…；;，、,]/;
  const END = /[。！？!?…；;]/;

  for (const ch of s) {
    if (OPENERS[ch] !== undefined) {
      stack.push(OPENERS[ch]);
    } else if (CLOSERS.has(ch) && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }

    if (stack.length > 0 || !SEP.test(ch)) {
      buf += ch;
      continue;
    }

    // 分隔符：先看正文（去掉标点）够不够长，再决定要不要在**它之后**断。
    // 分隔符留在前一条尾部 —— 收尾的 cleanBubbleEdges 统一清掉，
    // 所以「主人在干嘛，」发出去是「主人在干嘛」。
    const bodyLen = buf.replace(/[。！？!?…；;，、,\s]/g, '').length;
    // 只有标点的缓冲（连续的「……」）：不单独成条，继续攒
    const onlyPunct = bodyLen === 0;
    buf += ch;
    const cut = onlyPunct
      ? false
      : // 句末标点：正文一有就断
        END.test(ch)
        ? true
        : // 逗号/顿号：正文攒够 minClause 才断（「本鱼没听清，」= 5 字，够了）
          bodyLen >= minClause;
    if (cut) {
      out.push(buf);
      buf = '';
    }
  }
  if (buf) {
    // 尾巴太短：并回上一条，不要单独发一个「嗯」
    if (out.length > 0 && buf.replace(SEP, '').trim().length <= 1) out[out.length - 1] += buf;
    else out.push(buf);
  }
  return out.length > 0 ? out : [s];
}

/**
 * 把若干条均分成 `n` 条（按字数均衡）。
 *
 * 为什么不直接把多出来的全并到末尾：那会让最后一条比别的长好几倍，
 * 一眼就看得出「这是被硬塞回去的」。
 *
 * @param {string[]} items
 * @param {number} n
 * @returns {string[]}
 */
function mergeEvenly(items, n) {
  if (n <= 0 || items.length <= n) return items;
  const total = items.reduce((sum, x) => sum + x.length, 0);
  const target = total / n;
  const out = [];
  let buf = '';
  for (let i = 0; i < items.length; i += 1) {
    buf += items[i];
    const groupsLeft = n - out.length - 1;
    const itemsLeft = items.length - i - 1;
    // 后面每一条都还得占一个名额时，必须在这里断
    if (groupsLeft > 0 && (buf.length >= target || itemsLeft === groupsLeft)) {
      out.push(buf);
      buf = '';
    }
  }
  if (buf) out.push(buf);
  return out;
}

/**
 * 去掉气泡**末尾**的逗号、顿号、分号、句号。
 *
 * ── 为什么只去两端、不去中间（2026-11-08 主人定）──
 *
 * 真人发 QQ 时，「主人在干嘛，我今天很想你」会拆成两条发，
 * 前一条结尾**不会**挂个逗号。但句子中间的逗号是从推理节奏里带出来的，
 * 删了句子就断了，所以只在切点上删。
 *
 * `！？…` 一律保留 —— 那是语气，删了「我想你！」就变成「我想你」。
 *
 * @param {string} text
 */
export function cleanBubbleEdges(text) {
  let s = String(text ?? '').trim();
  // 两端连续吃掉 ，、,；;。 与空白（。在切点上也该没）
  s = s.replace(/^[\s，、,；;。]+/u, '');
  s = s.replace(/[\s，、,；;。]+$/u, '');
  return s.trim();
}

/** 长句兜底切分：先按逗号/顿号，再不行按字数硬切。 */
function softSplit(text, maxLen) {
  const out = [];
  // 按逗号、顿号、空格切成小段（保留标点在段尾）
  const parts = String(text).match(/[^，、,]+[，、,]?/g) || [String(text)];
  let buf = '';
  for (const part of parts) {
    if (buf && buf.length + part.length > maxLen) {
      out.push(buf);
      buf = part;
    } else {
      buf += part;
    }
    // 单段本身还超长（一个逗号都没有的怪物）：硬切
    while (buf.length > maxLen) {
      out.push(buf.slice(0, maxLen));
      buf = buf.slice(maxLen);
    }
  }
  if (buf) out.push(buf);
  return out.length > 0 ? out : [String(text)];
}

/* ────────────────────────── 出站：拟人停顿 ────────────────────────── */

/**
 * 下一条气泡发出前停多久。
 *
 * ── 2026-11-03 重调：原来那套快了一个数量级 ──
 *
 * 第一版是 45ms/字 —— 换算成 22 字/秒、1300 字/分钟。没人打这么快。
 * 真人手机打中文大约 30~50 字/分钟，也就是**一个字 1.2~2 秒**；
 * 就算把「边想边打」折进去，300~600ms/字 也顶天了。
 *
 * 现在 400ms/字，下限 2.5 秒、上限 9 秒、抖动 ±35%。
 * 上限放宽到 9 秒是有意的：真人打完一句会**看一眼**再发下一句，
 * 那个「看一眼」就是几秒。4.2 秒的封顶等于假设人从不回看。
 *
 * ── 结构上的两条 ──
 *
 * 1. **第一条最快，后面越来越慢**。第一条往往在读消息时就想好了；
 *    第二、三条要重新想。所以这里按 `index` 加一个递增系数。
 * 2. **走神**。人不是一直盯着屏幕 —— 有一定概率插一次 5~15 秒的停顿，
 *    像「看到消息了，但先回了个头」。
 *
 * 这两条合起来的效果是：不再匀速。**匀速才是最假的东西。**
 *
 * @param {string} nextBubble 即将发送的那条
 * @param {{
 *   baseMs?:number, perCharMs?:number, minMs?:number, maxMs?:number,
 *   jitter?:number, index?:number, wanderRate?:number, wanderMinMs?:number, wanderMaxMs?:number
 * }} [opts]
 */
export function humanDelay(nextBubble, opts = {}) {
  const baseMs = opts.baseMs ?? 900; // 拿起手机的反应时间
  const perCharMs = opts.perCharMs ?? 400; // 标尺（见下面 thinkMs 的说明）
  // 下限 1.8s：真人回「嗯」也可能两秒 —— 但那是最快的情况，不该是常态。
  // 早先写 2.5s 时，3 字和 30 字算出来都是 2.5（全被下限吃掉），
  // 字数就完全不起作用了。
  const minMs = opts.minMs ?? 1800;
  const maxMs = opts.maxMs ?? 9000; // 再长会让人等得着急
  const jitterRatio = Number.isFinite(opts.jitter) ? Number(opts.jitter) : 0.35;
  const index = Number.isFinite(opts.index) ? Number(opts.index) : 0;

  const len = String(nextBubble ?? '').length;
  // 后面几条要重新想，所以更长：第 1 条 ×1.0，第 2 条 ×1.25，第 3 条 ×1.45，封顶 ×1.6
  const orderFactor = Math.min(1.6, 1 + index * 0.25);

  // **字数走次线性**：`sqrt(len) * k` 而不是 `len * perChar`。
  // 为什么：线性会让 30 字的句子算出 12 秒，但真人打长句时思考是**在打的过程中
  // 展开**的，不是先想完再打。
  //
  // 系数标定（k = perCharMs × 2.2，实测分布见下）：
  //   3 字 ≈ 2.7s、10 字 ≈ 3.3s、20 字 ≈ 4.7s、40 字 ≈ 7.4s
  // 用 sqrt 而不是 log：log 在 40 字之后几乎不涨了，长句会显得「不用想」。
  const thinkMs = perCharMs * Math.sqrt(Math.max(1, len)) * 2.2;

  const core = Math.min(maxMs, Math.max(minMs, baseMs + thinkMs)) * orderFactor;

  const jitter = core * jitterRatio * (Math.random() * 2 - 1);
  let ms = core + jitter;

  // 走神：偶尔停下来干别的。默认 12% 概率，5~15 秒。
  const wanderRate = Number.isFinite(opts.wanderRate) ? Number(opts.wanderRate) : 0.12;
  if (Math.random() < wanderRate) {
    const wMin = Number(opts.wanderMinMs) || 5000;
    const wMax = Number(opts.wanderMaxMs) || 15000;
    ms += wMin + Math.random() * (wMax - wMin);
  }

  return Math.round(Math.max(minMs * 0.75, ms));
}

/**
 * 从「决定回复」到「第一条出去」之间停多久。
 *
 * 现在几乎是零间隔 —— 从「该回了」到消息弹出没有间隙，观感是「弹出来」。
 * 真人在这里会有一个「拿起手机 / 把话在心里过一遍」的动作，2~4 秒。
 *
 * v2 起是三档，不是两档：
 *   · `hot`（心跳快）：几乎不犹豫，0.6~1.4 秒。人真的会秒回。
 *   · `cold`（心冷 / 失落）：2~3 倍拖长。**心冷的人不秒回**，
 *     这一档在 v1 里不存在——那时候她再难受也一样弹出来。
 *   · 平常：2~4 秒。
 *
 * @param {{minMs?:number, maxMs?:number, hot?:boolean, cold?:boolean}} [opts]
 */
export function firstBubbleDelay(opts = {}) {
  if (opts.hot) {
    const lo = 600;
    const hi = 1400;
    return Math.round(lo + Math.random() * (hi - lo));
  }
  const lo = opts.minMs ?? 2000;
  const hi = opts.maxMs ?? 4000;
  if (opts.cold) {
    return Math.round((lo + Math.random() * (hi - lo)) * 2.6);
  }
  return Math.round(lo + Math.random() * (hi - lo));
}

/**
 * 把一串气泡按拟人节奏逐条发出去。
 *
 * `sendOne` **失败必须抛** —— 中途失败就停，不要把剩下的往一个
 * 已经断掉的通道里继续灌（我们的 sendOut 返回 {ok:false}，接线时要转成抛）。
 *
 * @param {string[]} bubbles
 * @param {(text:string)=>Promise<any>} sendOne
 * @param {{
 *   sleep?:(ms:number)=>Promise<void>,
 *   delayOpts?:object,
 *   leadInMs?:number,
 *   log?:(m:string)=>void
 * }} [opts]
 */
export async function sendChatty(bubbles, sendOne, opts = {}) {
  const sleep =
    opts.sleep ??
    ((ms) =>
      new Promise((r) => {
        const t = setTimeout(r, ms);
        t?.unref?.();
      }));
  const delayOpts = opts.delayOpts ?? {};
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  // 开口前的那一下犹豫。只对第一条有意义 —— 后面的间隔由 humanDelay 管。
  const leadIn = Number(opts.leadInMs);
  if (Number.isFinite(leadIn) && leadIn > 0) {
    await sleep(leadIn);
    log(`拿起手机 ${(leadIn / 1000).toFixed(1)}s 后开始说`);
  }

  for (let i = 0; i < bubbles.length; i += 1) {
    await sendOne(bubbles[i]);
    if (i < bubbles.length - 1) {
      const ms = humanDelay(bubbles[i + 1], { ...delayOpts, index: i });
      await sleep(ms);
      log(`气泡 ${i + 1}/${bubbles.length} 已发，停 ${(ms / 1000).toFixed(1)}s`);
    }
  }
  return bubbles.length;
}

/* ────────────────────────── 入站：随机看手机 ────────────────────────── */

/**
 * 收到消息后，**随机等一会儿再看**，到点时手上攒了几条就交几条。
 *
 * ── 2026-11-03 大幅简化 ──
 *
 * 早先这套很复杂：6 秒静默窗口 + 1.2 秒忙时窗口 + `isBusy()` 判断，
 * 想表达的是「她知道你什么时候说完」。但那是个假需求，而且带出一串补丁：
 * 双窗口、空闲/忙碌判据、steer 丢失后的回读验证与保守补发……
 * 越写越像在给一个错误的假设打补丁。
 *
 * 现在的规则只有一条：**第一条消息进来时开一个随机计时器，到点就交。**
 *
 *   - 随机 3~12 秒 ≈「她什么时候瞥了一眼手机」，快慢本来就不固定；
 *   - **不因为新消息重置** —— 重置就变回「等你说完」，又要判断了；
 *   - 所以有时候她 3 秒就看、只看到一句；有时候 10 秒才看、三条一起答。
 *     这比「永远把三句并成一次答」更像真人。
 *
 * 真人也不会先判断「你说完没有」，他只是在某个时刻看了一眼手机。
 *
 * ── 积压怎么办 ──
 *
 * 她一轮可能跑一分钟。等待中的批次**只有一个**：新来的并进那一批，
 * 不无限增长。这也顺便让「忙的时候补一句」变成「并到下一批」，
 * 不需要 `isBusy` 这种判据。
 */
export class InboundDebouncer {
  /**
   * @param {{
   *   minMs?:number, maxMs?:number,
   *   getTiming?:() => {minMs?:number, maxMs?:number},
   *   onBatch:(msgs:Array)=>void, log?:(m:string)=>void,
   *   random?:()=>number
   * }} opts
   */
  constructor({ minMs = 3000, maxMs = 12000, getTiming, onBatch, log, random } = {}) {
    this.minMs = Math.max(0, Number(minMs) || 0);
    this.maxMs = Math.max(this.minMs, Number(maxMs) || this.minMs);
    /** 现读「看手机」的等待区间（2026-11-26 #20：面板改了下一句就生效）。 */
    this.getTiming = typeof getTiming === 'function' ? getTiming : null;
    this.onBatch = typeof onBatch === 'function' ? onBatch : () => {};
    this.log = typeof log === 'function' ? log : () => {};
    this.random = typeof random === 'function' ? random : Math.random;
    /**
     * 按对端分桶：`Map<peerId, {queue, firstAt, timer}>`（2026-11-26 #20）。
     *
     * ── 为什么必须分（以前的 bug）──
     * 一个全局队列 + 一个计时器：A 发来一句、B 发来一句，到点合成**一批**交出去，
     * 于是她一轮里同时回答两个人，而回复只发回 `lastPeerId()` —— A 的问题
     * 发给 B，B 的问题发给 A。分桶之后每个对端各攒各的、各聊各的。
     */
    this.buckets = new Map();
  }

  /** 当前生效的等待区间：每次现读，读不到用构造时的值。 */
  _timing() {
    let min = this.minMs;
    let max = this.maxMs;
    if (this.getTiming) {
      try {
        const live = this.getTiming() ?? {};
        if (live.minMs !== undefined) min = Math.max(0, Number(live.minMs) || 0);
        if (live.maxMs !== undefined) max = Math.max(min, Number(live.maxMs) || min);
      } catch {
        /* 设置读失败就用上一次的 */
      }
    }
    return { min, max };
  }

  /** 丢一条进来。立刻返回，永不阻塞。 */
  push(msg) {
    const peer = String(msg?.peerId ?? '');
    if (!this.buckets.has(peer)) this.buckets.set(peer, { queue: [], firstAt: 0, timer: null });
    const b = this.buckets.get(peer);
    b.queue.push(msg);
    if (b.queue.length > 50) b.queue.splice(0, b.queue.length - 50);
    // **计时器已经开着就不动它。** 这是「看一眼」而不是「等说完」：
    // 她这次瞥手机的时间点在第一条消息进来那一刻就定了。
    if (b.timer) return;
    b.firstAt = Date.now();
    const { min, max } = this._timing();
    const span = max - min;
    const wait = min + this.random() * span;
    b.timer = setTimeout(() => this._flush(peer), Math.round(wait));
    b.timer?.unref?.();
    this.log(`入站：${peer ? `${String(peer).slice(0, 6)}… ` : ''}${(wait / 1000).toFixed(1)}s 后看手机`);
  }

  _flush(peer) {
    const b = this.buckets.get(peer);
    if (!b) return;
    b.timer = null;
    if (b.queue.length === 0) {
      b.firstAt = 0;
      return;
    }
    const batch = b.queue.splice(0);
    b.firstAt = 0;
    const preview = batch
      .map((m) => String(m?.text ?? ''))
      .join(' / ')
      .slice(0, 60);
    this.log(`入站：等到 ${batch.length} 条（${preview}）`);
    try {
      this.onBatch(batch);
    } catch (err) {
      this.log(`入站批处理失败：${err?.message ?? err}`);
    }
  }

  /** 停的时候把攒着的丢掉，否则会在通道断开后 fire 一次。 */
  dispose() {
    for (const b of this.buckets.values()) {
      if (b.timer) clearTimeout(b.timer);
      b.timer = null;
      b.queue = [];
      b.firstAt = 0;
    }
    this.buckets.clear();
  }

  snapshot() {
    let pending = 0;
    let waiting = 0;
    let firstAt = 0;
    for (const b of this.buckets.values()) {
      pending += b.queue.length;
      if (b.timer) waiting += 1;
      if (b.firstAt && (!firstAt || b.firstAt < firstAt)) firstAt = b.firstAt;
    }
    return { pending, firstAt, waiting };
  }
}

/**
 * 把一批连发消息合成一条用户消息文本。
 * 换行拼接 —— 模型看得懂"这是连发的几句"，且与 DSH 面板里的显示一致。
 * @param {Array<{peerId:string, text:string, nickname?:string}>} batch
 */
export function mergeBatch(batch) {
  return (batch ?? [])
    .map((m) => String(m?.text ?? ''))
    .filter(Boolean)
    .join('\n');
}
