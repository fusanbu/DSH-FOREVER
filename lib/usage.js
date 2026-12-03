/**
 * 检索账本：记下「谁在什么时候查了什么、命中了没有、读了哪篇」。
 *
 * ── 为什么需要它 ──
 *
 * 在它之前，这套系统只知道「每轮注入了多少」，不知道「有没有用」：
 * 一周里查了几次、多少次空手、哪篇真被打开过、哪个词从来没响过 —— 全不知道。
 * 没有这些数，所有检索优化都是拍脑袋（改完 IDF 到底好没好？没人知道）。
 *
 * ── 为什么落盘，不只在内存 ──
 *
 * 回合记忆栏那份账是**会话级**的（进程重启就没），那是给「这一轮发生了什么」用的。
 * 这份是**长期**的：按天一个 jsonl，只追加，不参与检索、不注入、不占预算。
 * 想算「近七天」「近三十天」都行；不想留了直接删目录，不影响任何记忆层。
 *
 * ── 记多少 ──
 *
 * 只记摘要：query、命中数、分档、命中的前几篇 rel。**不记正文、不记用户原话全文**
 * （query 截到 200 字）。账本是给调参用的，不是监控。
 */
import { mkdir, appendFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDirOf, localDay } from './model.js';

const MAX_QUERY = 200;
const MAX_DOCS = 5;

export function usageDirOf(settings) {
  return join(dataDirOf(settings), 'usage');
}

/** 只留认识的字段，别让调用方把整段正文塞进来。 */
function sanitize(event) {
  const at = Number(event?.at) || Date.now();
  const kind = ['search', 'read', 'consolidate', 'inject'].includes(event?.kind) ? event.kind : 'search';
  const row = { at, kind };
  if (kind === 'search') {
    row.query = String(event?.query ?? '').slice(0, MAX_QUERY);
    row.state = String(event?.state ?? 'miss').slice(0, 16);
    row.hits = Math.max(0, Number(event?.hits) || 0);
    row.filtered = Math.max(0, Number(event?.filtered) || 0);
    row.routes = Math.max(0, Number(event?.routes) || 0);
    /**
     * 命中过哪些触发词（不是条数）。
     *
     * 没有这一列，「哪个词一个月没响过」永远答不出来 —— 账本只能报总数，
     * 而死路由/撞词这两类整理全都要按词查。去重后最多 8 个，几十字节。
     */
    if (Array.isArray(event?.routeKeys) && event.routeKeys.length > 0) {
      row.routeKeys = [...new Set(event.routeKeys.map((k) => String(k ?? '').slice(0, 40)).filter(Boolean))].slice(0, 8);
    }
    row.ms = Math.max(0, Number(event?.ms) || 0);
    row.session = event?.session ? String(event.session).slice(0, 64) : null;
    if (Array.isArray(event?.docs) && event.docs.length > 0) {
      row.docs = event.docs.slice(0, MAX_DOCS).map((d) => ({
        rel: String(d?.rel ?? '').slice(0, 200),
        tier: String(d?.tier ?? '').slice(0, 12),
        score: Math.round((Number(d?.score) || 0) * 10) / 10,
      }));
    }
  } else if (kind === 'read') {
    row.rel = String(event?.rel ?? '').slice(0, 200);
    row.chars = Math.max(0, Number(event?.chars) || 0);
  } else if (kind === 'inject') {
    // 只记「丢了几行」，不记注入了什么。三个数字，六十来字节。
    row.l1 = Math.max(0, Number(event?.l1) || 0);
    row.l2 = Math.max(0, Number(event?.l2) || 0);
    row.person = Math.max(0, Number(event?.person) || 0);
  } else {
    row.rel = String(event?.rel ?? '').slice(0, 200);
    row.title = String(event?.title ?? '').slice(0, 120);
  }
  return row;
}

/**
 * 追加一条。**失败不能影响检索** —— 账本坏了可以再攒，查询坏了没法补。
 */
export async function appendUsage(settings, event) {
  try {
    const dir = usageDirOf(settings);
    await mkdir(dir, { recursive: true });
    const row = sanitize(event);
    await appendFile(join(dir, `${localDay(new Date(row.at))}.jsonl`), `${JSON.stringify(row)}\n`, 'utf8');
  } catch {
    /* 静默 */
  }
}

/**
 * 注入丢行的「当天最高水位」。
 *
 * ── 为什么不是每轮记一条 ──
 *
 * 注入是每 5 秒刷新一次的实现，一天能有上万次。每次都写，账本会被它淹掉，
 * 而它要回答的问题只有两个：**今天有没有丢**、**最多丢了几个**。
 * 所以只在新峰值出现时追加一条 —— 一天通常 0~3 条，值没涨就一个字都不写。
 *
 * 存的是数字，不是注入正文。真占位置的是把每轮几千字存下来，那个不做。
 */
