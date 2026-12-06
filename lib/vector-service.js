/**
 * 向量服务门面：把 provider、索引、同步三件事收在一个对象里。
 *
 * ── 为什么要有这一层 ──
 *
 * index.js（宿主）、routes.js（面板/HTTP）、tools.js（forever_search）三方都要用向量，
 * 但它们该看到的只有：开没开、能不能用、同步、查。把 provider 的构造
 * 和索引的脏检测藏在里面，三处调用点就不用各写一遍「settings 变了要重建」。
 *
 * ── 延迟加载 ──
 *
 * 这个文件本身会在插件启动时被 import（它只是一层壳，几 KB、不碰 IO）。
 * 真正干活的 vector-provider / vector-index 用**动态 import**，第一次用到才加载。
 * 于是「关掉向量」的保证是：一行 embedding 代码进过进程、发过一个请求、读过一个索引文件。
 *
 * ── 关键约定 ──
 *
 * 任何方法都**不抛错**。向量是旁路：它坏了，调用方必须能像它不存在一样继续跑。
 * 错误以 `{ ok:false, detail }` 返回，由面板展示、由日志记录，不进检索主流程。
 */

/**
 * provider 的缓存键（单独导出，给回归测试钉住「漏字段」这类 bug）。
 *
 * 凡是被 `createProvider(settings)` 抓进闭包、之后不再重新读取的设置，
 * 都必须出现在这里；否则设置页改完要重启 DSH 才生效。
 */
export function providerKeyOf(s = {}) {
  return [
    s.vectorProvider,
    s.vectorBaseUrl,
    s.vectorApiKey,
    s.vectorModel,
    s.vectorModelDir,
    s.vectorIdleMinutes,
    s.vectorLocalVariant,
  ].join('\u0001');
}

