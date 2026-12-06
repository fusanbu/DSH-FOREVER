/**
 * HTTP 路由：给 Client 半侧读数据、改设置用。
 *
 * 全部走信任栅栏。**取 connection 服务必须用 `ctx.get('connection', false)`** ——
 * `Reflect.get(ctx,'connection')` 会走 cordis 的 proxy trap 抛
 * `cannot get property "connection" without inject`，而 connection 不在本插件的 inject 里。
 * 那个异常被 catch 兜成 403 空 body，客户端 `res.json()` 解析失败，界面只显示
 * 一句 "bad json"，排查全靠猜。上一代系统正是这么死的。
 *
 * 栅栏的三条分支（缺一不可）：
 *   1. 拿到 connection → 用宿主的 requestRejection（最权威）
 *   2. 拿不到 → 本地校验兜底（回环地址 + 同源），**绝不能一律 403**
 *   3. 本地校验不过 → 403
 */
import { evaluateBeat, currentAwakeEnergy, asleepEnergy, sleepHoursFor } from './heartbeat.js';
import { heartSnapshot } from './heart.js';
import { localDayKey } from './room.js';
import { foldEpisode, findOrphans } from './decay.js';
import { contractItemsOf, parseSections } from './model.js';
import { genomeMissingState } from './store.js';
import { lastDrop, lastIds, renderPersonTrack, renderRoutes, shortIdOf } from './prompt.js';
import { buildSupersedeIndex, normRel } from './recall.js';
import { captureDraft, listDrafts, markDrafts, receiptOf } from './inbox.js';
import { getProposal, listProposals, settleProposal } from './proposals.js';
import { runWizard, applyWizard } from './wizard.js';
import { listProposals as listSkillProposals, readProposal, adoptProposal, rejectProposal, listSkills } from './workshop.js';
import { summarizeUsage } from './usage.js';
import { ZONES, zoneOf, injectable, isLive, timeNoteOf } from './zones.js';
import { fuzzyWhen, shapeEpisode } from './fuzz.js';
import {
  DEAD_ROUTE_MIN_DAYS,
  scanDuplicates,
  scanDeadRoutes,
  scanRouteConflicts,
  scanDeadAssertions,
  scanContractEcho,
  scanStaleEpisodes,
  scanOrphanHooks,
} from './dream.js';
import { listDreams } from './dream-report.js';
import { dreamDueAt, DREAM_DEFAULTS } from './dream-schedule.js';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * 面板页脚要显示**真实**版本号（第 7 批 U7）。
 *
 * 以前前端硬编码 `FOREVER v2.1.0`，跟 package.json 的 0.1.4 脱节 ——
 * 用户拿面板上的版本号去对安装包，永远对不上。版本号的唯一事实源是 package.json，
 * 所以这里在模块加载时读一次、缓存住，之后每次 overview 都从它出发。
 *
 * 读不到就给 `0.0.0` 而不是编一个像样的号：**宁可显示得可疑，也不要显示得像真的**。
 */