let injectDay = '';
let injectPeak = { l1: 0, l2: 0, person: 0 };

/**
 * 记一次注入丢行的新峰值。
 * @returns {Promise<boolean>} 这次是否真的落了盘
 */
export async function appendInject(settings, drop, now = Date.now()) {
  const l1 = Math.max(0, Number(drop?.l1) || 0);
  const l2 = Math.max(0, Number(drop?.l2) || 0);
  const person = Math.max(0, Number(drop?.person) || 0);
  const day = localDay(new Date(now));
  // 跨天重新起算：每天只记自己的峰值，不然今天的数会顶着昨天的纪录。
  if (day !== injectDay) {
    injectDay = day;
    injectPeak = { l1: 0, l2: 0, person: 0 };
  }
  const grew = l1 > injectPeak.l1 || l2 > injectPeak.l2 || person > injectPeak.person;
  if (!grew) return false;
  injectPeak = {
    l1: Math.max(injectPeak.l1, l1),
    l2: Math.max(injectPeak.l2, l2),
    person: Math.max(injectPeak.person, person),
  };
  await appendUsage(settings, { kind: 'inject', at: now, l1, l2, person });
  return true;
}

async function readDay(settings, day) {
  try {
    const raw = await readFile(join(usageDirOf(settings), `${day}.jsonl`), 'utf8');
    const rows = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        /* 坏行跳过 */
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/** 列出现有的日文件（升序）。 */
export async function listUsageDays(settings) {
  try {
    return (await readdir(usageDirOf(settings)))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .map((f) => f.replace(/\.jsonl$/, ''))
      .sort();
  } catch {
    return [];
  }
}

/**
 * 近 N 天的账本汇总。
 *
 * @param {object} settings
 * @param {{days?:number, now?:number}} [opts]
 */
export async function summarizeUsage(settings, { days = 7, now = Date.now() } = {}) {
  const want = Math.max(1, Math.min(90, Number(days) || 7));
  const since = now - want * 24 * 3600 * 1000;
  const all = await listUsageDays(settings);
  const rows = [];
  // 多读一天，防「今天凌晨」这种跨日边界；真正的裁剪按 at 精筛。
  for (const day of all.slice(-(want + 1))) {
    const dayStart = new Date(`${day}T00:00:00`).getTime();
    if (Number.isFinite(dayStart) && dayStart + 24 * 3600 * 1000 < since) continue;
    for (const r of await readDay(settings, day)) if (Number(r.at) >= since) rows.push(r);
  }

  const searches = rows.filter((r) => r.kind === 'search');
  const reads = rows.filter((r) => r.kind === 'read');
  const empty = searches.filter((r) => r.state !== 'hit' && r.state !== 'replay');
  const hitCount = new Map();
  const queryCount = new Map();
  const missQueries = new Map();
  const readCount = new Map();
  // 按触发词统计命中。死路由（词写偏了、一个月没响）只能从这里看。
  const keyCount = new Map();

  for (const s of searches) {
    const q = String(s.query ?? '');
    if (q === '') continue;
    queryCount.set(q, (queryCount.get(q) ?? 0) + 1);
    if ((s.state === 'miss' || s.state === 'empty') && (s.hits ?? 0) === 0) {
      missQueries.set(q, (missQueries.get(q) ?? 0) + 1);
    }
    for (const d of s.docs ?? []) hitCount.set(d.rel, (hitCount.get(d.rel) ?? 0) + 1);
    for (const k of s.routeKeys ?? []) keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
  }
  for (const r of reads) readCount.set(r.rel, (readCount.get(r.rel) ?? 0) + 1);

  const top = (map, n = 5) =>
    [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);
  const avgMs = searches.length
    ? Math.round((searches.reduce((n, s) => n + (Number(s.ms) || 0), 0) / searches.length) * 10) / 10
    : 0;

  // 状态分桶、中位/95分位耗时与精读比例：全部保持有限数值，空账本下给 0。
  const stateCounts = { hit: 0, replay: 0, miss: 0, budget: 0, empty: 0, other: 0 };
  let filteredTotal = 0;
  for (const s of searches) {
    const st = String(s.state ?? 'miss');
    if (st === 'hit' || st === 'replay' || st === 'miss' || st === 'budget' || st === 'empty') {
      stateCounts[st] += 1;
    } else {
      stateCounts.other += 1;
    }
    filteredTotal += Number(s.filtered) || 0;
  }
  const replayCount = stateCounts.replay;
  const replayRate = searches.length ? Math.round((replayCount / searches.length) * 1000) / 10 : 0;
  const avgFiltered = searches.length ? Math.round((filteredTotal / searches.length) * 10) / 10 : 0;
  const readRate = searches.length ? Math.round((reads.length / searches.length) * 1000) / 10 : 0;
  const msSorted = searches.map((s) => Number(s.ms) || 0).sort((a, b) => a - b);
  const pct = (arr, p) => {
    if (arr.length === 0) return 0;
    const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil(arr.length * p) - 1));
    return Math.round(arr[idx] * 10) / 10;
  };
  const p50Ms = pct(msSorted, 0.5);
  const p95Ms = pct(msSorted, 0.95);

  // ── 按天拆开：给「账本健康」那张表用 ──
  //
  // 汇总数字只够说「这周怎么样」，看不出「哪天开始不对」。
  // 而趋势判断的门槛比总量低得多：空手率一直 18% 不算事，
  // 从 18% 跳到 45% 就值得打开看看。
  const byDay = new Map();
  for (const r of rows) {
    const d = localDay(new Date(Number(r.at) || now));
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const daily = [];
  for (let i = want - 1; i >= 0; i -= 1) {
    const day = localDay(new Date(now - i * 24 * 3600 * 1000));
    const list = byDay.get(day) ?? [];
    const ds = list.filter((r) => r.kind === 'search');
    const de = ds.filter((r) => r.state !== 'hit' && r.state !== 'replay');
    const di = list.filter((r) => r.kind === 'inject');
    daily.push({
      day,
      searches: ds.length,
      reads: list.filter((r) => r.kind === 'read').length,
      writes: list.filter((r) => r.kind === 'consolidate').length,
      empty: de.length,
      emptyRate: ds.length ? Math.round((de.length / ds.length) * 100) : 0,
      avgMs: ds.length
        ? Math.round((ds.reduce((n, s) => n + (Number(s.ms) || 0), 0) / ds.length) * 10) / 10
        : 0,
      // 当天注入丢行的最高水位（三层分开看：丢的是契约、白质门牌还是 L3 注入区）
      inject: {
        l1: di.reduce((m, r) => Math.max(m, Number(r.l1) || 0), 0),
        l2: di.reduce((m, r) => Math.max(m, Number(r.l2) || 0), 0),
        person: di.reduce((m, r) => Math.max(m, Number(r.person) || 0), 0),
      },
    });
  }

  // 命中集中度：前 3 篇占了多少次命中。
  // 太高说明查询都在小圈子里打转，太低说明没有主心骨（两种都要看语境）。
  const totalHits = [...hitCount.values()].reduce((a, b) => a + b, 0);
  const top3Hits = top(hitCount, 3).reduce((a, [, n]) => a + n, 0);
  const concentration = totalHits > 0 ? Math.round((top3Hits / totalHits) * 100) : 0;

  const injectMax = daily.reduce(
    (m, d) => ({
      l1: Math.max(m.l1, d.inject.l1),
      l2: Math.max(m.l2, d.inject.l2),
      person: Math.max(m.person, d.inject.person),
    }),
    { l1: 0, l2: 0, person: 0 },
  );
  const injectDays = daily.filter((d) => d.inject.l1 || d.inject.l2 || d.inject.person).length;

  return {
    days: want,
    files: all.length,
    searches: searches.length,
    reads: reads.length,
    writes: rows.filter((r) => r.kind === 'consolidate').length,
    empty: empty.length,
    emptyRate: searches.length ? Math.round((empty.length / searches.length) * 100) : 0,
    avgMs,
    p50Ms,
    p95Ms,
    stateCounts,
    replayCount,
    replayRate,
    avgFiltered,
    readRate,
    topQueries: top(queryCount, 5),
    missQueries: top(missQueries, 5),
    topDocs: top(hitCount, 5),
    topReads: top(readCount, 5),
    // 全量的 rel 集合：健康页要靠它找「建了但从没被打开过」的档案。
    // 几十个字符串，比把整个账本重读一遍便宜。
    readRels: [...readCount.keys()],
    hitRels: [...hitCount.keys()],
    /**
     * 每个触发词命中过几次。**空表不等于「全死了」** ——
     * 老账本没有 routeKeys 这一列，看的时候要一起看 coverageDays。
     */
    routeHits: Object.fromEntries(keyCount),
    /** 账本一共记了几天。死路由判定的冷启动保护要用它。 */
    coverageDays: all.length,
    concentration,
    totalHits,
    injectMax,
    injectDays,
    daily,
    lastAt: rows.length ? Math.max(...rows.map((r) => Number(r.at) || 0)) : 0,
  };
}
