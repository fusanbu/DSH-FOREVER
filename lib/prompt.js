/**
 * 常驻注入的渲染：L1 契约 / L2 白质 / L3 人物线。
 *
 * 依据：只有「每轮都该在」的东西才进常驻。**L4 皮层永不注入** —— 它靠检索命中才被拉出来。
 * （L3 人物线是例外：便签和日记不注入就等于失忆，所以它有三块会进上下文，余温不进。）
 *
 * 静默截断要记账：预算挤掉的行数写进 `lastDrop`，`forever_stats` 里报出来。
 * 上一代系统正是死在「丢了东西没人知道」——人设被挤掉，说话方式当场变味但看不出原因。
 */import { isGenericTrigger } from './model.js';
import {
  ZONE_LIMITS,
  ZONE_LABEL,
  INJECT_ORDER,
  zoneOf,
  injectable,
  compareForInjection,
  tagOf,
} from './zones.js';
/** 上次渲染被预算丢掉的行数（按块）。 */
export const lastDrop = { l1: 0, l2: 0, person: 0 };
/** 上次实际发出的条目（给调用方做去重）。 */
export const lastIds = { l1: [], l2: [], person: [] };

/**
 * L1：契约层。**按行处理**，一行一条 —— 之前按空行切块是错的：
 * 一个 `## 小标题` 紧跟三条 `- 条目` 会被当成一块，加前缀后变成 `- - 条目`，
 * 而且小标题那一行被当块首丢弃，分组信息也没了。
 *
 * 规则：
 *   `#` 开头的行  → 顶层标题丢掉；`##` 开头的保留成分组行（帮模型分块读）
 *   其他 `- ` 行  → 条目，按原顺序，参与预算
 *   空行          → 忽略
 *
 * 2026-11-09：这一层从「习惯」改成「契约」。钉住（`[!]`）整套删掉了 ——
 * 它的原意是「授权与硬禁令不吃预算」，可整层都变成边界之后，就没有「少数派」可言，
 * 钉住等于全钉或全不钉，区分度归零。现在整层统一按 `contractBudget`（默认 1200 字，
 * 含外层标题与空行）顺序装入，超出预算的条目不注入并记入 `lastDrop.l1` 告警
 * （契约本来就短，一旦出现丢行说明可能塞进了偏好，应通过统计/免疫页及时清理）。
 *
 * ── `options.track`（2026-11-26 #27）──
 * 面板的 `/api/forever/overview` 也要「渲染一遍」才能显示「这一轮注入了什么」。
 * 但它渲染的和真正注入的不是同一个时刻 —— 它每 15 秒跑一次，会把 `lastDrop` /
 * `lastIds`（真正注入那一次留下的账）覆盖成「预览这一次的结果」。
 * 于是面板上的「挤掉了 N 篇」「这一轮在注入里」全是假的，而且是随刷新跳动的假。
 * 传 `{ track: false }` 就只渲染、不记账，真账留给真的注入路径。
 */
export function renderContractLayer(text, settings, options = {}) {
  const track = options?.track !== false;
  // 先把整块 HTML 注释剥掉，再按行处理 ——
  // 只过滤「以 <!-- 开头的行」是不够的：多行注释的第二行会被当成普通条目，
  // 带着半截文字和游离的 `-->` 一路注入到模型眼前。
  const raw = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  if (raw.trim() === '') {
    if (track) {
      lastDrop.l1 = 0;
      lastIds.l1 = [];
    }
    return '';
  }

  const groups = []; // [{heading, items:[]}]
  let current = { heading: '', items: [] };
  const flush = () => {
    if (current.heading !== '' || current.items.length > 0) groups.push(current);
    current = { heading: '', items: [] };
  };

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;
    // 分组标题：`##`~`####`。和 `parseContractLine` 用同一档 ——
    // 以前这里只认 `##`，`###` 会被当成一条「- ### 小节」注入，界面也不会给它分组。
    if (/^#{2,4}\s+/.test(line)) {
      flush();
      current.heading = line;
      continue;
    }
    if (/^#\s/.test(line)) continue; // 顶层标题不进注入（外层已有标题）
    current.items.push(line);
  }
  flush();

  const asLine = (l) => (l.startsWith('- ') ? l : `- ${l}`);
  const width = (s) => s.length + 1; // +1 = 换行

  /** 外层标题。**它也算预算** —— 每轮都要发的一行，不算数的话实际发出会超预算。 */
  const header = '# 契约（该做的和不该做的，说得清代价）';
  const budget = Number(settings?.contractBudget) || 1200;
  const out = [];
  const keptIds = [];
  let dropped = 0;
  let remaining = budget - width(header) - 1; // 空行
  for (const g of groups) {
    const headingAt = g.heading !== '' && g.items.length > 0 ? out.length : -1;
    if (headingAt >= 0) out.push(g.heading);
    let emitted = 0;
    for (const it of g.items) {
      const line = asLine(it);
      if (width(line) <= remaining) {
        out.push(line);
        remaining -= width(line);
        emitted++;
        keptIds.push(line.slice(0, 40));
      } else {
        dropped++;
      }
    }
    // 整组一条都没发出去时，标题不能空挂。
    if (headingAt >= 0 && emitted === 0) out.splice(headingAt, 1);
  }

  if (track) {
    lastDrop.l1 = dropped;
    lastIds.l1 = keptIds;
  }
  if (out.length === 0) return '';
  return `${header}\n\n${out.join('\n')}`;
}