export function createVectorService({ getSettings, getDataDir, log = () => {} }) {
  let provider = null;
  /** provider 是按哪套设置建的。设置一改（换了模型/地址）就得重建。 */
  let providerKey = '';

  /**
   * provider 的缓存键：**凡是会进 provider 闭包的设置都得在这**。
   *
   * ★ 2026-11-28 复核修：以前漏了 `vectorIdleMinutes` / `vectorLocalVariant`。
   * `createProvider(settings)` 把 settings 对象整个抓进闭包，`idleSecOf()` 以后
   * 一直读那份快照。设置页把休眠从 10 改成 0 / 5 时，`saveSettings` 虽然停了旧
   * Python 进程，但 providerKey 没变 → `providerOf()` 把旧 provider 还回来 →
   * 下次唤醒仍用旧的分钟数，**直到重启 DSH 才生效**。
   */
  function settings() {
    try {
      return getSettings() ?? {};
    } catch {
      return {};
    }
  }

  function enabled() {
    return settings().vectorEnabled === true;
  }

  /** 惰性建 provider；只有设置里那几个影响连接 / 进程生命周期的字段变了才重建。 */
  async function providerOf() {
    const { createProvider } = await import('./vector-provider.js');
    const s = settings();
    const key = providerKeyOf(s);
    if (provider && key === providerKey) return provider;
    provider = createProvider(s, { dataDir: getDataDir(), log });
    providerKey = key;
    return provider;
  }

  async function indexOf() {
    return import('./vector-index.js');
  }

  /**
   * 面板要的一眼状态。关着的时候也要返回得上 —— 不然设置页没法画「未启用」。
   */
  async function status(force = false) {
    const s = settings();
    if (!s.vectorEnabled) {
      return { enabled: false, provider: { state: 'off', detail: '未启用' }, index: { built: false, total: 0 } };
    }
    let p;
    try {
      p = await (await providerOf()).status(force);
    } catch (err) {
      p = { state: 'error', detail: String(err?.message ?? err) };
    }
    let index = { built: false, total: 0, l4: 0, l3: 0, dim: 0, updatedAt: 0 };
    try {
      const mod = await indexOf();
      index = await mod.stats(getDataDir());
    } catch {
      /* 索引坏了不影响 provider 状态 */
    }
    return { enabled: true, provider: p, index };
  }

  /**
   * 同步索引。`source` 是 `{ docs, episodes }`，没传就现从 store 拉。
   * 返回 `{ ok, added, total, ... }`；没开或没就绪时返回 `{ ok:false, skipped:true }`。
   */
  async function sync(source = null, store = null) {
    const s = settings();
    if (!s.vectorEnabled) return { ok: false, skipped: true, detail: '未启用' };
    const p = await providerOf();
    // 先问一句「睡着没有」——**只读**，不唤醒。`standby` 允许继续往下：
    // 真有条目要重嵌时，`syncIndex` 只在 dirty > 0 时才调 `embed()`，
    // 那一步才唤醒模型。索引本来就是最新的时候，一次同步不该白吃 875MB。
    const st = await p.status();
    if (st.state === 'off' || st.state === 'absent' || st.state === 'error') {
      return { ok: false, skipped: true, detail: st.detail || st.state };
    }
    try {
      let docs = source?.docs;
      let episodes = source?.episodes;
      if (!docs && store) docs = await store.listCortex({ withBody: true });
      if (!episodes && store && s.vectorL3 !== false) {
        const loaded = await store.loadEpisodes();
        // 只嵌「还算数」的钩子：废区（日记/近况老条目）、已收工、当下过期的一条都不进索引。
        // 不筛的话它们会在语义通道里复活 —— 字面检索明明已经把它们挡掉了。
        const { isLive } = await import('./zones.js');
        const now = Date.now();
        episodes = (loaded?.episodes ?? []).filter((e) => isLive(e, now));
      }
      const mod = await indexOf();
      // 模型名变了要让 manifest 跟着变 —— 索引是按模型算的，换模型等于换了一把尺子。
      // 本地还带精度后缀（`bge-m3:int8` / `bge-m3:fp32`）：同一条文本在两档下
      // 向量不一样，混着用「语义最近」就是随机数。
      const r = await mod.syncIndex(getDataDir(), { docs: docs ?? [], episodes: episodes ?? [] }, p, {
        model: p.modelTag ? p.modelTag() : s.vectorModel || st.model || '',
        log,
      });
      log(`向量索引同步：${r.total} 条（新嵌 ${r.added}，移除 ${r.removed}）`);
      return { ok: true, ...r };
    } catch (err) {
      const detail = String(err?.message ?? err);
      log(`向量索引同步失败：${detail}`);
      return { ok: false, detail };
    }
  }

  /**
   * 用一段文本找语义最近的几篇档案。返回 `[{ rel, score }]`（rel 不带前缀）。
   * 没开 / 没就绪 / 没索引都返回空数组，调用方不需要判断。
   */
  async function searchL4(text, k = 20) {
    const s = settings();
    if (!s.vectorEnabled) return [];
    const p = await providerOf();
    // 先看索引、再唤醒模型：没索引时不该为了一次注定空的查询把睡着的模型叫醒。
    const mod = await indexOf();
    const idx = await mod.loadIndex(getDataDir());
    if (!idx.manifest || idx.byId.size === 0) return [];
    try {
      // embed() 内部走 ready()：真检索就要模型，冷启动这几秒是必要代价。
      const { vectors } = await p.embed([text]);
      const hits = mod.query(getDataDir(), vectors[0], { kind: 'l4', k });
      return hits.map((h) => ({ rel: String(h.id).replace(/^l4:/, ''), score: h.score }));
    } catch (err) {
      log(`语义查询失败：${String(err?.message ?? err)}`);
      return [];
    }
  }

  /** L3：拿最近的两三条钩子。给预取用。 */
  async function searchL3(text, k = 3) {
    const s = settings();
    if (!s.vectorEnabled || s.vectorL3 === false) return [];
    const p = await providerOf();
    const mod = await indexOf();
    const idx = await mod.loadIndex(getDataDir());
    if (!idx.manifest || idx.byId.size === 0) return [];
    try {
      const { vectors } = await p.embed([text]);
      const hits = mod.query(getDataDir(), vectors[0], { kind: 'l3', k });
      return hits.map((h) => ({ id: String(h.id).replace(/^l3:/, ''), score: h.score }));
    } catch {
      return [];
    }
  }

  /**
   * 给混合检索用的「把文本变向量」。失败就抛 —— 和 searchL4 不同，
   * 这里调用方（hybridSearchDocs）自己会 catch 并退回首轮字面结果。
   */
  async function embed(texts) {
    const p = await providerOf();
    // 不再用 status() 当门：它现在返回 standby 也不拉起进程。真正要不要叫醒，
    // 由 provider.embed() 里的 ready() 决定 —— 这里只负责把错误抛给调用方。
    return p.embed(texts);
  }

  /** 设置页的「检查连接」。强制刷新缓存。 */
  async function probe() {
    const s = settings();
    if (!s.vectorEnabled) return { state: 'off', detail: '未启用' };
    return (await providerOf()).status(true);
  }

  return { enabled, status, sync, searchL4, searchL3, probe, embed };
}