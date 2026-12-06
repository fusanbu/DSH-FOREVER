/**
 * QQ 通道闭合：#18 / #19 / #20 的回归钉子。
 *   node verify-qq-flow.mjs
 *
 * 钉五件事：
 *   1. 纯扫码登录（qqUin 为空）也写 OneBot 配置 —— 空号写全局 `onebot11.json`；
 *   2. 登录成功从日志认出真实号 → 回调上层（用来补写按账号配置、回存设置）；
 *   3. 每周整理把前几天的会话摘录附进提示词，且不再要求 schema 里没有的 `status`；
 *   4. 入站合并按对端分桶，两个人同时发消息各自成批、不至回错人；
 *   5. 带图消息不 steer（不丢图），拟人参数每次现读。
 */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { NapCatManager } = await import('../lib/napcat.js');
const { RoomKeeper } = await import('../lib/room.js');
const { InboundDebouncer } = await import('../lib/chatty.js');
const { ConversationBridge } = await import('../lib/conversation.js');
const { buildTools } = await import('../lib/tools.js');
const { ForeverStore } = await import('../lib/store.js');
const { SearchLedger } = await import('../lib/budget.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}  ${extra}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = await mkdtemp(join(tmpdir(), 'forever-qqflow-'));

console.log('\n【1】纯扫码登录：qqUin 为空也写 OneBot 配置（全局）');
{
  const installDir = join(root, 'napcat');
  await mkdir(installDir, { recursive: true });
  const m = new NapCatManager({ installDir, port: 3002, log: () => {} });
  m.version = 'v1';
  await mkdir(m.configDir, { recursive: true });

  const cfg = await m.writeOneBotConfig({ uin: undefined, port: 3002, token: 'tk' });
  ok('没有 QQ 号也写成功了（不再 throw）', cfg.path.endsWith('onebot11.json'), cfg.path);
  ok('返回 created=true', cfg.created === true && cfg.account === null);
  const global = JSON.parse(await readFile(cfg.path, 'utf8'));
  const server = (global.network?.websocketServers ?? []).find((s) => s.name === 'forever-ws');
  ok('全局配置里开了 WS 端口', server?.enable === true && Number(server?.port) === 3002);
  ok('token 写进去了', server?.token === 'tk');

  // 再写一次：不重复堆 server 条目。
  await m.writeOneBotConfig({ uin: undefined, port: 3002, token: 'tk' });
  const again = JSON.parse(await readFile(cfg.path, 'utf8'));
  const forever = (again.network?.websocketServers ?? []).filter((s) => s.name === 'forever-ws');
  ok('重复写不会堆出第二个 forever-ws', forever.length === 1, `count=${forever.length}`);
  const again2 = await m.writeOneBotConfig({ uin: undefined, port: 3002, token: 'tk' });
  ok('第二次 created=false', again2.created === false);

  // 有号时仍然写按账号的文件。
  const per = await m.writeOneBotConfig({ uin: '123456789', port: 3002, token: 'tk' });
  ok('有号时写 onebot11_<uin>.json', per.path.endsWith('onebot11_123456789.json'), per.path);
  ok('按账号文件也是新建的', per.created === true);
}

console.log('\n【2】登录日志认出真实号 → 回调上层');
{
  const installDir = join(root, 'napcat2');
  await mkdir(installDir, { recursive: true });
  const m = new NapCatManager({ installDir, port: 3003, log: () => {} });
  m.version = 'v1';
  await mkdir(m.configDir, { recursive: true });
  const seen = [];
  m.onLogin = (uin) => seen.push(uin);
  m._scanLine('正在快速登录 987654321');
  m._scanLine('[Fork] Worker进程已登录成功');
  ok('登录态变成 online', m.loginState === 'online');
  ok('回调拿到了真实号', seen.length === 1 && seen[0] === '987654321', seen.join(','));
  ok('二维码被清掉', m.qrcode === null);
  // 号拿不到时不该乱回调。
  const m2 = new NapCatManager({ installDir: join(root, 'napcat3'), port: 3004, log: () => {} });
  m2.version = 'v1';
  await mkdir(m2.configDir, { recursive: true });
  const seen2 = [];
  m2.onLogin = (uin) => seen2.push(uin);
  m2._scanLine('[Fork] Worker进程已登录成功');
  ok('日志里没有号时不回调（上层按配置回填）', seen2.length === 0);

  // 二维码读取路径必须在安装根目录内（日志是外部输入）。
  const outsideDir = join(root, 'outside-qr');
  await mkdir(outsideDir, { recursive: true });
  const outsidePng = join(outsideDir, 'secret.png');
  await writeFile(outsidePng, Buffer.alloc(200, 1));
  m.loginState = 'waiting-qrcode';
  m.startedAt = Date.now() - 5000;
  m.qrcode = { file: outsidePng, at: Date.now() };
  const bad = await m.readQrcode();
  ok('日志里伪造的外部路径不读', bad === null);

  const insideDir = join(m.qrcodePath, '..');
  await mkdir(insideDir, { recursive: true });
  await writeFile(m.qrcodePath, Buffer.alloc(200, 1));
  m.qrcode = { file: m.qrcodePath, at: Date.now() };
  const good = await m.readQrcode();
  ok('安装目录里的二维码正常读', good !== null && String(good.dataUrl).startsWith('data:image/png;base64,'));
}

console.log('\n【3】每周整理：附旧会话摘录、提示词不再要 status=archived');
{
  const room = new RoomKeeper({
    dir: join(root, 'room'),
    getAgents: () => null,
    getSessionController: () => null,
    getWorkspaceRegistry: () => null,
    ensureWorkspace: async () => {},
    getWorkspacePath: () => '',
    readTranscript: async (id) => (id === 'old-1' ? '用户：昨天去海边了\n她：风好大，但很好看' : ''),
    tidyEveryDays: 7,
    log: () => {},
  });
  await room.load();
  room.state.sessionId = 'today';
  room.state.lastTidyAt = Date.now() - 8 * 24 * 3600 * 1000;
  room.state.pending = ['old-1', 'old-2'];
  let delivered = '';
  const out = await room.requestTidy(async (_sid, text) => {
    delivered = text;
  });
  ok('提示词递出去了', delivered.startsWith('【周期性整理】'));
  ok('附上了旧会话的摘录', delivered.includes('昨天去海边了') && delivered.includes('风好大'));
  ok('摘录里没有重复读不到的那一天', !delivered.includes('old-2'), '');
  ok('不再要求 frontmatter status=archived', !/status\s*写\s*archived/.test(delivered));
  ok('改成「triggers 留空」', delivered.includes('triggers 留空'));
  ok('返回值带 transcriptChars', Number(out.transcriptChars) > 0, String(out.transcriptChars));

  // 基线：第一次设为 now，第二次不覆盖。
  const room2 = new RoomKeeper({
    dir: join(root, 'room2'),
    getAgents: () => null,
    getSessionController: () => null,
    getWorkspaceRegistry: () => null,
    ensureWorkspace: async () => {},
    log: () => {},
  });
  await room2.load();
  await room2.markTidyBaseline(1000);
  ok('第一次调基线记下了', room2.state.lastTidyAt === 1000);
  await room2.markTidyBaseline(5000);
  ok('之后再调不会把基线往后推', room2.state.lastTidyAt === 1000);
  ok('基线之后 dueForTidy 有判据（不再是永远 false）', room2.dueForTidy(1000 + 8 * 24 * 3600 * 1000) === true);
}

console.log('\n【3b】forever_consolidate：没有钩子也能直接归档（每周整理那条路）');
{
  const dbDir = join(root, 'db-consolidate');
  const store = await new ForeverStore({ dir: dbDir, log: () => {} }).init();
  const settings = { ...DEFAULT_SETTINGS, dataDir: dbDir };
  const tools = buildTools({
    store: () => store,
    getSettings: () => settings,
    saveSettings: async (p) => ({ ...settings, ...p }),
    ledger: new SearchLedger(),
  });
  const tool = tools.find((t) => t.name === 'forever_consolidate');
  ok('工具在', Boolean(tool));
  ok('schema 只强制 target（episodeId 变可选）', JSON.stringify(tool.parameters.required) === '["target"]');

  const out = await tool.execute(
    {
      target: 'cortex',
      bucket: '一些在QQ的回忆',
      title: 'QQ 回忆 26.11.02 – 26.11.08',
      body: '这一周聊了海边、雨和很多晚饭。',
      triggers: [],
    },
    { agent: { id: 'qq-room' } },
  );
  ok('没有 episodeId 也写成功', out.ok === true, String(out.error ?? ''));
  ok('档案落在指定桶里', String(out.rel ?? '').startsWith('一些在QQ的回忆/'), String(out.rel ?? ''));
  const doc = await store.readDoc(out.rel);
  ok('正文原样写进去', String(doc?.body ?? '').includes('海边、雨'));
  ok('触发词为空（不当入口）', Array.isArray(doc?.meta?.triggers) && doc.meta.triggers.length === 0);
  ok('没有把任何钩子误标成已转存', out.episodeId === '');

  // contract 那条路仍然要求 episodeId。
  const bad = await tool.execute({ target: 'contract', line: '不该允许没有钩子的边界' }, {});
  ok('contract 没有 episodeId 就拒绝', bad.ok === false && String(bad.error).includes('episodeId'));
}

console.log('\n【4】入站合并：按对端分桶，两个人各聊各的');
{
  const batches = [];
  const d = new InboundDebouncer({
    minMs: 0,
    maxMs: 0,
    random: () => 0,
    onBatch: (batch) => batches.push(batch),
    log: () => {},
  });
  d.push({ peerId: 'A', text: 'A 第一句' });
  d.push({ peerId: 'B', text: 'B 第一句' });
  d.push({ peerId: 'A', text: 'A 第二句' });
  await sleep(30);
  ok('两个人 → 两批（不是合成一批）', batches.length === 2, `batches=${batches.length}`);
  const byPeer = new Map(batches.map((b) => [b[0]?.peerId, b]));
  ok('A 的两句攒在同一批', byPeer.get('A')?.length === 2);
  ok('B 只有自己那一句', byPeer.get('B')?.length === 1 && byPeer.get('B')?.[0]?.text === 'B 第一句');
  ok('每批里的对端都一致', batches.every((b) => new Set(b.map((m) => m.peerId)).size === 1));

  // 现读等待区间：把 min 从 500ms 改成 0，下一条消息应立刻到。
  const timing = { minMs: 500, maxMs: 500 };
  const fast = [];
  const d2 = new InboundDebouncer({
    getTiming: () => timing,
    onBatch: (b) => fast.push(b),
    random: () => 0,
    log: () => {},
  });
  timing.minMs = 0;
  timing.maxMs = 0;
  const t0 = Date.now();
  d2.push({ peerId: 'C', text: '改完设置后的第一条' });
  await sleep(20);
  ok('改完等待区间，下一条立刻按新值走', fast.length === 1 && Date.now() - t0 < 100, `${Date.now() - t0}ms`);
  d2.dispose();
  ok('dispose 清空所有桶', d2.snapshot().pending === 0 && d2.buckets.size === 0);
}

console.log('\n【5】出站：peerId 一路透传；带图不 steer；拟人参数现读');
{
  const sent = [];
  let liveChatty = { enabled: true, maxLen: 60, maxBubbles: 5, delayOpts: {} };
  const bridge = new ConversationBridge({
    getAgents: () => null,
    getSessionId: () => 'sid',
    sendOut: async (text, opts) => {
      sent.push({ text, ...opts });
      return { ok: true };
    },
    log: () => {},
    chatty: liveChatty,
    getChatty: () => liveChatty,
    visionEnabled: () => true,
  });

  // 模拟「A 的回合正在跑」。
  const steered = [];
  bridge._runningAgent = { steer: (m) => steered.push(m) };
  bridge.turnInFlight = true;
  bridge._turnPeerId = 'A';
  bridge.busy = true; // 别真的去跑 _drain

  bridge.enqueueBatch([{ peerId: 'A', text: '补充一句' }], { peerId: 'A' });
  ok('同一个人插话 → steer 进当前回合', steered.length === 1 && bridge.queue.length === 0);

  bridge.enqueueBatch([{ peerId: 'B', text: '另一个人来了' }], { peerId: 'B' });
  ok('不同对端不 steer（不会答错人）', steered.length === 1);
  ok('不同对端各自排队', bridge.queue.length === 1 && bridge.queue[0].peerId === 'B');

  bridge.enqueueBatch([{ peerId: 'A', text: '', images: ['C:/x.png'] }], { peerId: 'A' });
  ok('带图且看图开着 → 不 steer（图不会丢）', steered.length === 1);
  ok('带图那条排进 A 的队', bridge.queue.some((q) => q.peerId === 'A'));

  // 现读拟人参数。
  liveChatty = { ...liveChatty, maxBubbles: 2, enabled: false };
  ok('chattyNow 读到的是最新那组', bridge.chattyNow.maxBubbles === 2);

  await bridge._sendReply('你好呀', 'peer-7');
  ok('_sendReply 把 peerId 透传给 sendOut', sent.length > 0 && sent[0].peerId === 'peer-7', JSON.stringify(sent[0] ?? {}));

  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('sendOut 优先用 opts.peerId', src.includes("String(opts?.peerId ?? '')"));
  ok('onBatch 把批次对端交给 bridge', src.includes("enqueueBatch(batch, { peerId:"));
  ok('扫到真实号会补写按账号配置并回存设置', /manager\.onLogin = \(uin\) =>/.test(src) && /adoptLoginUin/.test(src));
  ok('qqUin 为空时也调 writeOneBotConfig', /writeOneBotConfig\(\{ uin: uin \|\| undefined/.test(src));
}

await rm(root, { recursive: true, force: true });
console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);