/**
 * 注入里用的短编号。
 *
 * 需要编号是因为「续上这条」——用户说「还是失眠」时，我得能指回昨天那条。
 * 给完整 id 太长（16 字符），给后 7 位就够认（几千条里也撞不上）。
 */
export function shortIdOf(id) {
  return String(id ?? '').replace(/^e_/, '').slice(-7);
}

/**
 * L3 · 人物线：关于「人」的那一小块注入。
 *
 * ── 为什么它要单独存在 ──
 *
 * 情景细节不配占常驻预算，但「主人最近老是失眠」这种不是情景细节，是**关于人的状态**——
 * 它必须在下一轮就起作用，而不是等他哪天搜「失眠」才被翻出来。
 *
 * 还要分清两件事（2026-11-06 主人定的口径）：
 * **注入 ≠ 想起来。** 注入只是让这条钩子有机会被看见；
 * 真正加固（涨 `hits`、涨 strength）的只有 `forever_search` 命中，见 lib/tools.js。
 * 系统塞进上下文的和我主动想起来的，是两回事 —— 所以这里**故意不调 reinforceEpisode**，
 * 人物线的 `hits` 恒 0 是设计，不是坏了。
 *
 * 2026-11-09 晚补一句：加固现在也**不影响注入准入**了（`injectable()` 只看区和寿命），
 * 所以「注入不加固」这条与其说是防反馈回路，不如说现在只是不必要 —— 结论仍然成立。
 *
 * ── 2026-11-15：只剩「当下」 ──
 *
 * 日记和近况被主人彻底删掉了（见 lib/zones.js 文件头）。这一块现在只渲染便签：
 *
 *   当下 present  最多 2 条，带「多少分钟前」
 *   余温 moment   **不注入**，靠检索 / 预取 / 心跳想起来
 *
 * 于是它从「人物线」退回到它真正该干的事：**接上刚才那一刻**。
 * 关于人的事、今天干了什么，现在只有两个去处 —— 余温，或者 L4 档案。
 *
 * 判断「哪条是最近」用的是 `at`（记下那一刻），不是 `day`（文件归属日）。
 *
 * @param {Array<{id:string,hook:string,day:string,state:object,zone?:string,track?:string,type?:string,sticky?:boolean}>} episodes
 * @param {object} settings
 * @param {number} [now]
 * @param {{track?:boolean}} [options] `track:false` = 只渲染不记账（面板预览用，见 #27）
 */
