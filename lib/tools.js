/**
 * 模型侧工具。
 *
 * 两个 DSH 硬约束（踩过）：
 * 1. `parameters` / `output.schema` 里的 object 必须**显式**写 `additionalProperties`，
 *    漏了 schema 编译器直接抛。
 * 2. `output.render(args, value)` 必须返回 content block 数组，不是字符串。
 *
 * 设计原则：**每层只开对应的写工具**。模型能写 L1（契约）、L3（钩子）、L4（档案），
 * 但**绝不能写 L0** —— 基因只有主人能改。这个边界由工具面保证，不靠提示词自觉。
 */
import { findOrphans, foldEpisode, strengthOf, boostStrength, retrievability } from './decay.js';
import {
  ZONES,
  ZONE_LABEL,
  PRESENT_TTL_MS,
  MOMENT_MAX_LEN as MOMENT_LIMIT,
  zoneRuleFacts,
  zoneOf,
  isLive,
  parseValidUntil,
  factExpired,
  timeNoteOf,
  atOf,
} from './zones.js';
import { heartSnapshot } from './heart.js';
// 清晰度投影：只影响「模型看到的那句」，磁盘上的 hook 一个字不动。
import { shapeEpisode } from './fuzz.js';
import {
  normKey,
  localDay,
  newId,
  isGenericTrigger,
  isSafeRelPath,
  TRIGGER_MIN,
  TRIGGER_MAX,
} from './model.js';
import { searchDocs, tokenize, excerpt, buildSupersedeIndex, mergeArchivedSupersedes, normRel, SUPERSEDED_PENALTY } from './recall.js';
import { genomeMissingState } from './store.js';
import { expandTokens } from './synonyms.js';
// 检索账本：长期落盘的那种。回合记忆栏那份在 budget.js，是会话级的。
import { appendUsage, summarizeUsage } from './usage.js';
// 草稿箱与工坊：两个**并列**的子系统，不是记忆层。见各自文件头。
import { listDrafts, markDrafts } from './inbox.js';

/** 时间戳 → 本地 `YYYY-MM-DD`。只给回执看，别拿它当存储格式。 */
function fmtLocalDay(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '未知日期';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 带钟点：2026-11-08 22:00。给「当下」的到期用 —— 差几个小时很要命。 */
function fmtLocalMs(ts) {
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '未知时间';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 「当下」的到期时刻：`22:00` 解成**今天** 22:00，也收 ISO / 日期串。
 *
 * 为什么要单独一个函数：`22:00` 按 ISO 解析会失败（没有日期），
 * 而它恰恰是最需要的一个写法 —— 「早上说晚上回来找你」。
 * 解出来比现在还早的（比如凌晨 3 点写 `02:00`），算明天那个点。
 */
function parseUntilTime(value, base = Date.now()) {
  const s = String(value ?? '').trim();
  if (s === '') return 0;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) {
    const d = new Date(Number(base) || Date.now());
    d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return parseValidUntil(s);
}
// 草稿的提案（不是工坊提案，那两个同名函数分开导入）
import { createProposal, listProposals as listDraftProposals } from './proposals.js';
import { scanDreams } from './dream.js';
import { openDream, noteDreamProposal, noteDreamSkip, listDreams } from './dream-report.js';
import { listSkills, readSkill, proposeSkill, listProposals, adoptProposal } from './workshop.js';

const OUT = { type: 'object', additionalProperties: true };
/**
 * 余温的单条字数上限 —— **来自 `zones.js`，这里不再自己写一份**。
 *
 * ── 2026-11-08 主人定：240 太长了 ──
 *
 * 余温是一条**一句话**，不是纪要。240 字足够装下十几个「做了什么」，
 * 这正是它被写成流水账的原因之一（2026-11-08 那条叠到 253 字、第 9 版）。
 * 60 字能把一整句话说完，又塞不进第二件事。
 *
 * 超了**拒收**，不是给警告 —— 警告只在写完之后才出现，那时已经落盘了。
 *
 * ── 2026-11-09：搬到 zones.js，这里只转个手 ──
 *
 * 它原来是这个文件里的字面量，同时 `contract.js` 的注入文案和 `client.js` 的
 * 界面提示各硬写了一个「60」。三份拷贝、一份执行，改一处另两处不响。
 * 现在两区的数字只有 `zones.js` 一个来源。
 */
const MOMENT_MAX_LEN = MOMENT_LIMIT;
const txt = (text) => [{ type: 'text', text }];
const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const strArray = (description) => ({ type: 'array', items: { type: 'string' }, description });

/**
 * 从工具调用上下文里抠会话 id。
 *
 * 当前 DSH 的 `ToolRunContext` 把会话挂在 `agent.id` 上（`Agent = { id: SessionId }`），
 * 老版本/别的调用方可能给 `session.id` / `sessionId` / `sessionID`，所以挨个试；
 * 全都拿不到就返回 `undefined` —— 账本会退成全局一份，而不是「永远有额度」。
 *
 * 2026-11-01 修：以前只认 `session.id`，而 DSH 现在给的是 `agent.id`，
 * 结果所有工具事件都落进全局桶，「回合记忆栏」只能靠全局兜底，串出别的会话的旧事。
 */
export function sessionOf(callCtx) {
  return (
    callCtx?.agent?.id ??
    callCtx?.session?.id ??
    callCtx?.sessionId ??
    callCtx?.sessionID ??
    undefined
  );
}

/**
 * @param {object} deps
 * @param {() => import('./store.js').ForeverStore | null} deps.store
 * @param {() => any} deps.getSettings
 * @param {(patch:any)=>Promise<any>} deps.saveSettings
 * @param {import('./budget.js').SearchLedger} [deps.ledger] 检索预算账本（按轮清零、纯内存）
 */

/**
 * 本插件自己的代码与说明 —— 做梦时用来给「L1 回声」当对照语料。
 *
 * ── 为什么要读自己的代码 ──
 *
 * 「功能契约」现在住在三处：模块顶部的注释、工具 description、README。
 * 想判断「L1 这一句是不是在别处已经有主」，唯一的办法就是把这些文本拿进来比。
 *
 * ── 为什么要缓存 ──
 *
 * 一次要读十几个文件、两三百 KB（注释占 12~24%）。梦一周才一次，但扫一次
 * 就重读一遍盘没意义 —— 静置 10 分钟就够，睡醒之后再扫会重读。
 *
 * ── 读失败就跳过，不抛 ──
 *
 * 语料是可选的：读不到只是少一项检测，不该让整场梦作废。
 */
const CODE_CORPUS_FILES = [
  'index.js',
  'lib/zones.js',
  'lib/tools.js',
  'lib/tool-gate.js',
  'lib/contract.js',
  'lib/prompt.js',
  'lib/store.js',
  'lib/model.js',
  'lib/decay.js',
  'lib/fuzz.js',
  'lib/recall.js',
  'lib/dream.js',
  'lib/dream-schedule.js',
  'lib/dream-report.js',
  'lib/heart.js',
  'lib/heartbeat.js',
  'lib/inbox.js',
  'lib/proposals.js',
  'lib/workshop.js',
  'lib/room.js',
  'lib/routes.js',
  'lib/budget.js',
  'lib/usage.js',
  'lib/vector-service.js',
  'README.md',
];
const CODE_CORPUS_TTL_MS = 10 * 60 * 1000;
let codeCorpusCache = { at: 0, value: [] };

/**
 * 读源码语料（带缓存）。
 *
 * `fresh: true` 强制重读盘 —— 做梦前该用这个。
 * 理由：缓存 10 分钟是为了省重复读盘，但做梦是「审查现状」，
 * 拿着十分钟前的快照去审，刚改完的东西会继续被报成「不存在」（2026-11-09 真踩过）。
 * 审查工具宁可慢一点，也不能报已经修好的东西。
 */
async function loadCodeCorpus({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && now - codeCorpusCache.at < CODE_CORPUS_TTL_MS) return codeCorpusCache.value;
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url)); // lib/ 的上一层 = 插件根
  const out = [];
  for (const rel of CODE_CORPUS_FILES) {
    try {
      const text = await readFile(`${root}${rel}`, 'utf8');
      if (text.trim() !== '') out.push({ rel, text });
    } catch {
      /* 某个文件读不到就少一条语料，不影响别的 */
    }
  }
  codeCorpusCache = { at: now, value: out };
  return out;
}
/**
 * 递归摘掉对象里的 `undefined` 键。
 *
 * 宿主会校验工具返回值「能无损 JSON 往返」：`{ note: undefined }` 一过 `JSON.stringify`
 * 就整个键消失，校验失败 → 这条工具调用直接报 `value is not lossless JSON`，
 * 检索等于全瞎。而「空值写成 undefined」在代码里太顺手了
 * （`timeNoteOf(ep) || undefined` 撞上余温钩子就必然是 undefined）。
 *
 * 所以出口统一过一道：宁可少一个键，也不能让整条结果作废。
 * 注意只处理普通对象/数组 —— 返回值里本来就只有 JSON 能表达的东西。
 */
function stripUndefined(value) {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
}

