/**
 * 遗忘曲线。全部是纯函数 —— 不碰存储、不碰 LLM、不花 token。
 *
 * 仿生依据：Ebbinghaus 遗忘曲线 + 间隔重复。同一条记忆，越难被想起时被想起，
 * 之后记得越牢（spacing effect 的「desirable difficulty」）。
 *
 * ⚠ **2026-11-09 起，这一层的实际作用范围收窄了。** 它仍然算 R / strength / dim，
 * 但 `injectable()` 已经不看 dim —— 谁能进注入只看「哪个区 + 活了几天」。
 * 现在真正受它影响的只有三处：`forever_stats` 的计数、孤儿体检、心跳挑素材。
 * 别再把「加固」当成「能多活一天」的机制来理解。
 */

export const DAY = 24 * 60 * 60 * 1000;

/** 基础强度（天）。半衰期：强度 = 这个值时不提也不碰，约 14 天后可检索度降到 1/e。 */
export const S0 = 14;

/**
 * 强度：被想起一次就记牢一点。
 * @param {number} hits 累计命中次数
 * @param {number} [s0] 基础强度
 */
export function strengthOf(hits, s0 = S0) {
  return s0 * Math.pow(1 + Math.max(0, hits), 1.2);
}

/**
 * 可检索度 0..1。R=1 刚想起来，R→0 快忘了。
 * @param {number} lastTouchedAt 毫秒
 * @param {number} strength 强度（天）
 * @param {number} [now]
 */
export function retrievability(lastTouchedAt, strength, now = Date.now()) {
  const days = Math.max(0, (now - lastTouchedAt) / DAY);
  return Math.exp(-days / Math.max(0.5, strength));
}

/**
 * 命中后提升强度。越难想起来的事，被强行想起后记牢最多。
 * @param {number} strength 当前强度
 * @param {number} r 命中前的可检索度
 * @param {number} hits 命中次数
 * @param {number} [boost] 系数，默认 0.8
 */
export function boostStrength(strength, r, hits, boost = 0.8) {
  return strength * (1 + boost * (1 - r) * (1 + Math.log1p(Math.max(0, hits)) / 8));
}

/**
 * 一条情景钩子当前的运行状态。`raw` 是磁盘上的原始条目（可能被再巩固覆盖过多次）。
 *
 * 再巩固不是「修改原条目」，而是**追加一个新版本**：`version` +1、`supersedes` 指旧的。
 * 折叠时按 id 归并取 version 最大的那条，旧版本留在文件里 —— 那是记忆的重写痕迹。
 *
 * ── 分区看 zones.js，这里只管「牢不牢」──
 *
 * 2026-11-09 之前这里按 `track`（event / person / milestone）解释三条轴，
 * 现在那三条已经并进两区（当下 / 余温，2026-11-15 起）。`track` 只为读老数据保留，
 * **新写入一律走 zone**，别再往这里加轴。
 *
 * ── 不可淡（sticky）──
 *
 * 誓言、关系本身这类东西，按遗忘曲线走会淡掉，但那不对。
 * `sticky: true` 的条目不参与遗忘，永不 dim。
 *
 * 它不是「钉在 L1」的替代品 —— L1 记的是**行为模式**，誓言不是行为模式。
 * 它仍然是一条「关于人的记忆」，只是这条不会被忘掉。分组规则不破。
 */
export function foldEpisode(raw, settings, now = Date.now()) {
  const hits = Number(raw.hits) || 0;
  const strength = Number(raw.strength) || strengthOf(hits, settings.l3HalfLifeDays ?? S0);
  const lastTouchedAt = Number(raw.lastTouchedAt) || Number(raw.at) || now;
  const track = raw.track === 'person' ? 'person' : raw.track === 'milestone' ? 'milestone' : 'event';
  const sticky = raw.sticky === true;
  /**
   * 开合。缺省算「开着」—— 老条目没有这个字段，不该被当成收工了。
   * 这条只影响**注入露不露面**，不影响遗忘：收工的事照样按曲线淡。
   */
  const open = raw.open !== false;
  /**
   * 里程碑的强度系数（**只为读 2026-11-06 之前的旧数据**）。
   *
   * 旧 `track=milestone` 的条目当年按慢 4 倍的曲线存过。新数据已经没有这个分类
   * （里程碑并进余温了），所以这条分支只会对老条目生效，不会再生效于新写入。
   */
  const decayMul = track === 'milestone' ? 4 : 1;
  // sticky 的条目不参与遗忘：可检索度恒为 1。人会忘记「上周三吃了什么」，
  // 不会忘记「我对谁许过什么」—— 遗忘曲线本来就该有例外。
  const r = sticky ? 1 : retrievability(lastTouchedAt, strength * decayMul, now);
  const fadeThreshold = Number(settings.l3FadeThreshold) || 0.12;
  return {
    strength,
    hits,
    lastTouchedAt,
    track,
    sticky,
    open,
    closedAt: Number(raw.closedAt) || 0,
    retrievability: r,
    /**
     * 低于阈值 = 已淡化。**内容不删**，只是不再被主动想起。sticky 永不淡化。
     *
     * ⚠ 2026-11-09 起 `dim` **不再决定谁能进注入**（`injectable()` 只看区和寿命）。
     * 它现在只喂三处：`forever_stats` 的计数、孤儿体检、心跳挑素材时的过滤。
     * 换句话说：搜得越勤，这条在面板上显得越新，但不会因此多活一天。
     */
    dim: !sticky && r < fadeThreshold,
    /** 距上次触碰的天数，给人看的。 */
    daysSince: Math.max(0, Math.round((now - lastTouchedAt) / DAY)),
  };
}

/**
 * 定期体检：哪些钩子快消失了、但皮层里找不到对应内容。
 *
 * 这是「遗忘是体检，不是删除」的落地。一条 L3 淡掉本身是正常的（巩固完成、毕业），
 * 但如果它淡了而 refs 指向的东西根本不存在或从未被提炼，那是真的丢了 —— 应该报警。
 *
 * @param {Array<{id:string, refs:string[], consolidatedAt?:number, state:{dim:boolean}}>} episodes
 * @param {(ref:string)=>boolean} exists 判断一个 ref 在皮层里还在不在
 */
export function findOrphans(episodes, exists) {
  const out = [];
  for (const ep of episodes) {
    if (!ep.state?.dim) continue;
    if (ep.consolidatedAt) continue;
    const refs = Array.isArray(ep.refs) ? ep.refs : [];
    if (refs.length === 0) {
      out.push({ id: ep.id, reason: 'no-refs' });
      continue;
    }
    const missing = refs.filter((r) => !exists(r));
    if (missing.length > 0) out.push({ id: ep.id, reason: 'missing-ref', missing });
  }
  return out;
}

/** 强度 → 给 UI 的一行字。手算出来的东西比「还剩 37%」更好读。 */
export function describeStrength(state, t) {
  const day = t?.('l3.day') ?? 'd';
  if (state.dim) return t?.('l3.dim') ?? 'faded';
  return `${Math.round(state.retrievability * 100)}% · ${state.daysSince} ${day}`;
}