export function renderPersonTrack(episodes, settings, now = Date.now(), options = {}) {
  const track = options?.track !== false;
  const budget = Math.max(100, Number(settings?.personBudget) || 900);

  // 余温不在这里（它本来就不该占上下文）。
  const fresh = [];
  for (const e of episodes ?? []) {
    if (!injectable(e, now)) continue;
    fresh.push(e);
  }

  if (fresh.length === 0) {
    if (track) {
      lastDrop.person = 0;
      lastIds.person = [];
    }
    return '';
  }

  // 前言必须短。这段**每轮都发**，下面每多一行就等于每轮白烧一次。
  // 两句话分别对应两件真会做错的事：把刚才的事当现在（会过期）、
  // 把同一件事说第二遍（续上用 replaces）。
  const header = '# 当下（刚才那一刻，不是设定）';
  const preamble = [
    '会过期 —— 它只说明几小时内的事，过去就算了，别拿它当长期事实。',
    '带编号的想续上就 `forever_encode` 配 `replaces`；值得留一辈子的那句话进余温，别塞在这儿。',
  ].join('\n');

  const lines = [];
  let used = header.length + 1 + preamble.length + 1;
  let dropped = 0;
  const sentIds = [];

  for (const zone of INJECT_ORDER) {
    const limit = ZONE_LIMITS[zone] ?? 0;
    const picked = fresh
      .filter((e) => zoneOf(e) === zone)
      .sort(compareForInjection)
      .slice(0, limit);
    const pool = fresh.filter((e) => zoneOf(e) === zone).length;
    if (pool > picked.length) dropped += pool - picked.length;
    if (picked.length === 0) continue;

    const head = `【${ZONE_LABEL[zone]}】`;
    if (used + head.length + 1 > budget) {
      dropped += picked.length;
      continue;
    }
    lines.push(head);
    used += head.length + 1;

    for (const e of picked) {
      const id = shortIdOf(e.id);
      const tag = tagOf(e, now);
      const line = id ? `- [${id}] ${tag} ${e.hook}` : `- ${tag} ${e.hook}`;
      if (used + line.length + 1 > budget) {
        dropped += 1;
        continue;
      }
      lines.push(line);
      used += line.length + 1;
      sentIds.push(id || e.id);
    }
  }

  if (track) {
    lastDrop.person = dropped;
    lastIds.person = sentIds;
  }
  if (lines.length === 0) return '';
  return [header, preamble, lines.join('\n')].join('\n');
}

/** 诊断用：这一轮到底注入了什么、丢了多少。 */
export function injectionReport() {
  return {
    l1: { dropped: lastDrop.l1, sent: lastIds.l1.length },
    l2: { dropped: lastDrop.l2, sent: lastIds.l2.length, ids: [...lastIds.l2] },
    person: { dropped: lastDrop.person, sent: lastIds.person.length },
  };
}

/**
 * L2：白质门牌（2026-11-05 改）。
 *
 * ── 为什么从「每篇一行」改成「每类一行」 ──
 *
 * 旧版把「触发词 → 档案路径」逐篇摊进系统提示，靠预算截断 + 按天轮换兜住。
 * 那是图书馆把一万本书的书名每天抽几十个挂在门口：装不下、轮不完，
 * 而且它承担了两件性质不同的事 —— **告诉模型有什么**（分类、可以粗）
 * 与 **判断这句话指向哪篇**（匹配、必须细）。
 *
 * 一件事的两面被塞进同一个通道，所以怎么调都拧巴：
 *   字面匹配要细 → 词表要全；常驻要省 → 词表要短。两者天然打架。
 *
 * 现在拆开：
 *   · 这一层只给**方向感**：库里有哪些类、各类覆盖什么。体量跟文档数无关。
 *   · 精确命中交给代码：每轮在本地用用户原话撞全量触发词表（见 lib/prefetch.js），
 *     命中的几篇直接贴到本轮消息末尾，模型看到的是结果不是索引。
 *
 * 所以这里**故意不列具体档案**。列了就又回到老路。
 */
const CJK_RE = /[\u4e00-\u9fa5]/;

/**
 * 一个触发词「像不像话题」—— 决定它能不能上分类门牌。
 *
 * 门牌上挂的是「这一类和什么有关」，所以只要读起来像人话的词。
 * 带分隔符的多半是文件名（`cordis.patch.yml`、`pose-refs`）；
 * 纯英文超过 8 个字符的多半是标识符（`writegenomeonce`、`customsize`）——
 * 这些当**撞词入口**还有用，当**分区牌**就是噪音。
 */
function looksLikeTopic(word) {
  const w = String(word ?? '');
  if (w === '') return false;
  if (/[._/\\-]/.test(w)) return false;
  const n = [...w].length;
  if (n < 2 || n > 10) return false;
  if (!CJK_RE.test(w) && n > 8) return false;
  return true;
}