export function buildTools({ store, getSettings, saveSettings, ledger, beatFacade, vectorService }) {
  /**
   * 两区规矩的当前值。**工具说明里的数字全部从这里取**（2026-11-09）。
   *
   * 以前这里手写着「4 小时」「10 天」「≤60 字」，同时 `contract.js` 和 `client.js`
   * 也各写了一份。改一处另两处不响 —— 工具说的是旧的、实际执行的是新的，
   * 那正是主人说的「别处打架」。
   */
  const F = zoneRuleFacts();

  const need = () => {
    const s = store();
    if (!s || !s.ready) throw new Error('FOREVER 还没就绪（插件刚启动，或数据目录读取失败）');
    return s;
  };

  /**
   * 检索回执里的「写入提示」。
   *
   * ── 为什么放在这里，而不是再加一段常驻字 ──
   *
   * 常驻契约每轮都在念，念久了会麻；而检索回执是**正好在想这件事**的一刻：
   * 翻空了 → 这里可能缺一篇档案；只翻到弱命中 → 已有的那篇写得不够具体；
   * 钩子快淡了 → 它该被提进皮层，或者干脆放手。
   *
   * ── 三条硬规矩 ──
   *
   * 1. **用「如果……就……」，不用「应该」**。它是提醒，不是命令 ——
   *    写成命令，模型会把每次空手都变成一次建档，最后攒出一堆垃圾。
   * 2. **一次只说一句**，按「已淡 > 快淡 > 弱命中 > 翻空」挑最具体的那个。
   * 3. **空查询、预算挡住的、回放的不算**：那不是「找过没找到」。
   */
  const searchHintOf = (value) => {
    if (getSettings()?.searchHints === false) return '';
    const eps = Array.isArray(value?.episodes) ? value.episodes : [];
    const pct = (e) => Math.round((Number(e?.state?.retrievability) || 0) * 100);

    // 已经淡了：还能被搜到，说明它刚被想起来一次 —— 这是最后的窗口。
    const faded = eps.find((e) => e?.state?.dim === true);
    if (faded) {
      return (
        `写入提示：钩子 [${faded.id}] 已经淡到 ${pct(faded)}% —— 它挂着的事要长期留着，` +
        `现在就用 \`forever_consolidate\` 提进皮层；不重要就让它淡掉，不用勉强。`
      );
    }
    // 快淡了：还没到阈值，但已经撑不了几周。这时候巩固比淡透再救划算。
    const fading = eps.find((e) => !e?.state?.dim && Number(e?.state?.retrievability) < 0.25);
    if (fading) {
      return (
        `写入提示：钩子 [${fading.id}] 快淡了（${pct(fading)}%）。这条还重要的话，` +
        `现在就 \`forever_consolidate\` 提进皮层最划算；不重要就别管它。`
      );
    }
    // 弱命中：结果里有被打了 <medium> 标的。
    const hitCount =
      (value?.docs?.length ?? 0) + eps.length + (value?.hitRoutes?.length ?? 0);
    if ((value?.docs ?? []).some((d) => d?.tier === 'medium')) {
      return (
        '写入提示：这次全是弱命中。你要是找一个明确结论却只搜到这些，' +
        '说明那篇档案还没写 —— 值得 `forever_consolidate`。'
      );
    }
    // 有内容，但全被分档线砍光：不是「弱命中」，是「一篇都没给」——
    // 上一句文案会把它说成「全是弱命中」，明明一条都没露出来，那是在骗人。
    if (value?.state === 'miss' && hitCount === 0 && Number(value?.filtered) > 0) {
      return (
        '写入提示：命中的那几篇都被分档线砍了，说明库里没有正对这件事的档案。' +
        '如果它确实是个该留的结论，值得 `forever_consolidate`。'
      );
    }
    // 用 hitCount 再兜一次：state 与内容不一致时（老回放、手工构造），
    // 宁可不说，也别把「明明搜到了」说成「什么都没搜到」。
    if (value?.state === 'miss' && hitCount === 0) {
      return (
        '写入提示：真的什么都没搜到。这里如果本该有一篇讲这件事的档案' +
        '（排障结论、定下的口径、可复用的流程），那就是缺的，值得 `forever_consolidate`；' +
        '确实没聊过就忽略这句。'
      );
    }
    return '';
  };

  /**
   * 参数里的分区。
   *
   * `zone` 是唯一的新写法；`track=milestone` **只为兼容老调用方**（旧契约、旧测试）
   * 留着 —— 它当年并进了余温，含义没变。
   *
   * 其它老写法（`zone=diary/state/todo`、`track=person/event`）**一律返回 null**：
   * 那些抽屉 2026-11-15 已经删了。默认归进某个区是最糟的解法 ——
   * 一条「今天做了什么」被硬塞进余温，会顶掉当天真正的那句话。
   */
  const resolveZone = (args) => {
    const z = String(args?.zone ?? '');
    if (ZONES.includes(z)) return z;
    if (String(args?.track ?? '') === 'milestone') return 'moment';
    return null;
  };

  /** 折叠出带运行状态的钩子列表。
   *
   * ⚠ 这里**不过滤**「还算不算数」：`forever_consolidate` 要能把一条已经过期、
   * 甚至老区的钩子提炼进档案 —— 它要的是「磁盘上那条还在不在」，不是「它还该不该
   * 出现在眼前」。过滤放在真正展示的地方（forever_search 的 L3 分支、预取、向量索引）。
   */
  const loadStates = async (s, settings, days) => {
    const { episodes, lines } = await s.loadEpisodes({ days });
    const withState = episodes.map((e) => ({ ...e, state: foldEpisode(e, settings) }));
    return { episodes: withState, lines };
  };

  const tools = [
    {
      name: 'forever_search',
      aliases: ['memory_search'],
      description:
        '检索 FOREVER 五层记忆：先按触发词查白质路由（词 → 档案），没命中再全文搜皮层档案，最后按关键词搜海马体钩子。返回命中的档案路径与摘要，正文用 forever_read 读。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: str('要查什么，自然语言或触发词都行'),
          layers: strArray('限定层：l2 / l3 / l4，省略则全查'),
          limit: num('最多几条，默认 5，上限 20'),
        },
        required: ['query'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`检索失败：${value?.error ?? '未知原因'}`);
          // 写入提示：在「正好该想这件事」的瞬间说一句。见上面 searchHintOf。
          const hint = searchHintOf(value);
          const withHint = (s) => (hint ? `${s}\n\n${hint}` : s);
          const lines = [];

          // ── 三态空结果 ──
          // 「没查到」和「没查」在模型眼里长得一样，于是它会把「预算已关」读成
          // 「不存在」然后开始编。所以这里必须把话说死。
          if (value.state === 'budget') {
            return txt(
              `【本轮检索预算已用完】${value.calls}/${value.cap} 次，这次查询**没有执行**。\n` +
                `空结果不代表没有内容 —— 请用已经拿到的东西回答；确实缺一块，就直接说不确定，别补。\n` +
                `（要改上限：设置 → 记忆系统 → 一轮检索上限）`,
            );
          }
          if (value.state === 'replay') {
            lines.push('【回放】这个查询本会话已查过，下面是**上次的结果**，没有再查一次。');
          }

          if (value.hitRoutes?.length) {
            lines.push('白质路由命中：');
            for (const r of value.hitRoutes) lines.push(`  ${r.key} → ${r.rel}（${r.title}）`);
          }
          if (value.docs?.length) {
            lines.push('皮层档案：');
            for (const d of value.docs) {
              const tag = d.hitIn?.includes('route')
                ? '路由'
                : d.hitIn?.length
                  ? `命中 ${d.hitIn.join('/')}`
                  : '';
              const tier = d.tier && d.tier !== 'high' ? `<${d.tier}> ` : '';
              // 过时的档案要当面说清 —— 不然模型会把旧口径当当前口径用。
              // 取代者自己也被归档时，不能只说「已被 X 取代」：X 已经不在场了，
              // 旧档此刻是「可查，但没有确认的新版」，得把这层也说出来。
              const stale = d.supersededBy
                ? d.supersededBy.archived
                  ? `⚠ 已过时：取代它的《${d.supersededBy.title}》已归档，目前没有确认的新版`
                  : `⚠ 已被「${d.supersededBy.title}」取代`
                : '';
              lines.push(
                `  ${tier}[${d.bucket}] ${d.title} — ${d.rel}${d.chars ? `（${d.chars} 字符）` : ''}` +
                  `${tag ? `〔${tag}〕` : ''}${d.score ? ` ${d.score} 分` : ''}${stale ? `　${stale}` : ''}`,
              );
              if (d.description) lines.push(`     ${d.description}`);
              // 摘录是关键：不给一段上下文，模型只能靠标题猜值不值得读全文，
              // 结果要么全读（费 token）要么全不读（检索形同虚设）。
              if (d.excerpt) lines.push(`     摘录：${d.excerpt}`);
            }
            const tiers = value.docs.map((d) => d.tier).filter(Boolean);
            if (tiers.includes('medium')) {
              lines.push('（<medium> 是弱命中：只命中正文里的个别词，读之前先想想值不值得）');
            }
            if (value.supersededCount > 0) {
              lines.push(
                `（⚠ 有 ${value.supersededCount} 篇是过时版本，已排到后面。要当前口径读没标 ⚠ 的那篇；` +
                  `标了「已归档」的说明取代它的新版已被收走，目前没有确认的新版。要过程与历史就读带 ⚠ 的 —— 它们没被删。）`,
              );
            }
          }
          if (value.episodes?.length) {
            lines.push('海马体钩子：');
            for (const e of value.episodes) {
              const pct = Math.round((e.state?.retrievability ?? 0) * 100);
              // id 必须出现在这里。不给 id，模型就没法把这条钩子交给 forever_consolidate ——
              // 只能去猜或者重扫磁盘，那等于把工具链断在中间。
              // 检索也要标失效：搜到一条过时的，不标的话它跟新鲜的一模一样，
              // 模型会拿十有八九不对的那句当现在用。
              // 双时间对照：`day` 是记录日，`note`/`when` 是现在该怎么说它。
              const stale = factExpired(e) ? ' 〔已过时〕' : '';
              const when = e.note || e.when || e.day;
              lines.push(`  [${e.id}] ${when}${stale} ${e.hook}（${pct}%${e.refs?.length ? ` → ${e.refs.join(', ')}` : ''}）`);
            }
          }

          // miss：真的查了，就是没有。但要区分「被分档砍掉了」——
          // 「没匹配到」和「匹配到了但分太低」是两件事，不能都叫「没有」。
          // 回放时 lines 里只有那一行【回放】说明，所以空判断要把它摘掉。
          const hitCount = (value.docs?.length ?? 0) + (value.episodes?.length ?? 0) + (value.hitRoutes?.length ?? 0);
          if (hitCount === 0) {
            if (value.poolExhausted === true) {
              return txt(
                withHint(
                  `这次查的范围里没找到和「${value.query}」相关的东西（语义候选翻到 ${value.poolUsed ?? '上限'} 条）。\n` +
                    '换一种说法再试；如果这件事本来就没写过，忽略这句。',
                ),
              );
            }
            if (value.filtered > 0) {
              return txt(
                withHint(
                  `没有够分的结果：「${value.query}」命中了 ${value.filtered} 篇，但都低于分档线，按「宁可给少不给噪声」丢掉了。\n` +
                    `想放宽就调低设置里的低分阈值，或者换个更具体的词。`,
                ),
              );
            }
            if (value.state === 'replay') {
              return txt(`【回放】这个查询本会话查过，上次的结果是空的 —— 真的没有，不是没查。`);
            }
            if (value.state === 'empty') {
              return txt(`查询是空的：什么都没查。想找东西就给个关键词。`);
            }
            return txt(
              withHint(`没找到和「${value.query}」相关的东西。（这次是真查了，不是预算挡住。）`),
            );
          }
          if (value.remaining !== null && value.remaining !== undefined && value.remaining <= 1) {
            lines.push(`（本轮检索还剩 ${value.remaining} 次）`);
          }
          return txt(withHint(lines.join('\n')));
        },
      },
      async execute(args, callCtx) {
        const s = need();
        const settings = getSettings();
        const startedAt = Date.now();
        const query = String(args?.query ?? '');
        const limit = Math.min(20, Math.max(1, Number(args?.limit) || 5));
        const layers = Array.isArray(args?.layers) && args.layers.length > 0 ? args.layers : ['l2', 'l4', 'l3'];
        const q = normKey(query);
        // 会话 id 用来分账：额度按轮（`noteTurn` 清），回放按会话留。
        //
        // **必须走 `sessionOf`**（2026-11-26 修）：这里原先只认 `session.id` /
        // `sessionId` / `sessionID`，而当前 DSH 把会话挂在 `agent.id` 上 ——
        // 于是 sid 恒为 undefined，所有窗口的检索都挤进 `(no-session)` 一个桶：
        // 额度变成「整个进程共用 cap 次、且永不清零」，同时回合栏永远看不到检索记录
        // （它按真实会话去圈事件）。2026-11-01 收口 sessionOf 时漏了这一处。
        const sid = sessionOf(callCtx);

        /** 落一条长期账本。失败不影响检索本身（见 usage.js）。 */
        const recordSearch = async (value, state) => {
          // 数据目录跟 **store** 走，不跟 settings 走：
          // 端到端测试用的是假 store（没有 dir），跟 settings 走会把假数据写进真账本。
          // 没有 dir 就干脆不记 —— 账本可以缺，不能脏。
          const us = typeof s.dir === 'string' && s.dir.trim() !== '' ? { ...settings, dataDir: s.dir } : null;
          if (!us) return;
          const hits =
            (value.docs?.length ?? 0) + (value.episodes?.length ?? 0) + (value.hitRoutes?.length ?? 0);
          await appendUsage(us, {
            kind: 'search',
            at: startedAt,
            query,
            state,
            hits,
            filtered: Number(value.filtered) || 0,
            routes: value.hitRoutes?.length ?? 0,
            // 具体撞了哪些词：死路由与撞词整理靠它，光有条数等于没记。
            routeKeys: (value.hitRoutes ?? []).map((h) => h.key),
            ms: Date.now() - startedAt,
            session: sid,
            docs: (value.docs ?? []).slice(0, 5).map((d) => ({ rel: d.rel, tier: d.tier, score: d.score })),
          });
        };

        // 空查询不是「查了没找到」：`includes('')` 恒真，会让整张词表和所有钩子
        // 全部命中，还会顺手给前三条钩子加权重。直接回三态空里的「空」，
        // 而且不记账 —— 它没有消耗一次检索预算。
        if (q === '') {
          const value = { ok: true, state: 'empty', query, hitRoutes: [], docs: [], episodes: [], filtered: 0 };
          await recordSearch(value, 'empty');
          return value;
        }

        const cap = Number(settings.searchRoundCap) || 0;
        const mediumCap = Number(settings.searchMediumCap) || 0;

        // ① 回放：同一个查询（同 layers、同 limit）本会话查过，直接还上次的结果，不再扫盘。
        // 范围必须进 key —— 窄查的结果不能拿去顶宽查（见 budget.replayKey）。
        const seen = ledger?.replayOf(sid, query, { layers, limit });
        if (seen) {
          const value = { ...seen, state: 'replay', count: (seen.count ?? 1) + 1 };
          // 回放允许跨轮（额度按轮清，回放按会话留），所以缓存里的 calls/remaining
          // 是**上一轮**的数字。照原样还回去，模型和回合栏会看到「本轮只剩 0 次」
          // 这种假话 —— 每次都按当前账本重算一遍（2026-11-26 修）。
          if (ledger) {
            const snap = ledger.snapshot(sid, cap, mediumCap);
            value.calls = snap.calls;
            value.cap = cap;
            value.remaining = Number.isFinite(snap.remaining) ? snap.remaining : null;
          }
          await recordSearch(value, 'replay');
          return value;
        }

        // ② 预算：用完了就明确说「没查」，不能说「没有」。
        const remain = ledger ? ledger.remaining(sid, cap) : Infinity;
        if (remain <= 0) {
          const snap = ledger.snapshot(sid, cap, mediumCap);
          const value = {
            ok: true,
            state: 'budget',
            query,
            cap,
            calls: snap.calls,
            hitRoutes: [],
            docs: [],
            episodes: [],
          };
          await recordSearch(value, 'budget');
          return value;
        }

        const out = {
          ok: true,
          state: 'miss',
          query,
          hitRoutes: [],
          docs: [],
          episodes: [],
          filtered: 0,
          expanded: [],
        };
        // 时间备注统一用这一个「现在」，同一份结果里的时间不会自相矛盾。
        const now = Date.now();

        // L2 与 L4 共用同一份皮层（全文检索要正文时才读正文）：
        // 一份数据、一份 supersede 索引，别让两条路各读一遍盘、各算一套取代关系。
        // 2026-12-05：L2 直达原来完全不看版本链，被取代的旧档会以 score=100 /
        // tier=high 的样子直接递到模型面前，连 ⚠ 都没有。
        const wantL2 = layers.includes('l2');
        const wantL4 = layers.includes('l4');
        const allDocs = wantL2 || wantL4 ? await s.listCortex({ withBody: wantL4 }) : null;
        const supersedeIndex = allDocs ? buildSupersedeIndex(allDocs) : new Map();
        if (allDocs) {
          // 旧版被归档后 frontmatter 扫不到了，版本链账本补上那几条边。
          const ledger = typeof s.readSupersedeLedger === 'function' ? await s.readSupersedeLedger() : null;
          mergeArchivedSupersedes(supersedeIndex, ledger?.edges, allDocs);
        }
        const terminalRelOf = (rel) => {
          let cur = normRel(rel);
          const seen = new Set();
          while (!seen.has(cur)) {
            seen.add(cur);
            const by = supersedeIndex.get(cur);
            if (!by?.rel) return cur;
            cur = normRel(by.rel);
          }
          return cur;
        };

        if (wantL2) {
          const table = await s.readRoutes();
          const toks = tokenize(query);
          for (const [key, entry] of Object.entries(table.routes ?? {})) {
            const k = key.toLowerCase();
            // 路由是**词表**，命中规则比全文检索更宽松：整串包含、反向包含、
            // 或任一个查询 token 落在触发词里（「白质路由」要能命中「白质」）。
            if (k.includes(q) || q.includes(k) || toks.some((t) => k.includes(t) || t.includes(k))) {
              out.hitRoutes.push({ key, ...entry });
            }
          }
          // 路由命中的档案前置。**只给摘要，不读正文** ——
          // 正文要 forever_read 二次取；一次命中就把 2,700 字符吞进上下文，
          // 等于把「按需读」这层省 token 的设计整个抹掉。
          //
          // 去重：一篇档案挂着多个触发词时，一个问句可能同时命中它 2~3 个词
          // （「还没动」+「哪些改了」），原来会把它推成 2~3 条一模一样的结果，
          // 白占名额、看起来像坏了。按 rel 去重、并且先去重再截断，
          // 否则前面几条重复会把后面的真结果挤出 limit。
          const seenRoute = new Set();
          const isArchived = (d) => String(d?.meta?.status ?? '') === 'archived';
          for (const hit of out.hitRoutes) {
            if (out.docs.length >= limit) break;
            // 直达的是「词」，该开向版本链末端那间屋子；白质重建时已经重定向过一次，
            // 这里再兜一次「routes.json 还没重建 / 链断了」的旧表。
            const targetRel = terminalRelOf(hit.rel);
            if (seenRoute.has(targetRel)) continue;
            seenRoute.add(targetRel);
            // terminalRelOf 给的是归一 key；读盘用 allDocs 里的实际 rel，别把磁盘大小写改掉。
            const targetMeta = allDocs?.find((d) => normRel(d.rel) === targetRel);
            let doc = await s.readDoc(targetMeta?.rel ?? targetRel);
            let by = supersedeIndex.get(normRel(targetRel)) ?? null;
            let score = 100; // 路由直接命中排在全文检索之前
            if (doc === null || isArchived(doc)) {
              // 末端不在了（被搬走 / 手改坏 / 旧路由没重建）：退回原档，
              // 但降权 + 标 ⚠ —— 绝不把旧口径当高置信递出去。
              doc = await s.readDoc(hit.rel);
              if (doc === null || isArchived(doc)) continue;
              by = supersedeIndex.get(normRel(hit.rel)) ?? by;
              score = by ? Math.round(100 * SUPERSEDED_PENALTY) : 100;
            }
            const bucket = String(doc.rel).split('/')[0] ?? hit.bucket ?? '';
            // 白质命中列表也跟着实际推的那篇走，不然「路由命中」和下面的档案对不上。
            hit.rel = doc.rel;
            hit.title = String(doc.meta.title ?? hit.title);
            hit.bucket = bucket;
            out.docs.push({
              rel: doc.rel,
              bucket,
              title: hit.title,
              description: String(doc.meta.description ?? ''),
              chars: doc.chars,
              score,
              // 触发词精确命中是最强的一档信号，不该因为「没走全文检索」就没档位。
              tier: 'high',
              hitIn: ['route'],
              ...(by ? { supersededBy: by } : {}),
              excerpt: excerpt(doc.body, query),
            });
            if (by) out.supersededCount = (Number(out.supersededCount) || 0) + 1;
          }
        }

        if (wantL4 && out.docs.length < limit) {
          // **全文检索**：必须带正文。只拼标题+描述+触发词的话，
          // 正文里的结论（根因、参数、踩坑）一个都搜不到 —— 上一版就是这个毛病。
          // 成本实测：77 篇 430KB 全量读 28ms，检索 1~2ms。
          const docs = allDocs ?? (await s.listCortex({ withBody: true }));
          const seenRel = new Set(out.docs.map((d) => d.rel));
          const pool = docs.filter((d) => !seenRel.has(d.rel));
          // **索引必须用全量建**：`pool` 是去掉路由命中后的子集，
          // 只拿它建索引会漏掉「取代者本身也是路由命中」的情况。
          const searchOpts = {
            limit: limit - out.docs.length,
            settings,
            // IDF 用全量语料算，别让「这次路由命中了几篇」改变常见词的权重。
            corpus: docs,
            supersedeIndex,
          };
          // 语义召回：**只有开了才动态 import**，关着的时候这个模块一行都进不来。
          // 融合失败 / embedding 不可用都退回首轮的字面结果，不抛错。
          let hits;
          let l4Meta = null;
          let semanticUsed = false;
          if (vectorService?.enabled?.() === true) {
            try {
              const { hybridSearchDocs } = await import('./vector-recall.js');
              const r = await hybridSearchDocs(pool, query, {
                ...searchOpts,
                provider: { status: async () => (await vectorService.status()).provider, embed: (t) => vectorService.embed(t) },
                dataDir: s.dir,
              });
              hits = r.hits;
              l4Meta = r;
              semanticUsed = r.fused === true;
            } catch {
              hits = searchDocs(pool, query, searchOpts);
            }
          } else {
            hits = searchDocs(pool, query, searchOpts);
          }
          // 被分档砍掉多少，要能说清 —— 否则「没结果」会被读成「没有」。
          out.filtered = Number(l4Meta?.filtered ?? hits.filtered) || 0;
          out.expanded = l4Meta?.expanded ?? hits.expanded ?? [];
          let l4Superseded = 0;
          for (const h of hits) {
            // medium 档在一轮里有总量上限：低分噪声不能靠「多查几个词」堆进来。
            if (h.tier === 'medium' && !ledger?.allowMedium(sid, mediumCap)) {
              out.filtered += 1;
              continue;
            }
            const full = pool.find((d) => d.rel === h.rel);
            out.docs.push({
              rel: h.rel,
              bucket: h.bucket,
              title: h.title,
              description: h.description,
              chars: h.chars,
              // 分数与「命中在哪」要露出来：模型据此判断值不值得 forever_read 读全文
              score: h.score,
              tier: h.tier,
              hitIn: h.where,
              // 过时版本的标记跟着结果走，render 层据此提示「别把旧口径当当前口径」。
              ...(h.supersededBy ? { supersededBy: h.supersededBy } : {}),
              excerpt: excerpt(full?.body ?? '', query),
            });
            seenRel.add(h.rel);
            if (h.supersededBy) l4Superseded += 1;
          }
          // L2 那条路也可能已经标了过时版本：计数相加，别把前面的账冲掉。
          out.supersededCount = (Number(out.supersededCount) || 0) + l4Superseded;
          // 混合检索把候选翻到上限仍然空：回执要说「这次查的范围里没找到」，
          // 不能说成「库里没有」。见 hybridSearchDocs 的 poolExhausted。
          if ((l4Meta?.poolExhausted ?? hits.poolExhausted) === true) out.poolExhausted = true;
          const poolUsed = Number(l4Meta?.poolUsed ?? hits.poolUsed) || 0;
          if (poolUsed > 0) out.poolUsed = poolUsed;
        }
        // 混合查 L2 + L4 时，若 L2 退回的是末端已不存在、降成 35 折的旧档，让现行 L4 档排到前面。
        // 先按「是否过时」分组，再按实际分数降序；同分保持原顺序。
        if (wantL2 && wantL4 && out.supersededCount > 0 && out.docs.length > 1) {
          out.docs.sort(
            (a, b) =>
              (a.supersededBy ? 1 : 0) - (b.supersededBy ? 1 : 0) ||
              (Number(b.score) || 0) - (Number(a.score) || 0),
          );
        }

        if (layers.includes('l3')) {
          const { episodes } = await loadStates(s, settings);
          // 检索只认「还算数」的钩子：废区（日记 / 近况的老条目）、已收工（open === false）、
          // 当下过期 —— 它们已经在注入里退场了，不该从检索这条路又游回来。
          // （consolidate 不走这里：它要的是磁盘上那条钩子，哪怕它已经过期。）
          const nowL3 = Date.now();
          const live = episodes.filter((e) => isLive(e, nowL3));
          // 钩子只有十几条，同义词在这里最有性价比：
          // 「心情不好」要能勾出「情绪低落」那条，否则它永远只能靠原话命中。
          //
          // ★ 2026-11-28 修：以前这里写着
          //     extra = expandTokens(...).tokens.filter(t => !rawTokens.includes(t))
          //   下面却只查 extra —— **原词自己先被筛掉了**。
          //   实测 `forever_search("宵夜 约定")` 返回 0 命中，而 tags 里明明白白就有
          //   「宵夜, 约定」。原词和扩展词必须分开计分，不能一个筛掉另一个。
          const rawTokens = tokenize(query);
          // 单字不一律丢：`海`、`爱` 这种是实词，落进 tags 就是有效入口。
          // tokenize 自己已经过滤了「的/了/是」这类虚字，这里只挡泛词。
          const rawInfo = rawTokens.filter((t) => t.length >= 1 && !isGenericTrigger(t));
          const extra = expandTokens(rawTokens, query).tokens.filter(
            (t) => t.length >= 2 && !rawTokens.includes(t) && !isGenericTrigger(t),
          );
          const hits = live
            .map((e) => {
              // 命中判定要覆盖**她记得的全部样子**：原话、中期画面、远期余韵，
              // 以及老数据的 gist / tags / refs。只查 hook 的话，一条已经模糊成
              // 「他不喜欢那家店」的记忆，就再也搜不到「糖醋排骨」了。
              const hay = [
                e.hook,
                e.mid,
                e.echo,
                e.gist,
                (e.tags ?? []).join(' '),
                (e.refs ?? []).join(' '),
              ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
              let score = 0;
              // 整串命中是最强信号（查询本身就是一句完整的话）。
              if (hay.includes(q)) score += 10;
              // 原词命中记 1 分；同义词扩展命中记 0.6 —— 弱扩展不该单独把一条顶上来。
              for (const t of rawInfo) if (hay.includes(t)) score += 1;
              for (const t of extra) if (hay.includes(t)) score += 0.6;
              return { e, score };
            })
            .filter((x) => x.score > 0)
            // 先按「撞上了多少」，同分再按「这条还清不清楚」——
            // 以前只按 retrievability 排，一条八竿子打不着的旧句子能挤掉正主。
            .sort((a, b) => b.score - a.score || b.e.state.retrievability - a.e.state.retrievability)
            .slice(0, limit)
            .map((x) => x.e);
          // 追问回调：同一条余温在本次会话里被问过几次，就回退几档。
          // 第 1 次问看到的是它该有的糊度，第 2 次更清楚一点，问到第 4 次基本就是原话。
          const asks = (id) => (ledger ? ledger.asksOf(sid, id) : 0);
          out.episodes = hits.map((e) => {
            // 命中判定用原句（不然「肯德基」模糊成「炸鸡」就搜不到了），
            // 但**交给模型看的是投影后的那句** —— 她此刻记得多清楚，就只给多清楚。
            const view = shapeEpisode(e, { settings, boost: asks(e.id) });
            // 余温 / 今天的钩子没有时间备注，`timeNoteOf` 返回空串。
            // 这里以前写 `|| undefined` —— 那个键一过 JSON 就没，宿主判非法
            // （2026-11-26 真踩到：查「回执」命中一条余温，整条检索报错）。
            // 空就别放这个键，要用的人看 `when || day`。
            const note = timeNoteOf(e, now);
            return {
              id: e.id,
              day: e.day,
              // ── 双时间对照（2026-11-08）──
              // `at` 是这条被**记下**的那一刻（再巩固也不变），`note` 是现在该怎么说它。
              // 只有 `day` 的时候，一条 10-31 的旧事和今天提的分不出来。
              zone: zoneOf(e),
              at: Number(e.at) || 0,
              ...(note ? { note } : {}),
              ...(view.when ? { when: view.when } : {}),
              hook: view.text,
              // 模糊化开着时把档位露出来：模型据此知道该用「好像/记不清」的语气，
              // 而不是照着原句当精确事实复述。
              ...(view.fuzzed ? { hookTier: view.tier } : {}),
              refs: e.refs ?? [],
              state: { retrievability: e.state.retrievability, daysSince: e.state.daysSince, dim: e.state.dim },
            };
          });
          // 被命中的钩子要再巩固：同一 id 追加新版本，强度上升。这是间隔重复的天然实现。
          for (const e of hits.slice(0, 3)) {
            // 记一次「被追问」——下次同一条再被搜到，档位会往回退一格。
            ledger?.bumpAsk(sid, e.id);
            // `r` 和 `strength` 都得用**折叠后**的值：磁盘上很多老条目根本没有 strength 字段，
            // 拿 `e.strength`（undefined）去算可检索度会得到 NaN，一乘就全线 NaN。
            //
            // 2026-12-05：两个会话同时命中同一条时，各自读到 hits=0、各算一个 1，
            // 最后只加了一次。真 store 的 `updateEpisodeById` 会在 L3 锁里重新折叠、
            // 用**最新**的 hits/strength 算；假 store 没有这个方法，退回旧路。
            if (typeof s.updateEpisodeById === 'function') {
              await s.updateEpisodeById(e.id, (live) => {
                const st = foldEpisode(live, settings);
                const hitsNow = (Number(st.hits) || 0) + 1;
                const r = retrievability(st.lastTouchedAt, st.strength);
                return {
                  hits: hitsNow,
                  strength: boostStrength(st.strength, r, hitsNow, settings.l3Boost),
                };
              });
            } else {
              const strengthNow = Number(e.state?.strength) || 0;
              const r = retrievability(e.lastTouchedAt, strengthNow);
              await s.reinforceEpisode(e, {
                hits: (Number(e.hits) || 0) + 1,
                strength: boostStrength(
                  strengthNow,
                  r,
                  (Number(e.hits) || 0) + 1,
                  settings.l3Boost,
                ),
              });
            }
          }
        }

        out.docs = out.docs.slice(0, limit);

        // 记账：这次是真查了。结果同时进回放表，本回合后续同 query 直接回放。
        //
        // 出口统一去掉 undefined（见 stripUndefined 的说明）：回放缓存里也得是干净的那份，
        // 否则「本轮查过 → 下一轮回放」会把炸弹又带出来一次。
        const value = stripUndefined(out);
        if (ledger) {
          const mediumUsed = value.docs.filter((d) => d.tier === 'medium').length;
          const snap = ledger.record(sid, query, value, { cap, mediumUsed, mediumCap, layers, limit });
          out.calls = snap.calls;
          // `record()` 只回 calls/remaining/medium/mediumCap，**没有 cap**。
          // 照抄 snap.cap 会塞进一个 undefined：JSON 往返会把这个键吃掉，
          // 宿主判「不是无损 JSON」，整个 forever_search 直接报错——检索等于全瞎。
          // 所以要写本地那个 number，而不是抄回来的字段。
          out.cap = cap;
          out.remaining = Number.isFinite(snap.remaining) ? snap.remaining : null;
          // 回执：这一轮检索过什么。没命中也要记 —— 「查了但没有」本身就是信息。
          // 触发词要跟着走：主人在回合栏里最想看的就是「哪个词把这批档案勾出来的」。
          const fired = out.hitRoutes.slice(0, 4).map((h) => String(h.key));
          ledger.note(sid, 'search', {
            label: query,
            detail: `命中 ${out.docs.length} 篇${out.filtered ? `，砍掉 ${out.filtered} 篇低分` : ''}${out.episodes.length ? `，钩子 ${out.episodes.length} 条` : ''}${fired.length ? ` · 触发「${fired.join(' / ')}」` : ''}`,
          });
        } else {
          out.remaining = null;
        }

        // 长期账本：有命中就是 hit，没命中就是 miss（三态空已经各自记过了）。
        const final = stripUndefined(out);
        await recordSearch(final, final.docs.length + final.episodes.length > 0 ? 'hit' : 'miss');
        return final;
      },
    },

    {
      name: 'forever_read',
      aliases: ['memory_archive_read'],
      description: '读一篇皮层档案的正文（不含 frontmatter）。路径来自 forever_search 的结果。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { rel: str('档案相对路径，如 work/sqlmap-测试.md') },
        required: ['rel'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`读不到：${value?.error ?? '未知原因'}`);
          return txt(`# ${value.title}\n\n${value.body}`);
        },
      },
      async execute(args, callCtx) {
        const s = need();
        const settings = getSettings();
        const doc = await s.readDoc(String(args?.rel ?? ''));
        if (doc === null) return { ok: false, error: `没有这篇档案：${args?.rel}` };
        const rel = doc.rel;
        ledger?.note(sessionOf(callCtx), 'read', {
          label: String(doc.meta.title ?? rel),
          detail: `${doc.chars} 字符`,
          rel,
        });
        // 读全文才算「这篇真被用上了」。账本据此回答「哪些档案是死的」。
        // 假 store（测试用）没有 dir，不记。
        if (typeof s.dir === 'string' && s.dir.trim() !== '') {
          await appendUsage({ ...settings, dataDir: s.dir }, { kind: 'read', rel, chars: doc.chars });
        }
        return {
          ok: true,
          rel,
          title: String(doc.meta.title ?? doc.rel),
          description: String(doc.meta.description ?? ''),
          triggers: doc.meta.triggers ?? [],
          body: doc.body,
          chars: doc.chars,
        };
      },
    },

    {
      name: 'forever_encode',
      aliases: ['memory_encode'],
      description:
        '往 L3 写一条记忆。**先选区** —— 只有两个抽屉：\n' +
        `· \`zone=present\` 当下：几小时内就会过去的事（「我去吃饭了」）。${F.presentHours} 小时自动过期；指今晚的带 \`until\`。\n` +
        '· `zone=moment` 余温：只留那些真正动了心、隔很久想起还会心头一软的瞬间 —— 像一句写给自己的心底自白（' +
        `≤${F.momentMaxLen} 字，不用写日期，系统自己记得时间）。它是稀缺的：一天最多一条，几天甚至一两周不写一条都正常，宁缺毋滥；不注入，靠预取、检索和心跳想起。\n` +
        '**两个都不是就别写**：做过的事、排障结论、定下的口径 —— 那些进 L4 档案（`forever_consolidate`）。\n' +
        '当下的事要续上：把旧条目 id 传给 `replaces`。\n' +
        '`sticky=true` 给誓言：永不遗忘，但慢速变糊。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          hook: str('一句话。当下写「她现在在做什么」；余温写那句动了心的话（≤60 字）。'),
          zone: {
            type: 'string',
            enum: ['present', 'moment'],
            description: 'present 当下 / moment 余温',
          },
          mid: str('（可选）中期模糊印象：只剩大概记得有过这件事、那副画面（≤80 字）'),
          echo: str('（可选）远期余韵：只剩当时的感觉、态度或心里的分量（≤80 字）'),
          overwrite: bool('当天已有一条、确认新的更值得留时传 true 替掉它。'),
          replaces: str('续上哪条：旧钩子的 id，写它的新版本（旧的折叠）'),
          gist: str('【旧参数】改用 echo；传了会自动落到 echo。'),
          sticky: bool('true = 誓言 / 关系节点：永不彻底遗忘，但慢速变糊。'),
          validUntil: str('内容有效期：过了标〔已过时〕、不删（`2026-11-07` 或 ISO 时间）。'),
          until: str(`当到什么时候（\`22:00\` / ISO）；不写默认 ${F.presentHours} 小时。`),
          // ── 兼容旧调用（老契约 / 老测试）；模型不要在 description 之外用它们 ──
          track: {
            type: 'string',
            enum: ['event', 'person', 'milestone'],
            description: '【旧参数，别用】改用 zone',
          },
          type: {
            type: 'string',
            enum: ['todo', 'state'],
            description: '【旧参数，别用】改用 zone',
          },
          refs: strArray('指向的皮层档案，可多个'),
          tags: strArray('关键词，便于之后召回'),
          day: str('归属日期 YYYY-MM-DD，默认今天'),
        },
        required: ['hook', 'zone'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`没能记下：${value?.error ?? '未知原因'}`);
          const label = ZONE_LABEL[value.zone] ?? String(value.zone ?? '');
          const sticky = value.sticky ? '｜不可淡' : '';
          const head =
            `已编码 [${value.id}]（${value.day}·${label}${sticky}）：${value.hook}` +
            `${value.refs?.length ? ` → ${value.refs.join(', ')}` : ''}`;
          const until = Number(value.validUntil) || 0;
          const untilNote =
            until > 0
              ? `\n（有效到 ${fmtLocalDay(until)}；过了不删，注入里标〔已过时〕）`
              : '';
          // 便签自己的时刻：当到什么时候。
          const exp = Number(value.expiresAt) || 0;
          const expNote = exp > 0 && value.zone === 'present' ? `\n（当下算到 ${fmtLocalMs(exp)}）` : '';
          const merged =
            value.merged && !value.replacedId
              ? `\n（并进了${value.zone === 'moment' ? '今天那条余温' : '原来那条'}，没有另起一条）`
              : '';
          const replaced = value.replacedId && !value.overwritten ? `\n（旧的那条 [${value.replacedId}] 已折叠，不再显示）` : '';

          // ── 余温回执：一句话确认 ──
          //
          // 2026-11-28 第 6 批：原来这里是一整段「自检两句……」，135 字。
          // 实测它是「粉红大象」：模型把写余温当成凑合规模板，回执里的自我复读
          // 又把这层注意力放大一遍。现在只确认「收进去了」，判断交回给她自己。
          const momentNote =
            value.zone === 'moment'
              ? value.overwritten
                ? `\n（今天那句已经换成这句，第 ${value.version ?? 2} 版）`
                : value.version > 1
                  ? `\n（今天那句已更新，第 ${value.version} 版）`
                  : ''
              : '';
          // 当下的默认寿命是 4 小时。这句像是指今晚、却没给到期时刻 —— 中午就会退场。
          const untilWarn = value.needsUntil
            ? '\n\n（提醒：当下默认只活 4 小时，这句看时间像是指今晚。' +
              '要它活到晚上就补 `until: "22:00"`，用 `replaces` 续上这条 —— 不然中午就没了。）'
            : '';
          return txt(
            head + expNote + untilNote + merged + replaced + untilWarn + momentNote,
          );
        },
      },
      async execute(args, callCtx) {
        const s = need();
        const settings = getSettings();
        const hook = String(args?.hook ?? '').trim();
        if (hook === '') return { ok: false, error: 'hook 不能为空' };

        // 分区：zone 优先；只有老调用方（旧契约 / 旧测试）才退回 track + type。
        const zone = resolveZone(args);
        if (!zone) {
          return {
            ok: false,
            error:
              '必须说明 zone（present 当下 / moment 余温）—— 两个都不是，就该进 L4 档案（forever_consolidate），不要写进 L3',
          };
        }

        // sticky 只对「会活很久」的区有意义：当下的信誓旦旦四小时后就过期了。
        const sticky = args?.sticky === true && zone !== 'present';
        const refs = Array.isArray(args?.refs) ? args.refs.map(String) : [];
        const tags = Array.isArray(args?.tags) ? args.tags.map(String) : [];
        const at = Date.now();
        const day =
          typeof args?.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.day) ? args.day : localDay();
        const replaces = String(args?.replaces ?? '').trim();
        // 三阶模糊：`mid`（中期画面）/ `echo`（远期余韵）。
        // 旧调用方传 `gist`（一句态度）时落到 `echo` —— 老测试与老契约不用改。
        // 长度各自硬截：辞条很短，超了是模型没压缩好，不该让它把一行撑爆。
        const mid = String(args?.mid ?? '').trim().slice(0, 80);
        const echo = String(args?.echo ?? args?.gist ?? '').trim().slice(0, 120);
        // 有效期：**没传**就继承旧值（续写一句话不该顺手清掉之前设的期限）；
        // 传了（哪怕空串 / 0）就按传的算 —— 空串 = 明确「这条不再设期限」。
        const hasValidUntil = args?.validUntil !== undefined;
        const validUntil = parseValidUntil(args?.validUntil);
        // 当下的寿命：默认 4 小时，但「早上说晚上回来」这种必须能活到晚上。
        const untilAt = zone === 'present' ? parseUntilTime(args?.until, at) : 0;

        // 写的时候先想一次：这条真的 4 小时内就过去了吗？
        // 「早上说晚上回来」这种长得像当下、又不该占别的区的，仍然进当下，
        // 但要单独给它一个到期时刻 —— 不然中午就退了。
        const needsUntil =
          zone === 'present' &&
          untilAt === 0 &&
          /今晚|今夜|明晚|明天|明早|晚上|夜里|半夜|下午|傍晚|晚点|待会|等会/.test(hook);

        /** 落回执 + 返回。三条路（续上 / 合并 / 新建）共用一个出口。 */
        const done = async (row, extra = {}) => {
          const sid = sessionOf(callCtx);
          ledger?.note(sid, 'encode', {
            label: row.hook,
            // 回执不是审计日志：只写「哪个区 + 哪天 + 钩子号」。
            detail: `${ZONE_LABEL[zone] ?? zone}${row.sticky ? '·不可淡' : ''}｜${row.day}｜${row.id}`,
            rel: Array.isArray(row.refs) && row.refs.length === 1 ? row.refs[0] : null,
          });
          // 新钩子进来 = 检索结果集变了，所有窗口的旧回放都过期。全清（见 budget.clearReplays）。
          ledger?.clearReplays();
          return { ok: true, id: row.id, day: row.day, hook: row.hook, refs: row.refs, zone, sticky: row.sticky, version: Number(row.version) || 1, validUntil: Number(row.validUntil) || 0, expiresAt: Number(row.expiresAt) || 0, ...(needsUntil ? { needsUntil: true } : {}), ...extra };
        };

        // ── ① 余温的硬限制**先于** replaces ──
        //
        // ★ 2026-11-26 修顺序：以前这段在 replaces 之后，于是「续上一条」这条路
        // 把余温的规矩整个绕过去了 —— 一条 60 字上限、一天一条只写一次的诺言，
        // 只要传个 replaces 就能叠成第二条、写多长都行。
        // 规矩写在**入口**才管得住，写在某一条分支里只是给那条分支看的。
        if (zone === 'moment' && hook.length > MOMENT_MAX_LEN) {
          return {
            ok: false,
            error: `余温是一句话，现在 ${hook.length} 字（上限 ${MOMENT_MAX_LEN}）。`,
          };
        }

        // ── ② 续上一条旧的：写它的新版本，旧的折叠不显示 ──
        //
        // ── 两个区的「可改性」（2026-11-15 收窄到两区）──
        //
        //   · 当下 present —— 可改（「我去吃饭」改成「洗澡」很正常）
        //   · 余温 moment  —— 一天一条、定了不许改（下面单独拦）
        //
        // 这里不再有「日记不许重写」那条分支：日记这个区已经不存在了。
        if (replaces !== '') {
          // 太短的一截 id 会撞上别的钩子（`endswith` 匹配），等于误改别人的记忆。
          // 钩子 id 是 `e_` + 十来个字符，给 6 位下限足够认，也挡得住手滑。
          if (String(replaces).length < 6) {
            return { ok: false, error: `要续上的钩子 id 太短（${replaces}）—— 传检索结果里那个完整的` };
          }
          const { episodes } = await loadStates(s, settings);
          // 注入里给的是短号（去掉 `e_` 再取后 7 位），这里对两种写法都认。
          const prev =
            episodes.find((e) => e.id === replaces) ??
            episodes.find((e) => String(e.id).endsWith(replaces));
          if (!prev) return { ok: false, error: `找不到要续上的钩子 ${replaces}` };
          // 余温**没有「续写」这条路**：一天一条，定了就定了。
          // 真想换，明天写 —— 或者去改 L4 档案，那里才是改改就好的地方。
          if (zoneOf(prev) === 'moment') {
            return {
              ok: false,
              error:
                '余温不能续写：一天一条，定了就不改。' +
                '如果这条想换一句，明天写；如果是「今天做了什么」，它该进 L4 档案。',
            };
          }
          const patch = { hook, zone, sticky, refs, tags };
          if (hasValidUntil) patch.validUntil = validUntil;
          if (zone === 'present') patch.expiresAt = untilAt || at + PRESENT_TTL_MS;
          const row = await s.reinforceEpisode(prev, patch);
          return done(row, { merged: true, replacedId: replaces });
        }

        // ── ③ 余温：一天一条；当天已有的，由她自己择优覆盖 ──
        //
        // ── 2026-11-08 定「不拼流水账」，2026-11-28 改成「择优覆盖」──
        //
        // 原来第二次来直接拒收：上午手滑占了坑，晚上真有动心的话只能被冷冰冰
        // 打回去，还不能改。现在把两句并排递给她，由她自己掂量哪句更值得留十年：
        //   · 不带 overwrite → 返回 needsChoice，两句都摆出来；
        //   · 带 overwrite  → 覆写当天那一条（version + 1），**绝不拼接、绝不新增第二条**。
        // 仍然守住「单日一条」与「历史不被暗中篡改」：`replaces` 依旧不能跨天改余温。
        if (zone === 'moment') {
          const { episodes } = await loadStates(s, settings);
          const today = episodes
            .filter((e) => zoneOf(e) === 'moment' && e.day === day)
            .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
          if (today.length > 0) {
            const target = today[0];
            if (args?.overwrite !== true) {
              return {
                ok: false,
                needsChoice: true,
                existing: { id: target.id, hook: target.hook },
                proposed: hook,
                error:
                  `今天已经留过一句余温了：「${target.hook}」\n` +
                  `你现在想记的是：「${hook}」\n` +
                  '每天只留最值得的那一句——觉得新的更动人，带 overwrite: true 再记一次替掉它；' +
                  '觉得原来的更好，就什么都不用动。',
              };
            }
            // ★ 2026-11-28 复核修（真 bug）：覆写必须把三阶**一起换成新句的**。
            //   旧写法 `if (mid) patch.mid = mid` 的坑：新句没传 mid/echo 时，
            //   `reinforceEpisode` 会从被淘汰的旧句继承 mid_A / echo_A ——
            //   7（现在是 14）天后新句会突然变回旧句 A。空串也是值，要显式写进去。
            //
            //   `gist` 同权清空（老字段）；`validUntil` 也不继承 ——
            //   新句不是旧句的续写，除非这次明确传了。
            const patch = {
              hook,
              zone: 'moment',
              mid,
              echo,
              gist: '',
              sticky: sticky || target.sticky === true,
              refs,
              tags,
              validUntil: hasValidUntil ? validUntil : 0,
            };
            const row = await s.reinforceEpisode(target, patch);
            return done(row, { replacedId: target.id, overwritten: true });
          }
        }

        // ── ③ 新建 ──
        const fresh = {
          id: newId('e'),
          version: 1,
          at,
          hook,
          zone,
          sticky,
          refs,
          tags,
          strength: strengthOf(0, settings.l3HalfLifeDays),
          hits: 0,
          lastTouchedAt: at,
          day,
        };
        if (zone === 'present') fresh.expiresAt = untilAt || at + PRESENT_TTL_MS;
        if (validUntil > 0) fresh.validUntil = validUntil;
        if (mid) fresh.mid = mid;
        if (echo) fresh.echo = echo;
        const row = await s.appendEpisode(fresh);
        return done(row);
      },
    },

    {
      name: 'forever_consolidate',
      description:
        '巩固：把一条情景钩子提炼进皮层档案或契约层，然后标记为已转存。规则是**一件事只进一层**：要细节就建档案（L4），要一条边界就写契约（L1），不重复。\n' +
        // ── 判据住在这儿，不住在每轮注入里（2026-11-09）──
        //
        // 它原来是常驻注入的一段，但那条规矩"属于 L4"—— 有家可归。
        // 现在家在这儿：只有真要用这个工具的时候才读得到，而那时候正好需要它。
        '── `target=cortex` 的四条判据（任一条成立就值得写）──\n' +
        '· 排障有结论：根因、怎么验证、别踩哪\n' +
        '· 多步骤的活干完，接手要知道过程与坑\n' +
        '· 定了口径/规格/命名，以后反复引用\n' +
        '· 可复用的流程（命令、参数、顺序）\n' +
        '**不值得写**：寒暄、一次性结论、能翻文件读到的、已被覆盖的。\n' +
        '**要说出出处**（`source`）：这段是从哪次对话、哪个文件、哪条钩子里来的。\n' +
        '写不出出处的「凭印象总结」最容易过时又没人发现 —— 它和验证过的结论长得一样。\n' +
        '`supersedes` 用来声明**这篇取代了哪些旧档案** —— 只有你确知「这篇是那篇的新版」时才标，别猜。被取代的档案不会删，检索时排到后面并标 ⚠。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          episodeId: str(
            '要巩固的钩子 id（forever_search 的结果里带）。' +
              'target=cortex 时可以省略 —— 比如每周整理那种「没有单条钩子可交」的场景，' +
              '给了 title + body 就直接建档案，不去造一条假钩子。',
          ),
          target: { type: 'string', enum: ['cortex', 'contract'], description: 'cortex = 建/更新档案；contract = 往契约层追加一条边界' },
          bucket: str(
            'target=cortex 时进哪个分组 —— 就是 cortex 下的一级目录名，一个分组一类。' +
              '填已有的就进那个（分类名见白质里列出的，或面板皮层页）；填新的会自动建目录，中文也行。' +
              '挑语义贴切的，别把杂七杂八堆进一个；不确定就先放 work。',
          ),
          title: str('target=cortex 时的标题'),
          description: str('target=cortex 时的一句话摘要'),
          triggers: strArray(
            'target=cortex 时的触发词，会被自动聚合进白质路由。' +
              '三到六个**具体**的词 —— 泛词（记忆/插件/设计）只进全文检索，不当入口。',
          ),
          supersedes: strArray('target=cortex 时：这篇取代了哪些旧档案（传相对路径，如 dsh/xxx.md）'),
          line: str('target=contract 时写进契约层的那一行 —— 必须是「违反了就是错」的边界，不是偏好'),
          body: str('target=cortex 时的正文'),
          source: str(
            'target=cortex 时的**出处**（可选）：这件事从哪儿来的 —— 一段对话、一个文件路径、一条钩子。' +
              '写不出出处就别写档案：那种「凭印象总结出来的知识」最容易过时又没人发现。',
          ),
        },
        required: ['target'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`巩固失败：${value?.error ?? '未知原因'}`);
          const where = value.target === 'cortex' ? `档案 ${value.rel}` : '契约层';
          const lines = [
            value.episodeId
              ? `已巩固 → ${where}（钩子 ${value.episodeId} 标记为已转存）`
              : `已归档 → ${where}（没有挂钩子，这次是直接建的）`,
          ];
          if (value.supersedes?.length) {
            lines.push(`已标注取代：${value.supersedes.join('、')}（它们不会被删，检索时排后面并标 ⚠）`);
          }
          // 写前查重的结果：只列候选，不自动合并 —— 合并是判断，程序不该替人做。
          if (value.similar?.length) {
            lines.push('');
            lines.push('⚠ 库里已有相近的（同一件事的新版本就用 supersedes 标上；不是就忽略）：');
            for (const d of value.similar) {
              lines.push(
                `  《${d.title}》 — ${d.rel}（标题相似 ${Math.round((d.titleSim ?? 0) * 100)}%` +
                  `${d.shared?.length ? `，共用触发词 ${d.shared.join(' / ')}` : ''}）`,
              );
            }
          }
          for (const w of value.warnings ?? []) lines.push(`⚠ ${w}`);
          return txt(lines.join('\n'));
        },
      },
      async execute(args, callCtx) {
        const s = need();
        const settings = getSettings();
        const id = String(args?.episodeId ?? '').trim();
        /**
         * ── 免钩子直接归档（2026-11-26 #19）──
         *
         * 每周整理没有「一条钩子」可交：它要写的是「这一周发生了什么」。
         * 硬造一条 L3 便签充当凭据反而是造假，旧提示词还要求传一个 schema
         * 里根本不存在的 `status` —— 于是整理每次都报错空转。
         *
         * 现在：`target=cortex` 且没给 episodeId 时，要求 title + body 齐全，
         * 直接建档案。给了 episodeId 的路径一个字没变（转存 + 标 open:false）。
         */
        let ep = null;
        if (id !== '') {
          const { episodes } = await loadStates(s, settings);
          ep = episodes.find((e) => e.id === id) ?? null;
          if (!ep) return { ok: false, error: `找不到钩子 ${id}` };
        } else if (args?.target !== 'cortex') {
          return { ok: false, error: 'contract 需要 episodeId（要说清是哪条钩子长成了这条边界）' };
        } else if (String(args?.body ?? '').trim() === '') {
          return { ok: false, error: '没有 episodeId 时直接建档案：必须给 body（成品正文）' };
        }

        let rel = null;
        /** createDoc 的返回值（contract 分支为 null），用来把 supersedes 回传给 render。 */
        let created0 = null;
        /** 写前查重的候选（只提案，不自动合并）。 */
        let similar = [];
        /** 触发词与路由的软提醒 —— 都不阻止写入，只把问题摆到写的人眼前。 */
        const warnings = [];
        if (args?.target === 'cortex') {
          const title = String(args?.title ?? ep?.hook.slice(0, 40) ?? '').trim();
          if (title === '') return { ok: false, error: '没有 episodeId 时直接建档案：必须给 title' };
          const triggers = (Array.isArray(args?.triggers) ? args.triggers : []).map(String);
          const generic = triggers.filter((t) => isGenericTrigger(t));
          if (generic.length > 0) {
            warnings.push(
              `触发词里有泛词：${generic.join('、')}（它们不进白质路由，只管全文检索；换具体的词）`,
            );
          }
          if (triggers.length < TRIGGER_MIN) {
            warnings.push(`触发词只有 ${triggers.length} 个（建议 ${TRIGGER_MIN}~${TRIGGER_MAX} 个真会拿来查的词）`);
          } else if (triggers.length > TRIGGER_MAX) {
            warnings.push(`触发词有 ${triggers.length} 个，偏多（建议 ${TRIGGER_MIN}~${TRIGGER_MAX} 个）`);
          }

          // ── 出处（2026-11-09）──
          //
          // 以前「必须先有一条 L3 钩子」既是手续也是凭据：那条钩子就是这篇档案的出身地。
          // 现在不许为写档案先造假钩子了，凭据就得换个地方留 —— 让写的人说一句「从哪儿来的」。
          // 空着不拦（用户当面交代一句也算出处），但会提示一次：没出处的知识最容易过时又没人发现。
          const source = String(args?.source ?? '').trim();
          if (source === '') {
            warnings.push(
              '没写 source（这段是从哪次对话 / 哪个文件来的）。写不出出处的话，先确认它真值得留。',
            );
          }

          // ── 写前查重：标题 bigram 相似度 + 共用触发词 ──
          // 不用全文检索的分数：那套是给「用户提问」设计的，拿来比两篇档案的标题会飘。
          // 这里只回答一件事：「库里有没有长得像的？」——由写的人判断是不是同一件事。
          const pool = await s.listCortex();
          const newTitle = new Set(tokenize(title));
          for (const d of pool) {
            const oldTitle = new Set(tokenize(String(d.title ?? '')));
            let inter = 0;
            for (const t of newTitle) if (oldTitle.has(t)) inter += 1;
            const union = newTitle.size + oldTitle.size - inter;
            const titleSim = union > 0 ? inter / union : 0;
            const shared = triggers.filter((w) =>
              (d.triggers ?? []).some((x) => normKey(x) === normKey(w)),
            );
            if (titleSim >= 0.35 || shared.length >= 2) {
              similar.push({
                rel: d.rel,
                title: d.title,
                titleSim,
                shared,
                rank: titleSim * 0.7 + Math.min(1, shared.length / 3) * 0.3,
              });
            }
          }
          similar = similar.sort((a, b) => b.rank - a.rank).slice(0, 3);

          const created = await s.createDoc({
            bucket: args?.bucket ?? 'work',
            title,
            description: args?.description ?? '',
            triggers,
            supersedes: Array.isArray(args?.supersedes) ? args.supersedes.map(String) : [],
            body: args?.body ?? ep.hook,
            source: String(args?.source ?? '').trim(),
          });
          if (!created.created) return { ok: false, error: `同名档案已存在：${created.rel}` };
          created0 = created;
          rel = created.rel;
          // 重建路由一次，顺手把「这篇的触发词有没有被别人占了」报出来。
          const built = await s.buildRoutes();
          await s.saveRoutes(built.routes);
          const conflicts = built.conflicts.filter((c) => c.a === rel || c.b === rel);
          if (conflicts.length > 0) {
            warnings.push(
              `触发词冲突：${conflicts
                .map((c) => `「${c.key}」已被 ${c.a === rel ? c.b : c.a} 占用`)
                .join('、')} —— 这篇的这几条路由没生效（先写的那篇赢）`,
            );
          }
          if (built.noRoute.includes(rel)) {
            warnings.push('这篇的触发词全是泛词，白质里没有它的入口（全文检索仍然找得到）');
          }
        } else if (args?.target === 'contract') {
          const line = String(args?.line ?? ep?.hook ?? '').trim();
          if (line === '') return { ok: false, error: '契约条目是空的' };
          await s.appendContract(line);
        } else {
          return { ok: false, error: `未知 target：${args?.target}` };
        }

        // ── 两次再巩固必须串起来，不能都基于同一个旧 `ep`（2026-11-10 修）──
        //
        // 原来这里连着两行 `reinforceEpisode(ep, …)`，用的是同一个 `ep` 快照。
        // `reinforceEpisode` 算的是 `prev.version + 1`，所以第二次写出来的版本号
        // 和第一次撞车 —— 折叠时按 version 取最大，等于把第一次的 `consolidatedAt`
        // 悄悄丢了。真库上留下的痕迹：同一条 `at` 不变、`refs` 却从 0 涨到 2，
        // 版本号跳号（1,2,3,5,6,7，缺 4）。
        //
        // 修法：把上一次的返回值喂给下一次。一次调用 → 一次新版本，链子不断。
        // 免钩子直接归档（#19）那条路没有 ep 可转存，整段跳过。
        if (ep) {
          const afterConsolidate = await s.reinforceEpisode(ep, {
            consolidatedAt: Date.now(),
            refs: rel ? [...(ep.refs ?? []), rel] : ep.refs,
          });
          // ── 转存完就收工（2026-11-09 主人定）──
          //
          // 以前建完档案，那条钩子照样挂着 —— 而 L3 当时有「惦记」区，于是它就以
          // 「还没做完」的样子每轮顶在注入最前面。今天真的发生的事，被档案吃掉之后
          // 还假装没办完，等于自己骗自己。
          //
          // 余温不收工：它是「我们之间的一句话」，不是任务。档案从它长出来之后，
          // 这句话仍然成立，仍然值得在被想起时念出来。
          const zoneNow = zoneOf(ep);
          if (zoneNow !== 'moment') {
            await s.reinforceEpisode(afterConsolidate, { open: false, closedAt: Date.now() });
          }
        }
        ledger?.note(sessionOf(callCtx), 'consolidate', {
          label: args?.title ?? ep?.hook?.slice(0, 60) ?? '',
          detail: rel ? `→ ${rel}` : '→ 契约层',
          rel,
        });
        // 建了档案 / 写了契约 = 索引变了，**所有窗口**的旧检索回放作废（见 budget.clearReplays）。
        ledger?.clearReplays();
        // 长期账本：写入也要记账（2026-11-10 补）。
        //
        // `usage.js` 一直支持 `kind: 'consolidate'`，健康页也一直在数它，
        // 但**没有任何地方真的写过这条** —— 于是面板上的「写入」永远是 0，
        // 而实际这几天建了十几篇档案。缺的不是统计逻辑，是这一行调用。
        //
        // 和 `recordSearch` 同一个理由：数据目录跟 store 走，假 store 没有 dir 就不记。
        {
          const us = typeof s.dir === 'string' && s.dir.trim() !== '' ? { ...settings, dataDir: s.dir } : null;
          if (us) {
            await appendUsage(us, {
              kind: 'consolidate',
              at: Date.now(),
              rel: rel ?? '',
              title: String(args?.title ?? ep?.hook?.slice(0, 40) ?? ''),
            });
          }
        }
        return {
          ok: true,
          episodeId: id,
          target: args.target,
          rel,
          supersedes: created0?.supersedes ?? [],
          similar,
          warnings,
        };
      },
    },

    {
      name: 'forever_contract',
      description:
        '读写 L1 契约层：**该做的和不该做的都能写**，只要说得清代价。action=read 取全文；action=append 追加一行；action=replace 整体重写（要合并、去重时用这个）。\n' +
        '── 准入判据（2026-11-09 主人定；当天晚些放宽了第三条，正向条目也能写）──\n' +
        '前两个条件必须成立：① 不属于任何单个功能；② 跨所有功能都成立。\n' +
        '第三条**不是**「违反就是错」，而是**「能说出不这么做的具体代价」**：\n' +
        '  不是「这样更好」，是「不这样会出什么事」。说得出来 → 是边界；说不出来 → 那只是偏好，别写进来。\n' +
        '  正例：「改代码别信记忆里的数字，去源码里看」——代价是「照记忆改会改错版本」。\n' +
        '  反例：「要仔细一点」——说不出代价，是口号。\n' +
        '**正向条目（该做的）额外一条**：写成「默认 X，除非 Y」。\n' +
        '  「先查再答」没有例外条件就是空话；「先查再答，除非翻的是本会话刚写过的东西」才知道什么时候可以不做。\n' +
        '只要它「有家可归」——形象、L3 寿命、做梦、QQ、检索这些功能自己的规矩——就写进那个功能自己的说明或代码，**不准抄进 L1**。\n' +
        '抄进去的代价不是多一行字，是两边各改一半之后没人知道哪边是真的。\n' +
        '偏好、口头禅、说话风格属于人格，归 L0（`genome/genome.md`），也不要写进这里。\n' +
        'replace 会在落盘前自动备份旧文件 —— 但整篇重写仍然是丢掉边界最快的办法，非必要不用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['read', 'append', 'replace'], description: '要做什么' },
          text: str('append 时为一行；replace 时为整篇正文'),
        },
        required: ['action'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`操作失败：${value?.error ?? '未知原因'}`);
          if (value.action === 'read') {
            return txt(`契约层（${value.chars}/${value.budget} 字符）：\n\n${value.text || '（空）'}`);
          }
          const backup = value.backup ? `\n旧版本已备份：${value.backup}` : '';
          return txt(`契约层已更新：现在 ${value.chars}/${value.budget} 字符${backup}`);
        },
      },
      async execute(args, callCtx) {
        const s = need();
        const settings = getSettings();
        const action = String(args?.action ?? 'read');
        if (action === 'read') {
          const text = await s.readContract();
          return { ok: true, action, text, chars: text.length, budget: settings.contractBudget };
        }
        if (action === 'append') {
          const line = String(args?.text ?? '').trim();
          if (line === '') return { ok: false, error: 'text 不能为空' };
          const r = await s.appendContract(line);
          ledger?.note(sessionOf(callCtx), 'habit', { label: line.slice(0, 60), detail: `追加（现 ${r.chars} 字符）` });
          return { ok: true, action, chars: r.chars, budget: settings.contractBudget };
        }
        if (action === 'replace') {
          const next = String(args?.text ?? '');
          const r = await s.writeContract(next);
          ledger?.note(sessionOf(callCtx), 'habit', { label: '契约层整体重写', detail: `现 ${r.chars} 字符` });
          return { ok: true, action, chars: r.chars, budget: settings.contractBudget, backup: r.backup };
        }
        return { ok: false, error: `未知 action：${action}` };
      },
    },

    {
      name: 'forever_stats',
      description: '查看 FOREVER 全貌：五层各有多少内容、注入预算用了多少、掉了多少行、哪些钩子快消失但皮层里找不到对应内容。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`读不到状态：${value?.error ?? '未知原因'}`);
          const L = value.layers;
          const lines = [
            `数据目录：${value.dir}`,
            `L0 基因：${L.l0.chars} 字符（genome.md，system 常驻）` +
              (L.l0.missing ? ' ⚠ 文件缺失/为空，但 AGENTS.md 仍是迁移指针' : ''),
            `L1 契约：${L.l1.chars}/${L.l1.budget} 字符`,
            `L2 白质：${L.l2.routes} 条路由（${L.l2.docs} 篇档案参与）`,
            `L3 海马体：${L.l3.live} 条钩子（${L.l3.dim} 条已淡化，${L.l3.consolidated} 条已转存）`,
            `L4 皮层：${L.l4.docs} 篇，共 ${L.l4.chars} 字符`,
          ];
          if (value.tracks?.zones) {
            const z = value.tracks.zones;
            lines.push(
              `两区：当下 ${z.present ?? 0} · 余温 ${z.moment ?? 0}` +
                `（不可淡 ${value.tracks.sticky ?? 0}）`,
            );
          }
          if (L.inject) {
            lines.push(
              `注入：契约层丢 ${L.inject.l1.dropped} 行、L2 丢 ${L.inject.l2.dropped} 行（丢 = 超预算没发出去）`,
            );
          }
          if (value.search) {
            const s2 = value.search;
            const capText = s2.cap > 0 ? `${s2.calls}/${s2.cap}，还剩 ${s2.remaining}` : '不限';
            lines.push(
              `检索：本轮 ${capText} 次｜分档线 低<${s2.scoreLow} / 中<${s2.scoreMid}｜medium 已用 ${s2.medium}/${s2.mediumCap || '不限'}`,
            );
          }
          // 长期账本：这是「检索到底有没有用」唯一的证据来源。
          // 没有它，改 IDF、换分档线都只能靠感觉。还没有记录时干脆不显示。
          if (value.usage && value.usage.searches > 0) {
            const u = value.usage;
            const shortRel = (rel) => String(rel ?? '').split('/').pop().replace(/\.md$/i, '');
            const topQ = u.topQueries?.[0];
            const topRead = u.topReads?.[0];
            lines.push(
              `检索账本（近 ${u.days} 天）：${u.searches} 次 · 空手 ${u.empty}（${u.emptyRate}%）· 平均 ${u.avgMs}ms` +
                (topQ ? ` · 最多搜「${topQ[0]}」×${topQ[1]}` : '') +
                (topRead ? ` · 最多读《${shortRel(topRead[0])}》×${topRead[1]}` : ''),
            );
            if (u.missQueries?.length) {
              lines.push(
                `  空手最多：${u.missQueries
                  .slice(0, 3)
                  .map(([q, n]) => `「${q}」×${n}`)
                  .join('、')}`,
              );
            }
          }
          // 触发词卫生：泛词挡在白质外、以及因此没有路由的档案。
          if (value.triggerHygiene) {
            const t = value.triggerHygiene;
            if (t.generic > 0 || t.noRoute > 0) {
              lines.push(
                `触发词：${t.generic} 个泛词没进白质（它们只留给全文检索）` +
                  (t.noRoute > 0 ? `｜${t.noRoute} 篇因为触发词全是泛词而没有路由` : ''),
              );
            }
          }
          // 还没转存的钩子要把 id 摆出来，否则模型没法把它们送去巩固 —— 这一层是唯一的入口。
          if (value.pending?.length) {
            lines.push('');
            lines.push('还没转存的钩子（要巩固就把它交给 forever_consolidate）：');
            for (const p of value.pending.slice(0, 8)) {
              lines.push(`  [${p.id}] ${p.hook}`);
            }
          }
          if (value.orphans?.length) {
            lines.push('');
            lines.push('⚠ 快消失但皮层找不到对应的钩子：');
            for (const o of value.orphans) lines.push(`  [${o.id}] ${o.hook ?? ''}（${o.reason}${o.missing ? `：${o.missing.join(', ')}` : ''}）`);
          }
          return txt(lines.join('\n'));
        },
      },
      async execute(_args, callCtx) {
        const s = need();
        const settings = getSettings();
        const sid = sessionOf(callCtx);
        const genome = await s.readGenome();
        const contract = await s.readContract();
        const routes = await s.readRoutes();
        // L0 缺失只在「迁移过」时才算故障：新装的 AGENTS.md 里没有迁移指针。
        const agentsGlobal = await s.readAgentsGlobal().catch(() => null);
        const genomeMissing = genomeMissingState(genome, agentsGlobal);
        const docs = await s.listCortex();
        const { episodes } = await loadStates(s, settings);
        const dim = episodes.filter((e) => e.state.dim).length;
        const consolidated = episodes.filter((e) => e.consolidatedAt).length;
        const refSet = new Set(docs.map((d) => d.rel));
        const orphans = findOrphans(
          episodes.map((e) => ({ id: e.id, refs: e.refs, consolidatedAt: e.consolidatedAt, state: e.state })),
          (ref) => refSet.has(ref),
        );
        const { injectionReport } = await import('./prompt.js');
        const snap = ledger?.snapshot(sid, settings.searchRoundCap, settings.searchMediumCap);
        // 账本近七天：调参的唯一依据。读失败不影响 stats 本身。
        // 假 store（测试用）没有 dir，跳过。
        let usage = null;
        try {
          if (typeof s.dir === 'string' && s.dir.trim() !== '') {
            usage = await summarizeUsage({ ...settings, dataDir: s.dir }, { days: 7 });
          }
        } catch {
          usage = null;
        }
        // 触发词卫生：泛词被挡下的数量、以及因此一条路由都没有的档案。
        const generic = docs.reduce(
          (n, d) => n + (d.triggers ?? []).filter((t) => isGenericTrigger(t)).length,
          0,
        );
        const noRoute = docs.filter(
          (d) => (d.triggers ?? []).length > 0 && (d.triggers ?? []).every((t) => isGenericTrigger(t)),
        ).length;
        return {
          ok: true,
          dir: s.dir,
          usage,
          triggerHygiene: { generic, noRoute },
          layers: {
            // L0 的正文在 `genome/genome.md`，由 FOREVER 注入 system；插件只读展示。
            l0: { chars: genome.chars, source: 'genome.md', exists: genome.exists, missing: genomeMissing },
            l1: { chars: contract.length, budget: settings.contractBudget },
            l2: { routes: Object.keys(routes.routes ?? {}).length, docs: docs.length, budget: settings.l2Budget },
            l3: { live: episodes.length - dim, dim, consolidated, total: episodes.length },
            l4: { docs: docs.length, chars: docs.reduce((n, d) => n + d.bodyChars, 0) },
            inject: injectionReport(),
          },
          // 检索预算：一轮还剩几次、medium 档吃了多少。模型据此决定「还要不要继续查」。
          search: {
            ...(snap ?? { calls: 0, cap: 0, remaining: null, medium: 0, mediumCap: 0 }),
            scoreLow: settings.searchScoreLow,
            scoreMid: settings.searchScoreMid,
          },
          pending: episodes
            .filter((e) => !e.consolidatedAt && zoneOf(e) !== 'moment')
            .sort((a, b) => b.at - a.at)
            .map((e) => ({ id: e.id, hook: e.hook, day: e.day })),
          // 两区的统计，跟面板用的是同一套口径。
          tracks: {
            zones: Object.fromEntries(
              ZONES.map((z) => [z, episodes.filter((e) => zoneOf(e) === z).length]),
            ),
            sticky: episodes.filter((e) => e.sticky === true).length,
          },
          orphans,
        };
      },
    },

    {
      name: 'forever_beat',
      description:
        '睡眠/心跳：status 看此刻醒着还是睡着、精神、心率、心情、为什么还不说话；' +
        'poke 只在有电、不在静默时给一个「脑子里闪过的素材」（不扣电、不真的发）；' +
        'reply 表示对方回话了；**sleep 去睡**（可选 hours，默认 8）、**wake 醒来** —— 醒还是睡由你决定，没人能替。' +
        '**tick = 真的走一遍开口流程**（和面板「现在催一下」同一条路，跳过掷骰子），' +
        '会真的说话、真的扣电 —— 用来验证心跳通不通；只想看素材用 poke，别用 tick。' +
        '要决定一句话说得多甜、回得多快，先看 status 里的 heart.hr。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['status', 'poke', 'tick', 'reply', 'sleep', 'wake'], description: '要做什么' },
          hours: num('sleep 用：打算睡几小时（0.5~14，默认 8）。醒来的时间会带浮动，不是闹钟'),
          gotReply: bool('poke 之后对方是否回话了'),
        },
        required: ['action'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`心跳不可用：${value?.error ?? '未知原因'}`);
          if (value.action === 'sleep') {
            const at = Number(value.wakeAt) > 0 ? new Date(value.wakeAt).toLocaleString('zh-CN') : '（没定时间）';
            return txt(`去睡了：计划 ${value.hours} 小时，约 ${at} 自然醒。`);
          }
          if (value.action === 'wake') {
            return txt(`醒了：睡了 ${value.sleptHours} 小时，精神 ${Math.round(Number(value.energy) || 0)}。`);
          }
          if (value.action === 'status') {
            if (!value.enabled && value.phase !== 'asleep') return txt('心跳未开启。');
            if (value.phase === 'asleep') {
              return txt(
                `她睡着中。精神 ${Math.round(Number(value.energy) || 0)}/${value.decision?.capacity ?? 100}。` +
                  '想叫醒她：`action=wake`；或者什么都不做，到点会自己醒。',
              );
            }
            const whyMap = {
              'not-enough-energy': '精神不够（睡一觉才会回）',
              'quiet-hours': '静默时段',
              'too-soon': '刚说过',
              asleep: '睡着中',
              disabled: '未开启',
            };
            const why = value.decision.should
              ? '可以开口'
              : `还不能：${whyMap[value.decision.reason] ?? value.decision.reason}`;
            const valence = Math.round(Number(value.heart?.valence) || 0);
            const mood = value.heart
              ? `心情 ${value.heart.label}（${valence >= 0 ? '+' : ''}${valence}${value.heart.moodReason ? `，${value.heart.moodReason}` : ''}）· `
              : '';
            const hr = value.heart
              ? `心率 ${Math.round(value.heart.hr)} BPM（基调 ${Math.round(value.heart.baseline)}` +
                `，张力 ${Math.round(Number(value.heart.tension) || 0)}` +
                `，冲击 ${Math.round(Number(value.heart.spike) || 0)}` +
                (Number(value.heart.rebound) >= 1 ? `，反弹 −${Math.round(value.heart.rebound)}` : '') +
                `）· `
              : '';
            return txt(
              `精神 ${value.decision.energy}/${value.decision.capacity}` +
                (value.decision.requireFull === true ? '（攒满开口）' : `（开口要 ${value.decision.cost}）`) +
                ` · ${mood}${hr}${why}` +
                (value.decision.waitMinutes ? `，约 ${value.decision.waitMinutes} 分钟` : ''),
            );
          }
          if (value.action === 'poke') {
            if (!value.fired) return txt(`这次不开口：${value.reason}`);
            return txt(
              `脑子里闪过（${value.topic.kind}）：${value.topic.hook}` +
                (value.heart ? `（此刻心跳 ${Math.round(value.heart.hr)} BPM，${value.heart.label}）` : ''),
            );
          }
          if (value.action === 'tick') {
            // 把 reason 原样带出来 —— 排查时「为什么没说」比「没说」重要得多。
            if (!value.fired) {
              const why = value.error ? `出错：${value.error}` : `没开口：${value.reason ?? '未知'}`;
              return txt(`走了一遍开口流程，${why}`);
            }
            const where = value.channel === 'qq' ? '发到 QQ 了' : '落在今天的会话里';
            return txt(`说了一句，${where}：${String(value.text ?? '').slice(0, 120)}`);
          }
          return txt(`已记下回话，精神 ${value.energy}/${value.capacity}`);
        },
      },
      async execute(args) {
        const s = need();
        const settings = getSettings();
        const hb = await import('./heartbeat.js');
        const state = await s.readBeat();
        const action = String(args?.action ?? 'status');

        if (action === 'status') {
          const decision = hb.evaluateBeat(state, settings);
          const heart = heartSnapshot(state, settings);
          return {
            ok: true,
            action,
            enabled: !!settings.beatEnabled,
            phase: String(state.phase || 'awake'),
            // 睡着时精神是实时算的（入睡那格 + 已睡小时 × 10），
            // 别再读盘上冻住的那一刻 —— 那样整夜都显示同一个数。
            energy: Math.round((Number(heart.spirit) || 0) * 100) / 100,
            decision,
            heart,
          };
        }
        if (action === 'reply') {
          const next = hb.noteReply(state, settings);
          await s.writeBeat(next);
          return {
            ok: true,
            action,
            energy: next.energy,
            capacity: settings.beatCapacity,
            heart: heartSnapshot(next, settings),
          };
        }
        if (action === 'poke') {
          const decision = hb.evaluateBeat(state, settings);
          if (!decision.should) {
            return {
              ok: true,
              action,
              fired: false,
              reason: decision.reason === 'asleep'
                ? '她睡着中'
                : `${decision.reason}（${decision.energy}/${decision.capacity}）`,
            };
          }
          const { episodes } = await loadStates(s, settings);
          const topic = hb.pickTopic({ episodes, settings });
          if (topic.kind === 'none') {
            return { ok: true, action, fired: false, reason: '没有值得提起的东西' };
          }
          // **只看一眼会说什么，不扣能量、也不真的发。**
          // 能量只在调度器/面板真正开口时扣 —— 查询本身不该让她饿。
          const spoken = shapeEpisode(topic.episode, { settings });
          return {
            ok: true,
            action,
            fired: true,
            topic: {
              kind: topic.kind,
              hook: spoken.text,
              ...(spoken.fuzzed ? { hookTier: spoken.tier } : {}),
              id: topic.episode.id,
              day: topic.episode.day,
            },
            energy: hb.currentAwakeEnergy(state, settings),
            heart: heartSnapshot(state, settings),
          };
        }
        if (action === 'tick') {
          // 真的走一遍开口流程，和面板「现在催一下」同一条路（force=true 跳过掷骰子）。
          //
          // ── 为什么需要这个动作（2026-11-10）──
          //
          // 验证心跳通不通，只有两条路：面板按钮、或者等 5 分钟调度器自己掷骰子。
          // 而后者**大概率什么都不做**：精神满时 openChance 也只有约 22%，
          // 掷不中就直接返回，`beat.log` 里一个字都不留。于是「心跳坏了」和
          // 「这次没掷中」在数据上长得一模一样，只能靠人肉盯面板。
          //
          // 有了 tick，排查时可以主动走一次完整链路，并拿到真实的返回原因。
          const beat = typeof beatFacade === 'function' ? beatFacade() : null;
          if (!beat || typeof beat.tick !== 'function') {
            return { ok: false, error: '心跳调度器不可用（插件可能还没就绪）' };
          }
          const out = await beat.tick({ force: true });
          return { ok: true, action, ...out };
        }
        if (action === 'sleep' || action === 'wake') {
          // 真正的实现挂在宿主那边（要动 settings + 定时器），工具只做转发。
          const beat = typeof beatFacade === 'function' ? beatFacade() : null;
          if (!beat || typeof beat[action] !== 'function') {
            return { ok: false, error: '心跳调度器不可用（插件可能还没就绪）' };
          }
          const out = await beat[action](action === 'sleep' ? { hours: args?.hours } : {});
          return { ok: true, action, ...out };
        }
        return { ok: false, error: `未知 action：${action}` };
      },
    },

    // ── 草稿箱（并列子系统，不是记忆层） ──────────────────────────────
    {
      name: 'forever_inbox',
      description:
        '梦境 · 人的梦：用户点「存进记忆」时，东西先落这里 —— 不进注入、不占预算、搜不到。\n' +
        '整理分两步，**你不能直接把草稿写成 L4 档案**：\n' +
        '  1. action=propose：把草稿整理成一份**提案**（成品标题/正文/触发词 + 落点 + 动作），\n' +
        '     它挂在面板里等用户点确定。一份提案可以挂多条草稿（同一件事的几张草稿）。\n' +
        '  2. 用户点确定 → 宿主照着提案写档案，**不再经过你**。\n' +
        '所以 body 必须是最终要写进档案的那段字，不是「我打算写什么」。\n' +
        '分配按内容判断，别让 intent 替你决定：\n' +
        '  · 有根因/有步骤的结论、要当备忘录查的 → L4 档案（走 propose，action=create/update）\n' +
        '  · 关于「我们」的一句话、能直接念给对方听的 → L3 余温（forever_encode zone=moment），不用提案\n' +
        '  · 几小时内就会过去的当下（「我去吃饭了」）→ L3 当下（forever_encode zone=present），不用提案\n' +
        '  · 明确表态的硬边界（「以后不许这样」）→ L1 契约（forever_contract）；偏好和风格不算边界，归 L0\n' +
        'action=proposals 看还有哪些没确认；done 标成已整理；dismiss 丢掉（这条根本不该进记忆）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'propose', 'proposals', 'done', 'dismiss'],
            description: '要做的事，默认 list',
          },
          ids: strArray('草稿 id（done / dismiss 用）'),
          draftIds: strArray('propose 用：这份提案挂哪几条草稿（至少一条）'),
          docAction: {
            type: 'string',
            enum: ['create', 'update'],
            description: 'propose 用：新建档案还是改已有档案',
          },
          bucket: str('propose 用：create 时进哪个桶（identity / work / memory / dsh…）'),
          rel: str('propose 用：update 时改哪篇（相对路径，如 dsh/xxx.md）'),
          title: str('propose 用：档案标题（也是文件名来源）'),
          description: str('propose 用：一句话摘要，会进 frontmatter'),
          triggers: strArray('propose 用：触发词 3~6 个具体词'),
          tags: strArray('propose 用：标签'),
          body: str('propose 用：**成品正文**，就是将来写进档案的那段原话'),
          supersedes: strArray('propose 用：这篇取代了哪些旧档案（相对路径）'),
          note: str('propose 用：一句话告诉用户你为什么这么分（会显示在提案上）'),
          limit: num('list / proposals 最多几条（默认 10）'),
        },
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`梦境出错：${value?.error ?? '未知原因'}`);
          if (value.action === 'list') {
            if (!value.drafts?.length) return txt('人的梦是空的。');
            const lines = [`人的梦 ${value.drafts.length} 条待整理（还没进记忆）：`];
            for (const d of value.drafts) {
              lines.push(`- [${d.id}] ${d.intent} · ${new Date(d.at).toISOString().slice(0, 16).replace('T', ' ')} · ${d.title || d.text?.slice(0, 60) || '(无正文)'}`);
            }
            return txt(lines.join('\n'));
          }
          if (value.action === 'propose') {
            const p = value.proposal;
            const where = p.action === 'update' ? `更新 ${p.rel}` : `新建 ${p.bucket}/${p.title}`;
            const warns = value.warnings?.length ? `\n\n先自查：${value.warnings.join('；')}` : '';
            return txt(
              `提案已挂出（${p.id}）：${where}\n` +
                '在草稿箱面板里，用户点「确定」才会真的写进档案。\n' +
                `触发词：${p.triggers.join('、') || '(一个都没给，这篇会很难被搜到)'}${warns}`,
            );
          }
          if (value.action === 'proposals') {
            if (!value.proposals?.length) return txt('没有待确认的提案。');
            const lines = [`待确认的提案 ${value.proposals.length} 份：`];
            for (const p of value.proposals) {
              const where = p.action === 'update' ? `更新 ${p.rel}` : `新建 ${p.bucket}/${p.title}`;
              lines.push(`- [${p.id}] ${where} · 挂 ${p.draftIds?.length ?? 0} 条草稿`);
            }
            return txt(lines.join('\n'));
          }
          return txt(`已标记 ${value.marked} 条为 ${value.status}。`);
        },
      },
      async execute(args) {
        const action = String(args?.action ?? 'list');
        const settings = getSettings();
        if (action === 'list') {
          const limit = Math.min(50, Math.max(1, Number(args?.limit) || 10));
          const drafts = await listDrafts(settings, { limit });
          return { ok: true, action, drafts };
        }
        if (action === 'propose') {
          const docAction = String(args?.docAction ?? 'create');
          /**
           * update 的版本锚**由这里补**，不让模型自己填。
           *
           * 「目标档案现在是多少 updatedAt」不是模型该知道的事（它记不住、也不该猜）；
           * 让它填就会填错，填错的锚在 apply 时永远对不上，等于 update 提案全部作废。
           * 所以在建提案这一刻现读一次，把真实值封进提案。
           */
          let base = null;
          if (docAction === 'update') {
            const rel = String(args?.rel ?? '').trim();
            if (rel === '') return { ok: false, error: 'update 提案要给 rel（改哪篇档案）' };
            const doc = await need().readDoc(rel);
            if (doc === null) return { ok: false, error: `没有这篇档案：${rel}（要新建就用 docAction=create）` };
            base = { rel, updatedAt: Number(doc.meta?.updatedAt) || 0 };
          }
          const made = await createProposal(settings, {
            draftIds: args?.draftIds,
            action: docAction,
            intent: (await listDrafts(settings, { limit: 100, status: null }))
              .find((d) => String(d.id) === String(args?.draftIds?.[0]))?.intent ?? 'capture',
            bucket: args?.bucket,
            rel: args?.rel,
            title: args?.title,
            description: args?.description,
            triggers: args?.triggers,
            tags: args?.tags,
            body: args?.body,
            supersedes: args?.supersedes,
            note: args?.note,
            base,
          });
          if (!made.ok) return { ok: false, error: made.error };
          // 提示词自检：触发词是档案唯一的入口，少到没有就等于白写。
          const warnings = [];
          const triggers = made.proposal.triggers ?? [];
          if (triggers.length === 0) warnings.push('一个触发词都没有，这篇只能靠全文检索捞到');
          else if (triggers.length < TRIGGER_MIN) warnings.push(`触发词只有 ${triggers.length} 个（建议 ${TRIGGER_MIN}~${TRIGGER_MAX} 个）`);
          const generic = triggers.filter((t) => isGenericTrigger(t));
          if (generic.length > 0) warnings.push(`泛词：${generic.join('、')}（不进白质路由，只留给全文检索）`);
          return { ok: true, action, proposal: made.proposal, warnings };
        }
        if (action === 'proposals') {
          const limit = Math.min(50, Math.max(1, Number(args?.limit) || 10));
          return { ok: true, action, proposals: await listDraftProposals(settings, { limit }) };
        }
        if (action === 'done' || action === 'dismiss') {
          const marked = await markDrafts(settings, args?.ids, action === 'done' ? 'done' : 'dismissed');
          return { ok: true, action, marked, status: action === 'done' ? 'done' : 'dismissed' };
        }
        return { ok: false, error: `未知 action：${action}` };
      },
    },

    // ── 做梦（闭馆整理，产出全是提案） ──────────────────────────────
    {
      name: 'forever_dream',
      description:
        '做梦：闭馆整理。**产出全是提案**，挂在面板「梦境 · 海的梦」，对方点确定才落盘。\n' +
        '`scan` 只读、给线索和证据；`propose` 把判断结果写成成品。一次梦最多提 3~5 条。\n' +
        '怎么做：`action=scan`，返回里会带下一步的写法。\n' +
        '七个检测器：相对时间词残留、死路由、触发词撞车、档案重复、L1 回声、**存活断言**（档案里提到的代码名字源码里还有没有）、**孤儿钩子**（钩子和它指向的档案脱节）。\n' +
        '另有两条 L1 只读线索（不写提案）：可能改口、可能把一次性任务写成长期。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['scan', 'propose', 'skip', 'report'],
            description: 'scan 出候选 / propose 写一条 / skip 看过但不提 / report 看最近几场',
          },
          dreamId: str('scan 返回的 id，propose/skip 带上'),
          text: str('skip 用：为什么不提（一句话）'),
          kind: {
            type: 'string',
            enum: ['stale-episode', 'dead-route', 'route-conflict', 'wrong-doc', 'dead-doc', 'duplicate-doc', 'contract-echo', 'dead-assertion', 'orphan-hook'],
            description:
              'propose 用：哪种发现。wrong-doc=改一句；dead-doc=整篇搬走；duplicate-doc=合并；' +
              'dead-assertion=档案里提到的代码名字已经不存在了（走 wrong-doc 的 after 改那句话）；' +
              'orphan-hook=钩子和它指向的档案脱节了（走 episodeId 改钩子）；' +
              'contract-echo 只能看不能提（它改的是 L1，L1 走 forever_contract）。',
          },
          rel: str('propose 用：要改 / 要搬 / 要合并进的那篇（相对路径）'),
          triggers: strArray('propose 用（dead-route）：换成哪几个词'),
          beforeUpdatedAt: num('propose 用：写提案时那篇的 updatedAt'),
          after: str('propose 用（wrong-doc）：那句话改成什么'),
          cleanupRels: strArray('propose 用（duplicate-doc）：要搬进 archive 的副篇'),
          description: str('propose 用（duplicate-doc）：合并后的一句话摘要'),
          supersedes: strArray('propose 用（duplicate-doc）：正文标注取代了哪些'),
          episodeId: str('propose 用：要改的钩子 id'),
          episodeVersion: num('propose 用：那条的版本号'),
          episodeZone: str('propose 用：present / moment'),
          before: str('propose 用：原文'),
          why: str('propose 用：为什么该改（证据 + 判断）'),
          title: str('propose 用：卡片标题'),
          body: str('propose 用：成品 —— 将来写进去的原话'),
          note: str('propose 用：给对方一句话'),
        },
        required: ['action'],
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`做梦失败：${value?.error ?? '未知原因'}`);
          if (value.action === 'report') {
            const list = value.dreams ?? [];
            if (list.length === 0) return txt('还没做过梦。');
            const lines = [`最近 ${list.length} 场梦：`];
            for (const d of list) {
              const day = new Date(d.at).toISOString().slice(0, 10);
              const st = d.stats ?? {};
              const kinds = Object.entries(st.byKind ?? {})
                .map(([k, n]) => `${k} ${n}`)
                .join(' / ');
              lines.push(
                `- ${day} [${d.id}] 扫了 ${d.scans?.scanned?.docs ?? 0} 篇 · ${d.scans?.scanned?.episodes ?? 0} 条钩子` +
                  `｜候选 ${st.candidates ?? 0}（${kinds || '无'}）｜提了 ${st.proposed} 条｜放弃 ${st.skipped} 条`,
              );
              for (const n of d.notes ?? []) lines.push(`    放弃理由：${n}`);
            }
            return txt(lines.join('\n'));
          }
          if (value.action === 'skip') {
            return txt('记下了：这条看过，不提。');
          }
          if (value.action === 'scan') {
            const lines = [];
            const sc = value.scanned ?? {};
            lines.push(
              `扫了 ${sc.episodes ?? 0} 条钩子 · ${sc.routes ?? 0} 条路由 · 账本覆盖 ${sc.coverageDays ?? 0} 天` +
                ` · 触发词冲突 ${sc.conflicts ?? 0} 处，挑出 ${value.candidates?.length ?? 0} 条。`,
            );
            // 每个检测器扫了多少、报了多少。**0 也要说出来** ——
            // 「什么都没找到」和「这个检测器根本没跑」不能长得一样（2026-11-09）。
            for (const row of value.ledger ?? []) {
              if (row.failed) {
                lines.push(`  · ${row.detector}：出错（见下）`);
                continue;
              }
              const n = row.scanned === null || row.scanned === undefined ? '?' : row.scanned;
              lines.push(`  · ${row.detector}：扫 ${n}，报 ${row.found}`);
            }
            for (const n of value.notes ?? []) lines.push(`（${n}）`);
            for (const e of value.errors ?? []) lines.push(`（检测器 ${e.detector} 出错：${e.error}）`);
            if (!value.candidates?.length) {
              lines.push('这一轮没有可疑的。没发现也是结果 —— 别为了交差硬提。');
            } else {
            for (const c of value.candidates) {
              if (c.kind === 'dead-route') {
                lines.push(`- [dead-route] ${c.rel}（${c.title}）｜死词：${c.deadKeys.join('、')}｜${c.why}`);
              } else if (c.kind === 'route-conflict') {
                lines.push(`- [route-conflict] ${c.key}｜${c.why}`);
              } else if (c.kind === 'dead-assertion') {
                lines.push(`- [dead-assertion] ${c.rel}（${c.title}）｜${c.why}`);
              } else if (c.kind === 'orphan-hook') {
                lines.push(`- [orphan-hook] ${c.episodeId}｜钩子：${c.hook}｜${c.why}`);
              } else if (c.kind === 'duplicate-doc') {
                // 不印 a/b 的话，模型只知道「有两篇重复」，不知道是哪两篇，
                // 合并提案就填不出 rel 和 cleanupRels（2026-11-26 修）。
                lines.push(`- [duplicate-doc] ${c.a} ↔ ${c.b}｜${c.why}`);
              } else if (c.kind === 'contract-echo') {
                // L1 那句原文必须露出来，否则「搬走哪句」无从判断。
                lines.push(`- [contract-echo] ${c.rel}｜L1 原文：${c.item}｜${c.why}（只能看不能提，L1 走 forever_contract）`);
              } else {
                lines.push(`- [${c.episodeId ?? c.rel ?? c.kind}] ${c.why}｜原文：${c.before ?? ''}`);
              }
            }
            lines.push('');
            // 「怎么做」放在这里，不放在工具描述里 —— 只有真要写提案的这一轮才需要它，
            // 每轮都摆着就是白花钱（2026-11-07 缩过一次）。
            lines.push('接下来：挑最值钱的 3~5 条，action=propose 写成提案。');
            lines.push('· body 是**成品**（改完那句话），不是「我打算怎么改」；evidence 写清依据。');
            lines.push('· 检测器只给线索不给结论：它说错了就用 action=skip 记一句为什么，别提。');
            lines.push('· **梦里不许改任何东西** —— 写入只走对方点「确定」。');
            }

            if (value.leads?.length) {
              lines.push('');
              lines.push(`另有 ${value.leads.length} 条 L1 只读线索（扫了 ${value.leadScanned ?? '?'} 条契约）：`);
              for (const l of value.leads) {
                if (l.kind === 'contract-drift') {
                  const ev = [l.doc ? `档案 ${l.doc.rel}` : '', l.episode ? `钩子 ${l.episode.id}` : ''].filter(Boolean).join('、');
                  lines.push(`- [L1 可能改口] ${l.item}｜相关：${ev}`);
                } else {
                  lines.push(`- [L1 可能是一次性] ${l.item}｜${l.why}`);
                }
              }
              lines.push('· 这两类只读，不写提案；要动 L1 走 forever_contract（梦里也先别改）。');
            }
            return txt(lines.join('\n'));
          }
          const p = value.proposal;
          return txt(
            `已挂进「海的梦」：${p?.id}\n标题：${p?.title}\n等对方点确定才写进去。`,
          );
        },
      },
      async execute(args) {
        const s = need();
        const settings = getSettings();
        const action = String(args?.action ?? 'scan');

        if (action === 'scan') {
          const { episodes } = await loadStates(s, settings);
          // 路由表现算一份：死路由和撞词都靠它。buildRoutes 只读不写，
          // 而且顺手拿到 conflicts（撞词），不用再去 routes.json 里猜。
          const built = await s.buildRoutes();
          // 重复检测要看正文：光比标题和触发词抓不住「换了个说法说同一件事」。
          const docs = await s.listCortex({ withBody: true });
          // 账本走 **store 的数据目录**（和 recordSearch 同一个理由：别把假数据写进真账本）。
          const us = typeof s.dir === 'string' && s.dir.trim() !== '' ? { ...settings, dataDir: s.dir } : null;
          const summary = us ? await summarizeUsage(us, { days: 30 }) : null;
          // ── L1 回声的语料（2026-11-09）──
          //
          // 要说清「L1 这句在别处有没有主」，就得把那句"别处"拿进来比。
          // 取两样，都是**已经加载过的**，不额外读用户的数据目录：
          //   ① 契约正文本身（L1）
          //   ② 本插件自己的代码与说明（功能契约住在这里）
          // 不把 L4 档案放进来：档案是"关于外部世界的事"，不是"这个功能的规矩"，
          // 混进来只会让每条 L1 都撞上某篇讲记忆系统的档案，报一堆假的。
          const contractText = await s.readContract();
          // 做梦是审查现状，语料必须现读 —— 缓存十分钟前的快照会把刚改完的
          // 东西继续报成「不存在」（2026-11-09 真踩过）。
          const codeCorpus = await loadCodeCorpus({ fresh: true });
          // 存活断言查 forever_* 时要用**真正注册的工具名**，不能拿源码文本当证据：
          // 注释里提到一个删掉的工具名，文本里就永远「找得到」它（2026-11-26 修）。
          const toolNames = tools.map((t) => t.name);
          const report = scanDreams(
            {
              episodes,
              routes: built?.routes ?? {},
              conflicts: built?.conflicts ?? [],
              docs,
              routeHits: summary?.routeHits ?? {},
              coverageDays: summary?.coverageDays ?? 0,
              contractText,
              codeCorpus,
              toolNames,
            },
            Date.now(),
          );
          // 每场梦落一笔账：扫了什么、挑出多少。这不影响任何记忆，只是给「这个梦有没有用」留个凭据。
          // 报告写失败不该让整场梦作废 —— 梦的产出是提案，报告是附带品。
          let dreamId = '';
          try {
            dreamId = await openDream(us ?? settings, report);
          } catch {
            dreamId = '';
          }
          return { ok: true, action, dreamId, ...report };
        }

        if (action === 'report') {
          const limit = Math.min(50, Math.max(1, Number(args?.limit) || 10));
          return { ok: true, action, dreams: await listDreams(settings, { limit }) };
        }

        if (action === 'skip') {
          const noted = await noteDreamSkip(settings, args?.dreamId, args?.text);
          if (!noted) return { ok: false, error: 'skip 要 dreamId 和 text（哪场梦、为什么放弃）' };
          return { ok: true, action, noted: true };
        }

        if (action === 'propose') {
          const kind = String(args?.kind ?? 'stale-episode');
          const title = String(args?.title ?? '').trim();
          // body 提前取：duplicate-doc 分支要用，别让它落在 const 的暂时性死区里。
          const body = String(args?.body ?? '').trim();
          /** 提案挂上了，就在这场梦的账上记一笔。报告写失败不影响提案本身。 */
          const link = async (proposalId) => {
            if (!args?.dreamId) return;
            try {
              await noteDreamProposal(settings, args.dreamId, proposalId);
            } catch {
              /* 账丢了不影响提案 */
            }
          };

          // dead-route：只换触发词，正文不碰 —— 所以这里不要 body。
          if (kind === 'dead-route') {
            const rel = String(args?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
            const triggers = Array.isArray(args?.triggers) ? args.triggers.map((t) => String(t).trim()).filter(Boolean) : [];
            if (rel === '' || triggers.length === 0) {
              return { ok: false, error: 'dead-route 提案要 rel 和 triggers（换哪篇、换成哪几个词）' };
            }
            if (title === '') return { ok: false, error: '提案要有 title' };
            const made = await createProposal(settings, {
              source: 'dream',
              action: 'retrigger',
              title,
              rel,
              triggers,
              note: String(args?.note ?? ''),
              evidence: {
                kind: 'route',
                rel,
                keys: triggers,
                beforeUpdatedAt: Number(args?.beforeUpdatedAt) || 0,
                why: String(args?.why ?? ''),
              },
            });
            if (!made.ok) return { ok: false, error: made.error };
            await link(made.proposal.id);
            return { ok: true, action, proposal: made.proposal };
          }

          if (kind === 'route-conflict') {
            return {
              ok: false,
              error: 'route-conflict 目前只能看不能提：分家还是换词是判断，先写进梦境报告，别直接写提案',
            };
          }

          if (kind === 'contract-echo') {
            return {
              ok: false,
              error:
                'contract-echo 目前只能看不能提：它改的是 L1，提案系统没有改 L1 的落点。' +
                '要动 L1 请用 forever_contract；先在梦境报告里记一句也行。',
            };
          }

          // wrong-doc：只改一句。命题里必须带原文，施工时要求全文唯一匹配。
          //
          // `dead-assertion` 走的是同一条路：它发现的是「这句提到的代码名字没了」，
          // 改法也是改那句话本身（换成现在的名字，或者把整句删掉）。
          // 不为它单开一个 action —— 动作是一样的，只是线索来源不同。
          if (kind === 'wrong-doc' || kind === 'dead-assertion') {
            const rel = String(args?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
            const before = String(args?.before ?? '');
            const after = String(args?.after ?? '');
            if (rel === '' || before === '' || after === '') {
              return { ok: false, error: 'wrong-doc 要 rel + before（原文那句）+ after（改成什么）' };
            }
            if (title === '') return { ok: false, error: '提案要有 title' };
            const made = await createProposal(settings, {
              source: 'dream',
              action: 'patch-body',
              title,
              rel,
              patch: { before, after },
              note: String(args?.note ?? ''),
              evidence: {
                kind: 'doc',
                rel,
                beforeUpdatedAt: Number(args?.beforeUpdatedAt) || 0,
                why: String(args?.why ?? ''),
              },
            });
            if (!made.ok) return { ok: false, error: made.error };
            await link(made.proposal.id);
            return { ok: true, action, proposal: made.proposal };
          }

          // dead-doc：整篇过时，搬进 archive。检索不到、白质里没它，跟删一样。
          if (kind === 'dead-doc') {
            const rel = String(args?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
            if (rel === '') return { ok: false, error: 'dead-doc 要 rel（搬走哪篇）' };
            if (title === '') return { ok: false, error: '提案要有 title' };
            const made = await createProposal(settings, {
              source: 'dream',
              action: 'delete-doc',
              title,
              rel,
              note: String(args?.note ?? ''),
              evidence: {
                kind: 'doc',
                rel,
                beforeUpdatedAt: Number(args?.beforeUpdatedAt) || 0,
                why: String(args?.why ?? ''),
              },
            });
            if (!made.ok) return { ok: false, error: made.error };
            await link(made.proposal.id);
            return { ok: true, action, proposal: made.proposal };
          }

          // duplicate-doc：主篇重写 + 副篇搬走，一次点确定一起做完。
          if (kind === 'duplicate-doc') {
            const rel = String(args?.rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
            // createProposal 读的是 `{ rel, updatedAt }` 对象，不是字符串。
            // 以前直接把 cleanupRels（string[]）传下去，`x?.rel` 全是 undefined，
            // 过滤完 cleanup 为空 → merge 提案 100% 被拒（2026-11-26 修）。
            // 版本锚也必须在这时现读：apply 时要靠它判断副篇有没有被人动过。
            const cleanup = [];
            const seen = new Set();
            for (const raw of Array.isArray(args?.cleanupRels) ? args.cleanupRels : []) {
              const r = String(raw ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
              if (r === '') continue;
              // 按段判越界（#26）：1..v2兼容.md 这种正常文件名不该被拦。
              if (!isSafeRelPath(r)) return { ok: false, error: 'cleanupRels 必须是正常相对路径（不许绝对路径或 ..）' };
              if (r === rel) return { ok: false, error: '不能把一篇合并进它自己' };
              if (seen.has(r)) continue;
              seen.add(r);
              const doc = await s.readDoc(r);
              if (doc === null) return { ok: false, error: `要合并的档案不在了：${r}` };
              cleanup.push({ rel: r, updatedAt: Number(doc.meta?.updatedAt) || 0 });
            }
            if (rel === '' || cleanup.length === 0) {
              return { ok: false, error: 'duplicate-doc 要 rel（并进哪篇）+ cleanupRels（搬走哪几篇）' };
            }
            if (title === '' || body === '') {
              return { ok: false, error: 'duplicate-doc 要 title 和 body（合并后的全文）' };
            }
            const made = await createProposal(settings, {
              source: 'dream',
              action: 'merge',
              title,
              rel,
              body,
              description: String(args?.description ?? ''),
              triggers: Array.isArray(args?.triggers) ? args.triggers : [],
              supersedes: Array.isArray(args?.supersedes) ? args.supersedes : [],
              cleanup,
              note: String(args?.note ?? ''),
              evidence: {
                kind: 'doc',
                rel,
                beforeUpdatedAt: Number(args?.beforeUpdatedAt) || 0,
                why: String(args?.why ?? ''),
              },
            });
            if (!made.ok) return { ok: false, error: made.error };
            await link(made.proposal.id);
            return { ok: true, action, proposal: made.proposal };
          }

          if (title === '' || body === '') {
            return { ok: false, error: '提案要有 title 和 body（body 是成品，不是打算）' };
          }
          const made = await createProposal(settings, {
            source: 'dream',
            action: 'episode',
            title,
            body,
            note: String(args?.note ?? ''),
            evidence: {
              kind: 'episode',
              episodeId: String(args?.episodeId ?? ''),
              version: Number(args?.episodeVersion) || 0,
              zone: String(args?.episodeZone ?? ''),
              before: String(args?.before ?? ''),
              why: String(args?.why ?? ''),
            },
          });
          if (!made.ok) return { ok: false, error: made.error };
          await link(made.proposal.id);
            return { ok: true, action, proposal: made.proposal };
        }

        return { ok: false, error: `未知 action：${action}` };
      },
    },

    // ── 工坊（技能自进化，S 轴不是 L 轴） ────────────────────────────
    {
      name: 'forever_skill',
      description:
        '工坊：技能自进化。**技能不是记忆层** —— 它不注入、不衰减、不参与检索，别写成 L5。\n' +
        'action=list 看现有技能；read 读一篇；propose 交一份提案（写进工坊，**不动 skills 目录**）；' +
        'proposals 看提案；adopt 采纳（会把旧版备份到 workshop/versions，回滚就是复制回来）。\n' +
        '提案的分寸：evidence 只是**引用**（L3 钩子 id / L4 档案路径 / 对话线索），不是回测证明，' +
        '别把「引用过」说成「验过」。主人已授权自主采纳（2026-11-26）：不用每次等他点头，' +
        '但 adopt 前要自己读一遍提案正文确认内容正当，confirm=true 照传；写入范围只限技能目录。' +
        '**采纳成功后要在回复里告诉主人新技能名和当前技能数** —— 他不用管批准，但要知道现在有哪些。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['list', 'read', 'propose', 'proposals', 'adopt'], description: '要做的事' },
          name: str('技能名（read / propose / adopt 用）'),
          body: str('提案正文：完整的 SKILL.md 内容（propose 用）'),
          evidence: strArray('证据引用（propose 用）：钩子 id、档案路径、对话线索'),
          note: str('一句话说明这份提案想解决什么（propose 用）'),
          id: str('提案 id（adopt 用）'),
          confirm: bool('采纳必须显式 true'),
          limit: num('列表最多几条（默认 10）'),
        },
      },
      output: {
        schema: OUT,
        render(_args, value) {
          if (!value?.ok) return txt(`工坊出错：${value?.error ?? '未知原因'}`);
          switch (value.action) {
            case 'list': {
              if (!value.skills?.length) return txt('还没有装任何技能。');
              return txt([`${value.skills.length} 个技能：`, ...value.skills.map((s) => `- ${s.name} · ${s.chars} 字符 · ${s.description || '(无描述)'}`)].join('\n'));
            }
            case 'read':
              return txt(`# ${value.name}\n\n${value.body}`);
            case 'propose':
              return txt(`提案已落盘：${value.id}（${value.chars} 字符，证据 ${value.evidence} 条）\n还没写进 skills —— 确认后自己 adopt。`);
            case 'proposals':
              return txt(value.proposals?.length ? value.proposals.map((p) => `- [${p.id}] ${p.name} · ${p.status}`).join('\n') : '还没有提案。');
            case 'adopt':
              return txt(`已采纳 → ${value.file}${value.backup ? `\n旧版备份：${value.backup}` : '\n（首次安装，没有旧版）'}`);
            default:
              return txt(JSON.stringify(value));
          }
        },
      },
      async execute(args) {
        const action = String(args?.action ?? 'list');
        const settings = getSettings();
        if (action === 'list') {
          const skills = await listSkills();
          return { ok: true, action, skills: skills.slice(0, Math.min(50, Math.max(1, Number(args?.limit) || 20))) };
        }
        if (action === 'read') return { action, ...(await readSkill(args?.name)) };
        if (action === 'propose') {
          const r = await proposeSkill(settings, {
            name: args?.name,
            body: args?.body,
            evidence: args?.evidence,
            note: args?.note,
          });
          return { action, ...r };
        }
        if (action === 'proposals') {
          return { ok: true, action, proposals: await listProposals(settings, Math.min(50, Math.max(1, Number(args?.limit) || 10))) };
        }
        if (action === 'adopt') {
          const r = await adoptProposal(settings, { id: args?.id, name: args?.name, confirm: args?.confirm === true });
          return { action, ...r };
        }
        return { ok: false, error: `未知 action：${action}` };
      },
    },
  ];

  // ── 出口统一去 undefined（2026-11-26）──
  //
  // 宿主会校验工具返回值「能无损 JSON 往返」：返回值里只要有一个 `undefined` 键，
  // 整条调用就报 `value is not lossless JSON` —— 对模型来说等于这个工具坏了。
  // forever_search 已经因此翻过一次车（命中余温钩子时带出 `note: undefined`）。
  // 与其等下一个工具再踩，不如在这一层统一兜住：工具内部怎么写都不用提心吊胆。
  //
  // 只包 `execute`，schema / description / render 原样透传 —— 调用方拿到的还是同一批工具。
  return tools.map((tool) => ({
    ...tool,
    execute: (args, callCtx) => Promise.resolve(tool.execute(args, callCtx)).then(stripUndefined),
  }));
}
