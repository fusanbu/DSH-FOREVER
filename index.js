/**
 * dsh-forever —— 宿主半侧。
 *
 * 仿生五层记忆：
 *   L0 基因   genome/genome.md（FOREVER 自己的）  只读；插件拼进 system，模型没有写口
 *   L1 契约   semantic/USER.md                  每轮注入、有预算
 *   L2 白质   index/triggers.json               由 L4 frontmatter 聚合，不手写
 *   L3 海马体 episodic/*.jsonl                  不进注入、会褪色
 *   L4 皮层   cortex/<bucket>/*.md              永不注入、永不衰减
 *
 * 设计里最重要的一条：**单一写者**。
 *   L0 只有主人能改（插件、面板、模型工具都没有写 L0 的路径；工具层还有一道
 *      genome-guard 兜住通用写文件工具）
 *   L1 由模型写（forever_contract）
 *   L2 只由宿主从 L4 聚合，任何一方都不许手写
 *   L3 只由编码过程追加（forever_encode / 再巩固）
 *   L4 由巩固过程建（forever_consolidate）
 *
 * 零依赖：不 import zod。profile 的 node_modules 里没有它，
 * import 失败会让整个 DSH 起不来。
 */
import { ForeverStore, genomeMissingState, GENOME_MISSING_NOTICE } from './lib/store.js';
import { DEFAULT_SETTINGS, THEMES, CORE_STYLES, dataDirOf } from './lib/model.js';
import {
  settingsPathOf,
  loadSettingsChain,
  writeSettingsFiles,
  migrateDataDir,
} from './lib/settings-home.js';
import { buildTools } from './lib/tools.js';
import { resolveGenomeGuard } from './lib/genome-guard.js';
import { renderContractLayer, renderRoutes, renderPersonTrack, lastDrop } from './lib/prompt.js';
import { appendInject } from './lib/usage.js';
// 做梦的排期与报告：宿主只算「到点没有」，不调模型（见 lib/dream-schedule.js 头注）。
import { dreamDueAt, renderDreamNudge } from './lib/dream-schedule.js';
import { lastDreamAt } from './lib/dream-report.js';
import { ALWAYS_ON, createToolGate } from './lib/tool-gate.js';
import { inboxCount } from './lib/inbox.js';
import { prefetchHits, renderPrefetch } from './lib/prefetch.js';
import { renderWriteContract, namesOf } from './lib/contract.js';
import { foldEpisode } from './lib/decay.js';
import { registerRoutes } from './lib/routes.js';
import { createVectorService } from './lib/vector-service.js';
import { createVectorModels } from './lib/vector-models.js';
import { SearchLedger } from './lib/budget.js';
import { LocalChannel, HeartbeatRouter } from './lib/channel.js';
import { OneBotChannel } from './lib/channel-onebot.js';
import { NapCatManager } from './lib/napcat.js';
import { ConversationBridge } from './lib/conversation.js';
import { RoomKeeper, ensureDir, localDayKey } from './lib/room.js';
import { heartSnapshot, pulse, settleReply, settleAwaiting, settleSources, bumpMoodOnly, classifyText, openChance, composeImpulse, renderSelfState, formatDuration, shouldRebound } from './lib/heart.js';
import { evaluateBeat, pickTopic, spendEnergy, pickImpulseTopic, currentAwakeEnergy, sleepEnergy, asleepEnergy, planWakeAt, wakeDue, settleWake, shouldAskSleep, rollDrowsySleep, sleepHoursFor, planGoodnightSleep, renewGoodnightSleep, pendingSleepDue, isGoodnight, isAwakeIntent, scanGoodnight, outgoingDigest } from './lib/heartbeat.js';
import { proactiveTurn, privateTurn } from './lib/outreach.js';
import { TurnGuard } from './lib/turn-guard.js';
import { stopLocalServer } from './lib/vector-local.js';
import { shapeEpisode } from './lib/fuzz.js';
import { downloadImages, admitImages, mediaUsage } from './lib/media.js';
import { InboundDebouncer } from './lib/chatty.js';
import { makeSessionSlots } from './lib/session-slots.js';
import { join, basename } from 'node:path';
import { existsSync } from 'node:fs';

export const name = 'dsh-forever';

/**
 * `connection` 不写进 inject —— 它是可选服务，缺了应该走本地栅栏兜底，而不是让插件起不来。
 * `storageDomain` 也不用：FOREVER 的数据是自己的目录结构，不需要宿主托管。
 */
export const inject = ['tools', 'systemPrompt', 'webServer'];

/** 实际生效的设置。 */
let settings = { ...DEFAULT_SETTINGS };

/**
 * 白名单清洗。UI 与工具都可能传来任意字段，
 * 一个都不该直接落进内存 —— 尤其 `dataDir` 一改就是整个存储搬家。
 */
export function sanitizePatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  const int = (v, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  if (patch.contractBudget !== undefined) out.contractBudget = int(patch.contractBudget, 200, 20000);
  // 自称与称呼：只进示范句，不定义人格。
  // 剥花括号是**硬要求** —— 宿主会解析系统提示里的 `{{变量}}`，
  // 名字里混进一个 `{{model}}` 就能让整次装配直接抛错。
  for (const key of ['selfName', 'userName']) {
    if (patch[key] === undefined) continue;
    out[key] = String(patch[key] ?? '')
      .replace(/[{}]/g, '')
      .trim()
      .slice(0, 24);
  }
  if (patch.l2Budget !== undefined) out.l2Budget = int(patch.l2Budget, 200, 20000);
  if (patch.l2WordsPerDoc !== undefined) out.l2WordsPerDoc = int(patch.l2WordsPerDoc, 1, 20);
  if (typeof patch.writeContract === 'boolean') out.writeContract = patch.writeContract;
  // 检索回执里的「写入提示」开关。默认开，嫌啰嗦可以关；关掉不影响检索本身。
  if (typeof patch.searchHints === 'boolean') out.searchHints = patch.searchHints;
  // ── 语义召回（向量）──
  // 这几条**必须进白名单**：UI 保存和启动读文件都走这里，漏一条等于开关点不上
  // （2026-11-08 踩过：开关在设置页显示为开，实际一直被清回默认）。
  if (typeof patch.vectorEnabled === 'boolean') out.vectorEnabled = patch.vectorEnabled;
  if (patch.vectorProvider !== undefined) {
    const kind = String(patch.vectorProvider ?? '').trim();
    out.vectorProvider = ['local', 'auto', 'ollama', 'openai'].includes(kind) ? kind : 'auto';
  }
  for (const key of ['vectorBaseUrl', 'vectorApiKey', 'vectorModel', 'vectorModelDir']) {
    if (patch[key] !== undefined) out[key] = String(patch[key] ?? '').trim().slice(0, 300);
  }
  if (typeof patch.vectorAutoSync === 'boolean') out.vectorAutoSync = patch.vectorAutoSync;
  if (typeof patch.vectorL3 === 'boolean') out.vectorL3 = patch.vectorL3;
  if (patch.vectorPool !== undefined) out.vectorPool = int(patch.vectorPool, 5, 100);
  // 2026-11-28 第 5 批：本地进程的生命周期开关。**必须进白名单** ——
  // 漏了就会被 sanitizePatch 静默抹掉（和 11-26 那七条同一个坑）。
  if (patch.vectorLocalVariant !== undefined) {
    const variant = String(patch.vectorLocalVariant ?? '').trim().toLowerCase();
    out.vectorLocalVariant = variant === 'fp32' ? 'fp32' : 'int8';
  }
  if (patch.vectorIdleMinutes !== undefined) {
    out.vectorIdleMinutes = int(patch.vectorIdleMinutes, 0, 120);
  }
  if (patch.l3HalfLifeDays !== undefined) out.l3HalfLifeDays = int(patch.l3HalfLifeDays, 1, 365);
  if (patch.l3Boost !== undefined) {
    const n = Number(patch.l3Boost);
    if (Number.isFinite(n)) out.l3Boost = Math.min(3, Math.max(0, n));
  }
  if (patch.l3FadeThreshold !== undefined) {
    const n = Number(patch.l3FadeThreshold);
    if (Number.isFinite(n)) out.l3FadeThreshold = Math.min(0.9, Math.max(0.01, n));
  }
  if (patch.beatEnabled !== undefined) out.beatEnabled = patch.beatEnabled === true;
  if (patch.beatModelVersion !== undefined) out.beatModelVersion = int(patch.beatModelVersion, 0, 99);
  if (patch.beatCapacity !== undefined) out.beatCapacity = int(patch.beatCapacity, 1, 100);
  if (patch.beatRecoverMinutes !== undefined) out.beatRecoverMinutes = int(patch.beatRecoverMinutes, 1, 1440);
  if (patch.beatCost !== undefined) out.beatCost = int(patch.beatCost, 1, 100);
  if (patch.beatNoReplyPenalty !== undefined) {
    const n = Number(patch.beatNoReplyPenalty);
    if (Number.isFinite(n)) out.beatNoReplyPenalty = Math.min(1, Math.max(0.05, n));
  }
  if (patch.beatSilentRounds !== undefined) out.beatSilentRounds = int(patch.beatSilentRounds, 1, 20);
  // ── 2026-11-26 补齐：这七条以前**根本没进白名单** ──
  //
  // 后果不是「点了没反应」那么轻：`settings` 每次落盘、每次重启读回都要过一遍
  // `sanitizePatch`，漏掉的字段会被**静默抹掉**。面板上勾了「记忆模糊」、关掉
  // 「认狠话」，存完再重启就变回默认值 —— 而且没有任何一行日志说它被丢了。
  if (typeof patch.fuzzEnabled === 'boolean') out.fuzzEnabled = patch.fuzzEnabled;
  if (typeof patch.beatStrongNegative === 'boolean') out.beatStrongNegative = patch.beatStrongNegative;
  if (patch.beatSleepAskPresentMin !== undefined) {
    const n = int(patch.beatSleepAskPresentMin, 1, 1440);
    if (n !== undefined) out.beatSleepAskPresentMin = n;
  }
  if (patch.personBudget !== undefined) {
    const n = int(patch.personBudget, 100, 10000);
    if (n !== undefined) out.personBudget = n;
  }
  // 睡觉时长（小时）：0.5~24，留一位小数。它是**默认值**，工具参数可以临时覆盖。
  if (patch.beatSleepHours !== undefined) {
    const n = Number(patch.beatSleepHours);
    if (Number.isFinite(n)) out.beatSleepHours = Math.round(Math.min(24, Math.max(0.5, n)) * 10) / 10;
  }
  // 预取（每轮开头贴「可能相关」的那一小段）。默认开；关掉只影响预取，不影响检索。
  if (typeof patch.prefetchEnabled === 'boolean') out.prefetchEnabled = patch.prefetchEnabled;
  // 下面三条已经没有读者，但**老设置文件里有**：不放进白名单，主人改过的值
  // 会在下一次读盘时凭空消失，面板上看起来像「自己变回去了」。
  if (patch.beatSleepAskCooldownMin !== undefined) {
    const n = int(patch.beatSleepAskCooldownMin, 1, 1440);
    if (n !== undefined) out.beatSleepAskCooldownMin = n;
  }
  if (patch.personFreshDays !== undefined) {
    const n = int(patch.personFreshDays, 1, 365);
    if (n !== undefined) out.personFreshDays = n;
  }
  if (patch.personMaxItems !== undefined) {
    const n = int(patch.personMaxItems, 1, 50);
    if (n !== undefined) out.personMaxItems = n;
  }
  // 做梦：默认关。开了之后按 dreamEveryDays 天一次、过了 dreamAtHour 点才提醒。
  // **宿主只提醒不做梦** —— 梦发生在模型的回合里，产出是提案（见 lib/dream-schedule.js）。
  if (patch.dreamEnabled !== undefined) out.dreamEnabled = patch.dreamEnabled === true;
  if (patch.dreamEveryDays !== undefined) out.dreamEveryDays = int(patch.dreamEveryDays, 1, 90);
  if (patch.dreamAtHour !== undefined) out.dreamAtHour = int(patch.dreamAtHour, 0, 23);
  if (patch.beatOnAt !== undefined) {
    const n = Number(patch.beatOnAt);
    // 0 = 没开；正数 = 打开那一刻。未来时间戳不可信，直接夹到现在。
    out.beatOnAt = Number.isFinite(n) && n > 0 ? Math.min(Date.now(), Math.round(n)) : 0;
  }
  if (typeof patch.beatRequireFull === 'boolean') out.beatRequireFull = patch.beatRequireFull;
  if (patch.beatDrainPerHour !== undefined) {
    const n = Number(patch.beatDrainPerHour);
    if (Number.isFinite(n)) out.beatDrainPerHour = Math.round(Math.min(48, Math.max(0.1, n)) * 100) / 100;
  }
  if (patch.beatSleepPerHour !== undefined) {
    const n = Number(patch.beatSleepPerHour);
    if (Number.isFinite(n)) out.beatSleepPerHour = Math.round(Math.min(100, Math.max(0.1, n)) * 100) / 100;
  }
  if (patch.beatMinGapMinutes !== undefined) {
    out.beatMinGapMinutes = int(patch.beatMinGapMinutes, 1, 1440);
  }
  if (patch.beatDrowsyBelow !== undefined) {
    out.beatDrowsyBelow = int(patch.beatDrowsyBelow, 0, 100);
  }
  if (patch.beatDshActiveMinutes !== undefined) {
    out.beatDshActiveMinutes = int(patch.beatDshActiveMinutes, 1, 1440);
  }
  // 检索预算与分档。searchRoundCap 允许 0（= 不限次数），其余三项不许。
  if (patch.searchRoundCap !== undefined) out.searchRoundCap = int(patch.searchRoundCap, 0, 50);
  if (patch.searchScoreLow !== undefined) out.searchScoreLow = int(patch.searchScoreLow, 1, 200);
  if (patch.searchScoreMid !== undefined) out.searchScoreMid = int(patch.searchScoreMid, 1, 200);
  if (patch.searchMediumCap !== undefined) out.searchMediumCap = int(patch.searchMediumCap, 0, 50);
  if (Array.isArray(patch.beatQuiet) && patch.beatQuiet.length === 2) {
    const a = int(patch.beatQuiet[0], 0, 23);
    const b = int(patch.beatQuiet[1], 0, 23);
    if (a !== undefined && b !== undefined) out.beatQuiet = [a, b];
  }
  // dataDir 允许改，但必须是绝对路径或 ~/ 开头 —— 否则存储位置会跟着 cwd 漂
  if (typeof patch.dataDir === 'string') {
    const value = patch.dataDir.trim();
    if (value === '' || value === '~' || value.startsWith('~/') ||
      value.startsWith('~\\') || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('/')) {
      out.dataDir = value;
    }
  }
  // 主题白名单：只认这几套。写错的 id 会让面板落到没有变量的空壳上，
  // 那时整页都是透明底黑字，看起来像插件坏了。
  if (typeof patch.theme === 'string' && THEMES.includes(patch.theme)) {
    out.theme = patch.theme;
  }
  // 启动键款式白名单。理由同上：写错的 id 会让核心按钮落到没有样式的裸 div。
  if (typeof patch.coreStyle === 'string' && CORE_STYLES.includes(patch.coreStyle)) {
    out.coreStyle = patch.coreStyle;
  }
  // ── QQ 通道 ──
  if (typeof patch.qqEnabled === 'boolean') out.qqEnabled = patch.qqEnabled;
  if (typeof patch.qqAutoStart === 'boolean') out.qqAutoStart = patch.qqAutoStart;
  // ── 抽屉里那五张「还没接入」的卡片各自的开关（2026-11-10）──
  //
  // 它们现在**没有任何实现去读**，纯粹是「把用户的意愿先记下来」：
  // 等微信/电话/抖音/B站/钱包真的接入那天，「他当初想不想要这一类」
  // 这件事已经在设置里了，不用再问他一遍。
  //
  // 为什么不做成嵌套对象 `itemEnabled: {...}`：`sanitizePatch` 是逐字段白名单，
  // 嵌套要多写一层校验；五个扁平布尔键更直白，也不容易漏。
  for (const key of ['itemEnabledWechat', 'itemEnabledPhone', 'itemEnabledDouyin', 'itemEnabledBili', 'itemEnabledWallet']) {
    if (typeof patch[key] === 'boolean') out[key] = patch[key];
  }
  // 看图开关。默认关 —— 这是唯一一个每张图都自动花钱的开关。
  if (typeof patch.qqImageVision === 'boolean') out.qqImageVision = patch.qqImageVision;
  if (typeof patch.qqAutoReply === 'boolean') out.qqAutoReply = patch.qqAutoReply;
  if (typeof patch.qqInstallDir === 'string') {
    // 跟 dataDir 同一套判据：只收绝对路径或 ~/ 开头，否则存储位置会跟着 cwd 漂。
    const value = patch.qqInstallDir.trim();
    if (
      value === '' ||
      value === '~' ||
      value.startsWith('~/') ||
      value.startsWith('~\\') ||
      /^[a-zA-Z]:[\\/]/.test(value) ||
      value.startsWith('/')
    ) {
      out.qqInstallDir = value;
    }
  }
  if (typeof patch.qqUin === 'string') {
    const value = patch.qqUin.trim();
    // 空串合法（= 靠扫码登录）；非空必须是纯数字，否则 -q 参数会被塞进奇怪的东西
    if (value === '' || /^\d{5,12}$/.test(value)) out.qqUin = value;
  }
  if (patch.qqPort !== undefined) {
    // 越界**丢掉**，不像别的数值字段那样夹到边界。
    // 夹边界会得到一个「合法但不正确」的端口，然后 WS 连不上、日志里只说连不上 ——
    // 不如让设置保持原值，面板上那条「端口不合法」的提示才有意义。
    const n = Number(patch.qqPort);
    if (Number.isFinite(n) && Number.isInteger(n) && n >= 1024 && n <= 65535) out.qqPort = n;
  }
  if (typeof patch.qqToken === 'string') {
    const value = patch.qqToken.trim();
    // 只许字母数字：它会被写进 NapCat 的 JSON 配置与 Authorization 头
    if (value === '' || /^[A-Za-z0-9_-]{8,64}$/.test(value)) out.qqToken = value;
  }
  if (Array.isArray(patch.qqAllowList)) {
    out.qqAllowList = patch.qqAllowList
      .map((v) => String(v).trim())
      .filter((v) => /^\d{5,12}$/.test(v))
      .slice(0, 20);
  }
  // QQ 通道固定用的那个会话 id。由插件自己写，不让 UI 改 ——
  // 改错了等于「她突然对着一片空白说话」，而且没有任何报错。
  if (typeof patch.qqSessionId === 'string') {
    const value = patch.qqSessionId.trim();
    if (value === '' || /^[A-Za-z0-9_-]{8,64}$/.test(value)) out.qqSessionId = value;
  }
  // 独处室：心跳做「说不说」决定用的私有会话。跟 QQ 会话同一套 id 判据。
  if (typeof patch.beatPrivateSessionId === 'string') {
    const value = patch.beatPrivateSessionId.trim();
    if (value === '' || /^[A-Za-z0-9_-]{8,64}$/.test(value)) out.beatPrivateSessionId = value;
  }
  // QQ 工作区路径。跟 dataDir / qqInstallDir 同一套判据：只收绝对路径或 ~/ 开头。
  if (typeof patch.qqWorkspacePath === 'string') {
    const value = patch.qqWorkspacePath.trim();
    if (
      value === '' ||
      value === '~' ||
      value.startsWith('~/') ||
      value.startsWith('~\\') ||
      /^[a-zA-Z]:[\\/]/.test(value) ||
      value.startsWith('/')
    ) {
      out.qqWorkspacePath = value;
    }
  }
  if (patch.qqTidyEveryDays !== undefined) {
    const n = int(patch.qqTidyEveryDays, 1, 90);
    if (n !== undefined) out.qqTidyEveryDays = n;
  }
  if (typeof patch.qqTidyEnabled === 'boolean') out.qqTidyEnabled = patch.qqTidyEnabled;
  // ── 拟人化收发 ──
  if (typeof patch.qqHumanPace === 'boolean') out.qqHumanPace = patch.qqHumanPace;
  if (typeof patch.qqChatty === 'boolean') out.qqChatty = patch.qqChatty;
  if (typeof patch.qqTypingIndicator === 'boolean') out.qqTypingIndicator = patch.qqTypingIndicator;
  if (patch.qqBubbleMaxLen !== undefined) {
    const n = int(patch.qqBubbleMaxLen, 20, 500);
    if (n !== undefined) out.qqBubbleMaxLen = n;
  }
  if (patch.qqBubbleMax !== undefined) {
    const n = int(patch.qqBubbleMax, 1, 8);
    if (n !== undefined) out.qqBubbleMax = n;
  }
  if (patch.qqBubbleGapMinMs !== undefined) {
    const n = int(patch.qqBubbleGapMinMs, 500, 60000);
    if (n !== undefined) out.qqBubbleGapMinMs = n;
  }
  if (patch.qqBubbleGapMaxMs !== undefined) {
    const n = int(patch.qqBubbleGapMaxMs, 1000, 120000);
    if (n !== undefined) out.qqBubbleGapMaxMs = n;
  }
  if (patch.qqTypingPerCharMs !== undefined) {
    const n = int(patch.qqTypingPerCharMs, 20, 3000);
    if (n !== undefined) out.qqTypingPerCharMs = n;
  }
  if (patch.qqWanderRate !== undefined) {
    const n = Number(patch.qqWanderRate);
    if (Number.isFinite(n)) out.qqWanderRate = Math.min(0.5, Math.max(0, n));
  }
  if (patch.qqLeadInMs !== undefined) {
    const n = int(patch.qqLeadInMs, 0, 60000);
    if (n !== undefined) out.qqLeadInMs = n;
  }
  if (patch.qqLookMinMs !== undefined) {
    const n = int(patch.qqLookMinMs, 0, 60000);
    if (n !== undefined) out.qqLookMinMs = n;
  }
  if (patch.qqLookMaxMs !== undefined) {
    const n = int(patch.qqLookMaxMs, 0, 120000);
    if (n !== undefined) out.qqLookMaxMs = n;
  }
  if (patch.qqBridgeAfterMs !== undefined) {
    const n = int(patch.qqBridgeAfterMs, 0, 600000);
    if (n !== undefined) out.qqBridgeAfterMs = n;
  }
  // 侧栏小灯颜色：只收 #rgb / #rrggbb，空串 = 恢复默认（走宿主主题色）。
  // 不校验的话，一个手滑的脏字符串会让整颗灯没有颜色 —— 排查起来又得翻半天。
  for (const key of ['qqLampOnColor', 'qqLampOffColor']) {
    if (patch[key] === undefined) continue;
    const raw = String(patch[key] ?? '').trim();
    if (raw === '') {
      out[key] = '';
      continue;
    }
    if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw)) out[key] = raw.toLowerCase();
  }
  return out;
}

/**
 * 「此刻的主人在不在」——一段纯文本，没有副作用。
 *
 * ── 为什么拆成独立函数（2026-11-26 #27）──
 * 这句话必须按**通道**分开说：DSH 才等于「在电脑前」，QQ 只说明「刚在手机上说
 * 过话」。以前两条分支混在一句里，主人躺床上用手机发消息，她拿到的却是
 * 「肯定没睡，就在电脑前」，接下来聊的内容就全建立在一个错的场景上。
 *
 * 拆出来之后这段口径是纯函数，验收脚本能直接钉（`verify-panel-polish.mjs`）。
 */
export function presenceLine({ dshAt = 0, qqAt = 0, now = Date.now(), user = '你' } = {}) {
  const U = String(user || '你');
  const dsh = Number(dshAt) || 0;
  const qq = Number(qqAt) || 0;
  const last = Math.max(dsh, qq);
  if (!last) return `【此刻的${U}】还没怎么说过话，不知道${U}睡没睡。`;
  const mins = Math.max(0, Math.round((now - last) / 60000));
  const where = dsh >= qq ? 'DSH' : 'QQ';
  const whenText = mins < 1 ? '刚刚' : `${formatDuration(mins)}前`;
  /**
   * `spotText` 只描述「消息从哪儿来」，不替他人在哪儿。
   * 手机在哪儿说明不了他在哪儿 —— 所以 QQ 那一支绝不写「就在电脑前」。
   */
  const spotText = where === 'DSH' ? 'DSH 里' : '手机/QQ 上';
  if (mins <= 10) {
    return where === 'DSH'
      ? `【此刻的${U}】${U} ${whenText}还在 DSH 里，肯定没睡，就在电脑前。`
      : `【此刻的${U}】${U} ${whenText}刚在手机/QQ 上说过话，应该还没睡（人在不在电脑前不知道）。`;
  }
  if (mins <= 30) return `【此刻的${U}】${U} ${whenText}还在 ${spotText}，应该还没睡。`;
  if (mins <= 120) return `【此刻的${U}】${U} ${whenText}还在 ${spotText}，可能还在，也可能走开了。`;
  return `【此刻的${U}】${U}已经 ${formatDuration(mins)}没动静了，可能睡了。`;
}