export function renderRoutes(routeTable, settings, options = {}) {
  const track = options?.track !== false;
  const routes = routeTable?.routes ?? {};
  const keys = Object.keys(routes);
  if (keys.length === 0) {
    if (track) {
      lastDrop.l2 = 0;
      lastIds.l2 = [];
    }
    return '';
  }

  // 按桶（路径第一段）归并；没有目录的算「根」。
  /** @type {Map<string, {bucket:string, docs:Set<string>, words:Map<string,Set<string>>}>} */
  const buckets = new Map();
  const docSet = new Set();
  for (const key of keys) {
    const entry = routes[key];
    const rel = String(entry?.rel ?? '');
    if (rel === '') continue;
    docSet.add(rel);
    const bucket = rel.includes('/') ? rel.split('/')[0] : '根';
    const b = buckets.get(bucket) ?? { bucket, docs: new Set(), words: new Map() };
    b.docs.add(rel);
    const w = String(key).trim();
    // 泛词不进「覆盖」提示：它们指不到任何具体方向，写上去只占地方。
    if (w !== '' && !isGenericTrigger(w)) {
      const holders = b.words.get(w) ?? new Set();
      holders.add(rel);
      b.words.set(w, holders);
    }
    buckets.set(bucket, b);
  }

  const list = [...buckets.values()].sort(
    (a, b) => b.docs.size - a.docs.size || a.bucket.localeCompare(b.bucket),
  );

  const header = '# 白质（分类门牌）';
  const preamble = [
    '',
    '这一层只说「库里有哪些类、各类大概管什么」。**具体哪一篇不在上面** —— 由检索器找。',
    '别照着这里的词去猜档案名；要细节直接 forever_search，它搜标题、描述和正文。',
    '',
  ].join('\n');

  // 门牌是常驻成本，预算读设置里的 `l2Budget`。
  //
  // ★ 2026-11-26：以前这里硬锁 `Math.min(l2Budget, 900)`，面板把预算调大也不生效 ——
  // 设置项写着 1800、实际永远发 900 个字符，而那多出来的 600 明明有地方放。
  const budget = Number(settings?.l2Budget) || 1800;
  // 每类挑几个词也读设置（`l2WordsPerDoc`），以前写死 4。
  const perDoc = Math.max(1, Math.min(20, Number(settings?.l2WordsPerDoc) || 4));
  const lines = [];

  // **标题 + 前言 + 尾注都算预算**：它们每轮都发，不算的话实际发出永远超一截，
  // 而且「超多少」跟着分类数和篇数变 —— 那种账没人能对上。
  const tail = [
    '',
    `共 ${docSet.size} 篇档案、${list.length} 个分类。这一层只到「类」，落不到「篇」——`,
    '要找具体哪篇：先看本轮末尾有没有自动贴出来的预取结果，没有就 forever_search。',
  ].join('\n');
  let used = header.length + 1 + preamble.length + 1 + tail.length + 1;

  for (const b of list) {
    // 每类挑几个「最能指方向」的词。判据顺序：
    //   ① 先筛掉「不像话题」的：带点/横线/下划线、纯英文过长、过长过短 ——
    //      这些多半是 frontmatter 里自动抓来的文件名碎片（`cordis.patch.yml`、
    //      `writegenomeonce`），挂在门牌上等于把一本书的 ISBN 挂到分区牌上。
    //   ② 该桶里多篇共用的优先：共用的才是这一类的主语，只挂一篇的是某一篇的专名。
    //   ③ 中文优先，长度靠近 3 字的优先，最后按字典序稳定。
    const usable = [...b.words.entries()].filter(([w]) => looksLikeTopic(w));
    const words = usable
      .sort(
        (a, c) =>
          c[1].size - a[1].size ||
          Number(CJK_RE.test(c[0])) - Number(CJK_RE.test(a[0])) ||
          Math.abs([...a[0]].length - 3) - Math.abs([...c[0]].length - 3) ||
          a[0].localeCompare(c[0]),
      )
      .slice(0, perDoc)
      .map(([w]) => w);
    const more = Math.max(0, usable.length - words.length);
    const cover = words.length ? words.join(' / ') : '（暂无触发词）';
    const line = `- ${b.bucket}（${b.docs.size} 篇）：${cover}${more > 0 ? ` +${more}` : ''}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
  }

  if (track) {
    lastDrop.l2 = Math.max(0, list.length - lines.length);
    lastIds.l2 = list.slice(0, lines.length).map((b) => `${b.bucket}（${b.docs.size}）`);
  }

  return [header, preamble, lines.join('\n'), tail].join('\n');
}