const PKG_VERSION = (() => {
  try {
    const pkg = createRequire(import.meta.url)('../package.json');
    return String(pkg?.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
})();

/**
 * 「梦境」页待处理数量（第 7 批 U5）：
 * 草稿箱待整理 + 梦境待审批提案 + 技能工坊待确认提案。
 *
 * 三路都走 allSettled 并逐项兜底记 0：这个数只喂一个角标，
 * 任何一路读坏都不该把整个 `/api/forever/overview` 拖成错误页 ——
 * 角标少一个数只是不好看，总览挂掉是整个面板看不见。
 */
async function pendingCounts(settings) {
  const [drafts, proposals, skills] = await Promise.allSettled([
    listDrafts(settings, { limit: 100 }),
    listProposals(settings, { limit: 100, status: 'pending' }),
    listSkillProposals(settings, 100, { status: 'proposed' }),
  ]);
  const count = (r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value.length : 0);
  const d = count(drafts);
  const p = count(proposals);
  const w = count(skills);
  return { drafts: d, proposals: p, workshop: w, total: d + p + w };
}

/** 本机回环地址。 */
const LOCAL_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

function connectionOf(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('connection', false);
  } catch {
    /* 取不到就当没有，走本地校验兜底 */
  }
  return undefined;
}

/** 本地兜底栅栏：防 DNS rebinding、防跨站。 */
export function trustedLocally(req) {
  const headers = req?.headers ?? {};
  const host = String(headers.host ?? '');
  if (!LOCAL_HOST_RE.test(host)) return false;
  if (String(headers['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site') return false;
  const origin = String(headers.origin ?? '').trim();
  if (origin === '' || origin === 'null') return origin === '';
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 算出该拒绝的状态码，放行返回 undefined。
 * 抽成独立函数是为了能被测试覆盖 —— 内联在 handler 里的分支测试碰不到。
 */
export function fenceRejection(ctx, req) {
  let conn;
  try {
    conn = connectionOf(ctx);
  } catch {
    conn = undefined;
  }
  if (conn !== undefined && conn !== null) {
    try {
      const rejection = conn.requestRejection?.(req);
      if (rejection !== undefined) return typeof rejection === 'number' ? rejection : 403;
      return undefined;
    } catch {
      // 宿主的校验自己炸了 —— 退回本地校验，别一律拒绝
    }
  }
  return trustedLocally(req) ? undefined : 403;
}

const HEALTH_PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url));

const HEALTH_CORPUS_FILES = [
  'index.js', 'lib/zones.js', 'lib/tools.js', 'lib/tool-gate.js', 'lib/contract.js',
  'lib/prompt.js', 'lib/store.js', 'lib/model.js', 'lib/decay.js', 'lib/fuzz.js',
  'lib/recall.js', 'lib/dream.js', 'lib/dream-schedule.js', 'lib/dream-report.js',
  'lib/heart.js', 'lib/heartbeat.js', 'lib/inbox.js', 'lib/proposals.js', 'lib/workshop.js',
  'lib/room.js', 'lib/routes.js', 'lib/budget.js', 'lib/usage.js', 'lib/vector-service.js',
  'README.md',
];

const DIR_CN_LABELS = {
  vector: '本地向量库',
  channel: 'QQ 通道缓存',
  cortex: '皮层档案正文',
  archive: '已归档旧档',
  beat: '心跳节律状态',
  episodic: '海马体记忆',
  index: '白质路由索引',
  usage: '检索与写入账本',
  dreams: '做梦复盘记录',
  proposals: '提案历史记录',
  genome: '基因人格档案',
  semantic: '反射与契约层',
  inbox: '草稿箱缓存',
  workshop: '技能工坊提案',
};

function fmtHealthDate(ts) {
  if (!ts) return '未知';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '未知';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtHealthShortDay(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dreamDueLabel(dueObj, settings) {
  if (!settings?.dreamEnabled) return '自动做梦未开启';
  if (dueObj?.due) return '已到期 · 待本轮执行';
  if (dueObj?.reason === 'too-soon') return `未到期 · 还需约 ${dueObj.waitDays ?? 1} 天`;
  if (dueObj?.reason === 'before-hour') {
    const h = Number.isFinite(Number(settings.dreamAtHour)) ? Number(settings.dreamAtHour) : DREAM_DEFAULTS.dreamAtHour;
    return `今日 ${String(h).padStart(2, '0')}:00 后到期`;
  }
  if (dueObj?.reason === 'not-enough-content') return '档案不足 5 篇';
  return '排期正常';
}

async function loadHealthCorpus() {
  const codeCorpus = [];
  await Promise.all(
    HEALTH_CORPUS_FILES.map(async (rel) => {
      try {
        const text = await readFile(join(HEALTH_PLUGIN_ROOT, rel), 'utf8');
        if (text.trim() !== '') codeCorpus.push({ rel, text });
      } catch {
        /* 单个文件缺失不影响整体自检 */
      }
    }),
  );
  const toolsSrc = codeCorpus.find((f) => f.rel === 'lib/tools.js')?.text ?? '';
  const toolNames = [...new Set([...toolsSrc.matchAll(/name:\s*'(forever_[a-z0-9_]+)'/g)].map((m) => m[1]))];
  return { codeCorpus, toolNames };
}

async function walkDirSizeReadOnly(targetPath) {
  let files = 0;
  let bytes = 0;
  let entries = [];
  try {
    entries = await readdir(targetPath, { withFileTypes: true });
  } catch {
    return { files: 0, bytes: 0 };
  }
  for (const ent of entries) {
    const full = join(targetPath, ent.name);
    if (ent.isDirectory()) {
      const sub = await walkDirSizeReadOnly(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (ent.isFile()) {
      try {
        const st = await stat(full);
        files += 1;
        bytes += Number(st.size) || 0;
      } catch {
        /* 忽略瞬间变动的文件 */
      }
    }
  }
  return { files, bytes };
}

async function scanStorageReadOnly(baseDir) {
  if (!baseDir || typeof baseDir !== 'string') {
    return { totalBytes: 0, backupCount: 0, backupBytes: 0, dirs: [], channelFiles: 0, channelBytes: 0 };
  }
  let entries = [];
  try {
    entries = await readdir(baseDir, { withFileTypes: true });
  } catch {
    return { totalBytes: 0, backupCount: 0, backupBytes: 0, dirs: [], channelFiles: 0, channelBytes: 0 };
  }
  const dirs = [];
  let totalBytes = 0;
  let backupCount = 0;
  let backupBytes = 0;
  let channelFiles = 0;
  let channelBytes = 0;

  for (const ent of entries) {
    const full = join(baseDir, ent.name);
    const isBak = ent.name.includes('.bak');
    if (ent.isDirectory()) {
      const { files, bytes } = await walkDirSizeReadOnly(full);
      totalBytes += bytes;
      if (isBak) {
        backupCount += files;
        backupBytes += bytes;
      } else {
        if (ent.name === 'channel') {
          channelFiles = files;
          channelBytes = bytes;
        }
        dirs.push({
          name: ent.name,
          label: DIR_CN_LABELS[ent.name] || ent.name,
          files,
          bytes,
          warn: ent.name === 'channel' && (bytes >= 100 * 1024 * 1024 || files >= 500),
        });
      }
    } else if (ent.isFile()) {
      try {
        const st = await stat(full);
        const sz = Number(st.size) || 0;
        totalBytes += sz;
        if (isBak) {
          backupCount += 1;
          backupBytes += sz;
        }
      } catch {
        /* 忽略 */
      }
    }
  }
  dirs.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { totalBytes, backupCount, backupBytes, dirs, channelFiles, channelBytes };
}

/**
 * @param {object} opts
 * @param {any} opts.ctx
 * @param {() => import('./store.js').ForeverStore | null} opts.store
 * @param {() => any} opts.getSettings
 * @param {(patch:any)=>Promise<any>} opts.saveSettings
 * @param {() => any} [opts.qq]  QQ 通道门面（惰性取，插件可能还没挂上）
 */
export function registerRoutes({ ctx, store, getSettings, saveSettings, ledger, qq, beat, vectorService, vectorModels }) {
  const need = () => {
    const s = store();
    if (!s || !s.ready) throw new Error('FOREVER 还没就绪');
    return s;
  };

  /**
   * 面板写入之后：所有窗口的检索回放作废。
   *
   * 工具面写入（`forever_encode` / `forever_consolidate`）自己会清；但**人**在面板上
   * 确认提案、改触发词、删分组、改设置、重建白质 —— 这些同样会改变「同一个词能查到什么」，
   * 而旧回放还躺在内存里。记忆是跨窗口共享的，所以清的是全部桶，不是某一个。
   * 回放只是省事缓存，全清代价 = 下次重新扫盘 1~2ms。
   */
  const forgetReplays = () => {
    try {
      ledger?.clearReplays();
    } catch {
      /* 账本没挂上 / 清缓存失败都不影响这次写入本身 */
    }
  };

  const json = (res, code, body) => {
    const payload = JSON.stringify(body);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(Buffer.byteLength(payload)),
    });
    res.end(payload);
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 1024 * 1024) {
          reject(new Error('body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });

  /** 注册过的 disposer 攒起来，交给调用方一次释放。 */
  const disposers = [];

  /** 写了 405 响应，返回给 handler 当结果（包装层看到 headersSent 就不再写一遍）。 */
  const methodNotAllowed = (res, hint = '') => {
    json(res, 405, {
      ok: false,
      error: `这个动作只接受 POST 请求${hint ? `（${hint}）` : ''}`,
    });
    return null;
  };

  /**
   * @param {string} path
   * @param {(req:any, res:any, body:any, url:URL)=>Promise<any>} handler
   * @param {{write?:boolean}} [opts] `write:true` = 只接受 POST（2026-11-26 #22）。
   *
   * ── 为什么写操作要卡方法（#22）──
   *
   * 浏览器里一句 `<img src="http://127.0.0.1:端口/api/forever/qq/stop">` 就能触发 GET ——
   * 恶意网页不用读响应，效果照样发生（停掉 QQ、重建索引、点掉提案）。
   * 本地栅栏挡的是跨站 fetch，未必挡得住「跨站图片标签」这种不看同源的请求。
   * 写操作只认 POST，这类误触就没了。
   */
  const route = (path, handler, opts = {}) => {
    const write = opts?.write === true;
    const dispose = ctx.webServer.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        try {
          const rejection = fenceRejection(ctx, req);
          if (rejection !== undefined) {
            json(res, rejection, {
              ok: false,
              error: rejection === 401 ? 'unauthorized' : 'untrusted request origin',
            });
            return;
          }
          if (write && req.method !== 'POST') {
            methodNotAllowed(res);
            return;
          }
          const url = new URL(req.url ?? path, 'http://x');
          const body = req.method === 'POST' ? await readBody(req) : {};
          const result = await handler(req, res, body, url);
          if (!res.headersSent) json(res, 200, { ok: true, value: result });
        } catch (err) {
          if (!res.headersSent) {
            json(res, 500, {
              ok: false,
              error: String(err?.message ?? err),
              // 错误码与「在哪个会话里重试」要跟着走：只给一句中文，
              // 用户看到「失败」就只能从头再粘一遍两万字。
              ...(err?.code ? { code: String(err.code) } : {}),
              ...(err?.sessionId ? { sessionId: String(err.sessionId) } : {}),
            });
          }
        }
      },
    });
    disposers.push(dispose);
  };

  /**
   * 会话级的写入账本：给「回合记忆栏」用。
   *
   * ── 为什么不走 RPC、走 HTTP ──
   *
   * mnemon 那套是 `connection.rpc.call(频道, 端点, 载荷)`。我们这边
   * `connection` 是**可选**服务（不写进 inject，缺了走本地栅栏兜底），
   * 而 `fetch` + `/api/forever/*` 这条路已经跑通（面板就在用）。
   * 回执是一行 UI，晚到几百毫秒没关系，不值得为它再开一条通道。
   *
   * ── 为什么按「会话」而不是按「轮次」──
   *
   * 前端拿得到 `turn.turn`（轮次号），但工具执行侧拿不到同一套轮次标识。
   * 与其猜一个可能对不上的映射，不如按会话记：栏里显示「本会话截至现在的
   * 写入 / 检索」，时间戳倒序，够用且不会错。
   *
   * 参数：
   *   ?sessionId=...  会话 id（省略 = 全局）
   *   &since=<ms>     只回这个时刻之后的（前端传「本轮开始时间」）
   *   &limit=<n>      最多几条（默认 8）
   */
  route('/api/forever/activity', async (_req, _res, _body, url) => {
    const sessionId = url.searchParams.get('sessionId') ?? undefined;
    const since = Number(url.searchParams.get('since')) || 0;
    const turn = url.searchParams.get('turn') ?? '';
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 8));

    // ── 有轮次号就按轮次取，这是唯一正确的取法 ──
    //
    // 时间窗那条路有个天生的坑：宿主只把轮次编号递过来，不给开始时间，
    // 前端拿不到就退回「现在 - 2 分钟」。于是每一轮历史回合都圈到最近那批账，
    // 旧回合的尾巴里显示的永远是**最新一轮**（2026-11-06 主人报的）。
    //
    // 现在宿主在 turn 开始 / 即将结束时钉了窗口，带 turn 来就严格按窗口圈，
    // **不放宽**：窗口内没有就是没有，「本回合无记忆」比「显示别人的账」诚实。
    // 没有窗口（老前端、或插件刚重载）才退回时间窗那条老路。
    const win = ledger && turn ? ledger.turnWindowOf(sessionId, turn) : null;
    let events = [];
    let prefetch = null;
    let relaxed = false;

    if (win) {
      events = ledger.activityOfTurn(sessionId, turn, { limit }) ?? [];
      prefetch = ledger.prefetchOfTurn(sessionId, turn);
    } else {
      events = ledger ? ledger.activityOf(sessionId, { since, limit }) : [];
      if (ledger && events.length === 0 && since > 0) {
        // 时间窗把事件滤空了。这里只放宽**本会话**的历史，不借全局桶 ——
        // 借全局会把上一个会话的事显示成「最近记忆」（2026-11-01 主人问「怎么有自拍的」）。
        events = ledger.ownActivityOf(sessionId, { since: 0, limit });
        relaxed = events.length > 0;
      }
      prefetch = ledger ? ledger.prefetchOf(sessionId, { since }) : null;
    }

    const settings = getSettings();
    const cap = Number(settings.searchRoundCap) || 0;
    const mediumCap = Number(settings.searchMediumCap) || 0;
    return {
      sessionId: sessionId ?? null,
      since,
      turn: turn || null,
      /**
       * 这一轮关没关（2026-11-26 #23）。
       *
       * 前端拿到的是**轮次号**，`turn?.status` 永远是 undefined —— 它只能靠
       * 「连续 3 次没变化」猜结束，7.5 秒就停刷。慢模型十几秒后才写记忆，
       * 整轮就漏显了。这里把「窗口已经封口」这个事实递过去，前端据此决定停不停。
       */
      turnClosed: win ? Boolean(Number(win.end) > 0) : false,
      events,
      // 这一轮系统自动递到模型面前的几篇（本地预取）。events 里没有它 ——
      // 它不是「我做了什么」，是「我拿到了什么」，前端单独画一个框。
      prefetch,
      relaxed,
      count: events.length,
      search: ledger ? ledger.snapshot(sessionId, cap, mediumCap) : { calls: 0, cap, remaining: null, medium: 0, mediumCap },
      // 这一轮动没动过记忆；没动也会渲染那一行（手动存要一直在）
      touched: events.length > 0,
      at: Date.now(),
    };
  });

  /**
   * 账本健康：给面板那张「账本健康」卡片。
   *
   * 只读、只汇总，不写任何东西。它回答四个问题：
   *   1. 每天查了几次、空手多少 —— 空了不一定是坏事，但**突然变空**是；
   *   2. 每次检索多久 —— 档案变多时这里是第一个露头的指标；
   *   3. 注入丢了几行 —— 唯一不报错的坏，模型不知道自己少了什么；
   *   4. 哪几篇档案建了却从来没人打开 —— 僵尸档案，占着索引和触发词。
   *
   * 不做告警：没有基线的时候阈值只能拍脑袋，拍出来的提示天天响就没人看了。
   * 把数摆清楚，让人自己判断。
   */
  route('/api/forever/health', async (_req, _res, _body, url) => {
    const s = need();
    const settings = getSettings();
    const us = typeof s.dir === 'string' && s.dir.trim() !== '' ? { ...settings, dataDir: s.dir } : settings;
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 14));
    const now = Date.now();
    const summary = await summarizeUsage(us, { days, now });

    const settled = (p, fallback) => p.then((v) => v, () => fallback);

    const [
      docs,
      built,
      loaded,
      genome,
      contractText,
      beat,
      outbox,
      dreams,
      pending,
      corpus,
      storage,
      vecManifestRaw,
    ] = await Promise.all([
      settled(s.listCortex({ withBody: true }), []),
      settled(s.buildRoutes(), { routes: {}, conflicts: [] }),
      settled(s.loadEpisodes(), { episodes: [] }),
      settled(s.readGenome(), { text: '', chars: 0 }),
      settled(s.readContract(), ''),
      settled(s.readBeat(), {}),
      settled(s.readBeatOutbox(100), []),
      settled(listDreams(us, { limit: 10 }), []),
      settled(pendingCounts(us), { drafts: 0, proposals: 0, workshop: 0, total: 0 }),
      loadHealthCorpus(),
      scanStorageReadOnly(s.dir),
      s.dir
        ? readFile(join(s.dir, 'vector', 'manifest.json'), 'utf8').catch(() => null)
        : Promise.resolve(null),
    ]);

    const docCount = docs.length;
    const docByRel = new Map(docs.map((d) => [normRel(d.rel), d]));
    const titleOf = (rel) => docByRel.get(normRel(rel))?.title || rel;

    // 沉睡档案（近 N 天未被 forever_read 打开）：顶部检索命中文档卡仍保留其计数（neverRead），
    // 同时保持对老接口消费方的向后兼容。
    const readSet = new Set(summary.readRels ?? []);
    const neverRead = docs
      .filter((d) => !readSet.has(d.rel))
      .map((d) => ({
        rel: d.rel,
        title: d.title,
        bucket: d.bucket || 'default',
        chars: d.chars ?? d.bodyChars ?? 0,
      }))
      .sort((a, b) => String(a.rel).localeCompare(String(b.rel)));

    // 海马体折叠状态
    const eps = (loaded?.episodes ?? []).map((e) => {
      const withState = { ...e, zone: zoneOf(e), state: foldEpisode(e, settings, now) };
      return {
        ...withState,
        live: isLive(withState, now),
        inj: injectable(withState, now),
        note: timeNoteOf(withState, now),
      };
    });
    const liveEps = eps.filter((e) => e.live);
    const refSet = new Set(docs.map((d) => d.rel));

    // 实时执行：梦境 7 大检测器 + 已过时取代版本链（纯本地 JS 只读，不耗 token）
    const deadAssertions = scanDeadAssertions(docs, corpus.codeCorpus, { toolNames: corpus.toolNames }).map((item) => ({
      ...item,
      bucket: docByRel.get(normRel(item.rel))?.bucket || '',
    }));

    const routeConflicts = scanRouteConflicts(built?.conflicts ?? []).map((c) => ({
      ...c,
      winnerTitle: titleOf(c.winner),
      winnerBucket: docByRel.get(normRel(c.winner))?.bucket || '',
      loserDetails: (c.losers ?? []).map((rel) => ({
        rel,
        title: titleOf(rel),
        bucket: docByRel.get(normRel(rel))?.bucket || '',
      })),
    }));

    const deadRoutes =
      (summary.coverageDays ?? 0) >= DEAD_ROUTE_MIN_DAYS
        ? scanDeadRoutes({
            routes: built?.routes ?? {},
            routeHits: summary.routeHits ?? {},
            coverageDays: summary.coverageDays ?? 0,
          }).map((item) => ({
            ...item,
            bucket: docByRel.get(normRel(item.rel))?.bucket || 'default',
            allDead: item.aliveKeys.length === 0,
          }))
        : [];

    const duplicates = scanDuplicates(docs).map((d) => ({
      ...d,
      bucketA: docByRel.get(normRel(d.a))?.bucket || '',
      bucketB: docByRel.get(normRel(d.b))?.bucket || '',
    }));

    const contractEcho = scanContractEcho(contractText, corpus.codeCorpus);
    const staleEpisodes = scanStaleEpisodes(eps, now);
    const orphans = findOrphans(eps, (r) => refSet.has(r));
    const orphanHooks = scanOrphanHooks(eps, docs);

    const supMap = buildSupersedeIndex(docs);
    const superseded = [...supMap.entries()].map(([oldRel, info]) => ({
      rel: oldRel,
      title: titleOf(oldRel),
      bucket: docByRel.get(normRel(oldRel))?.bucket || '',
      supersededBy: info.rel,
      byTitle: info.title || titleOf(info.rel),
      byBucket: docByRel.get(normRel(info.rel))?.bucket || '',
    }));

    // 语义向量索引（只读 manifest，绝不唤醒休眠中的向量进程）
    let vecManifest = null;
    if (typeof vecManifestRaw === 'string' && vecManifestRaw.trim() !== '') {
      try {
        vecManifest = JSON.parse(vecManifestRaw);
      } catch {
        vecManifest = null;
      }
    }
    const vecKeys = Object.keys(vecManifest?.items ?? {});
    const vecL4Set = new Set(vecKeys.filter((k) => k.startsWith('l4:')).map((k) => k.slice(3)));
    const vecL3Set = new Set(vecKeys.filter((k) => k.startsWith('l3:')).map((k) => k.slice(3)));

    // 做梦排期与最新记录
    const latestDream = dreams[0] ?? null;
    const lastDreamAtTs = Number(latestDream?.at) || 0;
    const dueObj = dreamDueAt(settings, { lastAt: lastDreamAtTs, now, docs: docs.length });

    // 心跳运行态（与 overview 口径一致：睡着时实时推算精力）
    const phase = String(beat?.phase || 'awake');
    const asleep = phase === 'asleep';
    const energy = asleep ? asleepEnergy(beat, settings, now) : currentAwakeEnergy(beat, settings, now);
    const heart = heartSnapshot(beat, settings, now);
    const dayKey = localDayKey(new Date(now));
    const contractItems = contractItemsOf(contractText);

    const largeDocs = docs
      .map((d) => ({
        rel: d.rel,
        title: d.title || d.rel,
        bucket: d.bucket || 'default',
        chars: d.chars ?? d.bodyChars ?? 0,
      }))
      .sort((a, b) => b.chars - a.chars)
      .slice(0, 5);

    const immune = {
      extractedAt: now,
      coverageDays: summary.coverageDays ?? 0,
      docsTotal: docs.length,
      detectors: {
        deadAssertions,
        routeConflicts,
        conflictsRawCount: Array.isArray(built?.conflicts) ? built.conflicts.length : 0,
        deadRoutes,
        deadAllCount: deadRoutes.filter((x) => x.allDead).length,
        deadPartialCount: deadRoutes.filter((x) => !x.allDead).length,
        duplicates,
        contractEcho,
        staleEpisodes,
        orphans,
        orphanHooks,
        superseded,
      },
      hippoStats: {
        total: eps.length,
        moment: eps.filter((e) => e.zone === 'moment').length,
        present: eps.filter((e) => e.zone === 'present').length,
        dim: eps.filter((e) => e.state.dim).length,
      },
      queries: {
        missQueries: summary.missQueries ?? [],
        topQueries: summary.topQueries ?? [],
        topDocs: (summary.topDocs ?? []).map(([rel, count]) => ({
          rel,
          title: titleOf(rel),
          bucket: docByRel.get(normRel(rel))?.bucket || '',
          count,
        })),
        topReads: (summary.topReads ?? []).map(([rel, count]) => ({
          rel,
          title: titleOf(rel),
          bucket: docByRel.get(normRel(rel))?.bucket || '',
          count,
        })),
      },
      budget: {
        l0Chars: Number(genome?.chars ?? genome?.text?.length ?? 0) || 0,
        genomeSections: parseSections(genome?.text ?? '', { topLabel: '定位' }).length,
        l1Chars: contractText.length,
        l1Budget: Number(settings.contractBudget) || Number(settings.l1Budget) || 1200,
        l1Items: contractItems.length,
        routesCount: Object.keys(built?.routes ?? {}).length,
        l2Budget: Number(settings.l2Budget) || 1800,
        l2WordsPerDoc: Number(settings.l2WordsPerDoc) || 4,
        searchRoundCap: Number(settings.searchRoundCap) || 0,
        searchMediumCap: Number(settings.searchMediumCap) || 0,
      },
      vector: {
        enabled: settings.vectorEnabled === true,
        provider: String(settings.vectorProvider || 'local'),
        model: String(vecManifest?.model || settings.vectorModel || 'bge-m3'),
        dim: Number(vecManifest?.dim) || 0,
        updatedAt: Number(vecManifest?.updatedAt) || 0,
        updatedAtText: vecManifest?.updatedAt ? fmtHealthDate(vecManifest.updatedAt) : '未知',
        l4Indexed: Number(vecManifest?.l4) || 0,
        l4Expected: docs.length,
        missingL4Count: docs.filter((d) => !vecL4Set.has(d.rel)).length,
        extraL4Count: [...vecL4Set].filter((r) => !refSet.has(r)).length,
        l3Indexed: Number(vecManifest?.l3) || 0,
        l3Expected: liveEps.length,
        missingL3Count: liveEps.filter((e) => !vecL3Set.has(e.id)).length,
        extraL3Count: [...vecL3Set].filter((id) => !liveEps.some((e) => e.id === id)).length,
        silentModeNote: '仅只读比对本地索引清单与磁盘档案，绝不唤醒休眠中的本地向量进程',
      },
      dream: {
        due: !!dueObj.due,
        reason: String(dueObj.reason || ''),
        label: dreamDueLabel(dueObj, settings),
        enabled: settings.dreamEnabled === true,
        everyDays: Number(settings.dreamEveryDays) || DREAM_DEFAULTS.dreamEveryDays,
        atHour: Number.isFinite(Number(settings.dreamAtHour)) ? Number(settings.dreamAtHour) : DREAM_DEFAULTS.dreamAtHour,
        lastAt: lastDreamAtTs,
        lastAtText: lastDreamAtTs ? fmtHealthDate(lastDreamAtTs) : '暂无',
        daysSinceLast: lastDreamAtTs ? Math.round(((now - lastDreamAtTs) / 86400000) * 10) / 10 : null,
        pendingTotal: Number(pending?.total) || 0,
        pendingDetail: {
          drafts: Number(pending?.drafts) || 0,
          proposals: Number(pending?.proposals) || 0,
          workshop: Number(pending?.workshop) || 0,
        },
        latest: latestDream
          ? {
              id: latestDream.id,
              at: latestDream.at,
              atText: fmtHealthDate(latestDream.at),
              shortDay: fmtHealthShortDay(latestDream.at),
              candidatesCount: latestDream.scans?.candidates?.length ?? 0,
              proposalsCount: latestDream.proposals?.length ?? 0,
              ledger: latestDream.scans?.ledger ?? [],
            }
          : null,
      },
      runtime: {
        heartbeatEnabled: !!settings.beatEnabled,
        phase,
        energy: Math.round(energy * 100) / 100,
        capacity: Number(settings.beatCapacity) || 100,
        cost: Number(settings.beatCost) || 4,
        drowsyBelow: Number(settings.beatDrowsyBelow) || 20,
        hr: Math.round((heart?.hr ?? 65) * 10) / 10,
        sleepHours: Number(beat?.sleepHours) || 0,
        sleepPlanHours: sleepHoursFor(energy, settings),
        openDay: dayKey,
        openCount: String(beat?.openDay || '') === dayKey ? Number(beat?.openCount) || 0 : 0,
        outboxTotal: outbox.length,
        outboxDsh: outbox.filter((x) => !x?.channel || x.channel === 'dsh').length,
        qqEnabled: settings.qqEnabled === true,
        channelFiles: storage.channelFiles,
        channelBytes: storage.channelBytes,
      },
      storage: {
        totalBytes: storage.totalBytes,
        backupCount: storage.backupCount,
        backupBytes: storage.backupBytes,
        dirs: storage.dirs,
        largeDocs,
      },
    };

    return { days, docCount, summary, neverRead, immune };
  });

  /**
   * 总览：五层一次取齐。UI 只打这一个请求就能画完整页，
   * 少一个请求就少一次失败的机会。
   */  route('/api/forever/overview', async (_req, _res, _body, url) => {
    const s = need();
    const settings = getSettings();
    const [genome, contract, agentsGlobal, routes, docs, buckets, loaded, beat] = await Promise.all([
      s.readGenome(),
      s.readContract(),
      s.readAgentsGlobal(),
      s.readRoutes(),
      s.listCortex(),
      s.listBuckets(),
      s.loadEpisodes(),
      s.readBeat(),
    ]);
    const now = Date.now();
    // 版本链索引：面板要能标出「这篇已被 XX 取代」。
    const supersedeIndex = buildSupersedeIndex(docs);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const episodes = loaded.episodes
      .map((e) => {
        const withState = { ...e, state: foldEpisode(e, settings, now) };
        // 前端不 import lib，分区 / 能不能被注入 / 这一轮真的进没进，都在后端算好递过去。
        //
        // 两个不同的东西，之前混成了一个字段（2026-11-07 拆开）：
        //   eligible = 过了寿命、没过期、在注入的三区里 —— **可被注入**
        //   sent     = 这一轮真的被选进那一段（受预算和条数上限影响）
        // 面板写「在注入里」会让主人以为「可被注入 = 正在注入」，其实很多条会被挤掉。
        const eligible = injectable(withState, now);
        const zone = zoneOf(withState);
        return {
          ...withState,
          zone,
          // 时间和失效都由后端算好递过去（前端不 import lib，也没有 at/lastTouchedAt 的口径）。
          //   note = 现在该怎么说这条（「今天下午」/「11-2 起 · 11-5 确认过」）
          //   when = 余温的模糊时间感，精确时间不进展示层，只当模糊的参考
          //   spoken = 余温**此刻该长什么样**（链式糊过的那句）。卡片正面翻它，背面翻原文。
          note: timeNoteOf(withState, now),
          when: zone === 'moment' ? fuzzyWhen(withState.at, now) : '',
          spoken: shapeEpisode(withState, { settings, now }).text,
          injected: eligible, // 旧字段保留：统计与旧前端还在读它
          eligible,
          sent: eligible && lastIds.person.includes(shortIdOf(withState.id)),
        };
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);
    const decision = evaluateBeat(beat, settings, now);
    const heart = heartSnapshot(beat, settings, now);
    const outbox = await s.readBeatOutbox(8);
    // 待处理角标那三个数（U5）。并行读、单项失败记 0。
    const pending = await pendingCounts(settings);
    const day = localDayKey(new Date(now));
    const todayCount = String(beat.openDay || '') === day ? Number(beat.openCount) || 0 : 0;
    const phase = String(beat.phase || 'awake');
    const asleep = phase === 'asleep';
    // ── 精神：睡着时也要实时算（2026-11-14 修）──
    //
    // 这里原来是 `asleep ? beat.energy : currentAwakeEnergy(...)` ——
    // 睡着时读盘上冻住的那一格。那是旧模型（睡着不动、醒来才结算）的行为。
    //
    // 改成「入睡那格 + 已睡小时 × 10」之后，这条没跟着改，于是：
    //   · 面板的回复条整夜不动，醒来那一刻突然跳到位
    //   · 而 `/api/forever/beat` 那个路由早就用 asleepEnergy 了 —— 同一个数字，
    //     两个接口各算各的，只有一个是活的。
    //
    // 现在统一读 asleepEnergy：唯一口径，和面板、self-state、醒来结算一致。
    const energy = asleep
      ? asleepEnergy(beat, settings, now)
      : currentAwakeEnergy(beat, settings, now);
    const awakeAt =
      Number(beat.awakeAt) || Number(beat.lastOpenAt) || Number(beat.updatedAt) || now;
    const awakeMinutes = Math.max(0, now - awakeAt) / 60000;
    const asleepMinutes = beat.sleepAt ? Math.max(0, now - Number(beat.sleepAt)) / 60000 : 0;
    return {
      dir: s.dir,
      settings,
      // 面板页脚读它（U7）：一处来源，不再硬编码。
      version: PKG_VERSION,
      // 「梦境」页待处理总数（U5）：nav 角标读 pending.total，
      // 鼠标悬停时拆明细看 drafts / proposals / workshop。
      pending,
      genome: {
        text: genome.text,
        chars: genome.chars,
        // 只读展示用：面板要把「这个文件在哪儿」写清楚，并提供打开文件夹的按钮。
        path: genome.path,
        sections: parseSections(genome.text, { topLabel: '定位' }),
        // 迁移之后人格丢了：文件空 + AGENTS.md 还是迁移指针。
        // 新装（没有指针）不算缺失 —— 那时向导会来写。
        missing: genomeMissingState(genome, agentsGlobal),
      },
      // DSH 原生全局 AGENTS.md 的只读旁路：只给 L1 页面看。
      // 空 / 只剩迁移指针时 isPointer=true，前端整组隐藏；它不参与任何注入。
      agentsGlobal: {
        text: agentsGlobal.text,
        chars: agentsGlobal.chars,
        path: agentsGlobal.path,
        isPointer: agentsGlobal.isPointer,
      },
      contract: {
        text: contract,
        chars: contract.length,
        items: contractItemsOf(contract),
        // 顶部那段（`## 某某` 之前）只是**没有分组**的条目。
        sections: parseSections(contract, { topLabel: '开头（未分组）' }),
      },
      routes: {
        generatedAt: routes.generatedAt,
        count: Object.keys(routes.routes ?? {}).length,
        entries: Object.entries(routes.routes ?? {}).map(([key, v]) => ({ key, ...v })),
        // 白质真正的注入内容。面板上原本只展示「路由表全量」（索引词有几百个），
        // 而模型每轮看到的其实只有预算装得下的那二十来行 —— 两者从来没对齐过。
        // 这里把**同一份渲染结果**和它实际选中的 rel 一起送出去，
        // 面板才能回答「这一轮到底注入了哪几篇、挤掉了多少」。
        injected: {
          // `{ track: false }`：这一份是**预览**，不能覆盖真正注入时记下的账
          // （lastDrop / lastIds 是「真的发出去那一次」的现场，2026-11-26 #27）。
          text: renderRoutes(routes, settings, { track: false }),
          ids: [...lastIds.l2],
          dropped: lastDrop.l2,
          budget: settings.l2Budget,
          wordsPerDoc: settings.l2WordsPerDoc,
        },
      },
      cortex: docs.map((d) => {
        const by = supersedeIndex.get(normRel(d.rel));
        return {
          rel: d.rel,
          bucket: d.bucket,
          title: d.title,
          description: d.description,
          triggers: d.triggers,
          tags: d.tags,
          status: d.status,
          size: d.size,
          bodyChars: d.bodyChars,
          // 面板的「最近更新」排序与「今天新写的」圆点都靠它。
          // 之前没送这个字段，前端手里根本没有时间可用 —— 排序做不出来的根因就是这儿。
          updatedAt: Number(d.updatedAt) || 0,
          // 版本链：这篇取代了谁 / 这篇被谁取代。面板据此显示「已过时」。
          supersedes: d.supersedes ?? [],
          ...(by ? { supersededBy: by } : {}),
        };
      }),
      buckets,
      episodes,
      // 两区计数。`event` / `person` / `personLive` 是老字段，只为让旧面板不炸而留着，
      // 它们的名字来自已退场的「人物线 / 事件线」两条轴，别按字面理解。
      tracks: {
        zones: Object.fromEntries(ZONES.map((z) => [z, episodes.filter((e) => e.zone === z).length])),
        injected: episodes.filter((e) => e.injected).length,
        event: episodes.filter((e) => !e.zone).length,
        person: episodes.filter((e) => e.zone && e.zone !== 'moment').length,
        sticky: episodes.filter((e) => e.sticky === true).length,
        personLive: episodes.filter((e) => e.zone && e.zone !== 'moment' && e.injected).length,
      },
      // 这一块的注入文本，面板里要能看到「我现在到底看到的是什么」。
      // 同样只预览、不记账。
      person: renderPersonTrack(episodes, settings, Date.now(), { track: false }),
      heartbeat: {
        enabled: !!settings.beatEnabled,
        onAt: Number(settings.beatOnAt) || 0,
        phase,
        asleep,
        awakeMinutes: Math.round(awakeMinutes),
        asleepMinutes: Math.round(asleepMinutes),
        sleepHours: Number(beat.sleepHours) || 0,
        drowsyBelow: Number(settings.beatDrowsyBelow) || 20,
        energy: Math.round(energy * 100) / 100,
        capacity: Number(settings.beatCapacity) || 100,
        cost: Number(settings.beatCost) || 4,
        need: Number(decision.need) || Number(settings.beatCost) || 4,
        requireFull: decision.requireFull === true,
        lastBeatAt: beat.lastBeatAt,
        lastTickAt: Number(beat.lastTickAt) || 0,
        silentRounds: beat.silentRounds,
        decision,
        // 心率：所有情绪功能的统一依据。面板只展示，不参与判定。
        hr: Math.round(heart.hr * 10) / 10,
        baseline: Math.round(heart.baseline * 10) / 10,
        // v2 的四个源：基调 / 张力 / 冲击 / 反弹。面板的分解条读它们。
        tension: Math.round(heart.tension * 10) / 10,
        tensionRaw: heart.tensionRaw,
        spike: Math.round(heart.spike * 10) / 10,
        rebound: Math.round(heart.rebound * 10) / 10,
        valence: Math.round(heart.valence * 10) / 10,
        moodFast: Math.round(heart.moodFast * 10) / 10,
        moodSlow: Math.round(heart.moodSlow * 10) / 10,
        spirit: Math.round(heart.spirit * 10) / 10,
        mood: heart.mood,
        label: heart.label,
        moodReason: heart.moodReason,
        trend: heart.trend,
        reason: heart.reason,
        hot: heart.hot,
        sweet: heart.sweet,
        lastOpenAt: beat.lastOpenAt,
        awaitingReplySince: beat.awaitingReplySince,
        todayCount,
        // ── 入睡（2026-11-13：全本地）──
        // 面板要能看见「已经排了入睡」，否则她会突然消失，看起来像坏了。
        sleepingInMin: Number(beat.pendingSleepAt) > 0
          ? Math.max(0, Math.round((Number(beat.pendingSleepAt) - now) / 60000))
          : 0,
        pendingSleepAt: Number(beat.pendingSleepAt) || 0,
        drowsyRolls: Number(beat.drowsyRolls) || 0,
        // 她刚才主动来过没有。桌面通知读这个。
        outbox,
      },
      // 注入丢行：**真的**那一次记下的账，不再是写死的 0（#27）。
      // 写死的时候面板永远显示「一篇没挤掉」，而真账在 forever_stats 里可能是 12。
      drop: { ...lastDrop },
      // 检索预算：给面板看「这一轮还能查几次」。
      // 面板这边是 HTTP 侧、没有 `agent.id`，所以取**最近活跃的真实会话**那份 ——
      // 以前读 `(no-session)` 桶，而搜索现在都进真实会话桶，面板永远显示 0/3（2026-11-26 修）。
      search: (() => {
        const cap = Number(settings.searchRoundCap) || 0;
        const mediumCap = Number(settings.searchMediumCap) || 0;
        if (!ledger) return { calls: 0, cap, remaining: cap <= 0 ? null : cap, medium: 0, mediumCap, sessionId: null };
        return ledger.latestSnapshot(cap, mediumCap);
      })(),
    };
  });

  /** 读一篇档案正文。 */
  route('/api/forever/doc', async (_req, _res, _body, url) => {
    const s = need();
    const rel = url.searchParams.get('rel') ?? '';
    const doc = await s.readDoc(rel);
    if (doc === null) throw new Error(`没有这篇档案：${rel}`);
    return { rel: doc.rel, meta: doc.meta, body: doc.body, chars: doc.chars };
  });

  /**
   * 原地改一篇档案（第 7 批 U6）：标题 / 描述 / 正文。
   *
   * ── 为什么要版本锚 `baseUpdatedAt` ──
   * 面板打开时读到的是一份快照；用户在这儿改错别字，模型（或者另一个窗口）
   * 同时也在改同一篇。没有锚的话，面板一保存就把别人的新内容整段盖回去，
   * 而且**谁都不会知道**。带上锚，两边不一致就拒绝并让人先刷新。
   *
   * 正文是整体替换 —— 这是 `updateDoc` 的语义，不是「打补丁」。
   * 前端保存的是它手里那份完整正文，所以正常用不会丢东西。
   */
  route('/api/forever/doc/update', async (_req, _res, body) => {
    const s = need();
    const rel = String(body?.rel ?? '');
    if (!rel) throw new Error('缺少 rel');
    const { safe } = s.resolveDocPath(rel);
    const anchored = Number(body?.baseUpdatedAt) || 0;

    const patch = {};
    if (body?.title !== undefined) patch.title = String(body.title);
    if (body?.description !== undefined) patch.description = String(body.description);
    if (body?.body !== undefined) patch.body = String(body.body);
    // 版本锚交给 store 在锁里比对：外面先读一次再比，中间仍有一个窗口。
    const wrote = await s.updateDoc(safe, patch, { baseUpdatedAt: anchored });
    if (wrote.updated !== true) {
      if (wrote.reason === 'stale') {
        return { ok: false, reason: 'stale', error: '档案刚刚被别处改过，请先刷新后再保存' };
      }
      return { ok: false, reason: wrote.reason ?? 'missing', error: `写不进去：${safe}` };
    }
    // 正文变了 / 没变都可能动过 frontmatter；只有「真的改了」才需要重建白质。
    if (wrote.changed === true) {
      const built = await s.buildRoutes();
      await s.saveRoutes(built.routes);
      forgetReplays();
    }
    return { ok: true, rel: safe, changed: wrote.changed === true, doc: await s.readDoc(safe) };
  }, { write: true });

  /**
   * 把一篇档案原地归档（第 7 批 U6）。
   *
   * 直接复用 `store.archiveDoc`：路径校验、版本锚、Windows 同名防撞、
   * 搬完重建 L2 路由，它内部全都做了。这里只补一句「回放作废」。
   */
  route('/api/forever/doc/archive', async (_req, _res, body) => {
    const s = need();
    const rel = String(body?.rel ?? '');
    if (!rel) throw new Error('缺少 rel');
    const r = await s.archiveDoc(rel, {
      reason: String(body?.reason ?? '面板手工归档'),
      baseUpdatedAt: Number(body?.baseUpdatedAt) || 0,
    });
    if (r?.ok !== true) {
      return { ok: false, reason: r?.reason ?? 'failed', error: r?.detail ?? '归档失败' };
    }
    forgetReplays();
    return { ok: true, rel, movedTo: r.movedTo };
  }, { write: true });

  /**
   * 改一篇档案的触发词（白质索引词）。
   *
   * 白质是「词 → 档案」的路由，词写在皮层每篇的 frontmatter 里。
   * 所以「删掉一个索引词」= 从某篇的 triggers 里摘掉它，
   * 而不是去改 index/triggers.json（那是生成物，改了下轮就没）。
   *
   * body: { rel, add?: string[], remove?: string[] }
   * 返回改完后的 triggers 和新路由条数，前端据此刷新。
   */
  route('/api/forever/triggers', async (_req, _res, body) => {
    const s = need();
    const rel = String(body?.rel ?? '');
    if (!rel) throw new Error('缺少 rel');
    const { safe } = s.resolveDocPath(rel);

    const remove = new Set(
      (Array.isArray(body?.remove) ? body.remove : [])
        .map((x) => String(x ?? '').trim()).filter(Boolean),
    );
    // 归一化：去空白、去重、保留大小写原样
    const add = Array.isArray(body?.add) ? body.add : [];
    let next = [];
    // 读当前 triggers 和写回必须在同一把文档锁里：否则两次「加词 / 删词」
    // 同时进来，后写的会拿着旧列表把前一次改动整段盖掉。
    const wrote = await s.updateDoc(safe, (doc) => {
      const current = Array.isArray(doc.meta.triggers)
        ? doc.meta.triggers
        : doc.meta.triggers ? [doc.meta.triggers] : [];
      const seen = new Set();
      next = [];
      for (const raw of current) {
        const t = String(raw ?? '').trim();
        if (!t || remove.has(t) || seen.has(t)) continue;
        seen.add(t);
        next.push(t);
      }
      for (const raw of add) {
        const t = String(raw ?? '').trim().slice(0, 40);
        if (!t || seen.has(t)) continue;
        seen.add(t);
        next.push(t);
      }
      if (next.length > 40) throw new Error('一篇最多 40 个触发词');
      return { triggers: next };
    });
    if (!wrote.updated) throw new Error(`没有这篇档案：${safe}`);
    // 立刻重建白质，否则 UI 拿到的还是旧路由
    const built = await s.buildRoutes();
    await s.saveRoutes(built.routes);
    // 路由变了 = 「同一个词指向哪篇」变了，旧回放不能再信
    forgetReplays();

    return {
      rel,
      triggers: next,
      routes: Object.keys(built.routes).length,
      conflicts: built.conflicts.length,
    };
  }, { write: true });

  /** 新建一个皮层分组（= cortex 下建真实目录）。 */
  route('/api/forever/bucket', async (_req, _res, body) => {
    const s = need();
    const action = String(body?.action ?? 'create');
    const result = action === 'delete' ? await s.deleteBucket(body?.name) : await s.createBucket(body?.name);
    // 删分组会带走一批档案（少了一层结果）；建空目录不影响检索，但一起清最省心。
    if (action === 'delete') forgetReplays();
    return result;
  }, { write: true });

  /** 保存设置。只接受白名单字段，别的一律丢掉。 */
  route('/api/forever/config', async (_req, _res, body) => {
    if (body && typeof body === 'object' && body.__method === 'GET') return getSettings();
    const patch = body?.patch ?? body ?? {};
    const next = await saveSettings(patch);
    // 分档线 / 上限 / 向量开关一变，「同一个词的结果」就可能变。
    forgetReplays();
    return next;
  });

  /** 重扫皮层，重建白质路由表。改了档案 frontmatter 之后需要这个。 */
  route('/api/forever/rebuild', async () => {
    const s = need();
    const built = await s.buildRoutes();
    const payload = await s.saveRoutes(built.routes);
    forgetReplays();
    return { routes: Object.keys(built.routes).length, conflicts: built.conflicts, generatedAt: payload.generatedAt };
  }, { write: true });

  /**
   * 语义召回：状态 / 探测 / 重建索引 / 试搜。
   *
   * 四个动作都**不抛错**：向量是旁路，面板就算在它没装好时打开设置页，
   * 也得看到「未启用 / 不可达」而不是一屏 500。
   */
  route('/api/forever/vector', async (_req, _res, body, url) => {
    const action = url.searchParams.get('action') ?? body?.action ?? 'status';
    if (!vectorService) return { ok: false, error: '向量服务未挂载' };
    if (action === 'local-info') {
      if (!vectorModels) return { ok: false, error: '模型管理未挂载' };
      // 直接回 info（外层包装会给它再套一层 value），前端拿到的就是安装状态本身。
      return await vectorModels.info();
    }
    if (action === 'probe') return { ok: true, value: await vectorService.probe() };
    if (action === 'reindex') {
      const s = need();
      // 「重建索引」得**真的重建**：以前它只是又走了一遍增量 sync，
      // 正文哈希没变的一句都不重嵌 —— 面板上点了半天，向量还是旧的那批（2026-11-26 修）。
      const { clearIndex } = await import('./vector-index.js');
      await clearIndex(s.dir);
      const r = await vectorService.sync(null, s);
      return { ok: r.ok !== false, value: r };
    }
    if (action === 'search') {
      const q = String(url.searchParams.get('q') ?? body?.q ?? '').trim();
      if (q === '') return { ok: false, error: '缺 q' };
      const hits = await vectorService.searchL4(q, Math.min(30, Math.max(1, Number(url.searchParams.get('k')) || 10)));
      return { ok: true, value: { q, hits } };
    }
    // 默认状态是**只读**的：面板/健康页看一眼不该把睡着的本地模型叫醒。
    // 只有 `action=probe`（用户点「检查连接」）才 force，那一次才 ensure。
    return { ok: true, value: await vectorService.status() };
  });

  /**
   * 本地模型安装 / 取消 / 卸载 / 立即休眠（V3/V4，2026-11-28）。
   *
   * 四个都是写操作：`write: true` = 只认 POST。否则一句
   * `<img src="http://127.0.0.1:端口/api/forever/vector/uninstall">` 就能把 570MB 删了。
   */
  route('/api/forever/vector/install', async (_req, _res, body) => {
    if (!vectorModels) return { ok: false, error: '模型管理未挂载' };
    const variant = String(body?.variant ?? '').trim();
    if (variant !== 'int8' && variant !== 'fp32') {
      return { ok: false, error: 'variant 只能是 int8 / fp32' };
    }
    return await vectorModels.startInstall(variant, { enable: body?.enable === true });
  }, { write: true });

  route('/api/forever/vector/cancel', async () => {
    if (!vectorModels) return { ok: false, error: '模型管理未挂载' };
    return await vectorModels.cancelInstall();
  }, { write: true });

  route('/api/forever/vector/uninstall', async () => {
    if (!vectorModels) return { ok: false, error: '模型管理未挂载' };
    return await vectorModels.uninstall();
  }, { write: true });

  route('/api/forever/vector/stop', async () => {
    if (!vectorModels) return { ok: false, error: '模型管理未挂载' };
    return await vectorModels.stopNow();
  }, { write: true });

  /** 心跳：状态 / 开关 / 手动催一下。 */
  route('/api/forever/beat', async (req, res, _body, url) => {
    const action = url.searchParams.get('action') ?? 'status';
    const bodyAction = String(_body?.action ?? '') || action;
    const act = bodyAction || action;
    const facade = typeof beat === 'function' ? beat() : null;

    // 开关与「现在催一下」都走宿主调度器 —— 面板不再自己算、也不再丢掉结果。
    if (act === 'activate' || act === 'deactivate' || act === 'poke') {
      // 这三个都是写：GET 触发被挡在门外（2026-11-26 #22）。
      if (req.method !== 'POST') return methodNotAllowed(res, '切换心跳 / 催一下');
      if (!facade || typeof facade[act] !== 'function') {
        return { fired: false, ok: false, error: `心跳调度器不可用：${act}` };
      }
      return await facade[act]();
    }

    const s = need();
    const settings = getSettings();
    const state = await s.readBeat();
    const now = Date.now();
    const heart = heartSnapshot(state, settings, now);
    const decision = evaluateBeat(state, settings, now);
    const day = localDayKey(new Date(now));
    const phase = String(state.phase || 'awake');
    const asleep = phase === 'asleep';
    const awakeAt =
      Number(state.awakeAt) || Number(state.lastOpenAt) || Number(state.updatedAt) || now;
    return {
      enabled: !!settings.beatEnabled,
      onAt: Number(settings.beatOnAt) || 0,
      phase,
      asleep,
      awakeMinutes: Math.round(Math.max(0, now - awakeAt) / 60000),
      asleepMinutes: Math.round(state.sleepAt ? Math.max(0, now - Number(state.sleepAt)) / 60000 : 0),
      sleepHours: Number(state.sleepHours) || 0,
      // 睡着时精神会随时间自己爬（heart.spirit 已经是实时结算的那格）；
      // 早先这里读的是盘上冻住的 `state.energy`，于是面板整夜不动。
      energy: Math.round(heart.spirit * 100) / 100,
      capacity: settings.beatCapacity,
      cost: settings.beatCost,
      need: decision.need,
      lastBeatAt: state.lastBeatAt,
      silentRounds: state.silentRounds,
      decision,
      hr: Math.round(heart.hr * 10) / 10,
      baseline: Math.round(heart.baseline * 10) / 10,
      // v2 的四个源：基调 / 张力 / 冲击 / 反弹
      tension: Math.round(heart.tension * 10) / 10,
      tensionRaw: heart.tensionRaw,
      spike: Math.round(heart.spike * 10) / 10,
      rebound: Math.round(heart.rebound * 10) / 10,
      valence: Math.round(heart.valence * 10) / 10,
      moodFast: Math.round(heart.moodFast * 10) / 10,
      moodSlow: Math.round(heart.moodSlow * 10) / 10,
      spirit: Math.round(heart.spirit * 10) / 10,
      mood: heart.mood,
      label: heart.label,
      moodReason: heart.moodReason,
      trend: heart.trend,
      reason: heart.reason,
      hot: heart.hot,
      sweet: heart.sweet,
      lastOpenAt: state.lastOpenAt,
      awaitingReplySince: state.awaitingReplySince,
      todayCount: String(state.openDay || '') === day ? Number(state.openCount) || 0 : 0,
      // ── 入睡（2026-11-13：全本地）──
      // 面板要能显示「已经排了入睡」，否则她会突然消失，看起来像坏了。
      sleepingInMin: Number(state.pendingSleepAt) > 0
        ? Math.max(0, Math.round((Number(state.pendingSleepAt) - now) / 60000))
        : 0,
      pendingSleepAt: Number(state.pendingSleepAt) || 0,
      drowsyRolls: Number(state.drowsyRolls) || 0,
    };
  });

  /** 巩固体检：哪些钩子快消失但皮层里没有对应内容。 */
  route('/api/forever/orphans', async () => {    const s = need();
    const settings = getSettings();
    const now = Date.now();
    const loaded = await s.loadEpisodes();
    const docs = await s.listCortex();
    const refSet = new Set(docs.map((d) => d.rel));
    const orphans = [];
    for (const e of loaded.episodes) {
      const state = foldEpisode(e, settings, now);
      if (!state.dim || e.consolidatedAt) continue;
      const refs = Array.isArray(e.refs) ? e.refs : [];
      if (refs.length === 0) {
        orphans.push({ id: e.id, day: e.day, hook: e.hook, reason: 'no-refs' });
        continue;
      }
      const missing = refs.filter((r) => !refSet.has(r));
      if (missing.length > 0) orphans.push({ id: e.id, day: e.day, hook: e.hook, reason: 'missing-ref', missing });
    }
    return { count: orphans.length, orphans };
  });

  /**
   * L1 逐条增删改 —— 界面用的就是这三个动作。
   *
   * 全部走**行级**操作，不整篇重写。理由写在这里，因为这是这个接口存在的根本：
   * 整篇重写会让界面上的「删除一条」变成「重新提交整份文件」，
   * 中间任何一次读取过期都会静默覆盖掉别人的改动。
   *
   * 2026-11-09：钉住（`[!]`）整套删掉，`pin` 这个 action 也跟着没了。
   * 那一层现在是契约展示层 —— 整层都是边界，没有「要额外保护的那几条」。
   */
  route('/api/forever/contract', async (req, res, body) => {
    const s = need();
    const action = String(body?.action ?? 'list');
    if (action === 'list') return { items: await s.listContractItems() };
    // 非 list 全是写：只认 POST（2026-11-26 #22）。
    if (req.method !== 'POST') return methodNotAllowed(res, '改契约条目');
    // 写入类动作：契约变了就清回放（契约不进检索，但「人的边界」变了，
    // 下一轮的答案口径也该重新算 —— 全清比逐个判断哪些写入影响检索更稳）。
    const forget = (fn) => Promise.resolve(fn()).then((r) => { forgetReplays(); return r; });
    if (action === 'delete') return forget(() => s.deleteContractItem(body?.id, body?.expect));
    if (action === 'update') {
      const raw = String(body?.raw ?? '').trim();
      if (raw === '') throw new Error('内容不能为空');
      return forget(() => s.updateContractItem(body?.id, raw, body?.expect));
    }
    if (action === 'add') {
      return forget(() => s.addContractItem(body?.text, { group: body?.group ?? '' }));
    }
    throw new Error(`不认识的 action：${action}`);
  });

  /**
   * 首次向导。三个动作，按顺序走：
   *   status —— 基因/习惯是不是还空着，界面据此决定要不要显示入口
   *   run    —— 把素材投进一次性会话，让模型拆成 L0 + L1（**不落盘**）
   *   apply  —— 用户确认之后才写
   *
   * 落盘这一步在 `applyWizard` 里，L0 只有 `writeGenomeOnce` 一条路，
   * 而它只对空白文件放行 —— 「唯一一次」由 store 保证，不靠这个路由自觉。
   */
  route('/api/forever/wizard', async (_req, _res, body) => {
    const s = need();
    const action = String(body?.action ?? 'status');

    if (action === 'status') {
      const genome = await s.readGenome();
      const contract = await s.readContract();
      const hasContracts = contract
        .split(/\r?\n/)
        .some((line) => line.trim().startsWith('- '));
      const settings = getSettings();
      return {
        // 两层的「还空着吗」分开报：用户可能只差一半。
        genomeEmpty: genome.text.trim() === '',
        contractEmpty: !hasContracts,
        // 向导只在两层都空的时候出现 —— 已经写过的用户不该看见「重新拆一次」，
        // 那会诱导他把 L0 覆盖掉，而覆盖是设计上不允许的。
        needed: genome.text.trim() === '' && !hasContracts,
        selfName: String(settings?.selfName ?? ''),
        userName: String(settings?.userName ?? ''),
      };
    }

    if (action === 'run') {
      const result = await runWizard({
        getAgents: () => ctx.get?.('agents'),
        getSessionController: () => ctx.get?.('sessionController'),
        getDefaultModel: () => ctx.get?.('agentDefaultModel'),
        log: (m) => ctx.logger?.info?.(`[forever] ${m}`),
        material: String(body?.material ?? ''),
        // 带上就能在**同一个会话**里再拆一次：素材不重发，只投一句补充。
        sessionId: String(body?.sessionId ?? ''),
        note: String(body?.note ?? ''),
      });
      // **只回结果，不写盘。** 用户在界面上看、改、再点确认。
      return {
        selfName: result.selfName,
        userName: result.userName,
        genome: result.genome,
        contracts: result.contracts,
        sessionId: result.sessionId,
      };
    }

    if (action === 'apply') {
      const result = await applyWizard({
        store: s,
        payload: {
          genome: String(body?.genome ?? ''),
          contracts: String(body?.contracts ?? ''),
          selfName: body?.selfName,
          userName: body?.userName,
        },
        saveSettings,
      });
      // 首次写入 L0/L1 —— 世界变了，旧回放没有意义。
      forgetReplays();
      return result;
    }

    throw new Error(`未知的向导动作：${action}`);
  }, { write: true });

  /**
   * L0 基因层：**只读**。
   *
   * 正文是 `genome/genome.md`（2026-12-06 从 AGENTS.md 搬来），由 FOREVER
   * 每轮拼进 system prompt；插件不提供写口，改由主人直接改文件。
   */
  route('/api/forever/genome', async (_req, _res, body) => {
    const s = need();
    const action = String(body?.action ?? 'list');
    if (action === 'list') return { sections: parseSections(await s.readGenome().then((g) => g.text), { topLabel: '定位' }) };
    throw new Error('基因层只读：正文在 genome/genome.md，面板不再改写这一层');
  });

  /**
   * 打开 AGENTS.md 所在的文件夹。路径完全由宿主决定，不取任何用户输入。
   * Windows / macOS / Linux 各用各的壳；失败不抛，前端只要知道目录就够。
   */
  route('/api/forever/reveal-agents', async () => {
    const s = need();
    const dir = dirname(s.agentsPath);
    await mkdir(dir, { recursive: true });
    const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      const child = spawn(opener, [dir], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {
      /* 桌面壳不在也不该让面板报错 */
    }
    return { ok: true, dir };
  }, { write: true });

  /**
   * 打开 genome.md 所在的文件夹。和 reveal-agents 一样：路径完全由宿主决定，不取任何用户输入。
   */
  route('/api/forever/reveal-genome', async () => {
    const s = need();
    const dir = dirname(s.genomePath);
    await mkdir(dir, { recursive: true });
    const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      const child = spawn(opener, [dir], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {
      /* 桌面壳不在也不该让面板报错 */
    }
    return { ok: true, dir };
  }, { write: true });

  // ── 草稿箱：一键「存进记忆」的接住层 ────────────────────────────────
  //
  // 为什么按钮不直接写某一层：分类是判断（去重、进人物线还是皮层、写触发词），
  // 按钮做不了。这里只负责接住指针 + 意图，分层留给巩固那一刻的模型。
  route('/api/forever/inbox', async (req, _res, body, url) => {
    const settings = getSettings();
    if (req.method === 'POST') {
      const record = await captureDraft(settings, body ?? {});
      return receiptOf([record]);
    }
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    return { drafts: await listDrafts(settings, { limit }), limit };
  });

  route('/api/forever/inbox/mark', async (_req, _res, body) => {
    const marked = await markDrafts(getSettings(), body?.ids, String(body?.status ?? 'done'));
    return { marked, status: String(body?.status ?? 'done') };
  }, { write: true });

  // ── 提案：草稿 → L4 的确认层 ────────────────────────────────────
  //
  // 模型整理草稿时只产出提案，不动档案。下面两条写入路由是提案**唯一**的落盘
  // 入口，而且只有人点按钮才会走到 —— 工具面里没有 apply，模型没法自己点确定。
  route('/api/forever/proposals', async (_req, _res, _body, url) => {
    const settings = getSettings();
    const status = url.searchParams.get('status') ?? 'pending';
    const draftIds = url.searchParams.getAll('draftId');
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    return { proposals: await listProposals(settings, { limit, status, draftIds }), limit, status };
  });

  route('/api/forever/proposals/apply', async (_req, _res, body) => {
    const settings = getSettings();
    const s = need();
    const id = String(body?.id ?? '');
    const p = await getProposal(settings, id);
    if (!p) return { applied: false, error: `没有这条提案：${id || '(空)'}` };
    if ((p.status ?? 'pending') !== 'pending') {
      return { applied: false, error: `这条提案已经结过案了（${p.status}），不再重复执行` };
    }
    // 施工按动作分流：episode 改 L3 钩子、retrigger 只换触发词、
    // patch-body 只改一句、delete-doc 搬进 archive、merge 主写副搬，其余是 L4 全文。
    // 六条路都不调模型 —— 提案里的成品就是最终要写的东西，宿主照着写。
    const result =
      p.action === 'episode'
        ? await s.applyEpisodeProposal(p)
        : p.action === 'retrigger'
          ? await s.applyRetriggerProposal(p)
          : p.action === 'patch-body'
            ? await s.patchDocBody(p.rel, {
                before: p.patch?.before,
                after: p.patch?.after,
                baseUpdatedAt: p.evidence?.beforeUpdatedAt,
              })
            : p.action === 'delete-doc'
              ? await s.archiveDoc(p.rel, {
                  reason: p.evidence?.why ?? '',
                  // 版本锚（2026-11-26 #16）：删之前确认档案还是提案看到的那一版。
                  // 少了它，一篇刚被改过的档案会被一条旧提案搬走 —— 主人看到的是
                  // 「我确认的是旧内容，进去的却是新的」。
                  baseUpdatedAt: p.evidence?.beforeUpdatedAt,
                })
              : p.action === 'merge'
                ? await s.applyMergeProposal(p)
                : await s.applyDocProposal(p);
    if (!result.ok) {
      // 校验没过就整条作废，留在那儿装死比报错更坏：主人会以为自己点过的那份已经进去了。
      await settleProposal(settings, id, 'stale', {
        failReason: result.reason,
        failDetail: result.detail ?? null,
      });
      return { applied: false, error: result.detail ?? result.reason, reason: result.reason };
    }
    await settleProposal(settings, id, 'applied', {
      result: { rel: result.rel, at: Date.now(), routed: result.routed },
    });
    // 提案落盘 = 档案新增 / 删除 / 改触发词 / 改正文 / 合并，六条路全都动索引。
    // 记忆跨窗口共享，别的窗口（含 QQ 那边）手里的旧回放必须一起作废。
    forgetReplays();
    const promoted = await markDrafts(settings, p.draftIds ?? [], 'done');
    return {
      applied: true,
      proposalId: id,
      rel: result.rel,
      action: result.action,
      routed: result.routed,
      warnings: result.warnings,
      drafts: promoted,
    };
  }, { write: true });

  route('/api/forever/proposals/reject', async (_req, _res, body) => {
    const settings = getSettings();
    const id = String(body?.id ?? '');
    const p = await getProposal(settings, id);
    if (!p) return { rejected: false, error: `没有这条提案：${id || '(空)'}` };
    if ((p.status ?? 'pending') !== 'pending') {
      return { rejected: false, error: `这条提案已经结过案了（${p.status}）` };
    }
    await settleProposal(settings, id, 'rejected', { reason: String(body?.reason ?? '') });
    // 草稿不动：拒掉的是「这么整理」，不是「这件事不值得记」。
    return { rejected: true, proposalId: id, draftsKept: (p.draftIds ?? []).length };
  }, { write: true });

  // ── 技能工坊：模型提的技能提案，人点确认才写进 skills ──────────────
  //
  // 工坊不是 L5（见 lib/workshop.js 文件头）：不进注入、不衰减、不参与检索，
  // 是「提案 → 人确认 → 写入 $DSH_HOME/skills」的审稿门。
  //
  // 主人 2026-11-26 授权模型侧也能自主采纳（`forever_skill action=adopt`），
  // 但**人**也得有一条自己的通道：否则面板上只能看见一声不响多出来的技能，
  // 想看看它是什么、想否掉它，都没有入口（2026-11-26 #27）。
  route('/api/forever/workshop', async (_req, _res, _body, url) => {
    const settings = getSettings();
    const id = String(url.searchParams.get('id') ?? '').trim();
    // 带 id = 读一篇提案的全文（面板的「预览全文」）。
    if (id !== '') return await readProposal(settings, { id });
    const status = String(url.searchParams.get('status') ?? 'proposed');
    return {
      proposals: await listSkillProposals(settings, 50, { status }),
      // 已装上的技能列表：面板要能说「采纳之后它会变成哪一条」。
      skills: await listSkills(),
    };
  });

  route('/api/forever/workshop/adopt', async (_req, _res, body) => {
    // 面板点「采纳」= 人已经确认过，所以这里直接给 `confirm:true`。
    // 那个参数是给模型侧用的护栏（「我确定要写」），不该在人身上再问第二遍。
    return await adoptProposal(getSettings(), { id: body?.id, confirm: true });
  }, { write: true });

  route('/api/forever/workshop/reject', async (_req, _res, body) => {
    return await rejectProposal(getSettings(), { id: body?.id, reason: body?.reason });
  }, { write: true });

  // ── QQ 通道 ────────────────────────────────────────────────────────
  //
  // 这一组全是**动作**，所以放 POST。状态查询用 GET，面板每 2 秒拉一次。
  //
  // 门面（`qq()`）是 index.js 传进来的：routes 不该知道 NapCat 是什么、
  // WS 怎么连、二维码存在哪个文件里。它只负责「按名字叫一个动作，把结果回去」。

  const qqAction = async (name, body = {}) => {
    const facade = typeof qq === 'function' ? qq() : null;
    if (!facade || typeof facade[name] !== 'function') {
      return { ok: false, error: `QQ 通道不可用：${name}` };
    }
    try {
      return await facade[name](body);
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  };

  route('/api/forever/qq/status', async () => qqAction('status'));

  route('/api/forever/qq/install', async (_req, _res, body) => qqAction('install', body ?? {}), { write: true });

  route('/api/forever/qq/update', async (_req, _res, body) => qqAction('update', body ?? {}), { write: true });

  route('/api/forever/qq/check', async () => qqAction('checkLatest'));

  route('/api/forever/qq/start', async () => qqAction('start', {}), { write: true });

  route('/api/forever/qq/stop', async () => qqAction('stop', {}), { write: true });

  route('/api/forever/qq/restart', async () => qqAction('restart', {}), { write: true });

  route('/api/forever/qq/apply', async () => qqAction('applyConfigs'), { write: true });

  route('/api/forever/qq/qrcode', async () => qqAction('qrcode'));

  route('/api/forever/qq/logs', async () => qqAction('logs'));

  /**
   * 手动跑一次周期性整理。
   *
   * 自动那条按时钟走（每小时看一次够不够 N 天）；这个是给「我现在就想看看
   * 它整理出来长什么样」用的 —— 第一次开这个功能前，人总得先看一眼产出。
   */
  route('/api/forever/qq/tidy', async () => qqAction('tidyNow'), { write: true });

  /**
   * 把 QQ 通道绑到某个会话上。
   *
   * 为什么要显式绑：快回是「往一个会话里投消息、读它的日志」，
   * 所以必须有一个**确定的会话**。自动挑一个是错的 —— 挑中哪个会话，
   * 就等于她的回复从哪个上下文里长出来，那该由人决定。
   *
   * 面板把自己的 sessionId 传上来，这里只做校验和落盘。
   */
  route('/api/forever/qq/bind', async (_req, _res, body) => {
    const id = String(body?.sessionId ?? '').trim();
    if (!id) return { ok: false, error: '缺少 sessionId' };
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return { ok: false, error: `sessionId 格式不对：${id}` };
    await saveSettings({ qqSessionId: id });
    return { ok: true, sessionId: id };
  });

  /** 离线手写体（海马体暗房底片用）：固定白名单文件，避免把 14MB 字体内联进 client.js。 */
  let lxgwFontBuf = null;
  route('/api/forever/assets/lxgw-wenkai.ttf', async (_req, res) => {
    try {
      if (!lxgwFontBuf) {
        lxgwFontBuf = await readFile(join(HEALTH_PLUGIN_ROOT, 'assets', 'fonts', 'LXGWWenKai-Regular.ttf'));
      }
      res.writeHead(200, {
        'Content-Type': 'font/ttf',
        'Content-Length': lxgwFontBuf.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      res.end(lxgwFontBuf);
    } catch {
      json(res, 404, { ok: false, error: 'font not found' });
    }
    return null;
  });

  /** 一次释放全部路由。 */  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch {
        /* 单条释放失败不影响其他 */
      }
    }
  };
}