export function apply(ctx, config = {}) {
  const log = (msg) => {
    try {
      ctx.logger?.info?.(`[forever] ${msg}`);
    } catch {
      /* 日志失败不能影响主流程 */
    }
  };
  const warn = (msg) => {
    try {
      ctx.logger?.warn?.(`[forever] ${msg}`);
    } catch {
      /* 同上 */
    }
  };

  settings = { ...DEFAULT_SETTINGS, ...sanitizePatch(config) };

  /**
   * 向量服务：惰性、旁路、一份实例三方共用（宿主 / 面板 / 工具）。
   *
   * 关着的时候它一个请求都不发、一个索引文件都不读 —— 「拓扑上不存在」是靠
   * `vectorEnabled` 在**每个入口**先判一次守住的，不是靠加载了再 if。
   * 打开之后也永远不抛错：它失败的结果是「这次检索退回字面」，不是「检索失败」。
   */
  const vectorService = createVectorService({
    getSettings: () => settings,
    getDataDir: () => dataDirOf(settings),
    log,
  });

  /**
   * 本地模型部署器（V3/V4）：下载、校验、单副本切换、卸载。
   *
   * 收尾动作放在这儿而不是路由里，是因为「装完要改设置、清索引、触发重嵌」
   * 只有宿主闭包能一次做对：路由只看得到请求，看不到 store 和 settings 的当前值。
   */
  const vectorModels = createVectorModels({
    getSettings: () => settings,
    getDataDir: () => dataDirOf(settings),
    log,
    onInstalled: async (variant, opts = {}) => {
      await saveSettings({
        vectorLocalVariant: variant,
        ...(opts.enable ? { vectorEnabled: true } : {}),
      });
      // 换精度 = 换尺子：旧向量留着只会让「语义最近」变成随机数。
      try {
        const { clearIndex } = await import('./lib/vector-index.js');
        await clearIndex(dataDirOf(settings));
      } catch (err) {
        warn(`换档后清索引失败：${err?.message ?? err}`);
      }
      if (settings.vectorEnabled) {
        vectorService
          .sync(null, store)
          .then((r) => log(`换档后索引同步：${r?.total ?? 0} 条（新嵌 ${r?.added ?? 0}）`))
          .catch((err) => warn(`换档后索引同步失败：${err?.message ?? err}`));
      }
    },
    onUninstalled: async () => {
      await saveSettings({ vectorEnabled: false });
      try {
        const { clearIndex } = await import('./lib/vector-index.js');
        await clearIndex(dataDirOf(settings));
      } catch {
        /* 索引本来就没了也不算错 */
      }
    },
  });

  /**
   * 设置文件的落点与搬家规则全在 `lib/settings-home.js` 里 ——
   * 那部分是纯文件操作，抽出去是为了能被 `verify-settings.mjs` 直接钉住，
   * 而不是只能靠「重启一次看看」这种碰运气的验证。
   */
  /** 存下来的设置（跨重启）。放数据目录旁边，跟五层文件同一个根。 */
  const settingsPath = () => settingsPathOf(settings);
  /** 换目录后要刷新的东西（`refreshInjection` 定义在下面，先留壳避开 TDZ）。 */
  const refreshInjectionRef = { current: null };
  /** 换数据目录时的搬家动作（接上 / 直接切 / 整棵复制）。 */
  const migrate = (fromDir, toDir) => migrateDataDir(fromDir, toDir, { warn, log });

  const saveSettings = async (patch) => {
    const prev = settings;
    const prevDir = dataDirOf(prev);
    settings = { ...settings, ...sanitizePatch(patch) };
    // 关掉向量 / 从本地推理切到远端时，顺手停掉本地 Python 进程 ——
    // 它占着一千多兆内存，不能一直挂着（2026-11-26 #17：以前只在关开关时停，
    // 从 'local' 切到 'ollama'/'openai' 的那条路漏了）。
    const leftLocal = prev.vectorProvider === 'local' && settings.vectorProvider !== 'local';
    // 休眠分钟数 / 精度档位改了，也要让进程按新参数重启（或干脆先睡下）。
    const lifecycleChanged =
      prev.vectorIdleMinutes !== settings.vectorIdleMinutes ||
      prev.vectorLocalVariant !== settings.vectorLocalVariant;
    if ((prev.vectorEnabled === true && settings.vectorEnabled === false) || leftLocal || lifecycleChanged) {
      try {
        // stopLocalServer 现在是异步的：会先发 POST /shutdown，1.5 秒不走再 kill。
        // 不 await 的话设置都存完了进程还在，下一次唤醒会读旧的 idle 参数。
        await stopLocalServer();
      } catch {
        /* 没起来 / 已经没了都不算错 */
      }
    }
    let { dir, file } = settingsPath();
    // 换目录 = 真搬家。目标里已经有别的库时只是「接上」，这里不做覆盖。
    if (dir !== prevDir) {
      const moved = await migrate(prevDir, dir);
      if (!moved) {
        // 搬不动就**别搬**：宁可这一次设置没生效，也不要出现
        // 「面板说在新目录、档案全留在旧目录」的半套状态 ——
        // 那种状态下她还能搜到记忆，但新写的东西全落在另一棵树里。
        settings = { ...settings, dataDir: prev.dataDir ?? '' };
        ({ dir, file } = settingsPath());
      }
    }
    try {
      const written = await writeSettingsFiles(settings);
      dir = written.dir;
      file = written.file;
    } catch (err) {
      warn(`设置落盘失败：${err?.message ?? err}`);
    }
    // 真搬家：store 还指着旧目录的话，接下来会出现「L1~L4 写旧处、
    // 草稿/提案/用量写新处」—— 两套数据各自都通，合起来才是脑裂。
    if (dir !== prevDir) {
      await rebindStore(dir);
    }
    return settings;
  };

  /**
   * 把 store 迁到新的数据根上，并把白质路由、注入缓存一起重建。
   *
   * 失败时**保留旧 store**：宁可让她暂时读写旧目录（至少数据是完整的、
   * 面板上还能看见全部档案），也不要留一个半初始化的空 store ——
   * 后者会让面板显示 0 篇档案，看起来像「记忆全没了」。
   */
  const rebindStore = async (dir) => {
    try {
      const next = await new ForeverStore({ dir, log }).init();
      const built = await next.buildRoutes();
      await next.saveRoutes(built.routes);
      store = next;
      // 注入缓存整段重算：契约、白质、此刻的自己、预取原料都还是旧目录的。
      refreshInjectionRef.current?.();
      log(`数据目录已切换：${dir}｜路由 ${Object.keys(built.routes).length} 条`);
      if (settings.vectorEnabled) {
        vectorService.sync(null, store).catch((err) => warn(`新目录向量同步失败：${err?.message ?? err}`));
      }
      return true;
    } catch (err) {
      warn(`数据目录切换失败（继续用旧目录）：${err?.message ?? err}`);
      return false;
    }
  };

  /** @type {ForeverStore | null} */
  let store = null;

  /**
   * 检索预算账本。**会话级、纯内存** —— 进程重启就该清零，
   * 落盘反而会带来「昨天查过算不算」这种说不清的问题。
   */
  const ledger = new SearchLedger();

  // ── 心跳的运行时状态 ──────────────────────────────────────────────
  //
  // `presence`：主人在哪儿。DSH 里说过话 ≠ QQ 上说过话 —— 这是通道分流唯一的依据。
  // `pendingImpulses`：下一次组装 prompt 时要塞进去的「心跳冲动」（按会话分槽）。
  //   只在这一轮主动开口期间非空，用完立刻清掉。
  // `currentHeart`：最近一次算出来的心率快照，给同步的地方（比如 QQ 回话速度）读。
  const presence = { lastDshAt: 0, lastQqAt: 0 };
  /**
   * 唤醒函数的延迟引用。
   *
   * `wakeUp` 定义在 1800 行之后，而「他一说话就把她叫醒」的逻辑在 570 行附近
   * （收件箱事件里）。直接写 `wakeUp(...)` 会撞 TDZ；所以先放一个壳，
   * 函数定义完再塞进去。
   */
  const wakeUpRef = { current: null };
  /** 心跳冲动：按会话分槽（#21）。只在这一轮主动开口期间有值，用完立刻删。 */
  const pendingImpulses = makeSessionSlots(50);
  /** 当前这颗冲动属于哪个会话 —— beatTick 的 finally 要靠它清对槽。 */
  let impulseSession = '';
  /** @type {ReturnType<typeof heartSnapshot> | null} */
  let currentHeart = null;
  let beatBusy = false;
  /** 「长按叫醒后 2.5 秒说第一句」的那个定时器。卸载/再点一次都要能撤掉。 */
  let heartbeatKick = null;
  /**
   * 此刻有哪些回合在跑：`Map<sessionId, startAt>`。
   *
   * ── 为什么要有这个（2026-11-13）──
   *
   * 本地那些检测（tick、掷骰、晚安到点）不会打断**已经发出去的**请求 ——
   * 那一份 prompt 早组装好了，改 state 也追不上。
   *
   * 但它们会改变**下一次组装**看到的东西。最难受的一种是：她正跟主人说着话，
   * tick 到点把她判成「睡着了」，于是同一轮里下一 step 的注入突然变成
   * 「睡着中（已睡 0 分钟）」—— 她一边打字一边看见自己睡着了。
   *
   * 所以入睡判断要等回合结束：睡着了这件事不急，五分钟都不急，
   * 但不该在她说话的半路生效。
   *
   * ── 2026-11-15 修：计数器改成 Map + 超时 ──
   *
   * 原来是一个整数：`claimed` 加一、`turn-stopping` 减一。真库上的后果整整一天：
   * 从 11-14 下午起 `sleep-skip: busy-turn` 连跳 183 次，一条 `roll-miss` 都没有 ——
   * 骰子连掷的机会都没有，精神一路掉到 0 也没睡。
   *
   * 根因是**计数器要求两个事件一对一配对**，而这在真实宿主里不成立：
   *   · 同一会话 `claimed` 触发两次、`turn-stopping` 只来一次 → 永远多 1；
   *   · 回合被中断 / agent 被 dispose / 宿主播件崩掉 → 那个减一永远不会来。
   * 一个数字挂在那儿，就把保底的门顶死了。
   *
   * 现在：
   *   · 按 sessionId 存「这一轮是什么时候开始的」—— 同一会话重复 claimed 只更新时间戳，
   *     天然幂等，不会累积；
   *   · **超过 `TURN_STALE_MS` 还没收尾的，视为那个事件丢了**，自动不算数。
   *
   * 也就是：不再赌「配对一定成功」，而是**超时即失效**。
   * 一个回合跑了半小时还没结束，那它多半不是「还在跑」，是记录坏了。
   */
  const turnGuard = new TurnGuard();

  // ── 启动：读设置 → 建目录 → 扫皮层 → 重建白质 ────────────────────
  ctx.effect(() => {
    let disposed = false;
    /** v2 迁移时要把旧的 10 分制精神按比例放成 100 分制。 */
    let scaleBeatEnergy = false;
    /** 向量索引的增量巡检定时器。只有开了向量才存在。 */
    let vectorTimer = null;
    (async () => {
      try {
        /**
         * 两段式读设置（2026-11-26 修脑裂）：
         *   默认目录的 settings.json（可能是搬家留下的**指针**）
         *   → 指针指向的目录里的完整设置。
         * `readBack` 是两份合起来「磁盘上到底写了什么」，迁移判断要看它。
         */
        const chain = await loadSettingsChain({
          base: settings,
          sanitize: sanitizePatch,
          warn,
        });
        settings = chain.settings;
        const readBack = chain.readBack;
        const dir = chain.activeDir;
        if (chain.pointer) log(`设置来自：${dir}（默认目录里留的是引导指针）`);
        if (disposed) return;

        // 心跳开着、却没有「什么时候开的」记录时，补一个。
        //
        // `beatOnAt` 是 2026-11-05 上心跳系统时才有的字段，老设置里只有
        // `beatEnabled`。缺了它，面板只能拿「现在」兜底 —— 而面板每 15 秒轮询一次、
        // 每次重新打开还会重新挂载，于是「运行时长」每次都被冲回 0（2026-11-06 主人报的）。
        // 启动时补写一次就落盘，之后重启也续得上。
        if (settings.beatEnabled === true && !(Number(settings.beatOnAt) > 0)) {
          settings = { ...settings, beatOnAt: Date.now() };
          try {
            await saveSettings({ beatOnAt: settings.beatOnAt });
          } catch (err) {
            warn(`补写心跳开启时刻失败（面板会从 00:00 起算）：${err?.message ?? err}`);
          }
        }

        // 心跳模型迁移（2026-11-07）：v2 = 满 100 点「精神」、睡 1 小时回 10 点、
        // 醒着按昼夜曲线掉、困倦线 20。按版本号只迁一次，之后用户自己改的设置不会被覆盖。
        if (Number(readBack.beatModelVersion) !== 2) {
          try {
            await saveSettings({
              beatModelVersion: 2,
              beatCapacity: 100,
              beatRequireFull: false,
              beatDrainPerHour: 4,
              beatSleepPerHour: 10,
              beatMinGapMinutes: 90,
              beatDrowsyBelow: 20,
            });
            scaleBeatEnergy = true;
          } catch (err) {
            warn(`心跳 v2 迁移失败：${err?.message ?? err}`);
          }
        }

        store = await new ForeverStore({ dir, log }).init();
        if (disposed) return;

        // 旧状态是 10 分制：迁移时把精神按 ×10 放到 100 分制，别让她一升级就「困了」。
        if (scaleBeatEnergy) {
          try {
            const old = await store.readBeat();
            const scaled = Math.min(100, Math.round((Number(old.energy) || 0) * 10 * 100) / 100);
            await store.writeBeat({ ...old, energy: scaled });
            log(`心跳 v2：精神 ${old.energy} → ${scaled}/100`);
          } catch (err) {
            warn(`心跳 v2 精神换算失败：${err?.message ?? err}`);
          }
        }

        const built = await store.buildRoutes();
        await store.saveRoutes(built.routes);
        const genome = await store.readGenome();
        log(
          `就绪：${dir}｜基因 ${genome.chars} 字符｜` +
            `路由 ${Object.keys(built.routes).length} 条｜冲突 ${built.conflicts.length} 个` +
            `｜挡下泛词 ${built.skippedGeneric?.length ?? 0} 个` +
            (built.noRoute?.length ? `｜${built.noRoute.length} 篇没有路由` : ''),
        );
        for (const c of built.conflicts.slice(0, 5)) {
          warn(`触发词冲突：「${c.key}」同时指向 ${c.a} 与 ${c.b}，已保留先扫到的那个`);
        }
        for (const rel of (built.noRoute ?? []).slice(0, 5)) {
          warn(`触发词全是泛词，这篇没有白质入口：${rel}`);
        }

        // 向量索引：后台补一次，**不阻塞启动**。没开、没就绪、没索引都只是
        // 返回 skipped，不产生用户可见的错误 —— 这是旁路该有的样子。
        if (settings.vectorEnabled) {
          vectorService
            .sync(null, store)
            .catch((err) => warn(`向量索引同步失败：${err?.message ?? err}`));
        }

        // ── 自动增量：**无论启动时开关开没开都挂上**（2026-11-26 #17）──
        //
        // 以前这个定时器建在 `if (settings.vectorEnabled)` 里面，于是：
        // 用户启动时向量关着 → 后来在面板上打开 → 服务能跑、检索能用，
        // 但**再也没有自动补索引**，只能手动点重建。开关是同一件事的两半，
        // 一半跟着启动时的状态走、一半跟着当前状态走，本身就是 bug。
        //
        // 每 90 秒巡检一次「有没有新档案 / 改过的档案 / 新钩子」。
        // 脏检测靠正文 sha1：没变的一篇都不重嵌，所以空闲时这个定时器
        // 只花几毫秒读文件。**为什么不用文件监听**：watch 在 Windows 上
        // 对「整个目录树递归 + 频繁小写」很不稳，而且 DSH 自己写文件时
        // 会触发一串事件；定时巡检简单、可预测、出错不会积累。
        const VECTOR_SWEEP_MS = 90_000;
        vectorTimer = setInterval(() => {
          if (disposed || !store?.ready) return;
          if (!settings.vectorEnabled || settings.vectorAutoSync === false) return;
          vectorService.sync(null, store).catch(() => {});
        }, VECTOR_SWEEP_MS);
        vectorTimer.unref?.();
      } catch (err) {
        warn(`启动失败：${err?.message ?? err}`);
      }
    })();

    return () => {
      disposed = true;
      if (vectorTimer) clearInterval(vectorTimer);
      vectorTimer = null;
      // 插件卸载 / 重载：把本地推理进程一起带走。
      // 只清定时器的话，那个占 1G+ 的 python.exe 会挂成孤儿，重载几次就是好几个。
      // dispose 不能 await：发出去就行，python 侧还有父进程守望兜底。
      try {
        stopLocalServer().catch(() => {});
      } catch {
        /* 没起来 / 已经没了都不算错 */
      }
      store = null;
    };
  }, 'forever: store + routes');

  // ── 工具 ───────────────────────────────────────────────────────────
  //
  // 低频工具**按需出现**（见 lib/tool-gate.js）：梦里、草稿箱、工坊这三样
  // 平时不挂在工具表里，省的是每轮的「描述 + 参数说明」—— 十一个工具合计 9k 字符。
  // 记忆读写的主干永远在场，撤掉任何一个都会静默失效。
  let toolGate = null;
  let gateNotice = { names: [], at: 0 };

  ctx.effect(() => {
    const defs = buildTools({
      store: () => store,
      getSettings: () => settings,
      saveSettings,
      // 检索预算账本：会话级、纯内存，插件重载即归零。
      ledger,
      // 惰性取：beatFacade 定义在后面，注册时还不存在。
      beatFacade: () => beatFacade,
      // 向量服务：forever_search 在字面检索之后用它补语义候选（开关关着就是空操作）。
      vectorService,
    });
    const disposers = defs
      .filter((d) => ALWAYS_ON.includes(d.name))
      .map((def) => ctx.tools.register(def));
    toolGate = createToolGate({
      defs: defs.filter((d) => !ALWAYS_ON.includes(d.name)),
      register: (def) => ctx.tools.register(def),
    });
    return () => {
      for (const d of disposers) d();
      toolGate?.disposeAll();
      toolGate = null;
    };
  }, 'forever: tools');

  // L0 人格文件的工具层护栏（见 lib/genome-guard.js）。
  //
  // 为什么单开一个 effect：`ctx.tools.guard()` 是**单调拒绝**，注册在本插件的
  // context 上、对所有 agent（含子代理）生效，卸载插件时由 effect 一起撤掉。
  // 它拦的是通用写文件工具（write/edit/pwsh/bash/run_code），和 FOREVER 自己的
  // 写入口无关 —— 那一条（向导）另外由 writeGenomeOnce 守。
  ctx.effect(
    () => ctx.tools.guard((exec) => resolveGenomeGuard(exec, () => store?.genomePath)),
    'forever: genome guard',
  );

  /**
   * 把闸门的增删同步到「临时工具」那条注入。
   *
   * 只增不删的话就会出现最坏的那种不一致：工具已经撤了，注入还在十分钟里
   * 告诉模型「给你了 forever_dream」—— 它照着调，得到一个「没有这个工具」。
   */
  const syncGateNotice = (r) => {
    if (!r) return;
    const t = Date.now();
    if (Array.isArray(r.added) && r.added.length > 0) {
      // 保留还没过期的旧名单，再接上这次新挂的（两批工具常常不在同一个 5 秒里挂上）。
      const keep = t - (Number(gateNotice.at) || 0) <= 10 * 60 * 1000 ? gateNotice.names ?? [] : [];
      gateNotice = { names: [...new Set([...keep, ...r.added])], at: t };
      return;
    }
    if (Array.isArray(r.removed) && r.removed.length > 0) {
      const left = (gateNotice.names ?? []).filter((n) => !r.removed.includes(n));
      gateNotice = { names: left, at: gateNotice.at };
    }
  };

  /** 用户说了话 → 看要不要补挂工具（做梦/草稿/技能）。 */
  const noteUserTextForTools = (text) => {
    try {
      const r = toolGate?.update({ userText: text });
      syncGateNotice(r);
    } catch {
      /* 工具闸门出问题不该影响对话 */
    }
  };

  // ── 注入 ───────────────────────────────────────────────────────────
  //
  // 三道注入都读**同步缓存**，不读盘：`text()` 是同步的，而读文件是异步的。
  // 缓存由一个 5 秒轮询刷新 —— 读的是本地几个小文件，不花 token。
  //
  // 为什么用轮询不用 fs.watch：Windows 上编辑器普遍「写临时文件再改名」，
  // watch 会漏事件；漏一次就等于整轮注入旧内容，而且完全没有迹象。
  //
  // ── 2026-12-06：L0 基因搬回来了 ──
  //
  // 以前把人格放在 DSH 的 `$DSH_HOME/AGENTS.md`，由宿主注入成 user 消息。
  // 那是工作区指令的通道：会被压缩，压缩后还会重注入、漂到历史尾部。
  // 人格是每轮都要、几乎不变的东西，应该在 system 里。
  // 现在正文在 `genome/genome.md`，和 L1 一样由 5 秒轮询读进同步缓存。
  //
  // `genomeMissing` 专门标「迁移过、但文件没了/被清空」：
  // 新装也是空的，可那是正常状态（向导会来写）；迁移之后又空，就是故障，
  // 必须在 system 里说出来，不能让 L0 静默消失、她还照常演一个没有底的人格。
  const injection = {
    genome: '',
    genomeMissing: false,
    genomeNotice: '',
    contractLayer: '',
    routes: '',
    contract: '',
    person: '',
    self: '',
    dream: '',
  };
  /**
   * 心跳开口那一轮才拼上去的「他最后说的」（2026-11-10 主人定）。
   *
   * ── 为什么从常驻里拆出来 ──
   *
   * 2026-11-08 加它的时候，理由写的是「她每次醒来都得从头猜他在干什么、
   * 上一句说到哪儿了」—— 那是**给半夜醒来和心跳主动开口**写的。
   * 但代码写完就无条件挂在了【此刻的自己】后面，于是普通对话也带着一句
   * 「你 6 分钟前说过话」。而普通对话里这句话是废话：他就在眼前说话。
   *
   * ── 为什么绑在 pendingImpulse 上 ──
   *
   * 心跳开口有两条路，需求正好相反：
   *   · 独处室那条：决策 prompt 里已经有 `whereLine`（位置 + 最后那句 + 推测），
   *     这里再来一份就是同一句话念两遍。而那条路上 `pendingImpulse` 是空的。
   *   · 回退那条（`pendingImpulse` 有值）：直接往当天会话里投一句，
   *     手上只有 impulse 那段独白，**没有** whereLine —— 这句才是它唯一的来处。
   *
   * 所以「非空 ⇒ 需要」正好成立，不用再加一个开关。
   */
  let saidLineNow = '';
  /** 做梦排期的最后一次判定结果，面板和健康页要读它。 */
  let dreamState = { due: false, reason: 'disabled' };

  /**
   * 主人说了一句话之后，心跳该跳多少。
   *
   * 这是「心率只被事情推动」的入口：普通消息 +8，被夸 +14，听到甜话 +22，
   * 吃醋 +25；如果是**回心跳**，最低 +14。
   *
   * 自动记，不靠模型记得调工具。模型要是在聊天里忘了，数字就断了 ——
   * 而数字断了，后面所有读它的功能都会失准。
   */
  const noteUserSignal = async ({ text = '', fromQq = false, at = Date.now(), fromHeart = false } = {}) => {
    if (fromHeart) return;
    if (!store?.ready) return;

    // ★ 说话就是醒了，不需要她再判断一次。
    //
    // 2026-11-08 修：以前睡着时 beatEnabled 是 false，这里第一行就 return 了 ——
    // 于是 state 里 phase 还是 'asleep'，人却在回话。注入那边读的是 state，
    // 于是她一边顶着「睡着中（已睡 2 小时）」一边打字。
    //
    // 而且这是一个死循环的起点：睡着 → 被叫醒 → 精神只回一点点 → 又困 → 又问睡。
    // 所以唤醒必须放在最前面，且**不受 beatEnabled 影响**。
    // announce:false —— 她是在回他的话，不是自己醒来找他，不该补一句「我醒了」。
    //
    // wakeUp 定义在下面（1815 行附近），这里只能延迟取；直接引用会撞 TDZ。
    try {
      const before = await store.readBeat();
      if (String(before.phase || 'awake') === 'asleep') {
        await wakeUpRef.current?.({ reason: 'talked', announce: false });
      }
    } catch (err) {
      warn(`被说话唤醒失败（不影响对话）：${err?.message ?? err}`);
    }

    if (!settings.beatEnabled) return;
    try {
      /**
       * ── 整段「读 state → 算 → 写回」必须串行（2026-11-26 #16）──
       *
       * 旧写法是裸的 read-modify-write：心跳 tick 在模型决策那几十秒里读了一份
       * 旧 state，回来再写回去，就把这期间他说话触发的心情/张力/回复时间全抹了。
       * 反过来，两条消息几乎同时进来时，后一条也会基于同一份旧值覆盖前一条。
       *
       * `withBeatLock` 只包住这一段（不包唤醒、不包日志）：
       *   · 唤醒（wakeUp）自己也要写 state，包进来会自己等自己；
       *   · appendBeatLog 写的是另一个文件，不影响。
       */
      const outcome = await store.withBeatLock(async () => {
        const state = await store.readBeat();
      const awaiting = Number(state.awaitingReplySince) || 0;
      const answered = awaiting > 0 && at >= awaiting;
      const waitedMs = answered ? at - awaiting : 0;

      // 分类：只认到「冲击级」，认不准的一律降级成 message（只喂张力，不打冲击）。
      const natural = classifyText(text, {
        allowStrongNegative: settings.beatStrongNegative === true,
      });
      // 「30 天内第一次说爱」才是 S 级。天天说爱你，本来就会慢慢淡下去。
      let event = natural;
      if (natural === 'love') {
        const lastLove = Number(state.lastLoveAt) || 0;
        if (!lastLove || at - lastLove > 30 * 24 * 3600 * 1000) event = 'loveFirst';
      }
      /** 纯图片消息（`[图1]`）：看不到内容，但「他发来一张图」本身就是 B 级事件。 */
      const hasImage = /^\[图\d+\]$/.test(String(text ?? '').trim());

      // 先把精神结算到此刻再写回去。醒着会掉电，睡着不掉；
      // 不结算的话，这条消息会把上次结算之后掉的那点精神重新记成「没掉」。
      const settled =
        String(state.phase || 'awake') === 'asleep'
          ? asleepEnergy(state, settings, at)
          : Math.round(currentAwakeEnergy(state, settings, at) * 100) / 100;
      let next = { ...state, energy: settled };

      // ── 回话：那段悬着的心先落地，再算这条消息本身 ──
      //
      // ★ 2026-11-26 修「双重脉冲」：以前这里不分青红皂白再 pulse 一次，
      // 而且在 answered 时用的是 `event = 'replyLate'`。
      // 于是 settleAwaiting 刚按等了多少小时结算出来的
      //   · 2~12 小时 → replyAfterLong（心情 −2、张力泄到 0.35）
      //   · >12 小时  → ignored（心情 −15、张力压到 0.2）
      // 被一个 +8 的 replyLate 当场覆盖。等四小时回一句话，她记成开心；
      // 等一天多，连委屈都不剩 —— 「心冷是安静的」这条就永远触不到。
      //
      // 现在：等待那一下只结算一次；**只有消息自带情绪（夸/甜/吃醋/狠话）或带图**
      // 才额外叠一记脉冲。普通的一句「我回来了」不会再被二次加分。
      if (answered) {
        next = settleReply(next, settings, { waitedMs, event, hasImage }, at);
      } else {
        // 没在等回音：这条消息就是「他刚说话」本身，照旧喂一下张力和心情。
        next = pulse(next, settings, event || (hasImage ? 'media' : fromQq ? 'qq' : 'message'), at);
      }

      const cleanText = String(text ?? '').replace(/\s+/g, ' ').trim();
      next = {
        ...next,
        // 张力泄漏的基准是「他最后说话的时刻」，不是「上一条消息」——
        // 不然她自己连发三段能把自己一直悬在高压上。
        lastPartnerAt: at,
        lastDshAt: fromQq ? Number(next.lastDshAt) || 0 : at,
        lastQqAt: fromQq ? at : Number(next.lastQqAt) || 0,
        ...(event === 'loveFirst' ? { lastLoveAt: at } : {}),
        ...(cleanText && !/^\[图\d+\]$/.test(cleanText)
          ? {
              // ── 长话存成「头 + 尾」（2026-11-10 主人定）──
              //
              // 原来是 `slice(0, 160)` —— 只留开头，**结尾直接丢掉**。
              // 而「他走之前交代了什么」这层意思，恰恰最常在最后一句：
              // 「……我出门了」「……改完我就睡了」。
              //
              // 也不能存全文：`state.json` 每次心跳都写，留着几千字会越滚越大。
              //
              // 所以：短话整存；长话存头 80 + 尾 80，中间不要。
              // 总长还是 160 字上下，`state.json` 不变大，但两头的意思都在。
              lastUserText: clipForState(cleanText),
              lastUserTextAt: at,
              lastUserTextFrom: fromQq ? 'QQ' : 'DSH',
            }
          : {}),
      };
      if (answered) {
        next = {
          ...next,
          silentRounds: 0,
          awaitingReplySince: 0,
          awaiting: 0,
          lastReplyAt: at,
          baselineBoost: Math.min(6, Math.max(-8, (Number(state.baselineBoost) || 0) + 0.5)),
        };
      }

      // ★ 说了晚安之后他又开口 → 续期（2026-11-14 改）。
      //
      // 以前这里是「取消」。改成续期之后语义更准：
      // 他在这十几分钟里又说话，说明两个人还在聊 —— 那就把入睡时刻往后推，
      // 直到真的安静下来。这样她不会在聊到一半时消失。
      //
      // 例外：他自己也在说晚安（「晚安，快睡吧」）。那是陪她一起收尾，
      // 不该因为他道了别就把她的入睡时刻往后推 —— 那等于两个人的告别不算数。
      if (Number(state.pendingSleepAt) > 0 && !isGoodnight(cleanText)) {
        const plan = renewGoodnightSleep(next, { now: at });
        if (plan.renewed) {
          next = { ...next, pendingSleepAt: plan.at };
          await store.appendBeatLog({
            at,
            type: 'goodnight-renew',
            reason: 'owner-spoke',
            delayMin: plan.delayMin,
            at_sleep: plan.at,
            text: clipForState(cleanText).slice(0, 60),
          }).catch(() => {});
        }
      }
      await store.writeBeat(next);
        return { next, answered, event, waitedMs };
      });
      const { next, answered, event, waitedMs } = outcome;
      currentHeart = heartSnapshot(next, settings, at);
      await store.appendBeatLog({
        at,
        type: 'signal',
        event: answered ? 'reply' : event,
        hr: Math.round(currentHeart.hr),
        baseline: Math.round(currentHeart.baseline),
        tension: currentHeart.tension,
        spike: currentHeart.spike,
        fromQq: !!fromQq,
        answered,
        waitedMin: answered ? Math.round(waitedMs / 60000) : 0,
      });
    } catch (err) {
      warn(`心跳记一笔失败（不影响对话）：${err?.message ?? err}`);
    }
  };

  // ── 她说了晚安 → 本地排一次入睡（2026-11-13 主人定）──────────────────
  //
  // 「睡」的其余入口都要花一次模型调用（主动开口那一轮、或者从前的睡眠询问）。
  // 这条是零成本的：**她已经说出口了**，剩下的只是「说完到真的睡着之间那十几分钟」。
  //
  // 为什么不在说完就睡：人会躺一会儿，还会翻个身回最后一句。
  // 立刻关灯看起来像按钮，不像人。
  //
  // 为什么必须落盘（pendingSleepAt）而不是 setTimeout：
  // 主人常在半夜重开 DSH，内存里的定时器就没了。落盘之后由 tick 查表，
  // 重启也一样会到点睡 —— 和 wakeDue 是同一个思路。
  //
  // ── 2026-11-14：不判「是不是告别」，只判「说没说晚安」+ 续期 ──
  //
  // 主人点出来的：既然排上之后还会续期，那「这一轮算不算告别」就不重要了 ——
  // 判错的代价只剩「多排了一次期」，而她一开口就续掉了。
  //
  // 所以这里只做两件简单的事：
  //   1. 扫整轮，任何一句是晚安 → 排期（已经在排就续期）
  //   2. 她说了「我不睡 / 还不想睡」→ 立刻取消
  //
  // 「晚安。我还想再看会儿代码」这种不再靠正则猜 ——
  // 下一轮她只要还说话，续期自然把它推走；真不说了，那就是真睡了。
  const noteOwnWords = async (agent, turn) => {
    if (!store?.ready) return;
    try {
      const sid = String(agent?.id ?? '');
      const priv = String(settings?.beatPrivateSessionId ?? '');
      // 独处室那一轮的最后一句是决策结果，不是她跟主人说的话。
      if (sid && priv && sid === priv) return;
      const events = agent?.session?.snapshotEvents?.() ?? [];
      const wantTurn = Number(turn);
      // 这一轮她说过的所有话。没有回合号的老事件退回「最后一条」。
      const said = [];
      let fallback = '';
      for (const ev of events) {
        if (ev?.type !== 'assistant/message') continue;
        const text = userTextOf(ev?.data?.message).trim();
        if (!text) continue;
        fallback = text;
        const t = Number(ev?.data?.turn);
        if (Number.isFinite(t) && Number.isFinite(wantTurn) && t !== wantTurn) continue;
        said.push(text);
      }
      const pool = said.length > 0 ? said : fallback ? [fallback] : [];
      if (pool.length === 0) return;
      const joined = pool.join('\n');
      const now = Date.now();
      const state = await store.readBeat();

      // 1) 明确说了「不睡」→ 取消，并且**这一轮不排期**（哪怕同句里有晚安）。
      //    她刚说完晚安就反悔，按反悔算。
      if (isAwakeIntent(joined)) {
        if (Number(state.pendingSleepAt) > 0) {
          await store.writeBeat({
            ...state,
            pendingSleepAt: 0,
            pendingSleepHours: 0,
            pendingSleepFrom: '',
            updatedAt: now,
          });
          await store.appendBeatLog({
            at: now,
            type: 'goodnight-cancel',
            reason: 'said-awake',
            text: joined.slice(-60),
          }).catch(() => {});
          log('[心跳] 她说还不想睡，取消入睡排期');
        }
        return;
      }

      // 2) 说了晚安 → 排期或续期。
      const scan = scanGoodnight(pool);
      if (!scan.goodnight) {
        // 这一轮没说晚安 —— 但她**开口了**。如果之前排过，就续期。
        //
        // 这就是「安静满十分钟才算」的实现：不需要判断她这句话是不是还在聊，
        // 她只要还说话，入睡时刻就往后推。判错的最坏结果只是多排一次期。
        if (Number(state.pendingSleepAt) > 0) {
          const plan = renewGoodnightSleep(state, { now });
          if (plan.renewed) {
            await store.writeBeat({ ...state, pendingSleepAt: plan.at, updatedAt: now });
            await store.appendBeatLog({
              at: now,
              type: 'goodnight-renew',
              reason: 'spoke-again',
              delayMin: plan.delayMin,
              at_sleep: plan.at,
              text: joined.slice(-60),
            }).catch(() => {});
          }
        }
        return;
      }
      const already = Number(state.pendingSleepAt) > 0;
      const plan = already
        ? renewGoodnightSleep(state, { now })
        : { ...planGoodnightSleep({ now }), renewed: false };
      if (!plan.at) return;
      const hours =
        Number(state.pendingSleepHours) ||
        sleepHoursFor(currentAwakeEnergy(state, settings, now), settings);
      await store.writeBeat({
        ...state,
        pendingSleepAt: plan.at,
        pendingSleepHours: hours,
        pendingSleepFrom: scan.hit.slice(-40),
        updatedAt: now,
      });
      await store.appendBeatLog({
        at: now,
        type: 'goodnight',
        text: scan.hit.slice(0, 60),
        delayMin: plan.delayMin,
        hours,
        at_sleep: plan.at,
        renewed: already,
      }).catch(() => {});
      log(
        `[心跳] ${already ? '续期' : '排期'}：「${scan.hit.slice(0, 30)}」→ ${plan.delayMin} 分钟后睡`,
      );
    } catch (err) {
      warn(`晚安检测失败（不影响对话）：${err?.message ?? err}`);
    }
  };

  /**
   * 续期 / 取消：她这一轮又开口了（不论说什么），把入睡时刻往后推。
   *
   * ── 2026-11-14：已并入 `noteOwnWords`，这里留作说明 ──
   *
   * 早先想在 `noteUserSignal`（他说的话）里也调一次。但想清楚之后发现不需要：
   * 他说话 → 她会回话 → `turn-stopping` 里 `noteOwnWords` 续期。
   * 而「他不说话、她也不说话」那种状态，本来就该让她睡。
   *
   * 唯一的例外是他说话了而她没回（他在自言自语、或者她已经困到没力气回）——
   * 那种情况下让她睡是对的。
   */
  const touchGoodnight = async (reason = 'spoke') => {
    if (!store?.ready) return;
    try {
      const state = await store.readBeat();
      if (!(Number(state.pendingSleepAt) > 0)) return;
      const plan = renewGoodnightSleep(state, { now: Date.now() });
      if (!plan.renewed) return;
      await store.writeBeat({ ...state, pendingSleepAt: plan.at, updatedAt: Date.now() });
      await store.appendBeatLog({
        at: Date.now(),
        type: 'goodnight-renew',
        reason,
        delayMin: plan.delayMin,
        at_sleep: plan.at,
      }).catch(() => {});
    } catch (err) {
      warn(`晚安续期失败（不影响对话）：${err?.message ?? err}`);
    }
  };

  // ── 预取（2026-11-05）───────────────────────────────────────────────
  //
  // 白质不再把「触发词 → 档案」逐篇摊进系统提示，改成：每轮拿用户这句话
  // 在本地撞一遍**全量**触发词表，命中的两三篇贴到**本轮消息末尾**。
  //
  // 两个关键点：
  //   ① 匹配在本地跑，不花 token；花的只有命中结果的标题+摘要，几百 token。
  //   ② 挂 `systemPrompt.context` 而不是 `section`。context 是「本轮动态上下文」，
  //      宿主管它叫 runtime context，跟那句 `Current runtime context` 同一个机制，
  //      渲染在本轮消息里。**在末尾，所以每轮都变也不会作废前面的前缀缓存**；
  //      section 是系统提示，改一次整段历史全价重算。
  //
  // ── 2026-11-26 #21：不再是一个全局单槽 ──
  // 两个窗口同时聊天时，A 刚算好的参考记忆会被 B 那句话顶掉，换回 A 时
  // 贴的是 B 的结果（或者反过来）。现在按会话分槽，各看各的。
  // provider 拿得到 `assembleCtx.agent.id` / `assembleCtx.scope`，所以能取对槽。
  const prefetchSlots = makeSessionSlots(50);

  /**
   * 这次组装是不是独处室那一轮（2026-11-10 主人定：独处室不吃预取）。
   *
   * ── 为什么独处室不需要 ──
   *
   * 预取存在的理由是「按主人刚说的那句话去撞档案」。而独处室那一轮的 user 消息
   * 是**我们自己拼的**决策提示词（`【独处 · 只做决定】…`），不是他说的话 ——
   * 拿它去撞触发词，撞出来的全是「独处室」「心跳」这类元词汇，
   * 于是每一轮都把同一批档案贴回她眼前。
   *
   * 更糟的是它还会**抢槽**：`prefetch` 是全局单槽，普通会话刚算完的那份，
   * 会被独处室这一轮原样再吃一遍；反过来独处室算的那份也会盖掉普通会话的。
   * 一轮就弃的会话，吃这份既没用又有害。
   *
   * ── 怎么认 ──
   *
   * `context` 的 provider 拿不到会话 id，只拿得到 `scope`（memory-galaxy 那边
   * 用的同一个东西：`scope.id ?? scope.session?.id`）。而独处室的 id 就存在
   * `settings.beatPrivateSessionId` 里，本轮跑完才清 —— 对得上就是它。
   */
  const scopeIdOf = (scope) => {
    if (!scope || typeof scope !== 'object') return '';
    return String(scope.id ?? scope.session?.id ?? '');
  };
  const isPrivateScope = (scope) => {
    const sid = scopeIdOf(scope);
    const priv = String(settings?.beatPrivateSessionId ?? '');
    return sid !== '' && priv !== '' && sid === priv;
  };
  /** 预取原料缓存，由 5 秒轮询刷新。有它才能**同步**算，抢在第一次组装之前。 */
  const prefetchCache = { routes: null, docs: null, episodes: null };

  const userTextOf = (message) => {
    const parts = Array.isArray(message?.content) ? message.content : [];
    return parts
      .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
      .slice(0, 2000);
  };

  /**
   * 同步算一份预取。
   *
   * 必须同步：用户消息进收件箱之后，模型几乎立刻就开始组装第一次请求。
   * 现读磁盘会把结果推到 assembly 之后，于是第一 step 贴的是上一轮的清单。
   * 原料没热好时返回 false，由 {@link queuePrefetch} 异步补。
   */
  const computePrefetch = (text, sessionId) => {
    if (!prefetchCache.routes || !prefetchCache.docs) return false;
    try {
      const { hits, via, episodeHits } = prefetchHits({
        routes: prefetchCache.routes,
        docs: prefetchCache.docs,
        text,
        limit: 3,
        settings,
        // L3 通道：余温不注入，预取是它能被想起的主要口子。
        episodes: prefetchCache.episodes ?? [],
      });
      // 语义 L3：向量算出来的「意思最近的那条钩子」，和撞词结果合并。
      // 它是**上一轮异步算好的**（见 refreshSemantic）—— 同步这条路不能等网络。
      const extra = semanticEpisodes(episodeHits, sessionId);
      const slot = prefetchSlots.get(sessionId, () => ({ text: '', at: 0, seq: 0, bumpedSig: '' }));
      slot.text = renderPrefetch(hits, via, [...episodeHits, ...extra]);
      slot.at = Date.now();
      // ── 预取浮现 = 一次回想（2026-11-28 第 6 批）──
      //
      // 余温在预取里先以模糊的「余韵」露面；主人一追问，`forever_search` 会读
      // `ledger.asksOf` 决定该清楚几档。不在这里记一笔的话，第一次追问拿到的
      // 还是同样模糊的那句 —— 像没听见。
      //
      // 按「这一轮递出去的是哪几条」去重：`computePrefetch` 可能因冷启动重算，
      // 同一条不该在一轮里被记成两次回想。
      const shownIds = [...new Set([...episodeHits, ...extra].map((e) => String(e?.id ?? '')).filter(Boolean))];
      const sig = shownIds.join(',');
      if (sig && slot.bumpedSig !== sig) {
        for (const id of shownIds) ledger?.bumpAsk(sessionId, id);
        slot.bumpedSig = sig;
      }
      // 回执要能看见「这一轮递到我面前的是什么」—— 否则分不清「没搜」和「搜了没用」。
      // 单独存一份，不混进 events：events 是「我做了什么」，这份是「系统给了我什么」。
      if (hits.length > 0) ledger?.prefetchNote(sessionId, hits, via);
      return true;
    } catch (err) {
      warn(`预取失败（不影响对话）：${err?.message ?? err}`);
      return false;
    }
  };

  // ── L3 语义通道：异步算、下一轮用 ──────────────────────────────────
  //
  // 为什么不能塞进 computePrefetch：那条路必须同步（抢在第一次组装之前），
  // 而 embedding 是一次网络请求。所以这里单开一条：用户说话时异步算，
  // 结果留在缓存里，**下一轮**预取把它并进去。晚一轮不是缺陷 ——
  // 「被想起」本来就比「实时」慢半拍才像人。
  //
  // ★ 2026-11-26：缓存要绑**会话**，还要有过期时间。
  // 以前只有一个全局槽：主人上午在会话 A 说了一句「今天好累」算出来的那条余温，
  // 下午在新会话 B 里说的第一句话，会被贴上 A 的语义结果 ——
  // 而且是「晚一轮」的，看起来像是她莫名其妙想起一件跟眼前完全无关的事。
  const SEMANTIC_TTL_MS = 2 * 60 * 1000;
  // 语义结果也按会话分槽（#21）：各聊各的话题，别拿 A 的语义贴给 B。
  const semanticSlots = makeSessionSlots(50);

  const refreshSemantic = (text, sessionId = '') => {
    if (vectorService.enabled() !== true) return;
    if (String(text ?? '').trim() === '') return;
    const sid = String(sessionId ?? '');
    const slot = semanticSlots.get(sid, () => ({ text: '', at: 0, hits: [], seq: 0, session: sid }));
    const seq = (slot.seq += 1);
    Promise.resolve()
      .then(() => vectorService.searchL3(text, 3))
      .then((hits) => {
        // 期间又说了新话就作废这次，免得把上一句的语义贴到这一句上。
        if (seq !== slot.seq) return;
        slot.text = text;
        slot.at = Date.now();
        slot.hits = Array.isArray(hits) ? hits : [];
        slot.session = sid;
      })
      .catch(() => {});
  };

  /** 把语义命中的钩子 id 还原成预取要的形状；已经在撞词结果里的不重复。 */
  const semanticEpisodes = (already = [], sessionId = '') => {
    const slot = semanticSlots.peek(sessionId);
    if (!slot || !Array.isArray(slot.hits) || slot.hits.length === 0) return [];
    // 隔了两分钟以上就算过期：那多半是另一个话题里的结果了。
    if (Date.now() - (Number(slot.at) || 0) > SEMANTIC_TTL_MS) return [];
    // 换会话也别用：语义结果带着上一段对话的语境，贴到新会话里就是「莫名其妙想起」。
    if (String(slot.session) !== String(sessionId ?? '')) return [];
    const seen = new Set((already ?? []).map((e) => e.id));
    const pool = new Map((prefetchCache.episodes ?? []).map((e) => [e.id, e]));
    const out = [];
    for (const hit of slot.hits) {
      if (seen.has(hit.id)) continue;
      const ep = pool.get(hit.id);
      if (!ep) continue;
      seen.add(hit.id);
      out.push({
        id: ep.id,
        hook: shapeEpisode(ep, { settings }).text,
        day: String(ep.day ?? ''),
        words: ['语义'],
      });
      if (out.length >= 1) break;
    }
    return out;
  };

  /** 冷启动兜底：原料还没热好，异步补一次，给后面的 step 用。 */
  const queuePrefetch = (text, sessionId) => {
    const slot = prefetchSlots.get(sessionId, () => ({ text: '', at: 0, seq: 0 }));
    const seq = (slot.seq += 1);
    Promise.resolve()
      .then(async () => {
        if (!store?.ready) return;
        // 带正文：撞词用不上正文，但撞不到时的 BM25F 兜底要。
        const [routes, docs, loaded] = await Promise.all([
          store.readRoutes(),
          store.listCortex({ withBody: true }),
          store.loadEpisodes().catch(() => ({ episodes: [] })),
        ]);
        // 期间又来了新消息就作废这次，免得把上一句的结果贴到这一句上。
        if (seq !== slot.seq) return;
        prefetchCache.routes = routes;
        prefetchCache.docs = docs;
        prefetchCache.episodes = (loaded?.episodes ?? []).map((e) => ({ ...e, state: foldEpisode(e, settings) }));
        computePrefetch(text, sessionId);
      })
      .catch((err) => warn(`预取失败（不影响对话）：${err?.message ?? err}`));
  };

  /** 取这一轮该贴的预取文本：按会话取槽（#21），取不到就是空。 */
  const prefetchText = (assembleCtx) => {
    if (settings.prefetchEnabled === false) return '';
    const sid = scopeIdOf(assembleCtx?.scope) || String(assembleCtx?.agent?.id ?? '');
    return prefetchSlots.peek(sid)?.text ?? '';
  };

  /**
   * 跨会话的最近几句话 —— **2026-11-10 停用**。
   *
   * ── 它原来为什么存在 ──
   *
   * 心跳跑在「独处」那个归档会话里，拿不到主人在别的窗口说的话；
   * 一觉醒来更是只剩 self-state 的几个数字。于是她开口只能「突然想你」——
   * 不是不会聊天，是不知道聊到哪儿了。所以留了 6 条、每条 160 字。
   *
   * ── 为什么停 ──
   *
   * 真库上量出来：6 条全量拼进去占 800 多字，是那段 prompt 的大头 ——
   * 而里面十有八九是他派活的原文，对「他刚才在干嘛」的信息量是零。
   *
   * 现在换成 `whereaboutsContext`：只看**最后一条**（头 80 + 尾 80 的存法），
   * 外加一句关键词推测（「可能去吃饭了」）。六七十个字，信息反而更准。
   *
   * 常量留着是因为老 `state.json` 里还有 `recent` 字段，
   * `store.js` 读的时候认得它；写入那边已经停了。
   */
  const RECENT_MAX = 6;
  /** 拼进 prompt 时每条最多几个字。 */
  const RECENT_PROMPT_CHARS = 40;

  /**
   * `state.json` 里那 160 字的存法：短话整存，长话存头 + 尾。
   *
   * ── 为什么不是 `slice(0, 160)` ──
   *
   * 那样只留开头，结尾整个丢掉。而「他要走之前交代了什么」这件事，
   * 最常出现在**最后一句**：「……我出门了」「……改完我就睡了」。
   *
   * ── 为什么不是存全文 ──
   *
   * `state.json` 每次心跳都重写一遍。留着几千字，一天几百次心跳就是几百次
   * 大白写盘 —— 而这段文字真正的作用只是「他刚才说了什么」。
   *
   * 所以：头 80 + 尾 80。总长没变，两头的意思都在。
   */
  const clipForState = (text) => {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (t.length <= 160) return t;
    return `${t.slice(0, 80)}……${t.slice(-80)}`;
  };
  // ── `recent` 数组 2026-11-10 停用 ──
  //
  // 它原来存最近 6 条「他说的话」，专门喂给独处室的跨会话那一段。
  // 那天我们把那段砍了（改成 `whereaboutsContext` 只看最后一条），
  // 于是这个字段**一个读者都没有了** —— 但写入还在，每心跳重写一遍。
  //
  // 真库上量过：它占 775 字节，是 `state.json` 里最大的一块，全是白写。
  //
  // 这里不删字段名（老文件里还留着，读的时候认得），只是不再写新的。
  // 下面 `whereaboutsContext` 用的是 `lastUserText` / `lastUserTextAt`，
  // 那两个一直在维护，和这个无关。


  /**
   * 她此刻的生活状态，一句话。
   *
   * ── 2026-11-28 第 6 批：舞台剧潜台词化 ──
   *
   * 旧版每轮都报「醒着 3 小时，精神 85/100」—— 三组仪表盘数字常驻，
   * 模型自然学会开口就念「当前心跳好快哦」。现在改成三档体感：
   *   · 常态（醒着、精神正常）→ **空串，0 字符**；
   *   · 刚醒（< 30 分钟）→ 只说她能感觉到的那点沉；
   *   · 困倦 → 眼皮沉、脑子慢半拍；
   *   · 睡着 → 睡得深不深、大概什么时候醒（不带数字，保留唤醒工具提示）。
   *
   * 数字照旧留在 `forever_beat status` 与面板里 —— 给开发者看数据，给演员看潜台词。
   */
  const lifeLineOf = (state, now = Date.now()) => {
    const phase = String(state?.phase || 'awake');
    if (phase === 'asleep') {
      // 睡着时也要知道「睡了多久 / 什么时候会自然醒」——
      // 这样主人在半夜说话，我自己能判断要不要醒。只是不再报精确分钟数。
      const since = Number(state?.sleepAt) || 0;
      const sleptHours = since > 0 ? Math.max(0, (now - since) / 3600000) : 0;
      const wakeAt = Number(state?.wakeAt) || 0;
      const leftMin = wakeAt > 0 ? Math.max(0, Math.round((wakeAt - now) / 60000)) : 0;
      const how =
        sleptHours < 0.5
          ? '刚睡下没多久'
          : sleptHours < 2
            ? '睡了有一会儿'
            : sleptHours < 5
              ? '睡得正沉'
              : sleptHours < 8
                ? '睡得挺沉'
                : '差不多快睡饱了';
      const wakeText =
        wakeAt > 0 ? (leftMin <= 0 ? '，快要自然醒了' : leftMin < 30 ? '，快自然醒了' : '，过一阵会自然醒') : '';
      return `睡着中，${how}${wakeText}；想醒就 \`forever_beat action=wake\``;
    }
    // 旧状态没有 awakeAt：拿最后一次开口/结算时间兜底，别显示成「刚醒」。
    const awakeAt =
      Number(state?.awakeAt) || Number(state?.lastOpenAt) || Number(state?.updatedAt) || now;
    const awakeMinutes = Math.max(0, now - awakeAt) / 60000;
    const energy = currentAwakeEnergy(state, settings, now);
    const drowsyAt = Math.max(0, Number(settings.beatDrowsyBelow) || 20);
    if (awakeMinutes < 30) {
      const slept = Number(state?.sleepHours) || 0;
      return slept > 0 && slept < 5
        ? '刚醒没多久，还有点没睡够，脑子沉沉的'
        : '刚醒没多久，脑子还有点沉';
    }
    if (phase === 'drowsy' || energy < drowsyAt) return '已经醒了挺久，眼皮有点沉，脑子转得慢半拍';
    // 常态：一个字都不说。留白也是一种状态。
    return '';
  };

  /**
   * 此刻主人到底在不在。
   *
   * 这是「内容」，不是「守则」：只告诉他刚才在哪、多久之前，
   * 让模型自己决定要问「睡了吗」还是「你还在啊」。比任何规则都准。
   */
  const presenceContext = (now = Date.now(), state = null) =>
    presenceLine({
      dshAt: Math.max(Number(presence.lastDshAt) || 0, Number(state?.lastDshAt) || 0),
      qqAt: Math.max(Number(presence.lastQqAt) || 0, Number(state?.lastQqAt) || 0),
      now,
      user: namesOf(settings).user,
    });

  /** 上一次主动开口还没被回的话，把「你找过他、他没回」也交给模型。 */
  const lastOpenContext = (state, now = Date.now()) => {
    const { self: S, user: U } = namesOf(settings);
    const awaiting = Number(state?.awaitingReplySince) || 0;
    if (!awaiting || now - awaiting > 12 * 3600 * 1000) return '';
    const mins = Math.max(0, (now - awaiting) / 60000);
    const whenText = mins < 1 ? '刚刚' : `${formatDuration(mins)}前`;
    return `【刚才】${S} ${whenText}找过${U}，${U}还没回。`;
  };

  /** 对方最近一句话。只留 30 分钟，给独处室一点「刚才在忙什么」的情景。 */
  const lastUserTextContext = (state, now = Date.now()) => {
    const U = namesOf(settings).user;
    const at = Number(state?.lastUserTextAt) || 0;
    const text = String(state?.lastUserText ?? '').trim();
    if (!text || !at || now - at > 30 * 60 * 1000) return '';
    const from = String(state?.lastUserTextFrom) === 'QQ' ? 'QQ' : 'DSH';
    return `【${U}刚在 ${from} 说过】${text}`;
  };

  /**
   * 主人现在大概在哪 —— 心跳唯一需要的「他此刻的处境」。
   *
   * ── 2026-11-10 主人定的口径 ──
   *
   * 他提的场景很具体：他说完一段话就走了，人没了。这时候该问的是
   * 「吃完没」，而不是拿那段派活的话硬猜「他现在在讨论 L2 预算」。
   *
   * 所以只有三段，每段都短：
   *
   *   1. **多久之前在哪个通道**（DSH / QQ 取更近的那次）—— 时间本身就是信息
   *   2. **他最后说的那句话**（长话只留首末句）＋ **一句关键词推测**
   *   3. **她上次开口多久前、有没有被回** —— 仅仅是事实，不当闸门
   *
   * ── 第 3 段为什么不设成闸门 ──
   *
   * 主人原话：「不要特地让她因为这个就不要回复……模型看到上次找我我没回，
   * 这次决定继续找我，才有可能说出『主人..怎么不回我』这种话」。
   *
   * 对。如果拿它当闸，最有意思的那一面（撒娇、赌气、再问一次）就先被拦掉了。
   * 所以这里只摆事实，一个字都不劝。
   */
  const whereaboutsContext = (state, now = Date.now()) => {
    const { self: S, user: U } = namesOf(settings);
    const dsh = Math.max(Number(presence.lastDshAt) || 0, Number(state?.lastDshAt) || 0);
    const qq = Math.max(Number(presence.lastQqAt) || 0, Number(state?.lastQqAt) || 0);
    const last = Math.max(dsh, qq);
    const lines = [];

    if (!last) {
      lines.push(`【${U}】还没怎么说过话，不知道${U}在干嘛。`);
    } else {
      const mins = Math.max(0, Math.round((now - last) / 60000));
      // 取更近的那个通道：他说过话的地方，就是他现在在的地方。
      const where = dsh >= qq ? 'DSH' : 'QQ';
      const whenText = mins < 1 ? '刚刚' : `${formatDuration(mins)}前`;
      // 「可能还在，也可能刚走开」这类推测 2026-11-10 删掉了。
      // 理由：那句话在「不知道」时是对的，可这里已经知道「几分钟前说过话」了 ——
      // 两种说法并排递过去，模型只能挑一句信，实测挑错了（读成「他可能睡了」）。
      // 现在只说事实，「之后没动静」本身就是全部的信息。
      lines.push(`【${U}】${whenText}在 ${where} 说过话，之后没动静。`);

      // 他最后说的那句 —— **只给原话，不给推测**（2026-11-10 主人定）。
      //
      // ── 为什么删掉 `guessWhereabouts` ──
      //
      // 那是一张六条规则的关键词表（吃饭/睡/洗漱/到家/出门/工作），纯字符串匹配，
      // 结论挂在原话后面（「→ 可能去睡了」/「→ 不清楚」）。
      //
      // 问题不在于它准不准，在于**它替模型下了结论**。这一轮本来就要跑一次大模型，
      // 「晚安我们一起做个好梦吧」它自己读得出是去睡了，而且能读出那半句里的温柔；
      // 正则只能读出「晚安」两个字。给结论等于把模型的眼睛蒙上一半，
      // 再塞一个可能错的答案 —— 认不出来的那六成，还白白占着一句「不清楚」。
      //
      // 代价说清楚：删掉之后没有兜底了。遇到「改完这个就跑测试」这种，
      // 模型可能自己编一个「他还在忙」。拿「偶尔编错」换「不再被错误结论误导」——
      // 编错的部分她自己会从别处得到纠正，而被误导是每一轮都在发生的。
      //
      // 时间窗给到 12 小时：这条要回答的是「他今天最后一次说话是什么」，
      // 不是「刚才」—— 上一版卡 30 分钟，于是最该被读到的那句经常是空的。
      const at = Number(state?.lastUserTextAt) || 0;
      const text = String(state?.lastUserText ?? '').replace(/\s+/g, ' ').trim();
      if (text && at > 0 && now - at <= 12 * 3600 * 1000) {
        lines.push(`他最后说：「${outgoingDigest(text)}」`);
      }
    }

    // 她上次开口：只给事实，不劝她别说。
    const awaiting = Number(state?.awaitingReplySince) || 0;
    if (awaiting > 0 && now - awaiting <= 12 * 3600 * 1000) {
      const mins = Math.max(0, (now - awaiting) / 60000);
      const whenText = mins < 1 ? '刚刚' : `${formatDuration(mins)}前`;
      lines.push(`【${S}】${whenText}开口找过${U}，${U}还没回。`);
    } else {
      const opened = Number(state?.lastOpenAt) || 0;
      if (opened > 0 && now - opened <= 12 * 3600 * 1000) {
        const mins = Math.max(0, (now - opened) / 60000);
        lines.push(`【${S}】上一次主动找${U}是 ${formatDuration(mins)}前，那次有回应。`);
      }
    }

    return lines.join('\n');
  };

  /**
   * 他最后说的那句话 —— 6 小时内都算数（2026-11-08）。
   *
   * 和上面那条的区别：那条是「刚才」（30 分钟，给独处室用）；
   * 这条是「此刻」的一部分 —— 醒来第一句该接谁的话，靠它。
   * 人不会一睁眼就把上一句话忘干净，也不该把三天前的当刚才。
   */
  const lastSaidContext = (state, now = Date.now()) => {
    const at = Number(state?.lastUserTextAt) || 0;
    const text = String(state?.lastUserText ?? '').replace(/\s+/g, ' ').trim();
    if (!text || !at || now - at > 6 * 3600 * 1000) return '';
    const mins = Math.max(0, (now - at) / 60000);
    const whenText = mins < 1 ? '刚刚' : `${formatDuration(mins)}前`;
    return `【他最后说的】${whenText}：「${text.slice(0, 60)}」`;
  };

  /**
   * 磁盘派生出来的那几块注入：契约 / 白质 / 预取原料 / 做梦排期 / 工具闸门 / 当下。
   *
   * ── 为什么值得单独拎出来（2026-11-26 #24）──
   * 这几块加起来要读：皮层**全部档案正文**（几十到几百篇）、海马体全部钩子、
   * 草稿箱、做梦记录 —— 而 `refreshInjection` 每 5 秒就跑一次。
   * 一条心跳都没发生、一个字也没改的时候，这几次读出来的东西和上一遍逐字节相同。
   *
   * 所以读之前先问三句：
   *   1. 本进程写过没有（`store.rev`，写一次 +1，最便宜）；
   *   2. 设置变过没有（预算一变，渲染结果就变）；
   *   3. 外部文件 mtime 变过没有（人直接改文件走这条，每 3 秒最多 stat 一次）。
   * 三样都没变就一个文件都不读 —— 这才是「按需读盘」。
   *
   * 注意：**时间相关的那些不在这里**（精神 / 心情 / 醒着时长），它们每 5 秒真的在变，
   * 所以照旧每轮算。省的是「磁盘扫描」，不是「状态刷新」。
   */
  const diskCache = { dir: '', rev: -2, settingsKey: '', stamp: '', checkedAt: 0, loaded: false, personMinute: -1 };
  /** 外部指纹（stat 全库）最多每 3 秒执行一次：它比读正文便宜，但没必要每 5 秒都扫。 */
  const STAMP_MIN_INTERVAL_MS = 3000;

  /**
   * 重新读一遍磁盘派生的注入块，并记下这次的缓存键。
   * 调用方保证「确实需要重读」。
   */
  const loadDiskLayers = async (settingsKey) => {
    // 先记 rev 再读：读的中间有写入时，下一轮会发现 rev 变了而重读一次。
    // 反过来「读完再记」的话，读一半的旧内容会被当成最新，一直用到下次别的写入。
    const revBefore = store.rev;
    const [genome, contract, routes, agents] = await Promise.all([
      store.readGenome(),
      store.readContract(),
      store.readRoutes(),
      store.readAgentsGlobal(),
    ]);
    injection.genome = String(genome.text ?? '').trim();
    // 迁移之后人格文件又空了：这不是「新装还没写」，是丢了。
    // 新装的 AGENTS.md 里没有迁移指针，所以这里不会误报。
    const migratedGone = genomeMissingState(genome, agents);
    const wasMissing = injection.genomeMissing;
    injection.genomeMissing = migratedGone;
    injection.genomeNotice = migratedGone ? GENOME_MISSING_NOTICE : '';
    if (migratedGone && !wasMissing) {
      warn(`L0 缺失：${genome.path} 不存在或为空，但 AGENTS.md 仍是迁移指针`);
    } else if (!migratedGone && wasMissing) {
      warn('L0 已恢复：genome.md 重新读到内容');
    }
    injection.contractLayer = renderContractLayer(contract, settings);
    injection.routes = renderRoutes(routes, settings);
    // 写入契约是纯静态文本，不吃 IO，但放在这里统一刷新 ——
    // 用户在设置里关掉 writeContract 时，5 秒内就生效。
    injection.contract = renderWriteContract(settings);

    // 预取用的原料也在这里预热。
    //
    // 为什么必须预热：预取是在「用户消息进收件箱」那一刻算的，而模型第一次
    // 组装请求几乎紧接着就发生了。现读磁盘会把算完的时间推到 assembly 之后，
    // 于是**第一 step 贴的是上一轮那一份** —— 2026-11-05 实测到过：
    // 用户说了「小人图标」，第一 step 却给了全文兜底的结果，第二 step 才对。
    // 有缓存之后这条路径变成纯内存，几毫秒内就能同步算完。
    try {
      prefetchCache.routes = routes;
      prefetchCache.docs = await store.listCortex({ withBody: true });
    } catch (err) {
      warn(`预取缓存刷新失败：${err?.message ?? err}`);
    }

    // 做梦的排期：只算「到点没有」，不做梦。
    // 宿主到点就自己调模型 = 多一个不受监督的写者，铁律当场破；
    // 所以这里只往注入里放一句话，真正做梦发生在我的回合里，产出仍然是提案。
    try {
      const lastAt = await lastDreamAt({ ...settings, dataDir: store.dir });
      dreamState = dreamDueAt(settings, {
        lastAt,
        now: Date.now(),
        docs: (prefetchCache.docs ?? []).length,
      });
      injection.dream = renderDreamNudge({ ...dreamState, lastAt });
    } catch (err) {
      warn(`做梦排期刷新失败：${err?.message ?? err}`);
      injection.dream = '';
    }

    // 按需工具：梦到点了、草稿箱有货了，才把对应的工具挂回工具表。
    // 没事的时候它们根本不存在 —— 省的是每轮随请求发出去的 schema。
    try {
      const drafts = await inboxCount(settings);
      const r = toolGate?.update({ dueDream: dreamState.due, drafts });
      syncGateNotice(r);
    } catch (err) {
      warn(`工具闸门刷新失败：${err?.message ?? err}`);
    }

    // 当下：L3 里唯一进注入的那个区。这里**只把原料读进内存**，
    // 渲染交给 `refreshInjection` 每分钟做一次 —— 见 H5（2026-11-28）。
    // 读失败不能连累上面几道注入 —— 它只是锦上添花，缺了不该让整块降级。
    try {
      const { episodes } = await store.loadEpisodes();
      const withState = episodes.map((e) => ({ ...e, state: foldEpisode(e, settings) }));
      // 预取的 L3 通道复用这份。
      prefetchCache.episodes = withState;
    } catch (err) {
      warn(`人物线原料刷新失败：${err?.message ?? err}`);
      prefetchCache.episodes = prefetchCache.episodes ?? [];
    }

    // 注入丢行落账：只在**当天峰值刷新**时写一条，值没涨就一个字都不写。
    // 丢行是唯一不报错的坏 —— 模型照样干活，只是不知道自己少了什么。
    // 该留历史；但它每 5 秒刷新一次，绝不能每轮都记（见 lib/usage.js 的 appendInject）。
    // 丢行只会在上面几块重渲染时变，所以跟着这一块一起跳过。
    void appendInject({ ...settings, dataDir: store.dir }, { ...lastDrop }).catch(() => {});

    diskCache.dir = store.dir;
    diskCache.rev = revBefore;
    diskCache.settingsKey = settingsKey;
    diskCache.stamp = await store.changeStamp();
    diskCache.checkedAt = Date.now();
    diskCache.loaded = true;
  };

  const refreshInjection = async () => {
    if (!store?.ready) return;
    try {
      // ① 本进程写过 / 设置变过 → 必须重读。这两个都比较便宜。
      const settingsKey = JSON.stringify(settings);
      const dirty =
        !diskCache.loaded || diskCache.dir !== store.dir || diskCache.rev !== store.rev || diskCache.settingsKey !== settingsKey;
      let reloaded = false;
      if (dirty) {
        await loadDiskLayers(settingsKey);
        reloaded = true;
      } else if (Date.now() - diskCache.checkedAt >= STAMP_MIN_INTERVAL_MS) {
        // ② 本进程没写过：再看看人有没有直接改文件。stat 一遍全库比读正文便宜两个数量级。
        diskCache.checkedAt = Date.now();
        const stamp = await store.changeStamp();
        if (stamp !== diskCache.stamp) {
          await loadDiskLayers(settingsKey);
          reloaded = true;
        }
      }

      // ── 「当下」实时走表（H5 / 2026-11-28）──
      //
      // #24 把这一块放进了「磁盘变更才重算」的缓存里，于是没有写入时：
      //   · 「刚刚」会冻住（十分钟后还写着「刚刚」）；
      //   · 满 4 小时也不会退场。
      // 修法：**原料仍按需读盘，渲染每分钟从内存重算一次** —— 0 磁盘 IO。
      // 时间标签（多少分钟前）与过期（injectable 读绝对的 expiresAt）都跟着现在走。
      const minuteKey = Math.floor(Date.now() / 60000);
      if (reloaded || minuteKey !== diskCache.personMinute) {
        try {
          injection.person = renderPersonTrack(prefetchCache.episodes ?? [], settings, Date.now());
          diskCache.personMinute = minuteKey;
        } catch (err) {
          warn(`人物线注入刷新失败：${err?.message ?? err}`);
        }
      }

      // 工具闸门的 TTL 也要跟着时间走：`loadDiskLayers` 被跳过时它原来永远不扫，
      // 点名挂上的工具就再也不会到期卸载。`update({})` 只做第 4 步的过期撤场。
      syncGateNotice(toolGate?.update({}));

      // 此刻的自己：心跳、基线、心情、刚才发生了什么。
      // 放在 runtime context 里（不是系统提示），因为它每几秒就会变 ——
      // 改系统提示会把前缀缓存整段作废，改上下文只在末尾追加。
      // 这里刷新的 injection.self 现在是「实时值」：面板和心跳开口读它；
      // 进对话的那一份按轮冻结（见下面 frozenSelf），免得每步重注入 1.5KB。
      try {
        const beat = await store.readBeat();
        const now = Date.now();
        currentHeart = heartSnapshot(beat, settings, now);
        // 睡着时也要有：否则她在半夜被叫醒，压根不知道自己刚睡下多久、
// 精神在哪一档。开关关着 ≠ 没有状态。
        const asleepNow = String(beat.phase || 'awake') === 'asleep';
        const selfLines = [];
        if (settings.beatEnabled || asleepNow) selfLines.push(renderSelfState(currentHeart, lifeLineOf(beat, now)));
        injection.self = selfLines.join('\n');
        // 「他最后说的」不再并进来（2026-11-10）—— 它只在心跳开口那一轮拼，
        // 见 forever-self 那个 context 的 text()。这里先把原料算好存着。
        saidLineNow = lastSaidContext(beat, now);
      } catch (err) {
        warn(`心跳注入刷新失败：${err?.message ?? err}`);
        injection.self = '';
        // 一起清掉：只清自己不清它，下一轮心跳开口就会带上一句更旧的话。
        saidLineNow = '';
      }
    } catch (err) {
      warn(`刷新注入缓存失败：${err?.message ?? err}`);
    }
  };
  // 定义完再挂：上面 `rebindStore` 要在换目录后重算这几块缓存，但那时它还不存在。
  refreshInjectionRef.current = refreshInjection;

  // ── 对话里的自我快照（2026-11-25 主人定）────────────────────────────
  //
  // 心跳每 5 秒刷一次「此刻的自己」，而它是 runtime-context 的一段；
  // 宿主判断「快照变没变」是整块比字节，于是每步都要把 1.5KB 重新注入一次。
  // 现在改成：新消息进来先把心跳结算完，再拍一张，整轮冻结；
  // 轮内的自然波动只更新面板，不再往对话里塞。下一轮再结算、再拍。
  //
  // 必须先结算再拍：noteUserSignal 是异步的，直接拍会拍到上一轮的心情，
  // 等于甜话要下一轮才甜。所以收件箱那头记住 promise，pre-step 里等它跑完。
  const frozenSelf = new Map();     // agentId → 冻结的自我快照
  const selfDirty = new Set();      // 有新用户消息进来 → 该重拍
  const pendingSignals = new Set(); // 正在结算的用户心跳
  const SELF_SETTLE_TIMEOUT_MS = 1500;
  /** 最多给这么多个会话存快照：窗口开得再多也不会无限长（2026-11-26 #21）。 */
  const FROZEN_SELF_MAX = 50;
  const setFrozenSelf = (agentId, text) => {
    const id = String(agentId ?? '');
    if (id === '') return;
    // 先删再插 = 标记成「最近使用」，满了就淘汰最早那个。
    frozenSelf.delete(id);
    frozenSelf.set(id, text);
    while (frozenSelf.size > FROZEN_SELF_MAX) {
      frozenSelf.delete(frozenSelf.keys().next().value);
    }
  };

  /**
   * 等这一轮之前那几条用户消息的「心跳结算」写完。
   *
   * 返回 **true = 都结算完了**；false = 1.5 秒还没等到（模型/磁盘慢）。
   * 这个返回值有用：没结算完就拍的快照是旧的，拍完不该把 `selfDirty` 抹掉 ——
   * 让下一步再拍一次，才拍得到唤醒后的真实状态（2026-11-26 #21）。
   */
  const settlePendingSignals = async () => {
    if (pendingSignals.size === 0) return true;
    const pending = [...pendingSignals];
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), SELF_SETTLE_TIMEOUT_MS);
      timer?.unref?.();
    });
    const which = await Promise.race([Promise.allSettled(pending).then(() => 'done'), timeout]);
    if (timer) clearTimeout(timer);
    return which === 'done';
  };

  const freezeSelfFor = async (agentId) => {
    try {
      const settled = await settlePendingSignals();
      const beat = await store.readBeat();
      const now = Date.now();
      const heart = heartSnapshot(beat, settings, now);
      currentHeart = heart;
      const asleepNow = String(beat.phase || 'awake') === 'asleep';
      setFrozenSelf(
        agentId,
        settings.beatEnabled || asleepNow ? renderSelfState(heart, lifeLineOf(beat, now)) : '',
      );
      // 已经叫醒了，但结算还没落地 → 这张快照可能还写着「睡着中」。
      // 返回 false，让调用方保留 selfDirty，下一步再拍一张。
      return settled;
    } catch (err) {
      warn(`自我快照结算失败（不影响对话）：${err?.message ?? err}`);
      setFrozenSelf(agentId, injection.self);
      return false;
    }
  };

  ctx.effect(() => {
    refreshInjection();
    const timer = setInterval(refreshInjection, 5000);
    timer?.unref?.();

    // L0 基因：人格。**排在 L1 之前** —— 它最稳定、也最该被先读到。
    // 只读：插件不提供写口；正文在 genome/genome.md，主人直接改文件。
    // 它不参与压缩（system 节点 0），所以「她是谁」不会在长会话里被摘要稀释。
    //
    // 正文为空时退回 `genomeNotice`：人格迁移后丢了，必须让模型看见这个事实；
    // 新装（AGENTS.md 没有迁移指针）notice 也是空串，宿主不会凭空插一段。
    const dg = ctx.systemPrompt.section({
      name: 'forever-genome',
      order: 204,
      interpolate: false,
      text: () => injection.genome || injection.genomeNotice,
    });

    // L1 契约 / L2 白质：各自有预算，超了记账（lastDrop）。
    const d1 = ctx.systemPrompt.section({
      name: 'forever-contract-layer',
      order: 205,
      // 记忆正文里可能冒出 `{{...}}` / `${{...}}`；不让宿主做模板替换，否则整轮崩。
      interpolate: false,
      text: () => injection.contractLayer,
    });

    const d2 = ctx.systemPrompt.section({
      name: 'forever-routes',
      order: 206,
      interpolate: false,
      text: () => injection.routes,
    });

    // 人物线：关于人的那一小块。
    //
    // ── 为什么放 runtime context 而不是 system（2026-12-06 主人定）──
    // 它每分钟重算一次时间标签（「N 分钟前」）、满 4 小时还会退场。
    // 留在 system 里的话，order 207 一变，后面的写入契约、做梦提示全都得重算，
    // 前缀缓存白丢。而它本身不是「规则」、是「这个人最近怎么样」——按轮注入、
    // 可被压缩的尾部上下文，正合适。顺序放在最前：先读人，再读临时工具与自己。
    const dp =
      typeof ctx.systemPrompt?.context === 'function'
        ? ctx.systemPrompt.context({
            name: 'forever-person',
            order: 880,
            interpolate: false,
            text: () => injection.person,
          })
        : () => {};

    // 写入契约：告诉模型何时存、存哪层。
    // 原来在 207，人物线插进来后顺延到 208 —— 它仍是最后一块，紧挨着「该写什么」。
    const d3 = ctx.systemPrompt.section({
      name: 'forever-contract',
      order: 208,
      interpolate: false,
      text: () => injection.contract,
    });

    // 该做梦了：只在到点那几天非空。**排在契约之后** ——
    // 「什么时候该写」之后接着「什么时候该整理」，读起来是同一件事的下一步。
    const ddream = ctx.systemPrompt.section({
      name: 'forever-dream',
      order: 209,
      interpolate: false,
      text: () => injection.dream,
    });

    // 预取结果：挂 context（本轮动态上下文），不挂 section（系统提示）。
    // 见上面那段注释 —— 位置决定它会不作废前缀缓存。
    // 独处室不吃预取（2026-11-10 主人定）：那一轮的 user 消息是我们自己拼的
    // 决策提示词，不是他说的话，撞出来的只会是元词汇；而且它还会抢全局那一槽。
    const dq =
      typeof ctx.systemPrompt?.context === 'function'
        ? ctx.systemPrompt.context({
            name: 'forever-prefetch',
            order: 900,
            interpolate: false,
            text: (assembleCtx) => (isPrivateScope(assembleCtx?.scope) ? '' : prefetchText(assembleCtx)),
          })
        : () => {};

    // 此刻的自己：心跳、心情、原因。这是**所有情绪功能的统一依据**，
    // 情话甜度、回话速度、吃醋力度都该读它，而不是各自编一套。
    //
    // 「他最后说的」到 2026-11-10 为止只在 `pendingImpulse` 非空时附上 ——
    // 也就是「回退那条主动开口」这一种情况。独处室那条不需要（它自己的 prompt
    // 里已经有 whereLine），普通对话也不需要（他就在眼前说话）。
    // **必须在 text() 里现判，不能放进 5 秒轮询**：`pendingImpulse` 只在
    // 开口那几秒有值，等轮询刷新早就清掉了，那时拼出来的永远是空。
    const dself =
      typeof ctx.systemPrompt?.context === 'function'
        ? ctx.systemPrompt.context({
            name: 'forever-self',
            order: 890,
            interpolate: false,
            text: (assembleCtx) => {
              // 对话里只认这一轮拍下的快照。没拍过（极早期/子代理想不到）才退回实时那份。
              const id = String(assembleCtx?.agent?.id ?? '');
              const base = id && frozenSelf.has(id) ? frozenSelf.get(id) : injection.self;
              const impulse = id ? pendingImpulses.peek(id)?.text ?? '' : '';
              if (!impulse) return base;
              return saidLineNow ? `${base}\n${saidLineNow}` : base;
            },
          })
        : () => {};

    // 按需工具刚刚补上的那一会儿，说一句 —— 否则「工具表里多了一个」这件事
    // 我不会自己去比对，等于白挂。十分钟后就安静（工具还在，只是不再提醒）。
    const dgate =
      typeof ctx.systemPrompt?.context === 'function'
        ? ctx.systemPrompt.context({
            name: 'forever-gate',
            order: 885,
            interpolate: false,
            text: () => {
              const names = gateNotice.names ?? [];
              if (!names.length) return '';
              if (Date.now() - gateNotice.at > 10 * 60 * 1000) return '';
              return `【临时工具】这次给了 ${names.join('、')}。用完它们会自己从工具表消失。`;
            },
          })
        : () => {};

    // 心跳冲动：只在主动开口那一轮非空。它走 runtime context，
    // 所以不会作为「用户消息」留在会话里（见 lib/outreach.js 头注）。
    const dimp =
      typeof ctx.systemPrompt?.context === 'function'
        ? ctx.systemPrompt.context({
            name: 'forever-impulse',
            order: 895,
            interpolate: false,
            text: (assembleCtx) => {
              // 按会话取：多开窗口时别把 A 的冲动贴进 B 的轮次（#21）。
              const id = String(assembleCtx?.agent?.id ?? '') || scopeIdOf(assembleCtx?.scope);
              return id ? pendingImpulses.peek(id)?.text ?? '' : '';
            },
          })
        : () => {};

    // 用户消息进收件箱就撞一遍。异步算，算完的比 assembly 晚也没关系 ——
    // 下一轮（或下一 step）自然会用上；宁可晚一轮，也不要阻塞消息流转。
    //
    // 同时记「有没有回合在跑」：`turnGuard` 只给入睡判断用（见 beatTick）。
    // 心跳自己投的消息不算 —— 独处室那一轮本来就不该让别的东西等它。
    const offInbox =
      typeof ctx.on === 'function'
        ? ctx.on('agent/inbox/inserted', (payload) => {
            try {
              const message = payload?.message;
              const text = userTextOf(message);
              const id = String(message?.id ?? '');
              const fromQq = id.startsWith('qq-');
              // 心跳自己投的两类消息，都不是主人说的话：
              //   heartbeat-* → proactiveTurn 叫醒用的 runtime-context
              //   beat-think-*→ 独处室那一轮的决策提示词（2026-11-10 起一轮一弃）
              // 漏了后一种的代价（2026-11-11 修）：独处室那句「【独处 · 只做决定】…」
              // 会被当成「他最后说的」存进 state.json，再随【他最后说的】/【他在哪】
              // 塞进之后每一轮正常对话 —— 于是正常聊天时模型会看见一段决策提示词，
              // 以为自己还在独处室，答出来的全是自言自语。
              const fromHeart =
                id.startsWith('heartbeat-') ||
                id.startsWith('beat-think-') ||
                id.startsWith('tidy-') ||
                text.trimStart().startsWith('【独处') ||
                text.trimStart().startsWith('【周期性整理】');
              // 心跳投进去的消息不是主人说的话，既不算在场，也不算心跳。
              if (!fromHeart) {
                if (fromQq) presence.lastQqAt = Date.now();
                else presence.lastDshAt = Date.now();
                // 结算完才拍快照：记住这个 promise，pre-step 里等它。
                const signal = noteUserSignal({ text, fromQq, at: Date.now(), fromHeart });
                pendingSignals.add(signal);
                signal.then(
                  () => pendingSignals.delete(signal),
                  () => pendingSignals.delete(signal),
                );
                // 有新消息 → 这一轮的自我快照该重拍一次。
                selfDirty.add(String(payload?.agent?.id ?? ''));
                // 这句里提到「做梦/草稿/技能」→ 把对应工具补挂上（平时它们不在工具表里）。
                noteUserTextForTools(text);
              }
              if (text.trim() === '') return;
              // 心跳自己投的消息不算预取（2026-11-10 主人定）。
              //
              // 只在读取时挡（`isPrivateScope`）是不够的：`prefetch` 是全局单槽，
              // 独处室那句决策提示词照样会把它算一遍、覆盖掉普通会话刚算好的那份。
              // 而它撞出来的必然是「独处室」「心跳」这类元词汇 —— 等于每一轮
              // 都用一句我们自己的话，把主人的那句话挤掉。所以源头就截。
              if (fromHeart) return;
              const sid = payload?.agent?.id;
              // 先走同步（原料热好时能在第一次组装之前就贴上），冷启动才落异步。
              if (!computePrefetch(text, sid)) queuePrefetch(text, sid);
              // L3 语义通道：异步算，下一轮的预取会把它并进去（不动本轮）。
              void refreshSemantic(text, sid);
            } catch (err) {
              warn(`预取失败（不影响对话）：${err?.message ?? err}`);
            }
          })
        : null;

    // 冻结「此刻的自己」：每个 turn 的第一步，或轮内有新消息插进来时。
    // 放在 pre-step 之后拍 —— step() 真正提交上下文前会再取一次 provider，
    // 所以这里拍下的快照赶得上本轮第一次请求，位置和以前完全一样。
    const offSelfFreeze =
      typeof ctx.on === 'function'
        ? ctx.on(
            'agent/pre-step',
            async ({ agent, step }, next) => {
              /**
               * 冻结放在 `await next()` **之前**（2026-11-26 #21）。
               *
               * 以前是「先让宿主走完 pre-step 的其他钩子、再拍快照」：如果别的钩子
               * 在那一步里改了上下文，我们拍到的就是改过之后的状态 —— 而 shot
               * 本该是「这一步开始时她是谁」。更要紧的是：等 next() 回来时，
               * 用户消息可能已经进注入，快照却还是上一轮的。
               *
               * 先拍不会漏东西：`text()` 是在 step 真正提交时才读的，
               * 拍完写进 frozenSelf，后面 provider 取到的就是这张。
               */
              try {
                const id = String(agent?.id ?? '');
                if (id && (step === 1 || selfDirty.has(id))) {
                  // 结算超时（false）时别删 selfDirty —— 让下一步再拍一次。
                  if (await freezeSelfFor(id)) selfDirty.delete(id);
                }
              } catch (err) {
                warn(`自我快照冻结失败（不影响对话）：${err?.message ?? err}`);
              }
              return next();
            },
            { prepend: true },
          )
        : null;

    // 记下每一轮的起止时刻。
    //
    // 回合装饰槽只把**轮次编号**递过来（`turn` 是 `turn/end` 里的那个数字），
    // 没有开始时间。而工具事件只带「什么时候落的账」，不带轮次号。
    // 于是「本回合记忆」只能靠时间窗猜 —— 猜不到就退回「现在 - 2 分钟」，
    // 结果每一轮历史回合的尾巴里都堆着最新那一轮的账（2026-11-06 主人报的）。
    //
    // 宿主在这两个事件里都给了 turn 号，就在这里把窗口钉死：
    //   agent/inbox/claimed  → 用户消息被认领，这一轮正式开始
    //   agent/turn-stopping  → 这一轮即将关闭，工具都跑完了
    const offTurnStart =
      typeof ctx.on === 'function'
        ? ctx.on('agent/inbox/claimed', (payload) => {
            try {
              ledger?.noteTurn(payload?.agent?.id, payload?.turn, { start: Date.now() });
            } catch (err) {
              warn(`记 turn 起点失败（不影响对话）：${err?.message ?? err}`);
            }
            // 回合开始：标记「她正在跑」。独处室不算 —— 那一轮里本来就该判入睡。
            // TurnGuard 按 sessionId 记时间戳：重复 claimed 只更新，不会累积成 2，
            // 而且超时会自动失效（见 lib/turn-guard.js 头注）。
            const sid = String(payload?.agent?.id ?? '');
            const priv = String(settings?.beatPrivateSessionId ?? '');
            if (!(sid && priv && sid === priv)) turnGuard.begin(sid);
          })
        : null;

    const offTurnEnd =
      typeof ctx.on === 'function'
        ? ctx.on('agent/turn-stopping', (payload) => {
            try {
              ledger?.noteTurn(payload?.agent?.id, payload?.turn, { end: Date.now() });
            } catch (err) {
              warn(`记 turn 终点失败（不影响对话）：${err?.message ?? err}`);
            }
            const sid = String(payload?.agent?.id ?? '');
            const priv = String(settings?.beatPrivateSessionId ?? '');
            if (!(sid && priv && sid === priv)) turnGuard.end(sid);
            // 她这一轮最后说的是不是「晚安」。异步，失败不影响收尾。
            void noteOwnWords(payload?.agent, payload?.turn).catch(() => {});
          })
        : null;

    /**
     * ── 回合被取消 / 报错时的兜底（2026-11-26 #17）──
     *
     * 用户点「停止生成」或者模型报错时，宿主**不一定会发 `agent/turn-stopping`**
     * （那条路直接进 catch/finally）。于是 `turnGuard` 里那个会话一直「在跑」，
     * 最长挂 30 分钟，期间入睡判断一直是被顶住的 —— 她明明已经停了，却不肯睡。
     *
     * 这两条事件是宿主真会发的：报错有 `agent/error`，状态变化有 `agent/status`
     * （status 变成 'idle' 就是「这一轮没了」）。听到任何一个都把闸放掉。
     * 幂等：`end` 对不存在的记录无害，重复调用也没关系。
     */
    const endTurnFor = (payload) => {
      const sid = String(
        payload?.agent?.id ?? payload?.agentId ?? payload?.sessionId ?? payload?.session?.id ?? '',
      );
      if (sid) turnGuard.end(sid);
    };
    const offAgentError =
      typeof ctx.on === 'function'
        ? ctx.on('agent/error', (payload) => {
            try {
              endTurnFor(payload);
            } catch (err) {
              warn(`回合报错后释放睡眠闸失败：${err?.message ?? err}`);
            }
          })
        : null;
    const offAgentStatus =
      typeof ctx.on === 'function'
        ? ctx.on('agent/status', (payload) => {
            try {
              const status = String(payload?.status ?? payload?.agent?.status ?? '');
              // 只认 idle：running 是「正在跑」，idle 才是「这一轮结束了」。
              if (status === 'idle') endTurnFor(payload);
            } catch (err) {
              warn(`回合状态变化后释放睡眠闸失败：${err?.message ?? err}`);
            }
          })
        : null;

    return () => {
      clearInterval(timer);
      d1();
      d2();
      dp();
      d3();
      ddream();
      dq?.();
      dself?.();
      dgate?.();
      dimp?.();
      offInbox?.();
      offSelfFreeze?.();
      offTurnStart?.();
      offTurnEnd?.();
      offAgentError?.();
      offAgentStatus?.();
    };
  }, 'forever: injection');

  // ── QQ 通道 ────────────────────────────────────────────────────────
  //
  // 这几块**都不进 inject**：`sessionController` / `agents` 是可选服务，
  // 缺了应该让 QQ 功能自己降级（面板显示「宿主不支持快回」），
  // 而不是让整个记忆插件起不来 —— 记忆是主功能，通道是外挂。
  const qq = {
    /** @type {NapCatManager | null} */
    manager: null,
    /** @type {OneBotChannel | null} */
    channel: null,
    /** @type {ConversationBridge | null} */
    bridge: null,
    /** @type {LocalChannel} */
    local: new LocalChannel(),
    /** @type {HeartbeatRouter | null} */
    router: null,
    /** 最近收到的消息（面板展示用，**不是记忆**）。 */
    recent: [],
    /** 消息流水（只给面板看，不入库）。 */
    incoming: [],
    /** 通道事件日志尾巴。 */
    events: [],
    lastError: null,
    autoStarted: false,
    /** @type {RoomKeeper | null} 按天开窗 + 每周整理 */
    room: null,
    /** @type {InboundDebouncer | null} 入站连发合并 */
    debouncer: null,
    /** 「正在输入」状态挂在谁身上（断开时要收掉） */
    typingPeer: null,
    /**
     * 判定「登不上了」的时刻与原因。给看门狗算宽限期用。
     * `at` = 0 表示现在没有待处理的登录故障。
     */
    loginLostAt: 0,
    loginLostState: '',
    /** 已经在收尾（停进程）中，防止看门狗重入。 */
    loginStopping: false,
    /** 上一次为什么被自动停掉（面板/排查用，进程停掉之后还在）。 */
    stoppedByLoginLost: null,
  };

  const qqLog = (msg) => {
    const line = { at: Date.now(), msg: String(msg) };
    qq.events.push(line);
    if (qq.events.length > 200) qq.events.splice(0, qq.events.length - 200);
    log(`[qq] ${msg}`);
  };

  /** QQ 安装根目录：settings 优先，空则落到数据目录下的默认位置。 */
  const qqDirOf = () => {
    const configured = String(settings.qqInstallDir ?? '').trim();
    if (configured) return configured;
    return join(dataDirOf(settings), 'channel', 'qq', 'napcat');
  };

  /** token 没有就生成一个，写回设置。用户永远不用看见它。 */
  const ensureToken = async () => {
    if (settings.qqToken) return settings.qqToken;
    const bytes = new Uint8Array(16);
    try {
      crypto.getRandomValues(bytes);
    } catch {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    await saveSettings({ qqToken: token });
    return token;
  };

  const buildChannel = async () => {
    const token = await ensureToken();
    const channel = new OneBotChannel({
      port: Number(settings.qqPort) || 3001,
      token,
      allowList: Array.isArray(settings.qqAllowList) ? settings.qqAllowList : [],
      log: qqLog,
      onState: (state, detail) => {
        qqLog(`状态 ${state}${detail?.reason ? `（${detail.reason}）` : ''}`);
      },
      onMessage: (msg) => {
        qq.recent.push({ ...msg, raw: undefined, at: Date.now() });
        if (qq.recent.length > 50) qq.recent.splice(0, qq.recent.length - 50);
        void onIncoming(msg);
      },
    });
    return channel;
  };

  /**
   * 收到一条 QQ 消息。
   *
   * ── 为什么**不**往 L3 写 ──
   *
   * 早先这里每条都 `appendEpisode({track:'person'})`，想着「留个底」。
   * 那是错的，两个理由（2026-11-02 主人指出）：
   *
   *   1. **消息本来就会进会话**。回复走的是 DSH 自己的会话窗口，
   *      那套记忆工具全都在 —— 有值得记的，模型自己会记进 L3（当下 / 余温），
   *      而且记得比「原话切片」好（它知道上下文、知道该归哪个区）。
   *   2. **自动写入会污染注入区**。那些条目会进注入，
   *      吃那 900 字符的预算，把真正重要的东西挤出去。
   *
   * 所以这里只做两件事：记一条通道日志（面板看）、交给 bridge 回话。
   * 记忆的事交给房间里的那个模型，它在对话里，判断力比这条管道强。
   */
  const onIncoming = async (msg) => {
    // ── 先把图存档（永远做，与开关无关）──
    //
    // 为什么放在这里而不是投递前：投递那条路只在「开关开着」时才走，
    // 开关关着时它压根不执行 —— 图就一张都不存了。
    // 存档零 token、只是磁盘，没有理由跟着开关走。
    //
    // 失败**不拦消息**：QQ 的图 URL 几分钟就过期，抓不到是常态。
    // 抓不到就空手往下走，文字照常投递。
    if (Array.isArray(msg.images) && msg.images.length > 0) {
      try {
        msg.savedFiles = await downloadImages({
          dataDir: dataDirOf(settings),
          messageId: msg.messageId || `${msg.peerId}-${msg.timestamp || Date.now()}`,
          images: msg.images,
          log: qqLog,
        });
        if (msg.savedFiles.length > 0) {
          qqLog(`存档 ${msg.savedFiles.length} 张图（${msg.savedFiles.map((f) => `图${f.index}`).join('、')}）`);
        }
      } catch (err) {
        msg.savedFiles = [];
        qqLog(`图片存档失败（不影响消息）：${err?.message ?? err}`);
      }
    }

    qq.incoming.push({
      peerId: msg.peerId,
      // 纯图消息的 text 是 `[图1]`，不是空的 —— 但也没有正文，这里照样记，
      // 面板上能看见「他发了一张图」，而不是一行空白。
      text: String(msg.text ?? '').slice(0, 80),
      images: Array.isArray(msg.images) ? msg.images.length : 0,
      saved: Array.isArray(msg.savedFiles) ? msg.savedFiles.length : 0,
      at: Date.now(),
    });
    if (qq.incoming.length > 50) qq.incoming.splice(0, qq.incoming.length - 50);

    if (!settings.qqAutoReply || !qq.bridge) return;

    // 连发的几句先攒一下：3 秒静默认为说完，最多等 10 秒。
    // 不攒的话「在吗」「在干嘛」「一会做什么」会各自跑一轮模型回三次 ——
    // 那不是人在聊天，是服务器在收请求。
    if (qq.debouncer) qq.debouncer.push(msg);
    else qq.bridge.enqueueBatch([msg]);
  };

  /**
   * 启动通道。
   *
   * @param {{auto?:boolean, startProcess?:boolean}} [opts]
   *   startProcess=false 用于「我只想连一个已经开着的 NapCat，别替我拉进程」。
   */
  /**
   * 建立房间管理器。
   *
   * 工作区路径来自 settings.qqWorkspacePath（默认 `Documents/鲸鱼娘的私人分组`）。
   * 目录不存在就建 —— 宿主 `workspaceRegistry.create` 要求目录已存在。
   */
  /**
   * 读一个**旧会话**的对话摘录（2026-11-26 #19，每周整理用）。
   *
   * 每周整理那条提示词投进今天的房间，可前 6 天的窗口都已经换下去了 ——
   * 不把摘录一起递过去，「整理这一周」实际上只看得到今天。
   *
   * 为了读到已归档的旧窗口，这里会临时解档 → resume → 读日志 → 释放句柄 → 再归档。
   * 任何一步失败都只返回空串：整理少一段摘录是遗憾，整理因此跑不起来才是故障。
   */
  const readSessionTranscript = async (sessionId, { maxChars = 1200, maxLines = 40 } = {}) => {
    const sid = String(sessionId ?? '');
    if (sid === '') return '';
    const agents = ctx.get?.('agents');
    if (!agents || typeof agents.resume !== 'function') return '';
    const registry = ctx.get?.('workspaceRegistry');
    let wasArchived = false;
    let handle = null;
    try {
      try {
        const state = typeof registry?.requireState === 'function' ? registry.requireState() : null;
        wasArchived = Boolean(
          (state?.archivedSessionIds ?? []).some((id) => String(id) === sid),
        );
        if (wasArchived && typeof registry?.unarchiveSession === 'function') {
          await registry.unarchiveSession(sid);
        }
      } catch {
        wasArchived = false;
      }
      let agent = agents.get?.(sid);
      if (!agent) {
        const options = agentOptionsOf();
        handle = await agents.resume({
          resumeSessionId: sid,
          ...(options ? { agentOptions: options } : {}),
        });
        agent = handle?.agent;
      }
      const events = agent?.session?.snapshotEvents?.() ?? [];
      const lines = [];
      for (const ev of events) {
        if (lines.length >= maxLines) break;
        if (ev?.type !== 'user/message' && ev?.type !== 'assistant/message') continue;
        const text = userTextOf(ev?.data?.message).replace(/\s+/g, ' ').trim();
        if (!text || /^\[图\d+\]$/.test(text)) continue;
        // 上上轮的那条整理提示词不是聊天内容，别让它滚进下一轮摘录。
        if (text.startsWith('【周期性整理】')) continue;
        const who = ev?.data?.message?.role === 'user' ? namesOf(settings).user : namesOf(settings).self;
        lines.push(`${who}：${text.slice(0, 120)}`);
      }
      return lines.join('\n').slice(0, maxChars);
    } catch (err) {
      qqLog(`读旧会话摘录失败（${sid.slice(0, 8)}…）：${err?.message ?? err}`);
      return '';
    } finally {
      if (handle) {
        try {
          await handle.dispose?.();
        } catch {
          /* 释放失败不影响摘录 */
        }
      }
      if (wasArchived) {
        try {
          await registry?.archiveSession?.(sid);
        } catch {
          /* 收不回去也不影响整理 */
        }
      }
    }
  };

  const ensureRoom = async () => {
    if (qq.room) return qq.room;
    const wsPath = qqWorkspacePath();
    await ensureDir(wsPath);
    const room = new RoomKeeper({
      // room.json 跟其它通道状态放一起，不丢进工作区
      dir: join(dataDirOf(settings), 'channel', 'qq'),
      getAgents: () => ctx.get?.('agents'),
      getSessionController: () => ctx.get?.('sessionController'),
      getWorkspaceRegistry: () => ctx.get?.('workspaceRegistry'),
      ensureWorkspace: async () => {
        const registry = ctx.get?.('workspaceRegistry');
        if (!registry || typeof registry.create !== 'function') return;
        try {
          // 工作区显示名跟着目录名走，不写死 —— 发布版里没有「肥鱼」这个人。
          // 2026-11-10：默认目录已改名「鲸鱼娘的私人分组」，这里的兜底名同步改。
          await registry.create(wsPath, basename(wsPath) || '鲸鱼娘的私人分组');
        } catch (err) {
          qqLog(`建工作区失败：${err?.message ?? err}`);
        }
      },
      getWorkspacePath: () => wsPath,
      // 整理时要把前几天的会话摘录附进提示词（#19）。
      readTranscript: readSessionTranscript,
      tidyEveryDays: Number(settings.qqTidyEveryDays) || 7,
      log: qqLog,
    });
    await room.load();
    qq.room = room;
    return room;
  };

  const qqWorkspacePath = () => {
    const configured = String(settings.qqWorkspacePath ?? '').trim();
    if (configured) return configured;
    // 默认跟 default-workspace 并列在 Documents 下。
    //
    // ── 2026-11-10：从「她的QQ」改成「鲸鱼娘的私人分组」──
    //
    // 主人定的口径：这个分组**不只装 QQ**。以后微信、电话、B站那些也都会建在这里，
    // 叫「她的QQ」名不副实 —— 一个从不用 QQ 的人，目录里却有个「她的QQ」，
    // 看起来就像装错了。
    //
    // 兼容链（新 → 中 → 旧），越靠前越优先，**已有的目录不搬不删**：
    //   鲸鱼娘的私人分组（新）
    //   她的QQ          （2026-11-03 那版的默认名）
    //   肥鱼QQ          （最早那版，带人格名）
    //
    // 为什么必须留着旧名字探测：改名等于换目录。会话文件还在旧目录里，
    // 而 `room.json` 指着某个 sessionId —— 新目录一建，那个 id 就找不到家了，
    // 表现是「今天的会话凭空消失、又重新开一个」。
    const home = process.env.USERPROFILE || process.env.HOME || '';
    const preferred = join(home, 'Documents', '鲸鱼娘的私人分组');
    const legacyNames = ['她的QQ', '肥鱼QQ'];
    try {
      if (!existsSync(preferred)) {
        for (const name of legacyNames) {
          const old = join(home, 'Documents', name);
          if (existsSync(old)) return old;
        }
      }
    } catch {
      /* 探不到就用新名字 */
    }
    return preferred;
  };

  /**
   * 拟人节奏参数：**每次现读**（2026-11-26 #20）。
   *
   * 早先在 `startQq` 里快照一份塞给 bridge / debouncer，于是面板上改
   * 「模仿真人打字速度」「气泡上限」「垫话时长」都要重启通道才生效 ——
   * 而设置页承诺的是「改完下一轮就生效」。
   *
   * 这个函数只读内存里的 `settings`（saveSettings 已经同步更新过），不碰磁盘。
   */
  const qqChattyNow = () => {
    const humanPace = settings.qqHumanPace !== false;
    return {
      // 拆分：跟「拟人节奏」开关**无关**，永远按配置拆（2026-11-08 主人定）。
      enabled: settings.qqChatty !== false,
      maxLen: Number(settings.qqBubbleMaxLen) || 60,
      maxBubbles: Number(settings.qqBubbleMax) || 5,
      // ── 以下是纯粹的「时间」，全部归 qqHumanPace 管 ──
      //
      // 关掉拟人节奏 = 时间全归零：不犹豫、不垫话、气泡之间不等。
      // 拆分出来的条数不变，只是一口气全发出去。
      // 0/未设 = 让她用 firstBubbleDelay 的 2~4 秒随机
      leadInMs: humanPace
        ? Number(settings.qqLeadInMs) > 0
          ? Number(settings.qqLeadInMs)
          : undefined
        : 0,
      // 跑这么久之后替她垫一句「等下」；0 = 关掉
      bridgeAfterMs: humanPace
        ? Number.isFinite(Number(settings.qqBridgeAfterMs))
          ? Number(settings.qqBridgeAfterMs)
          : 180000
        : 0,
      delayOpts: humanPace
        ? {
            minMs: Number(settings.qqBubbleGapMinMs) || 2500,
            maxMs: Number(settings.qqBubbleGapMaxMs) || 9000,
            perCharMs: Number(settings.qqTypingPerCharMs) || 400,
            wanderRate: Number.isFinite(Number(settings.qqWanderRate)) ? Number(settings.qqWanderRate) : 0.12,
          }
        : // 全零 = humanDelay 算出 0，sleep(0) 等于不发停
          { minMs: 0, maxMs: 0, perCharMs: 0, wanderRate: 0 },
    };
  };

  const startQq = async ({ auto = false, startProcess = true } = {}) => {
    // **「已经在了」要判断活着，不是判断对象存在。**
    //
    // 早先这里只有 `if (qq.channel) return already`，结果：connect 失败后
    // channel 对象还挂在 `qq.channel` 上（赋值在 connect 之前），
    // 之后每次点「启动」都被这一行挡回去 —— 什么都不做、也不报错，
    // 表现就是「点了启动没反应」（2026-11-03 实测）。
    // 现在只有「对象在、而且真的连着」才算 already；否则先收拾掉再重建。
    if (qq.channel) {
      const st = qq.channel.snapshot?.() ?? null;
      const alive = Boolean(st?.online) || st?.state === 'connecting';
      if (alive) return { ok: true, already: true };
      qqLog(`发现一个没连上的通道（state=${st?.state ?? '?'}），先清掉再重建`);
      try {
        qq.channel.disconnect?.();
      } catch {
        /* 断不掉也要继续重建 */
      }
      qq.channel = null;
    }
    qq.lastError = null;
    // 手动/自启一起走这里：把上一次「被自动停掉」的账清掉，否则看门狗会马上又停一次。
    qq.loginLostAt = 0;
    qq.loginLostState = '';
    qq.loginStopping = false;
    qq.stoppedByLoginLost = null;
    qqLog('开始启动 QQ 通道…');

    // 1) 本地通道永远在。它是降级锚点。
    qq.router = new HeartbeatRouter({ channels: [], log: qqLog });

    // 2) 快回：要 `agents` 服务。没有就只记不回，不报错。
    // 走 agents + 会话日志轮询，不走 sessionController + 事件订阅 ——
    // 后者的 `session/event` 是作用域过滤的，插件根上下文收不到子会话事件（见 conversation.js 头注）。
    const agents = ctx.get?.('agents');

    // 2a) 房间管理：按天开窗、每周整理。**必须在 bridge 之前建好**，
    // 因为 bridge 每轮都要问它「今天用哪个会话」。
    const room = await ensureRoom();
    qq.room = room;
    // 手动「启动」也要补上一次整理基线（2026-11-26 #19）。
    // 以前只有自启那条路调了：手动启动的用户 lastTidyAt 永远是 0，
    // `dueForTidy` 于是永远 false —— 每周整理永远不会触发。
    await room.markTidyBaseline();

    // ── 拟人节奏总开关（2026-11-08）──
    //
    // 只管「时间」：看手机的随机等待、开口前的犹豫、气泡之间的打字停顿、
    // 走神、垫一句「等下」、正在输入。
    // **不管「形态」** —— 拆几条气泡、在哪个逗号断，由 qqChatty 单独管，永远开着。
    //
    // 2026-11-26 #20：这里不再快照，改传 `getChatty` —— bridge 每次发消息现读。
    const bridge = new ConversationBridge({
      getAgents: () => ctx.get?.('agents'),
      // 冷恢复必须带模型：只传 resumeSessionId 时 agent 拼提示那一刻没有模型，
      // 而人格段里有 {{model}}，会直接抛（2026-11-03 实测）。
      getDefaultModel: () => ctx.get?.('agentDefaultModel'),
      // ── 看图 ──
      //
      // **存档和看图是两件事，走的不是同一条路：**
      //   · 存档在 onIncoming 里做，**永远做**（零 token，只是磁盘）——
      //     图丢了就再也拿不回来，而且面板上要能看见「他那天发了张什么」。
      //   · 交给模型只在开关开着时做。关着的话 `_buildContent` 连这里都不会调。
      //
      // 早先想把两件事都塞进 prepareMedia，结果发现开关关着时它压根不被调用，
      // 图就一张都不会存 —— 注释写着「存档永远做」，代码干的是相反的。
      //
      // **每轮现问开关**，不缓存：用户在面板上关掉，下一轮就生效。
      visionEnabled: () => settings.qqImageVision === true,
      prepareMedia: async (msg) => {
        // 图已经在 onIncoming 里存好了，这里只负责交给宿主的附件服务。
        const files = Array.isArray(msg.savedFiles) ? msg.savedFiles : [];
        if (files.length === 0) return [];
        return admitImages({
          attachments: ctx.get?.('attachments'),
          files,
          log: qqLog,
        });
      },
      // getSessionId 只用于显示；真正用哪个由 resolveSession 每轮现问。
      getSessionId: () => String(room?.state?.sessionId ?? settings.qqSessionId ?? ''),
      resolveSession: async () => {
        try {
          const id = await room.currentSession();
          // 顺手同步到 settings：面板要显示、重启后也要能立刻知道
          if (id && id !== settings.qqSessionId) await saveSettings({ qqSessionId: id });
          return id;
        } catch (err) {
          qqLog(`取今天的会话失败：${err?.message ?? err}`);
          return String(settings.qqSessionId ?? '');
        }
      },
      setSessionId: async (id) => {
        await saveSettings({ qqSessionId: id });
      },
      sendOut: async (text, opts) => {
        // 回给**这一批消息的主人**（2026-11-26 #20）：
        // 批次带进来的 peerId 最准；没有（心跳主动开口）才退回「最后发消息的人」，
        // 再没有就用白名单第一位 —— 配置里的 qqUin 是「登录的号」，不是「跟谁说话」。
        const peer = String(opts?.peerId ?? '') || lastPeerId() || (Array.isArray(settings.qqAllowList) ? settings.qqAllowList[0] : '');
        if (!peer) {
          qqLog('没有可回复的对端：还没收到过消息，白名单也是空的');
          return { ok: false, error: '没有对端' };
        }
        const res = await qq.router?.send({ peerId: peer, text, images: opts?.images });
        if (!res?.ok) qqLog(`回复发送失败：${res?.error}`);
        // 真正开口了就收掉「正在输入」—— 一直挂着会比不显示更假
        if (qq.typingPeer) {
          void qq.channel?.setTyping?.(qq.typingPeer, false);
          qq.typingPeer = null;
        }
        return res;
      },
      // 心跳高的时候，第一条气泡几乎没有犹豫 —— 人真的会秒回。
      hot: () => currentHeart?.hot === true,
      // 心冷的时候反过来：第一条拖长 2~3 倍。不吵不闹，就是慢。
      cold: () => currentHeart?.mood === 'cold',
      // 构造时给一份「出厂值」，真正的取值每次都走 getChatty 现读（#20）。
      chatty: qqChattyNow(),
      getChatty: qqChattyNow,
      log: qqLog,
      // 回合失败时把「正在输入…」收掉 —— 否则对面一直显示在打字，像卡死。
      onTurnFailed: (err) => {
        if (qq.typingPeer) {
          void qq.channel?.setTyping?.(qq.typingPeer, false);
          qq.typingPeer = null;
        }
        qq.lastError = String(err ?? '回合失败');
      },
    });
    qq.bridge = bridge;
    if (!agents) qqLog('宿主没有 agents 服务，QQ 消息不自动回复');
    else if (room.snapshot().sessionId) qqLog(`QQ 房间：${room.snapshot().day}（${room.snapshot().sessionId.slice(0, 8)}…）`);

    // 2b) 入站：随机等一会儿「看手机」，到点时手上攒了几条就交几条。
    // 不再有静默窗口 / 忙时窗口 / isBusy 判断 —— 那些是想让它「知道你说完没有」，
    // 那是个假需求，而且每加一层就多一种坏法（2026-11-03 简化）。
    //
    // 拟人节奏关掉时 min/max 都是 0：消息一来立刻交出去（等于没有 debounce）。
    // 那时「几条一起答」也就不会发生了 —— 那本来就是拟人的一部分。
    qq.debouncer = new InboundDebouncer({
      minMs: Number(settings.qqLookMinMs) || 3000,
      maxMs: Number(settings.qqLookMaxMs) || 12000,
      // 每次「看手机」前现读：面板改完 qqLook*，下一条消息就按新节奏等（#20）。
      getTiming: () => {
        const hp = settings.qqHumanPace !== false;
        return {
          minMs: hp ? Number(settings.qqLookMinMs) || 3000 : 0,
          maxMs: hp ? Number(settings.qqLookMaxMs) || 12000 : 0,
        };
      },
      onBatch: (batch) => {
        if (!qq.bridge) return;
        // 在想的三十秒里主动显示「正在输入…」—— 那是这三十秒里唯一
        // 能让人知道「她还在」的信号。等真正开始发气泡时就停掉。
        // 拟人节奏关掉时也不发：那是「装人」，不是「快」。
        const livePace = settings.qqHumanPace !== false;
        if (livePace && settings.qqTypingIndicator !== false) {
          const peer = batch[0]?.peerId ?? lastPeerId();
          if (peer) {
            qq.typingPeer = peer;
            void qq.channel?.setTyping?.(peer, true);
          }
        }
        // peerId 一路带进 bridge：回复只发给这一批的对端，不靠 lastPeerId 猜（#20）。
        qq.bridge.enqueueBatch(batch, { peerId: batch[0]?.peerId ?? '' });
      },
      log: qqLog,
    });

    // 3) **先拉进程，再连 WS。**
    // 顺序反了的话，WS 会对着一个没人在听的端口重连到天荒地老，
    // 而面板上只显示「掉线重连中」—— 看不出真正原因是「进程根本没起」。
    // （2026-11-02 实测踩到：点了启动，重连 6 次，NapCat 一个进程都没有。）
    const manager = await ensureManager();
    if (startProcess && manager.version) {
      // 判断「要不要拉进程」问的是**端口**，不是自己手里的句柄 ——
      // DSH 重启后句柄没了，但 NapCat 还活着（它是独立进程）。
      // 拿句柄判断会导致重复拉起、两个进程抢同一个端口（2026-11-02 设计修正）。
      const alreadyUp = manager.isRunning() || (await manager.portInUse(Number(settings.qqPort) || 3001));
      if (!alreadyUp) {
        // **先写配置，再拉进程。** NapCat 只在启动时读配置；
        // 先起进程再写配置 = 这一轮白跑，WS 端口根本没开。
        try {
          const cfg = await applyConfigs(manager);
          qqLog(`配置已写入：onebot=${cfg.onebot ? 'yes' : 'no'} webui=${cfg.web ? 'yes' : 'no'}`);
        } catch (err) {
          qqLog(`写配置失败（继续尝试启动）：${err?.message ?? err}`);
        }
        qqLog('正在拉起 NapCat 进程…');
        try {
          const started = await manager.start({ uin: String(settings.qqUin ?? '') || undefined });
          if (started.ready?.ws) qqLog('NapCat 就绪（WS 服务已开）');
          else if (started.ready?.qrcode) qqLog('NapCat 就绪，等待扫码');
          else qqLog(`NapCat 起来了但没等到就绪信号：${started.ready?.reason ?? '未知'}`);
        } catch (err) {
          qq.lastError = `NapCat 启动失败：${err?.message ?? err}`;
          qqLog(qq.lastError);
        }
      } else if (manager.isRunning()) {
        qqLog('NapCat 已在运行（本进程拉起的）');
      } else {
        // 端口有人听、但我们没句柄 = 上一个 DSH 留下的。接管，不重起。
        qqLog('检测到已有的 NapCat 在监听端口，直接接管（不重复拉起）');
      }
    } else if (!manager.version) {
      qqLog('还没安装 NapCat，只连已有的 WS');
    } else if (!startProcess) {
      // 明确关掉「自动拉起」：只连，不管进程。这时候 WS 连不上是**预期**的，
      // 说出这句话比让人对着「重连中」猜半天强。
      qqLog('按设置不自启进程，只连已有的 WS（没开 NapCat 就会一直重连）');
    }

    // 4) 再连 WS
    const channel = await buildChannel();
    qq.channel = channel;
    await channel.connect();
    // 连上是**异步**的（connect 只是发起握手）。这里只确认"已经发出去了"，
    // 真正的在线状态看 `channel.snapshot().online` / 探活。
    const st = channel.snapshot?.() ?? null;
    qqLog(`WS 已发起连接（state=${st?.state ?? '?'}）`);

    // 5) 路由：QQ 优先，本地兜底
    qq.router = new HeartbeatRouter({ channels: [channel, qq.local], log: qqLog });

    qqLog(auto ? 'QQ 通道已就绪（随 DSH 自启）' : 'QQ 通道已就绪');
    return { ok: true, state: st?.state ?? null };
  };

  const ensureManager = async () => {
    if (qq.manager) return qq.manager;
    const manager = new NapCatManager({
      installDir: qqDirOf(),
      port: Number(settings.qqPort) || 3001,
      log: qqLog,
    });
    // 登不上去只上报，停不停由看门狗决定（要给二维码留时间）。
    manager.onLoginLost = (state, detail) => {
      if (qq.loginLostAt) return; // 已经有一条在等宽限期了，不重置计时
      qq.loginLostAt = Date.now();
      qq.loginLostState = state;
      qqLog(`登录故障（${state}）：${String(detail ?? '').slice(0, 80)}`);
    };
    // 扫码登录成功：这时才第一次知道真实号（2026-11-26 #18）。
    manager.onLogin = (uin) => {
      void adoptLoginUin(manager, uin);
    };
    await manager.init();
    qq.manager = manager;
    return manager;
  };

  /**
   * 扫码登录之后，把「真实 QQ 号」补进配置（2026-11-26 #18）。
   *
   * 三件事：
   *   1. 补写 `onebot11_<uin>.json`（按账号的 WS 配置）；
   *   2. 回存 `settings.qqUin`，下次启动就能直接 `-q` 快速登录 + 写专属配置；
   *   3. 如果这一轮的 WS 端口还没起来（说明只有全局配置、或者压根没写），
   *      平滑重启一次 —— NapCat 只在启动时读配置。
   *
   * 只在「配置是这次新写的」且「WS 没就绪」时重启：刚扫完码又把进程杀掉重来，
   * 万一快速登录失败就要再扫一次，所以能不重启就不重启。
   */
  let uinAdoptRestarted = false;
  const adoptLoginUin = async (manager, uin) => {
    if (!/^\d{5,12}$/.test(String(uin ?? ''))) return;
    const before = String(settings.qqUin ?? '');
    try {
      const cfg = await manager.writeOneBotConfig({
        uin,
        port: Number(settings.qqPort) || 3001,
        token: await ensureToken(),
      });
      if (before !== uin) {
        await saveSettings({ qqUin: String(uin) });
        qqLog(`扫码登录的号是 ${String(uin).slice(0, 3)}***，已回存到设置`);
      }
      if (!cfg.created) return;
      const wsUp = Number(manager.wsReadyAt) >= Number(manager.startedAt) && manager.wsReadyAt > 0;
      if (wsUp || uinAdoptRestarted) return;
      uinAdoptRestarted = true;
      qqLog('按账号的 OneBot 配置刚写好，NapCat 只在启动时读它 —— 平滑重启一次让 WS 端口就绪');
      await manager.restart({ uin: String(uin) });
    } catch (err) {
      uinAdoptRestarted = false;
      qqLog(`补写按账号配置失败（不影响对话）：${err?.message ?? err}`);
    }
  };

  /** 把设置代写成 NapCat 的两份配置，并要求重启才生效。 */
  const applyConfigs = async (manager) => {
    const token = await ensureToken();
    const uin = String(settings.qqUin ?? '');
    const web = await manager.writeWebUiConfig({ host: '127.0.0.1', port: 6099 });
    // ── uin 为空也要写（2026-11-26 #18）──
    // 纯扫码登录时还没有号；不写配置的话，NapCat 登录成功后根本不会开 WS 端口，
    // 表现就是「扫完码一直连不上」。空号时写的是全局 `onebot11.json`。
    const onebot = await manager.writeOneBotConfig({ uin: uin || undefined, port: Number(settings.qqPort) || 3001, token });
    return { web, onebot, note: '配置已写入；NapCat 只在启动时读配置，改动后需要重启' };
  };

  /**
   * 最近一条私聊的对端 —— **回复要回给他，不是回给配置里的号。**
   *
   * `settings.qqUin` 是「NapCat 登录的号」（机器自己的身份），
   * 跟「谁在跟我说话」完全是两件事。早先这里拿 qqUin 兜底，
   * 结果是回复发给了自己（2026-11-02 修）。
   */
  const lastPeerId = () => {
    const last = qq.recent[qq.recent.length - 1];
    return last?.peerId ?? '';
  };

  // ── 心跳调度器 ─────────────────────────────────────────────────────
  //
  // 宿主里唯一一件会「自己到点做事」的东西。每 5 分钟看一次表：
  // 能量攒满没有、心率在不在窗口里、主人在哪儿、这一掷要不要开口。
  //
  // 它不生成台词。台词由当天那个会话里的模型说 —— 这里只负责：
  // 判断时机、选通道、把冲动递进去、记账。

  const qqOnlineNow = () => {
    if (settings.qqEnabled !== true || !qq.channel) return false;
    try {
      return qq.channel.snapshot?.()?.online === true;
    } catch {
      return false;
    }
  };

  const qqPeer = () =>
    lastPeerId() || (Array.isArray(settings.qqAllowList) ? settings.qqAllowList[0] : '');

  /**
   * 这次走哪条通道。
   *
   * 主人最近在 DSH 里说过话（而且不是 QQ 进来的）→ 他就在电脑前，优先 DSH。
   * 否则 QQ 在线 → QQ。QQ 没登录 / 没对端 → 回落到 DSH。
   * DSH 永远兜得住，因为当天会话总会有一个。
   */
  const heartbeatChannel = () => {
    const minutes = Math.max(1, Number(settings.beatDshActiveMinutes) || 30);
    const dshActive = presence.lastDshAt > 0 && Date.now() - presence.lastDshAt < minutes * 60 * 1000;
    if (dshActive) return 'dsh';
    if (qqOnlineNow() && qqPeer()) return 'qq';
    return 'dsh';
  };

  /**
   * 读宿主默认模型，冷恢复独处室/当天会话时必须带上（否则 {{model}} 缺值）。
   */
  const agentOptionsOf = () => {
    try {
      const dm = ctx.get?.('agentDefaultModel');
      const sel = dm?.currentSelection?.();
      if (!sel?.provider || !sel?.model) return undefined;
      return {
        provider: String(sel.provider),
        model: String(sel.model),
        ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}),
      };
    } catch {
      return undefined;
    }
  };

  /**
   * 独处室：一个不挂侧栏、只用来做「说不说」决定的私有会话。
   *
   * ── 为什么需要它 ──
   *
   * 如果决定和发送都在当天会话里做，模型思考时写下的草稿、
   * 或者它选择「不说」时回的 `[不说]`，都会留在主人的会话里。
   * 独处室把这些都关在门后；只有最终那句会被追加到当天会话。
   *
   * ── 2026-11-10：改成一轮一弃（主人定）──
   *
   * 原来这个 id 建一次就永久复用（存在 `settings.beatPrivateSessionId` 里）。
   * 后果是真库上量出来的：同一个独处室跑了 26 轮、解压后 1 MB ——
   * 每次决策都要把全部历史重发一遍，第 26 轮比第 1 轮贵十几倍。
   *
   * 而它其实**不需要历史**：该知道的东西（现在几点、精神多少、主人最近说了什么、
   * 想提的那件事）全在 `composeImpulse` 拼出来的那段 prompt 里。
   * 上一轮说没说话、为什么沉默，这一轮压根用不上。
   *
   * 所以改成：**每次决策新建一个，跑完立刻归档、id 清空。**
   * 效果一模一样（草稿照样藏得住），但上下文永远是干净的。
   *
   * 代价只有一个：她不记得「上回为什么选择不说」。
   * 而真库上那 26 轮里她输出是 0 字 —— 说明这个记忆本来就没被用上过。
   */
  const ensurePrivateSession = async ({ fresh = false } = {}) => {
    const existing = fresh ? '' : String(settings.beatPrivateSessionId ?? '');
    if (existing) return existing;
    const sc = ctx.get?.('sessionController');
    if (!sc || typeof sc.create !== 'function') throw new Error('宿主没有 sessionController，建不了独处室');
    await ensureRoom();
    const cwd = qqWorkspacePath();
    const value = await sc.create(cwd ? { cwd } : {});
    const id = String(value?.sessionId ?? '');
    if (!id) throw new Error('独处室创建没有返回 sessionId');
    try {
      if (typeof sc.rename === 'function') await sc.rename({ sessionId: id, title: '独处' });
    } catch {
      /* 名字失败不影响用 */
    }
    try {
      const registry = ctx.get?.('workspaceRegistry');
      const ws = registry && typeof registry.resolveByPath === 'function'
        ? await registry.resolveByPath(cwd)
        : null;
      if (ws?.attachSession) await ws.attachSession(id);
      // 归档 = 从侧栏隐藏；日志还在，resume 仍然能载入。
      if (registry?.archiveSession) await registry.archiveSession(id);
    } catch (err) {
      qqLog(`独处室挂载/隐藏失败（不影响使用）：${err?.message ?? err}`);
    }
    // 只记「现在这个」，供本轮用；下一轮会被 fresh 覆盖掉。
    await saveSettings({ beatPrivateSessionId: id });
    qqLog(`独处室已建：${id.slice(0, 8)}…`);
    return id;
  };

  /**
   * 扔掉这一轮的独处室：清掉 id，让下次决策开新的。
   *
   * 为什么不在这里删会话文件：那是宿主的地盘，插件只该管「下次用哪个」。
   * 归档已经让它从侧栏消失，日志留着还能回查（万一她说了怪话）。
   */
  const dropPrivateSession = async () => {
    if (!settings.beatPrivateSessionId) return;
    await saveSettings({ beatPrivateSessionId: '' });
  };


  /** 会话里最大的轮次号。 */
  const lastTurnOf = (session) => {
    let max = 0;
    for (const ev of session?.snapshotEvents?.() ?? []) {
      if (ev?.type !== 'turn/end') continue;
      const n = Number(ev.data?.turn);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return max;
  };

  /**
   * 当天会话最近几句 —— **2026-11-10 停用，不要它了**。
   *
   * ── 它原来想干什么 ──
   *
   * 给独处室一点「你们刚才聊到哪儿」的上下文。听起来合理。
   *
   * ── 为什么删 ──
   *
   * 它读的是**当天那个心跳会话**，可主人的话通常不进那个会话 ——
   * 他在自己的窗口里跟本鱼说话，心跳这一侧只有它自己写进去的那几句。
   *
   * 实测（2026-11-10 22:59 那一轮）：主人刚说了「我去洗澡哦」，
   * 这段却只捞到她自己 21:58 说的「你倒是睡得着？」，于是她以
   * 「这一小时里只有我在说话」为前提出门，说出「洗了一个小时了吧，
   * 是不是又赖在热水里不肯出来」——**不是她想错了，是这一段只给了半边的证据。**
   *
   * 而且它和 `whereLine` 重复：那边已经有「他最后说：『……』」（跨通道、
   * 12 小时窗口），那才是「半夜还记得你说过晚安」真正靠的东西。
   *
   * 函数留着不删是因为「导入历史对话」将来可能还要按同样规则捞；
   * **当前没有任何调用点**。
   */
  // eslint-disable-next-line no-unused-vars
  const recentTranscript = (sessionId, limit = 4) => {
    try {
      const agent = ctx.get?.('agents')?.get?.(sessionId);
      const events = agent?.session?.snapshotEvents?.() ?? [];
      const out = [];
      for (let i = events.length - 1; i >= 0 && out.length < limit; i -= 1) {
        const ev = events[i];
        if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue;
        const text = userTextOf(ev.data?.message).replace(/\s+/g, ' ').trim();
        if (!text || /^\[图\d+\]$/.test(text)) continue;
        const who = ev.data?.message?.role === 'user' ? namesOf(settings).user : namesOf(settings).self;
        out.push(`${who}：${text.slice(0, 90)}`);
      }
      return out.reverse().join('\n');
    } catch {
      return '';
    }
  };

  /**
   * 把一句 assistant 消息追加到当天会话。
   *
   * 不跑模型：台词已经在独处室决定好了，这里只把它放进当天历史。
   * 用 `surfaceOp:'append'`，UI 会把它当一条她说的话显示；下一轮也读得到。
   *
   * ── 2026-11-08 补：回合号必须和活着的 agent 对齐 ──
   * 见下面 syncAgentTurn 的说明。写完这一轮要把 agent 的计数器拉到同一个号，
   * 否则它下次开口会从旧号重开，写出重号回合，整份日志就再也加载不了。
   */
  /**
   * 把活着的 agent 的回合计数器对齐到日志。
   *
   * ── 2026-11-08 修：回合号撞车 ──
   *
   * 宿主 `ReactLoopAgent` 自己有个 `phase.lastTurn`，构造时从 turnBoundary 投影
   * 读一次，之后**只有它自己开回合时才加一**。心跳是绕过它直接 `session.append`
   * 写日志的，日志往前走了，它那个计数器原地不动。
   *
   * 于是同一个会话出现两条回合号线：心跳按日志算（7、8、9），agent 按自己的
   * 记性算（还是 6，下次开 7）。重号之后整份日志下次加载直接
   * `SessionFormatError: turn/start does not open the expected turn`，
   * 那天的分组会话就再也打不开了（2026-11-08 ce941a80 就是这么坏的）。
   *
   * 写回前先对齐，agent 下次开口就不会撞。
   * @returns {boolean} 是否真的对齐上了（宿主改了内部字段名就返回 false）
   */
  const syncAgentTurn = (agent, turn) => {
    try {
      const phase = agent?.phase;
      if (!phase || typeof phase !== 'object' || !('lastTurn' in phase)) return false;
      if (!(Number(phase.lastTurn) >= turn)) phase.lastTurn = turn;
      return true;
    } catch {
      return false;
    }
  };

  /**
   * 这个会话里「第一条进 surface 的消息」现在是什么。
   *
   * @returns {'empty'|'system'|'other'} empty = 还没人写过（心跳可以自己补门牌）；
   *   system = 已经是系统提示（正常）；other = 被别的消息占了（日志已经坏了）
   */
  const surfaceHeadState = (session) => {
    const SURFACE_TYPES = new Set([
      'system/message',
      'user/message',
      'developer/message',
      'assistant/message',
      'tool/result',
    ]);
    const events = session?.snapshotEvents?.() ?? [];
    for (const ev of events) {
      if (!SURFACE_TYPES.has(ev?.type)) continue;
      return ev.type === 'system/message' ? 'system' : 'other';
    }
    return 'empty';
  };

  /**
   * 给空会话补一块「门牌」—— 第一条进 surface 的必须是 system/message。
   *
   * ── 为什么只补第一条（2026-11-13 主人问的）──
   *
   * 宿主的规矩只管**第一条**：`protectedHead` 一旦被第一条 system/message 定下来，
   * 后面 append 什么都合法。所以补一次就够，不用每条都补 —— 每条都补反而会在
   * 上下文里塞一堆没用的系统消息。
   *
   * ── 它会不会污染模型的上下文 ──
   *
   * 不会。等主人第一次说话、宿主真的跑一轮时，宿主自己的 `systemPrompt.project()`
   * 会**替换**掉 surface 上那条系统提示（26.11.11 的日志里 seq 48 替换 seq 13、
   * seq 83 替换 seq 48 就是这个动作）。我们这条占位会被真正的系统提示顶掉。
   *
   * 退一步说，就算宿主选择追加而不是替换，日志依然是合法的（protectedHead 已定），
   * 只是上下文里多一行字 —— 比「整份会话打不开」好得多。
   */
  const writeSurfaceHeadPlaceholder = (session, turn, step) => {
    session.append(
      'system/message',
      {
        turn,
        step,
        message: {
          role: 'system',
          id: `forever-placeholder-${Date.now()}`,
          content: [{ type: 'text', text: '(系统提示占位)' }],
          // 用 system-prompt 这个 kind：宿主的 project() 认它，会把它当成
          // 「这一格里的系统提示」去替换，而不是另起一条。
          source: { kind: 'system-prompt' },
        },
      },
      { surfaceOp: 'append' },
    );
  };

  const appendAssistantMessage = async (sessionId, text) => {
    const agents = ctx.get?.('agents');
    if (!agents) throw new Error('宿主没有 agents 服务');
    let agent = agents.get?.(sessionId);
    let handle = null;
    if (!agent) {
      // ── 2026-11-10：归档的会话不能直接 resume ──
      //
      // 主人的今天窗口被归档过，`currentSession()` 早先没认出来（见 room.js 的
      // `_isArchived`），于是这里拿到的就是一个归档 id。resume 它会在宿主的
      // 归档闸门那里失败，而错误只进 qqLog —— 事后完全查不出来。
      //
      // room 那边的判定已经修了（源头就不会再给归档 id）；这里再兜一层：
      // 真要撞上，先把它解档再 resume。解档是幂等的，多调一次没有副作用。
      try {
        const registry = ctx.get?.('workspaceRegistry');
        const archived =
          typeof registry?.requireState === 'function'
            ? (registry.requireState()?.archivedSessionIds ?? []).some(
                (id) => String(id) === String(sessionId),
              )
            : false;
        if (archived) {
          qqLog(`当天会话已归档，临时解档再写入（${String(sessionId).slice(0, 8)}…）`);
          if (typeof registry?.unarchiveSession === 'function') {
            await registry.unarchiveSession(sessionId);
          }
        }
      } catch (err) {
        qqLog(`解档当天会话失败（继续试 resume）：${err?.message ?? err}`);
      }
      const options = agentOptionsOf();
      handle = await agents.resume({
        resumeSessionId: sessionId,
        ...(options ? { agentOptions: options } : {}),
      });
      agent = handle.agent;
    }
    /**
     * ★ 2026-11-26 #17：句柄要还。
     *
     * 以前只在「回合号对不上」那条退路里 dispose —— 而 `synced === true` 是常态，
     * 于是每恢复一次就永久泄漏一个宿主 Agent 租约。心跳一天几百次，重启前只会越攒越多。
     * 现在无论写成功、跳过（NO_SURFACE_HEAD）还是抛错，`finally` 里都放回去。
     * 日志已经落盘，下一次 resume 会照着日志把回合号读对。
     */
    try {
      if (String(agent?.status) === 'running') throw new Error('当天会话正在跑');
    const session = agent?.session;
    if (!session || typeof session.append !== 'function') throw new Error('当天会话不能追加消息');
    // ── 2026-11-12/13：别抢系统提示的位置 ──
    //
    // 详见 surfaceHeadState / writeSurfaceHeadPlaceholder 的头注。
    //
    // 三态处理：
    //   empty  → 心跳是今天第一个开口的。先补一块门牌（system/message），
    //            再写这句。**只补这一次**，后面每条都不用管了。
    //   system → 正常，直接写。
    //   other  → 位置已经被别的消息占了（日志已坏）。不写，交给修复脚本。
    const headState = surfaceHeadState(session);
    if (headState === 'other') {
      const err = new Error('会话第一条不是系统提示（日志已坏），这一句不写');
      err.code = 'NO_SURFACE_HEAD';
      throw err;
    }
    const turn = lastTurnOf(session) + 1;
    const step = 1;
    // 日志校验要求 `assistant/message` 落在一个开着的 turn + step 里。裸追加一条
    // assistant/message 会写出一条「没有回合的消息」，下次加载直接
    // SessionFormatError: assistant/message does not match an open turn and step
    // （2026-11-07 因此坏掉两个分组会话）。所以这里包成一个独立的小回合。
    session.append('turn/start', { turn });
    session.append('step/start', { turn, step });
    if (headState === 'empty') {
      // 今天还没人说过话 —— 心跳是第一个。补门牌，位置从此定下来。
      writeSurfaceHeadPlaceholder(session, turn, step);
      qqLog(`当天会话还是空的，先补了系统提示占位（turn ${turn}）`);
    }
    session.append(
      'assistant/message',
      {
        turn,
        step,
        message: {
          role: 'assistant',
          id: `heartbeat-${Date.now()}`,
          content: [{ type: 'text', text }],
          source: { kind: 'model', provider: 'forever', model: 'heartbeat' },
        },
        stream: [],
      },
      { surfaceOp: 'append' },
    );
    session.append('step/end', { turn, step });
    session.append('turn/end', { turn, reason: { kind: 'completed' } });
    // 日志写完了，现在把 agent 的计数器拉齐 —— 否则它下次开口会从旧号重开，
    // 写出重号回合，整份日志就废了。
    const synced = syncAgentTurn(agent, turn);
      if (!synced) {
        qqLog(`回合计数器对不上（agent 已活着，无法释放）：本次写 turn ${turn}，下次开口可能重号`);
      }
      return { turn };
    } finally {
      if (handle) {
        try {
          await handle.dispose?.();
        } catch {
          /* 释放失败也不影响这一条已经写进日志的消息 */
        }
      }
    }
  };

  /**
   * 醒来的唯一出口。长按叫醒、自然醒、稀有早醒都走这里 ——
   * 三个入口一套算法，才不会出现「长按回 80、自然醒回 40」这种事。
   */
  const wakeUp = async ({ reason = 'manual', announce = true } = {}) => {
    const now = Date.now();
    const state = await store.readBeat();
    const { next, sleptHours, energy, short } = settleWake(state, settings, now, reason);
    let after = next;
    // 睡得好心情会好一点，没睡够会有点蔫；中间那档交给 2 小时半衰期慢慢落。
    // 走 bumpMoodOnly：睡觉不喂张力 —— 那是「他的事」和「这段对话在不在」的范畴。
    if (sleptHours >= 6) after = bumpMoodOnly(after, settings, 'sleepGood', now);
    else if (sleptHours < 4) after = bumpMoodOnly(after, settings, 'sleepShort', now);
    await store.writeBeat(after);
    await saveSettings({ beatEnabled: true, beatOnAt: now });
    currentHeart = heartSnapshot(after, settings, now);
    await store.appendBeatLog({
      at: now,
      type: 'wake',
      hr: Math.round(currentHeart.hr),
      baseline: Math.round(currentHeart.baseline),
      energy,
      sleepHours: sleptHours,
      reason,
      short: !!short,
      shortWakeCount: Number(after.shortWakeCount) || 0,
    });
    if (announce) qqLog(`醒了（${reason}）：睡了 ${sleptHours.toFixed(1)}h，精神 ${energy}`);
    return { ok: true, energy, sleptHours, reason, enabled: true };
  };
  // 上面那个壳在这里填上：570 行的「他一说话就叫醒」要用它。
  wakeUpRef.current = wakeUp;

  /**
   * 去睡。`hours` 是计划睡多久，实际醒来的时间会带浮动（见 planWakeAt）。
   *
   * 关掉 beatEnabled 不是「停用功能」，是「她去睡了」—— 和长按那套语义一致。
   */
  const goToSleep = async (hours = 8, reason = 'decided') => {
    const now = Date.now();
    const state = await store.readBeat();
    // ── 幂等（2026-11-13 修）──
    //
    // 真库上量出来的一对：`sleep reason:tool` 之后 4.6 秒又来一条
    // `sleep reason:decided`，计划 12 小时被后面那条覆盖成另一次 wakeAt。
    // 原因是 `forever_beat sleep` 不给 beatBusy 置位，而调度器可能正有一轮
    // tick 跑在独处室里；它回来看到「还醒着」也判断要睡。
    // 已经睡着了就别再睡一遍：不重排 wakeAt、不写日志、不动精神。
    if (String(state.phase || 'awake') === 'asleep') {
      return { ok: true, enabled: false, already: true, hours: Number(state.sleepPlanHours) || 0, wakeAt: Number(state.wakeAt) || 0 };
    }
    const settled =
      String(state.phase || 'awake') === 'asleep'
        ? asleepEnergy(state, settings, now)
        : Math.round(currentAwakeEnergy(state, settings, now) * 100) / 100;
    const plan = planWakeAt({ hours, now });
    const next = {
      ...state,
      phase: 'asleep',
      sleepAt: now,
      sleepAtEnergy: settled,
      energy: settled,
      awakeAt: 0,
      wakeAt: plan.wakeAt,
      sleepPlanHours: plan.hours,
      // 睡下去就把「困倦掷骰」和「晚安待睡」两个计数清掉 ——
      // 它们只描述醒着的状态，留着的话醒来第一轮会莫名其妙多掷一次。
      drowsyRolls: 0,
      pendingSleepAt: 0,
      pendingSleepHours: 0,
      updatedAt: now,
    };
    await store.writeBeat(next);
    await saveSettings({ beatEnabled: false, beatOnAt: 0 });
    currentHeart = heartSnapshot(next, settings, now);
    await store.appendBeatLog({
      at: now,
      type: 'sleep',
      hr: Math.round(currentHeart.hr),
      energy: settled,
      reason,
      planHours: plan.hours,
      jitterMin: plan.jitterMin,
      wakeAt: plan.wakeAt,
    });
    qqLog(`睡了（${reason}）：计划 ${plan.hours}h，${new Date(plan.wakeAt).toLocaleString()} 醒`);
    return { ok: true, enabled: false, hours: plan.hours, wakeAt: plan.wakeAt };
  };

  const activateHeartbeat = async () => {
    const now = Date.now();
    await saveSettings({ beatEnabled: true, beatOnAt: now });
    if (store?.ready) {
      try {
        const state = await store.readBeat();
        // 从没睡过（旧状态 / 首次）：按睡满算，那是唯一的例外。
        if (!(Number(state.sleepAt) > 0)) {
          const capacity = Math.max(1, Number(settings.beatCapacity) || 100);
          const perHour = Math.max(0.1, Number(settings.beatSleepPerHour) || 10);
          const full = sleepEnergy(capacity / perHour, capacity, perHour);
          const next = { ...state, phase: 'awake', awakeAt: now, sleepAt: 0, sleepAtEnergy: 0, wakeAt: 0, energy: full, lastAttemptAt: now, updatedAt: now };
          await store.writeBeat(next);
          currentHeart = heartSnapshot(next, settings, now);
        } else {
          await wakeUp({ reason: 'manual', announce: false });
        }
      } catch (err) {
        warn(`心跳启动失败（不影响开关）：${err?.message ?? err}`);
      }
    }
    // 长按后两秒半试一次：精神够、不在静默、不撞会话忙，就说醒来的第一句。
    // 先撤掉上一次的（连点两下不该排两次），并且记在模块级：插件卸载时要清。
    if (heartbeatKick) clearTimeout(heartbeatKick);
    heartbeatKick = setTimeout(() => {
      heartbeatKick = null;
      void beatTick({ force: true, wake: true });
    }, 2500);
    heartbeatKick?.unref?.();
    return { ok: true, enabled: true };
  };

  const deactivateHeartbeat = async () => {
    // 排着的那一声「醒来第一句」要撤掉：已经哄睡了，再弹一句像诈尸。
    if (heartbeatKick) {
      clearTimeout(heartbeatKick);
      heartbeatKick = null;
    }
    // 长按哄睡：默认按 8 小时排，到点自然醒（以前没有 wakeAt，哄睡之后就永远睡着）。
    try {
      return await goToSleep(Number(settings.beatSleepHours) || 8, 'manual');
    } catch (err) {
      warn(`心跳入睡失败（不影响开关）：${err?.message ?? err}`);
      await saveSettings({ beatEnabled: false, beatOnAt: 0 });
      currentHeart = null;
      return { ok: true, enabled: false };
    }
  };

  /**
   * ── `askToSleep` 已于 2026-11-13 删除（主人定：睡觉全本地）──
   *
   * 它原来在精神掉到困倦线时开一个独处室回合问「睡不睡」，一次 LLM 调用。
   * 那个问题的答案其实由两条硬规则决定（主人在不在、还说不说得动话），
   * 模型只是在复述代码已经知道的事。真库 740 条日志里它只触发过 2 次，
   * 两次都回「再撑一会」。
   *
   * 现在两个入口都不花钱：
   *   · 困了 → `rollDrowsySleep` 每 tick 掷一次（见 beatTick）
   *   · 说了晚安 → `planGoodnightSleep` 排一个 `pendingSleepAt`（见 noteOwnWords）
   *
   * `[睡 8h]` 的解析没有删：主动开口那一轮和 `forever_beat sleep` 还在用。
   */

  const beatTick = async ({ force = false, wake = false } = {}) => {
    if (beatBusy) return { fired: false, reason: 'busy' };
    if (!store?.ready) return { fired: false, reason: 'not-ready' };
    // 睡着时开关是关的，但**表还得看**：到点自然醒、或者极少数情况被吵醒。
    // 这段必须放在 beatEnabled 判断之前，否则睡着之后永远醒不来。
    if (!settings.beatEnabled) {
      try {
        const asleep = await store.readBeat();
        if (String(asleep.phase || 'awake') === 'asleep') {
          const now0 = Date.now();
          if (wakeDue(asleep, now0)) {
            beatBusy = true;
            try {
              return { fired: false, reason: 'woke', ...(await wakeUp({ reason: 'natural' })) };
            } finally {
              beatBusy = false;
            }
          }
          // 稀有事件：睡得浅，提前醒一下。5 分钟一次，约 1.2%/ 小时。
          if (Math.random() < 0.001) {
            beatBusy = true;
            try {
              return { fired: false, reason: 'woke-early', ...(await wakeUp({ reason: 'light-sleep' })) };
            } finally {
              beatBusy = false;
            }
          }
        }
      } catch {
        /* 读不到就算了，下一次 tick 再看 */
      }
      return { fired: false, reason: 'disabled' };
    }
    beatBusy = true;
    const now = Date.now();
    try {
      // 0) 结算到此刻，并留一个「还活着」的戳。
      // 醒着才掉电；睡着时时间不碰精神。
      let state = await store.readBeat();
      // 插件重载会把内存里的 presence 清空；从持久化状态里补回来。
      presence.lastDshAt = Math.max(Number(presence.lastDshAt) || 0, Number(state.lastDshAt) || 0);
      presence.lastQqAt = Math.max(Number(presence.lastQqAt) || 0, Number(state.lastQqAt) || 0);
      if (String(state.phase || 'awake') === 'asleep') {
        return { fired: false, reason: 'asleep' };
      }
      /**
       * ★ 2026-11-26 #16：结算 + 写回放进 beat 锁，并在锁里**重新读**。
       *
       * 这里与 noteUserSignal 抢的是同一个 state.json：tick 先读、主人这时说话
       * （noteUserSignal 已经把心情/张力/最后一句写进去）、tick 再写回自己那份
       * 基于旧值的快照 —— 刚记下的东西就没了。锁 + 重读，两条路谁后写都不会覆盖。
       */
      const settled = await store.withBeatLock(async () => {
        const fresh = await store.readBeat();
        if (String(fresh.phase || 'awake') === 'asleep') return { asleep: true, state: fresh, neglect: null };
        const energy = currentAwakeEnergy(fresh, settings, now);
        const drowsyBelow = Math.max(0, Number(settings.beatDrowsyBelow) || 20);
        const awakeAt =
          Number(fresh.awakeAt) || Number(fresh.lastOpenAt) || Number(fresh.updatedAt) || now;
        // 长期惯性（baselineBoost）必须会退。
        //
        // 以前它只加不减：每被回一句 +0.5，封顶 +6，唯一的下调是「十二小时没人回」。
        // 于是一段聊得多的日子过后，基线永久 +6 —— 之后不管多安静，
        // 心率都从 90 起步，看起来就是「一直居高不下」。
        // 现在按 1 小时半衰期往 0 回落：被接住会暖一阵，隔一顿饭就散了大半。
        const lastTick = Number(fresh.lastTickAt) || now;
        const boostDecay = Math.pow(0.5, Math.max(0, now - lastTick) / (1 * 3600 * 1000));
        const boost = Math.round((Number(fresh.baselineBoost) || 0) * boostDecay * 100) / 100;
        // 心情 v2：两条轴都靠读的时候按时间算，这里不需要先结算出一个 mood 值。
        // 「被冷落」的漂移在下面单独处理（要写到 moodFast 上才有效）。
        const neglect = (() => {
          const last = Math.max(
            presence.lastDshAt,
            presence.lastQqAt,
            Number(fresh.lastReplyAt) || 0,
          );
          if (!(last > 0) || now - last <= 6 * 3600 * 1000) return null;
          const quietHours = (now - last) / 3600000;
          const drift = Math.min(35, Math.max(0, ((quietHours - 6) / 2) * 3));
          return { last, quietHours, target: -drift };
        })();
        // 反弹：大情绪过去之后那段往下压的松弛低谷。
        const reboundDepth = shouldRebound(fresh, now);
        const next = {
          ...fresh,
          phase: energy < drowsyBelow ? 'drowsy' : 'awake',
          awakeAt,
          energy: Math.round(energy * 100) / 100,
          ...(reboundDepth > 0 ? { rebound: reboundDepth, reboundAt: now } : {}),
          baselineBoost: boost,
          lastTickAt: now,
          updatedAt: now,
        };
        await store.writeBeat(next);
        return { asleep: false, state: next, neglect };
      });
      state = settled.state;
      if (settled.asleep) return { fired: false, reason: 'asleep' };
      const drowsyBelow = Math.max(0, Number(settings.beatDrowsyBelow) || 20);
      const neglect = settled.neglect;

      // 冷落漂移（v2）：不是无限掉，是往「当日缺席」漂移。
      // 连续无互动 ≥6 小时起，每 2 小时 −3，下限 −35 ——
      // 一天没聊，失落但不绝望。真正的「心冷」交给慢轴（天级），不在这里。
      // 必须走 settleSources + 写 moodFast：v2 读的是两条轴，那个 `mood` 缓存不参与计算。
      if (neglect) {
        let s2 = settleSources(state, settings, now);
        const fast = Number(s2.moodFast) || 0;
        if (fast > neglect.target) {
          const nextFast = Math.max(neglect.target, fast - 0.75);
          s2 = {
            ...s2,
            moodFast: Math.round(nextFast * 10) / 10,
            moodFastAt: now,
            mood: Math.round((0.35 * nextFast + 0.65 * (Number(s2.moodSlow) || 0)) * 10) / 10,
            moodAt: now,
            updatedAt: now,
          };
          state = s2;
          await store.writeBeat(state);
        }
      }

      // 1) 先结算「十二小时没人回」的旧账。
      //
      // ★ 2026-11-26：这里以前只把 awaitingReplySince 清零、给 silentRounds 加一。
      // 于是「等了一整天没等到」在**心情和张力上一点痕迹都没有** ——
      // 面板看不出她等过，注入里也只多一句「沉默了几轮」。
      // 现在先让 settleAwaiting 把 ignored（快轴 −15、张力压到 0.2）落进去，再清零。
      if (
        Number(state.awaitingReplySince) > 0 &&
        now - Number(state.awaitingReplySince) > 12 * 3600 * 1000
      ) {
        const waited = now - Number(state.awaitingReplySince);
        state = settleAwaiting(state, settings, waited, now);
        state = {
          ...state,
          silentRounds: Math.min(20, (Number(state.silentRounds) || 0) + 1),
          awaitingReplySince: 0,
          awaiting: 0,
          baselineBoost: Math.max(-8, (Number(state.baselineBoost) || 0) - 1),
          updatedAt: now,
        };
        await store.writeBeat(state);
        currentHeart = heartSnapshot(state, settings, now);
        await store.appendBeatLog({
          at: now,
          type: 'silence',
          hr: Math.round(currentHeart.hr),
          baseline: Math.round(currentHeart.baseline),
          silentRounds: state.silentRounds,
        });
      }

      // ★ 入睡判断（2026-11-13 主人定：全本地，不花一次模型调用）
      //
      // 旧设计是开一个独处室回合问她「睡不睡」，一次 LLM 调用。
      // 但那个问题她并没有答案 —— 她不知道主人想不想她睡，最后只能落回
      // 「撑不住就睡」这条代码本来就知道的规则。真库 740 条日志里只问过 2 次。
      //
      // 现在是身体自己慢慢困：越接近耗尽，每个 tick 越容易倒（见 rollDrowsySleep）。
      // 主人在场不倒 —— 他还需要她的时候自己消失，比「说要睡没睡」更像坏了。
      //
      // 两个入口：
      //   a) 说了晚安 → pendingSleepAt 到点（10~15 分钟），由 tick 查表。
      //   b) 精神掉到困倦线以内 → 掷骰子。
      // a 先于 b：晚安是明确的意图，不该被骰子改期或取消。
      // force（面板「现在催一下」/ forever_beat tick）是**主人主动叫她说话**，
      // 那一下不能判成「她睡了」—— 排查心跳通不通时最不需要的意外。
      // 排期不清，下一个正常 tick 照样会睡。
      //
      // `turnGuard`：她正有一个回合在跑（跟主人说话、或者跑工具）。
      // 这时候判入睡，会让她在同一轮的下一步看见「睡着中」——
      // 一边打字一边被告知自己睡着了。等这一轮收尾再睡，五分钟都不急。
      //
      // ── 2026-11-15：这个闸曾经把门顶死一整天 ──
      //
      // 真库：11-14 下午起 `sleep-skip: busy-turn` 连跳 183 次，一条 roll-miss 都没有，
      // 精神一路掉到 0 也没睡。因为计数器要求「开始/收尾一对一配对」，而宿主里
      // 中断、重复 claimed、agent 被 dispose 都会让那一对不成立 —— 数字挂住就永远不归零。
      //
      // 现在改成 TurnGuard（见 lib/turn-guard.js）：幂等、超时失效，
      // 而且**精神见底（<1）时连这道闸也不看** —— 那不是「她还在说话」，是真撑不住了。
      const energyNow = currentAwakeEnergy(state, settings, now);
      const gate = turnGuard.canSleep({ force, energy: energyNow });
      const canSleepNow = gate.allowed;
      if (gate.reason === 'busy-turn') {
        // 让面板/日志能看见「门是什么时候开的、卡了多久」——
        // 这次排查全靠人肉盯 beat.log 才看出来，该有一条能对上的记录。
        await store.appendBeatLog({
          at: now,
          type: 'sleep-skip',
          reason: 'busy-turn',
          turns: gate.turns,
          energy: Math.round(energyNow * 100) / 100,
        }).catch(() => {});
      }
      if (canSleepNow && pendingSleepDue(state, now)) {
        const slept = await goToSleep(
          Number(state.pendingSleepHours) || sleepHoursFor(currentAwakeEnergy(state, settings, now), settings),
          'goodnight',
        );
        return { fired: false, reason: 'goodnight-slept', ...slept };
      }
      const drowsy = canSleepNow
        ? rollDrowsySleep(state, settings, now, {
            lastPartnerAt: Number(state.lastPartnerAt) || 0,
          })
        : { sleep: false, reason: force ? 'forced' : 'busy-turn' };
      if (drowsy.sleep) {
        const slept = await goToSleep(drowsy.hours, drowsy.reason);
        return { fired: false, reason: 'drowsy-slept', drowsy, ...slept };
      }
      // 没睡：把「这一档掷了几次」记下来，连续六次没中下一轮就兜底倒。
      // 醒了（精神回到困倦线以上）就清零，免得累到下一天。
      if (drowsy.reason === 'roll-miss') {
        state = { ...state, drowsyRolls: (Number(state.drowsyRolls) || 0) + 1, updatedAt: now };
        await store.writeBeat(state);
      } else if (drowsy.reason === 'not-drowsy' && Number(state.drowsyRolls) > 0) {
        state = { ...state, drowsyRolls: 0, updatedAt: now };
        await store.writeBeat(state);
      }
      // busy-turn / forced 的日志已经在上面那道闸里记过了，这里不再重复写。

      const decision = evaluateBeat(state, settings, now, {
        // ── 三道自律闸，`force` 全放行（2026-11-10 主人定）──
        //
        // 它们都是「别太吵」的自我约束：
        //   ignoreGap   —— 离上次开口至少 90 分钟（beatMinGapMinutes）
        //   ignoreQuiet —— 凌晨 2~10 点不说话（beatQuiet）
        //   骰子        —— 攒满了也可能再等半小时（openChance）
        //
        // 但「现在叫她说一句」是**主人主动叫她**。他叫她，她还不说话，
        // 那就不像人了 —— 那三道闸防的是「她自己太频繁地来找你」，
        // 而不是「你不嫌吵的时候她还矜持」。
        //
        // 所以 force 一开，三道一起放行。`wake` 也算 force 性质：
        // 刚睡醒没得选，那是特殊时刻。
        ignoreGap: force || wake,
        ignoreQuiet: force || wake,
      });
      const snap = heartSnapshot(state, settings, now);
      currentHeart = snap;
      if (!decision.should) {
        // 2026-11-10：这一条以前静默返回。于是「心跳坏了」和「本来就不该开口」
        // 在 beat.log 里长得一模一样 —— 全靠人肉盯面板才能分辨。记一笔原因。
        await store.appendBeatLog({
          at: now,
          type: 'skip',
          reason: decision.reason,
          hr: Math.round(snap.hr),
        }).catch(() => {});
        return { fired: false, reason: decision.reason, decision, heart: snap };
      }

      // 2) 掷骰子。不是「到点必说」—— 攒满了也可能再等半小时。
      // 只有「现在催一下」和启动时那一次跳过掷骰子。
      if (!force) {
        const chance = openChance(snap, decision);
        if (Math.random() > chance) {
          // 同上：掷不中是常态（精神满也只有 ~22%），不记就永远查不清
          // 「调度器明明在跑，为什么一晚上没说话」。
          await store.appendBeatLog({
            at: now,
            type: 'dice',
            chance: Math.round(chance * 100) / 100,
            hr: Math.round(snap.hr),
          }).catch(() => {});
          return { fired: false, reason: 'dice', chance, decision, heart: snap };
        }
      }

      // 3) 挑话题之前不查「有没有人在跑」——
      // 主人在别的窗口聊天，不代表今天这个房间不能有人说话。
      // 真正的忙闲在拿到目标会话之后查（见下面 agent-busy）。

      // 4) 挑素材。刚睡醒不需要记忆素材 —— 醒来本身就是理由。
      let topic = { kind: 'wake' };
      if (!wake) {
        const loaded = await store.loadEpisodes();
        const episodes = loaded.episodes.map((e) => ({
          ...e,
          state: foldEpisode(e, settings, now),
        }));
        // 由头：他最后说的那句话 + 现在几点。都没有就让她沉默（2026-11-08）。
        //
        // `recentTopics` 是最近 24 小时已经当过一次由头的 id（2026-11-10）：
        // 那个函数是纯排序，不排除就会整天问同一件事。
        topic = pickTopic({
          episodes,
          settings,
          now,
          recentTopicIds: (Array.isArray(state.recentTopics) ? state.recentTopics : []).map((r) => r.id),
        });
        if (topic.kind === 'none') {
          const lastAt = Math.max(
            presence.lastDshAt,
            presence.lastQqAt,
            Number(state.lastOpenAt) || 0,
            Number(state.lastReplyAt) || 0,
          );
          topic = pickImpulseTopic({ hr: snap.hr, state, now, lastInteractionAt: lastAt });
          // 手动催：没有素材也允许说一句「就是突然想你」。
          if (!topic && force) topic = { kind: 'impulse' };
          if (!topic) {
            return { fired: false, reason: 'no-topic', decision, heart: snap };
          }
        }
      }

      // 5) 选通道、拿今天的会话。两条通道用的是**同一个会话**。
      const channel = heartbeatChannel();
      if (channel === 'qq' && !qq.bridge) {
        return { fired: false, reason: 'qq-bridge-missing', decision, heart: snap };
      }
      const room = await ensureRoom();
      const sessionId = await room.currentSession();
      if (!sessionId) return { fired: false, reason: 'no-session', decision, heart: snap };
      // 心跳也会跨天开新窗口；把 qqSessionId 同步过去，
      // 面板/QQ 桥才不会一直指着昨天的会话。
      if (sessionId !== settings.qqSessionId) await saveSettings({ qqSessionId: sessionId });
      // 目标会话真的在跑，就别插嘴。只查这一个 —— 不是「任何会话」。
      try {
        const target = ctx.get?.('agents')?.get?.(sessionId);
        if (String(target?.status) === 'running') {
          return { fired: false, reason: 'agent-busy', decision, heart: snap };
        }
      } catch {
        /* 查不到就交给 proactiveTurn 自己再挡一次 */
      }
      // 她还在往 QQ 发上一条的气泡时，别让下一句挤进去。
      if (channel === 'qq' && (qq.bridge?.turnInFlight || qq.bridge?.busy)) {
        return { fired: false, reason: 'qq-busy', decision, heart: snap };
      }

      // 6) 交给独处室做决定。她说，或不说。
      const life = {
        phase: state.phase,
        awakeMinutes: state.awakeAt ? Math.max(0, now - Number(state.awakeAt)) / 60000 : 0,
        sleepHours: Number(state.sleepHours) || 0,
        // 用实时值，不读盘上那一格 —— 和面板、self-state 同一口径。
        // 这一轮一定醒着（睡着在上面就 return 了），但口径统一能少一个坑。
        energy: currentAwakeEnergy(state, settings, now),
        capacity: Math.max(1, Number(settings.beatCapacity) || 100),
      };
      // ── 主人的处境：一段话，三段事实（2026-11-10 主人定）──
      //
      // 原来是三个函数各拼一句（presence + lastOpen + lastUserText）再外加
      // 6 条跨会话原文。真库上量过：光那 6 条就能占 800 多字，而它们
      // 十有八九是他派活的原文——「刚才在干嘛」的信息量反而是零。
      //
      // 现在合成一段，只留：多久之前在哪个通道 / 最后那句话＋一句关键词推测 /
      // 她上次开口多久前。最后一条**只摆事实，不当闸门**（主人原话：
      // 「不要特地让她因为这个就不要回复」—— 不然「怎么不回我」这句就说出口不了）。
      const whereLine = whereaboutsContext(state, now);
      // 这三句已经并进 whereLine 了，传空串别重复。
      const presenceLine = '';
      const lastOpenLine = '';
      const lastUserTextLine = '';
      // 想起来的那条要拿**当前显示层**那句（糊过的），不是磁盘原文 ——
      // 递原文的话，模糊就白做了：她会照着原句一字不差地复述，那不像想起来的。
      let topicText = '';
      try {
        if (topic?.episode) topicText = shapeEpisode(topic.episode, { settings, now }).text;
      } catch {
        /* 糊失败就空着，渲染层会退成「没什么正事」 */
      }
      const impulse = composeImpulse({ snap, topic: { ...topic, text: topicText }, channel, now, life, wake, presenceLine, lastOpenLine, lastUserTextLine, names: namesOf(settings) });
      // 当天会话的转录 2026-11-10 停用（见 recentTranscript 的说明）。
      // 它只捞得到她自己说的话，主人那句反而在 whereLine 里 ——
      // 留一段单向的对话，等于告诉她「这一小时里只有我在说话」。

      // ── 「脑子里翻到的」2026-11-10 砍掉（主人定）──
      //
      // 那条原来拿「他最后说的话 + 她想到的话题」去检索 L4，取前 2 篇、只报标题。
      // 问题是：L4 现在基本都是技术档案，标题说的全是「我又改了什么」，
      // 对一个正在决定「要不要找他说话」的人来说，那是噪音。
      //
      // 而且 `pickTopic` 已经从 L3 里挑了一条真事（余温），
      // 那才是「忽然想起」的由头，而且带内容不像这边只有个标题。
      // 再叠一层档案标题，只会让她把话题拐到改代码上去。
      //
      // 顺带省掉每次一次本地检索。

      const decisionPrompt = [
        '【独处 · 只做决定】',
        impulse,
        whereLine ? `\n${whereLine}` : '',
        // 空行隔开「她此刻是什么状态」和「她可以怎么回」—— 这两件事性质不同，
        // 挤在一起会让模型把处境当成指令读。
        '',
        '你可以：',
        // 「想说什么就说什么，短一点」从 composeImpulse 挪到这里（2026-11-10）。
        // 那里是内心独白，这里是「怎么回」—— 叮嘱只该出现一次，且该在这一段。
        //
        // 「不要写草稿」和「只写要发出去的那句话」是同一条要求的两半，并成一句。
        // 以前它在 composeImpulse 末尾也有一份，两处各说一遍 —— 重复的约束
        // 不会让模型更听话，只会把它的注意力从「想说什么」拉到「有没有合规」上。
        '- 想说话：只写要发出去的那句话 —— 不要写草稿、备选、自我评价。' +
          '想说什么就说什么，短一点，像随手发的。这句话会落在你们今天那个会话窗口里。',
        '- 不想说：只回 [不说]。',
        // 「想睡觉：只回 [睡 8h]」2026-11-13 删掉（主人定）。
        //
        // 睡觉已经交给身体了：困到那个程度会由 rollDrowsySleep 自己倒，
        // 说了晚安也会由 pendingSleepAt 自己到点。这一轮只该回答一个问题——
        // 「现在要不要跟他说句话」。留着这个出口的话，她可能在一个本来
        // 想找你说话的回合里甩一个标记就消失，那既不是说话也不是睡觉。
      ].filter(Boolean).join('\n');

      const sendToQq = async (text) => {
        if (qq.bridge?._sendReply) return qq.bridge._sendReply(text);
        const peer = qqPeer();
        if (!peer) throw new Error('没有可回复的 QQ 对端');
        const res = await qq.router?.send({ peerId: peer, text });
        if (!res?.ok) throw new Error(res?.error ?? 'QQ 发送失败');
      };

      let delivered = '';
      let qqSent = false;
      try {
        // 一轮一弃：每次决策都开一个新的空独处室（2026-11-10 主人定）。
        // fresh: true 让 ensurePrivateSession 忽略上次留的 id。
        const privateId = await ensurePrivateSession({ fresh: true });
        const registry = ctx.get?.('workspaceRegistry');
        // 归档的会话不能跑回合：先临时放出来，跑完再收回去。
        try {
          await registry?.unarchiveSession?.(privateId);
        } catch {
          /* 没有归档/解档服务就继续试 */
        }
        let decision;
        try {
          decision = await privateTurn({
            getAgents: () => ctx.get?.('agents'),
            getDefaultModel: () => ctx.get?.('agentDefaultModel'),
            sessionId: privateId,
            prompt: decisionPrompt,
            log: qqLog,
          });
        } finally {
          try {
            await registry?.archiveSession?.(privateId);
          } catch {
            /* 收不回去不影响结果 */
          }
          // 归档只是从侧栏藏起来；id 还留着的话，下一次 resume 会把这一轮的历史
          // 整个拖回来（26 轮 1 MB 就是这么长出来的）。清掉它，下一轮重新开一个空的。
          await dropPrivateSession().catch(() => {});
        }
        if (decision.silent) {
          await store.appendBeatLog({
            at: now,
            type: 'silent',
            channel,
            hr: Math.round(snap.hr),
            sessionId,
            wake: !!wake,
          });
          qqLog(`心跳：这次她选择不说（${channel}）`);
          return { fired: false, reason: 'silent', channel, decision, heart: snap };
        }
        // 她自己决定去睡：2026-11-13 起不再从这一轮走（提示词里的出口已删）。
        // 这段保留成兜底：模型如果还是吐了 [睡 8h]（它见过旧格式、或者别的地方
        // 灌进来的），按睡处理，而不是把它当成一句要发出去的话 ——
        // 真发出去就变成她对着主人念「[睡 8h]」。
        if (decision.sleep) {
          const slept = await goToSleep(decision.sleep, 'decided');
          return { fired: false, reason: 'slept', channel, decision, heart: snap, ...slept };
        }
        delivered = decision.text;
        if (channel === 'qq') {
          await sendToQq(delivered);
          qqSent = true;
        }
        // 追加到当天会话；失败不重发 QQ，只是这一条没进 DSH 历史。
        try {
          await appendAssistantMessage(sessionId, delivered);
        } catch (err) {
          // 2026-11-12：这一天还没人说过话（没有系统提示占位），心跳先写会把
          // 整份日志弄成打不开。这是**预期内的跳过**，不是失败 —— 别报 warn，
          // 免得每天凌晨都亮一次假红灯。
          if (err?.code === 'NO_SURFACE_HEAD') {
            qqLog(`当天会话还没有系统提示（主人今天还没说话），这句不进历史：${err.message}`);
            await store.appendBeatLog({
              at: now,
              type: 'append-skipped',
              channel,
              sessionId,
              text: String(delivered ?? '').slice(0, 120),
              reason: 'no-surface-head',
            }).catch(() => {});
          } else {
            qqLog(`追加到当天会话失败：${err?.message ?? err}`);
            // 2026-11-10：这里以前只写 qqLog，而 qqLog 只在面板的 QQ 日志里可见，
            // beat.log 里一条都没有 —— 于是「她决定说了、但话没落地」在事后查不出来，
            // 看起来就跟「她压根没开口」一样。补一条 warn + 一行 beat.log。
            warn(`心跳说了话但没写进会话：${err?.message ?? err}`);
            await store.appendBeatLog({
              at: now,
              type: 'append-failed',
              channel,
              sessionId,
              text: String(delivered ?? '').slice(0, 120),
              reason: String(err?.message ?? err),
            }).catch(() => {});
            if (!qqSent) throw err;
          }
        }
      } catch (err) {
        qqLog(`独处室失败，回退到当天会话：${err?.message ?? err}`);
        if (!qqSent) {
          pendingImpulses.get(sessionId, () => ({ text: '' })).text = impulse;
          impulseSession = String(sessionId);
          try {
            const out = await proactiveTurn({
              getAgents: () => ctx.get?.('agents'),
              getDefaultModel: () => ctx.get?.('agentDefaultModel'),
              sessionId,
              toQq: channel === 'qq',
              send: channel === 'qq' ? sendToQq : null,
              log: qqLog,
            });
            if (!out?.texts?.length) {
              await store.appendBeatLog({ at: now, type: 'open-empty', channel, hr: Math.round(snap.hr), sessionId });
              return { fired: false, reason: 'no-output', channel, decision, heart: snap };
            }
            delivered = out.texts.join(' / ');
          } finally {
            if (impulseSession) {
              pendingImpulses.del(impulseSession);
              impulseSession = '';
            }
          }
        }
      }

      if (!delivered) {
        // 这一轮没说出话：不扣精神，只记一笔。下次 tick 再试。
        await store.appendBeatLog({ at: now, type: 'open-empty', channel, hr: Math.round(snap.hr), sessionId });
        return { fired: false, reason: 'no-output', channel, decision, heart: snap };
      }

      // 7) 记账：扣精神、记开口、等回音。
      //
      // ★ 2026-11-26 #16：`state` 是这一轮**开始前**读的，而中间那段
      //   独处室决策可能跑了 5~60 秒。这期间主人可能已经说过话，
      //   noteUserSignal 把心情、张力、awaiting、最后一句都更新过了 ——
      //   拿旧 state 记账，等于把他刚说的话一笔抹掉。
      //   所以在锁里重新读一份最新的再算，并且「读 → 改 → 写」整段串行。
      const next = await store.withBeatLock(async () => {
        const latest = await store.readBeat();
        const day = localDayKey(new Date(now));
        const sameDay = String(latest.openDay || '') === day;
        let n = spendEnergy(latest, settings, now);
        n = settleSources(n, settings, now);
        // 话扔出去了，心悬着：给张力一个 0.35 的地板，30 分钟内不泄。
        // 这是「等回信」这件事在数字上的形状，不是装饰。
        n = {
          ...n,
          phase: Number(n.energy) < drowsyBelow ? 'drowsy' : 'awake',
          tension: Math.max(Number(n.tension) || 0, 0.35),
          tensionFloor: 0.35,
          tensionFloorUntil: now + 30 * 60 * 1000,
          lastPulse: 'open',
          lastPulseAt: now,
          lastOpenAt: now,
          awaiting: now,
          awaitingReplySince: now,
          openDay: day,
          openCount: (sameDay ? Number(latest.openCount) || 0 : 0) + 1,
          /**
           * 记下这次用的是哪条由头：24 小时内不再挑它（2026-11-10）。
           *
           * `pickTopic` 是纯排序，不排除就会整天问同一件事。
           * 只记 id + 时间，几十字节；老的读的时候顺手丢掉。
           */
          ...(topic?.episode?.id
            ? {
                recentTopics: [
                  ...(Array.isArray(latest.recentTopics) ? latest.recentTopics : []).filter(
                    (r) => r && now - Number(r.at) < 24 * 3600 * 1000,
                  ),
                  { id: String(topic.episode.id), at: now },
                ].slice(-12),
              }
            : {}),
          updatedAt: now,
        };
        // 主动开口本身也推一点心情：鼓起勇气找一个人，是会高兴的。
        n = bumpMoodOnly(n, settings, 'open', now);
        await store.writeBeat(n);
        return n;
      });
      // 日志里要用「这次开口那天」，从最新那份读；拿不到就用现在。
      const day = String(next.openDay || localDayKey(new Date(now)));
      currentHeart = heartSnapshot(next, settings, now);

      const preview = delivered.slice(0, 160);
      await store.appendBeatLog({
        at: now,
        type: 'open',
        channel,
        hr: Math.round(snap.hr),
        baseline: Math.round(snap.baseline),
        energy: Math.round(Number(next.energy) * 100) / 100,
        topic: topic.kind,
        text: preview,
        sessionId,
        day,
        wake: !!wake,
        phase: next.phase,
        sleepHours: life.sleepHours,
      });
      await store.pushBeatOutbox({
        id: `hb-${now}`,
        at: now,
        channel,
        hr: Math.round(snap.hr),
        label: snap.label,
        text: preview,
        sessionId,
        day,
        wake: !!wake,
      });
      qqLog(`心跳开口（${channel} · ${topic.kind}）：${preview.slice(0, 60)}`);
      return {
        fired: true,
        channel,
        topic: topic.kind,
        text: preview,
        sessionId,
        day,
        heart: snap,
        energy: next.energy,
        wake: !!wake,
        phase: next.phase,
        sleepHours: life.sleepHours,
      };
    } catch (err) {
      qqLog(`心跳开口失败：${err?.message ?? err}`);
      // 2026-11-10：以前这里只有 qqLog。而 qqLog 只进面板的 QQ 日志，
      // beat.log 一条都没有 —— 主人手动催一次，独处室建了、跑完了，
      // 然后什么都没落下，看起来就像「她没决定」。错误也落进 beat.log。
      await store.appendBeatLog({
        at: Date.now(),
        type: 'error',
        reason: String(err?.message ?? err),
      }).catch(() => {});
      return { fired: false, reason: 'error', error: String(err?.message ?? err) };
    } finally {
      if (impulseSession) {
        pendingImpulses.del(impulseSession);
        impulseSession = '';
      }
      beatBusy = false;
    }
  };

  const beatFacade = {
    activate: activateHeartbeat,
    deactivate: deactivateHeartbeat,
    // v4：她自己决定睡 / 醒，用的是同一套入口（面板长按也走这两个）。
    sleep: async ({ hours } = {}) => goToSleep(Number(hours) || Number(settings.beatSleepHours) || 8, 'tool'),
    wake: async () => wakeUp({ reason: 'tool' }),
    poke: async () => beatTick({ force: true }),
    tick: beatTick,
  };

  const stopQq = async ({ stopProcess = false } = {}) => {
    // 先把攒话窗口关掉：它还挂着两条没发的话，三秒后会 fire 一次，
    // 往一个已经断开的桥里投 —— 那时 bridge 是 null，onBatch 里会静默丢掉。
    try {
      qq.debouncer?.dispose?.();
    } catch {
      /* 关不掉不影响后续 */
    }
    qq.debouncer = null;

    try {
      // 断之前把「正在输入」收掉，否则对面会一直显示她在打字
      if (qq.typingPeer) await qq.channel?.setTyping?.(qq.typingPeer, false);
    } catch {
      /* 收不掉也不该拦着断开 */
    }
    qq.typingPeer = null;

    try {
      qq.channel?.disconnect();
    } catch {
      /* 断开失败不影响后续 */
    }
    qq.channel = null;
    qq.bridge = null;
    qq.router = null;
    if (stopProcess && qq.manager) {
      try {
        await qq.manager.stop();
      } catch (err) {
        qqLog(`停止 NapCat 失败：${err?.message ?? err}`);
      }
    }
    qqLog('QQ 通道已断开');
    return { ok: true };
  };

  /**
   * 给路由层用的门面。routes.js 只认这几个方法，
   * 它不该知道 NapCat 是什么、WS 怎么连。
   */
  const qqFacade = {
    status: async () => {
      const manager = qq.manager;
      return {
        enabled: !!settings.qqEnabled,
        channel: qq.channel?.snapshot?.() ?? null,
        bridge: qq.bridge?.snapshot?.() ?? null,
        deploy: manager ? await manager.snapshot() : null,
        room: qq.room?.snapshot?.() ?? null,
        workspacePath: qqWorkspacePath(),
        recent: qq.recent.map((m) => ({ peerId: m.peerId, text: m.text.slice(0, 120), at: m.at })),
        incoming: qq.incoming.slice(-10),
        events: qq.events.slice(-40),
        lastError: qq.lastError,
        // 上一次被自动停掉的原因。进程停掉之后这个还在 —— 排查时看的第一个字段。
        stoppedByLoginLost: qq.stoppedByLoginLost,
        dir: qqDirOf(),
        // 媒体存档占了多少。**必须能看见** —— 私聊图会一年攒到 GB 级，
        // 藏在磁盘角落里没人知道，等发现的时候已经是一坨。
        media: await mediaUsage(dataDirOf(settings)),
        // 侧栏那颗小灯的颜色。空串 = 不指定，由前端退回宿主主题色。
        // 放在 status 里是为了让侧栏只发一次请求就能同时拿到「在不在线」和「该用什么颜色」。
        lamp: {
          on: String(settings.qqLampOnColor ?? ''),
          off: String(settings.qqLampOffColor ?? ''),
        },
      };
    },
    /** 手动触发一次整理（面板按钮 / 调试用）。 */
    tidyNow: async () => {
      const r = qq.room;
      if (!r) return { ok: false, error: '房间还没建起来' };
      if (!qq.bridge) return { ok: false, error: '桥还没建起来' };
      const delivered = await r.requestTidy(async (sessionId, text) => {
        await qq.bridge.deliver(sessionId, text);
      });
      const done = await r.finishTidy();
      return { ok: true, range: delivered.range, days: delivered.days, archived: done.archived.length };
    },
    start: async (opts) => {
      await saveSettings({ qqEnabled: true });
      return startQq(opts);
    },
    stop: async () => {
      await saveSettings({ qqEnabled: false });
      return stopQq({ stopProcess: true });
    },
    install: async (opts) => {
      const manager = await ensureManager();
      const result = await manager.install(opts);
      // 装完立刻把 WS / WebUI 配置代写进去，用户零配置
      await applyConfigs(manager);
      return result;
    },
    update: async (opts) => qqFacade.install({ ...opts, force: true }),
    checkLatest: async () => {
      const manager = await ensureManager();
      return manager.checkLatest();
    },
    qrcode: async () => (qq.manager ? qq.manager.readQrcode() : null),
    applyConfigs: async () => {
      const manager = await ensureManager();
      return applyConfigs(manager);
    },
    restart: async () => {
      const manager = await ensureManager();
      await qq.channel?.disconnect();
      qq.channel = null;
      const uin = String(settings.qqUin ?? '');
      await manager.restart({ uin: uin || undefined });
      return startQq();
    },
    logs: async () => (qq.manager ? (await qq.manager.snapshot()).logTail : []),
  };

  /**
   * 自动挑一个会话（**已弃用，2026-11-02**）。
   *
   * 早先 QQ 通道没绑会话时，用它去捞「最近活跃的那个」。
   * 问题就是主人指出的：那可能是他正在 DSH 里聊的窗口，
   * QQ 的消息会插进他的对话中间。
   *
   * 现在会话由 `RoomKeeper` 在「鲸鱼娘的私人分组」工作区里按天新建，
   * 不再借用主人的会话。这个函数留着不删，是因为将来「导入历史对话」
   * 可能还要按同样规则捞；但**当前没有任何调用点**。
   */
  // eslint-disable-next-line no-unused-vars
  const autoPickSession = async () => {
    const agents = ctx.get?.('agents');
    try {
      const live = agents?.list?.() ?? [];
      if (live.length > 0) {
        const scored = live
          .map((a) => {
            let at = 0;
            try {
              const evs = a.session?.snapshotEvents?.() ?? [];
              at = Number(evs[evs.length - 1]?.time) || 0;
            } catch {
              /* 读不到就当 0 */
            }
            return { id: String(a.id ?? ''), at };
          })
          .filter((x) => x.id)
          .sort((x, y) => y.at - x.at);
        if (scored[0]) return scored[0].id;
      }
    } catch {
      /* agents 服务不可用时走下面的兜底 */
    }

    try {
      const sc = ctx.get?.('sessionController');
      if (sc && typeof sc.list === 'function') {
        const value = await sc.list({}, new AbortController().signal);
        const items = Array.isArray(value?.items) ? value.items : [];
        const best = items
          .filter((s) => s?.sessionId && !s.origin && !s.blank)
          .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))[0];
        if (best) return String(best.sessionId);
      }
    } catch {
      /* 列表也拿不到就算了 */
    }
    return null;
  };

  ctx.effect(() => {
    let disposed = false;
    (async () => {
      // 等 store 就绪再挂 QQ —— 收消息要写 L3，store 没好就写不进去。
      for (let i = 0; i < 20 && !store?.ready && !disposed; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (disposed) return;

      try {
        // 只在 QQ 真开启时才建 manager —— 否则 qq.manager 会在启动期非空，
        // 卸载时的 stopQq 就会拿着默认 3001 去反查、误杀别人的进程（2026-11-26）。
        if (settings.qqEnabled) {
          // 会话交给 RoomKeeper 开：它会在「鲸鱼娘的私人分组」工作区里按天建窗口。
          // **不再 autoPickSession**（去抢主人最近活跃的那个会话）——
          // 那正是「QQ 的消息插进主人正在聊的对话」的根源（2026-11-02 改）。
          // 自启跟手动「启动」走**同一条路**：startQq 自己会写配置、拉进程、连 WS。
          // 早先这里先手动 manager.start() 再调 startQq()，两个地方都在管进程；
          // 而且那条路**不写配置** —— 进程起来了但 WS 端口没开，
          // 表现就是「连接中」永远转圈（2026-11-02 实测）。
          await startQq({ auto: true, startProcess: settings.qqAutoStart !== false });
          // `room` 是 startQq 内部建的局部变量，这里拿不到 —— 得走 qq.room。
          await qq.room?.markTidyBaseline?.();
        } else {
          qqLog('QQ 通道未开启');
        }
      } catch (err) {
        qq.lastError = String(err?.message ?? err);
        qqLog(`QQ 子系统启动失败：${qq.lastError}`);
      }
    })();

    // ── 登录态探活（每 3 分钟）──
    //
    // 为什么必须有：NapCat 的「登录态失效」不会让进程退出，WS 也不会断
    // （它是本地连接，跟 QQ 那边掉不掉没关系）。所以从外面看一切正常，
    // 只有「你发消息她不回」。2026-11-03 就是这样隔了一夜才发现。
    //
    // 探的是 `get_status` 里的 `online` —— 那是 NapCat 问 QQ 服务器得到的
    // 真实状态，不是「WS 通不通」。
    const healthTimer = setInterval(() => {
      void (async () => {
        const ch = qq.channel;
        const manager = qq.manager;
        if (!ch) return;
        try {
          const r = await ch.probe();
          if (manager) {
            if (r.online) {
              // 恢复了（可能刚扫完码）
              if (manager.loginState !== 'online') {
                manager.loginState = 'online';
                manager.loginError = null;
                qqLog('登录态恢复：在线');
              }
            } else if (manager.loginState === 'online') {
              // 之前在线的，现在不在了 —— 这就是「登录掉了」
              manager.loginState = 'expired';
              manager.loginError = '登录态失效（QQ 侧已离线），需要扫码';
              qqLog('检测到登录态失效：QQ 侧已离线');
              // 交给看门狗计时：给宽限期，到点还没回来就停进程。
              if (!qq.loginLostAt) {
                qq.loginLostAt = Date.now();
                qq.loginLostState = 'expired';
              }
            }
          }
        } catch {
          /* 探活失败不算结论，下一轮再试 */
        }
      })();
    }, 3 * 60 * 1000);
    healthTimer?.unref?.();

    // ── 登不上的兜底：到点就停进程，别让它原地重试（每分钟看一次）──
    //
    // 为什么必须停：NapCat 掉登录之后**进程不退、WS 也不断**，它会在原地反复
    // 重试。2026-11-07 20:44 掉线，一直刷 prelogin 到第二天早上，每小时 10MB
    // 日志；对腾讯那边这就是「异常登录」，验证等级越抬越高 —— 越重试越像可疑
    // 设备、越可疑越容易掉，正好是主人抱怨的那个死循环。
    //
    // 停掉之后**不自动重试**：面板显示「登录态失效，需要扫码」，主人点一下
    // 重新登录才有新二维码；二维码过期也是主人手动刷新，不是插件不停刷。
    const LOGIN_LOST_GRACE_MS = 5 * 60 * 1000; // 判定失效后，给二维码 5 分钟
    const LOGIN_WAIT_LIMIT_MS = 15 * 60 * 1000; // 起来 15 分钟还没登上，就别熬了
    const loginWatch = setInterval(() => {
      void (async () => {
        const manager = qq.manager;
        if (!manager || qq.loginStopping || !manager.isRunning()) return;
        if (manager.loginState === 'online') {
          qq.loginLostAt = 0;
          qq.loginLostState = '';
          return;
        }
        const now = Date.now();
        const up = manager.startedAt ? now - manager.startedAt : 0;
        let why = '';
        if (qq.loginLostAt && now - qq.loginLostAt >= LOGIN_LOST_GRACE_MS) {
          why = `${qq.loginLostState || '登录态失效'} 之后 ${Math.round((now - qq.loginLostAt) / 60000)} 分钟仍未登上`;
        } else if (up >= LOGIN_WAIT_LIMIT_MS) {
          why = `进程起来 ${Math.round(up / 60000)} 分钟还没登上`;
        }
        if (!why) return;
        qq.loginStopping = true;
        qqLog(`停掉 NapCat：${why}。不再自动重试，等主人手动扫码。`);
        try {
          await manager.stop();
          // ── 2026-11-08 加：进程停了，WS 也必须停 ──
          //
          // 早先只停进程，`qq.channel` 还挂着，它的重连定时器对着一台
          // 已经不存在的宿主端口退避重连到天荒地老（面板上刷「重连（第 6 次）」）。
          // 现在一起断开：disconnect() 会清定时器并把 stopped 置真，
          // 之后只有面板点「启动 / 重新登录」才会重新 connect。
          try {
            qq.channel?.disconnect?.();
          } catch (err) {
            qqLog(`断开 WS 失败（不影响停机）：${err?.message ?? err}`);
          }
          manager.loginError = `已停止：${why}（需要手动重新登录）`;
          if (manager.loginState !== 'kicked' && manager.loginState !== 'failed') manager.loginState = 'expired';
          qq.stoppedByLoginLost = { at: now, why, state: manager.loginState };
          try {
            await store.appendBeatLog({ at: now, type: 'qq-stopped', reason: why, state: manager.loginState });
          } catch {
            /* 记账失败不影响停 */
          }
          qq.loginLostAt = 0;
          qq.loginLostState = '';
        } catch (err) {
          qqLog(`停 NapCat 失败：${err?.message ?? err}`);
        } finally {
          qq.loginStopping = false;
        }
      })();
    }, 60 * 1000);
    loginWatch?.unref?.();

    // 周期性整理：每小时看一次「够不够 7 天」。
    // 用小时级轮询而不是「算好到点再 setTimeout」——后者在电脑睡眠/重启后会错位，
    // 而这件事本来就不需要精确到分秒。
    const tidyTimer = setInterval(() => {
      void (async () => {
        const r = qq.room;
        if (!r || !settings.qqTidyEnabled) return;
        // 房间可能被心跳建起来了、但 QQ 桥还没接上（没启通道 / 登录掉了）。
        // 没有 bridge 就没有投递口，以前这里每小时抛一次「Cannot read properties
        // of null (reading 'deliver')」—— 整理没做成，日志倒刷满（2026-11-26 #19）。
        if (!qq.bridge) return;
        if (!r.dueForTidy()) return;
        qqLog('到了整理周期，把这件事递进房间…');
        try {
          const delivered = await r.requestTidy(async (sessionId, text) => {
            await qq.bridge.deliver(sessionId, text);
          });
          const done = await r.finishTidy();
          qqLog(`整理完成（${delivered.range}），归档 ${done.archived.length} 个旧会话`);
        } catch (err) {
          qq.lastError = `整理失败：${err?.message ?? err}`;
          qqLog(qq.lastError);
        }
      })();
    }, 3600 * 1000);
    tidyTimer?.unref?.();

    return () => {
      disposed = true;
      clearInterval(tidyTimer);
      clearInterval(healthTimer);
      // 2026-11-26 #17：探活定时器以前漏了这一行，插件重载后旧的那个还在跑，
      // 拿已经置空的 qq.manager 去探一个不存在的通道。
      clearInterval(loginWatch);
      void stopQq({ stopProcess: true });
      qq.manager = null;
    };
  }, 'forever: qq channel');

  // ── 心跳调度器 ────────────────────────────────────────────────────
  //
  // 每 5 分钟看一次表。它自己不说话，只决定「这一轮要不要把冲动递进去」。
  // 第一次开机 25 秒后先试一次：如果主人刚打开心跳、能量满，不用等五分钟。
  ctx.effect(() => {
    const timer = setInterval(() => {
      void beatTick();
    }, 5 * 60 * 1000);
    timer?.unref?.();

    const kick = setTimeout(() => {
      // 重载后先看一次表；不是强制开口 —— 掷骰子由 beatTick 自己决定。
      void beatTick();
    }, 25 * 1000);
    kick?.unref?.();

    return () => {
      clearInterval(timer);
      clearTimeout(kick);
      // 长按叫醒排着的那一声也要撤（2026-11-26 #17）。
      if (heartbeatKick) {
        clearTimeout(heartbeatKick);
        heartbeatKick = null;
      }
    };
  }, 'forever: heartbeat');

  // ── HTTP 路由 ──────────────────────────────────────────────────────
  ctx.effect(() => {
    const dispose = registerRoutes({
      ctx,
      store: () => store,
      getSettings: () => settings,
      saveSettings,
      ledger,
      qq: () => qqFacade,
      beat: () => beatFacade,
      vectorService,
      vectorModels,
    });
    return () => {
      dispose?.();
    };
  }, 'forever: routes');

  // 诊断快照：模块级导出，不给 ctx 塞属性 ——
  // cordis 的 ctx 是 proxy，往上面赋未 declare 的键会抛 `cannot set property without provide`。
  // 真要看状态走 forever_stats 工具，或者 /api/forever/overview。
}
