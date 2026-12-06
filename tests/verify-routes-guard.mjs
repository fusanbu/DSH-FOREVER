/**
 * 接口门禁、发图白名单与 100 条截断：#22 的回归钉子。
 *   node verify-routes-guard.mjs
 *
 * 钉五件事：
 *   1. 所有写操作/状态变更路由 GET 一律 405（防跨站图片标签误触），POST 正常；
 *   2. `client.js` 的心跳动作改走 POST；
 *   3. `extractLocalImages` 只收白名单目录里的图，越界路径留在文本里；
 *   4. `downloadImages` 拒非 http(s) 协议，边读边量、超过 12MB 立刻中断；
 *   5. 草稿/提案超过 100 条历史后，老条目仍然点得动（不经过列表截断）。
 */
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const prevHome = process.env.DSH_HOME;
const root = await mkdtemp(join(tmpdir(), 'forever-guard-'));
process.env.DSH_HOME = join(root, 'home');

const { ForeverStore } = await import('../lib/store.js');
const { registerRoutes, trustedLocally } = await import('../lib/routes.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');
const { extractLocalImages, isAllowedImagePath } = await import('../lib/chatty.js');
const { downloadImages } = await import('../lib/media.js');
const { captureDraft, listDrafts, markDrafts } = await import('../lib/inbox.js');
const { createProposal, getProposal, settleProposal } = await import('../lib/proposals.js');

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

const dataDir = join(root, 'forever');
const store = await new ForeverStore({ dir: dataDir, log: () => {} }).init();
const settings = { ...DEFAULT_SETTINGS, dataDir };

const handlers = new Map();
const ctx = {
  get: () => undefined,
  webServer: {
    register: (r) => {
      handlers.set(r.path, r.handler);
      return () => {};
    },
  },
};
const beatCalls = [];
registerRoutes({
  ctx,
  store: () => store,
  getSettings: () => settings,
  saveSettings: async (p) => ({ ...settings, ...p }),
  ledger: null,
  qq: () => null,
  beat: () => ({
    poke: async () => {
      beatCalls.push('poke');
      return { fired: false, reason: 'test-stub' };
    },
    activate: async () => {
      beatCalls.push('activate');
      return { ok: true };
    },
    deactivate: async () => {
      beatCalls.push('deactivate');
      return { ok: true };
    },
  }),
  vectorService: null,
});

const request = (path, { method = 'GET', body } = {}) =>
  new Promise((resolve, reject) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1:6399', origin: '', 'content-type': 'application/json' },
      on(event, cb) {
        if (event === 'data' && raw) setImmediate(() => cb(Buffer.from(raw)));
        if (event === 'end') setImmediate(cb);
        return req;
      },
      destroy() {},
    };
    let payload = '';
    const res = {
      statusCode: 0,
      headersSent: false,
      writeHead(code) {
        this.statusCode = Number(code) || this.statusCode || 200;
        this.headersSent = true;
      },
      end(text) {
        payload = text;
        try {
          resolve({ status: this.statusCode || 200, body: JSON.parse(text || '{}') });
        } catch (err) {
          reject(err);
        }
      },
    };
    const handler = handlers.get(String(path).split('?')[0]);
    if (typeof handler !== 'function') {
      reject(new Error(`没有注册路由：${path}`));
      return;
    }
    handler(req, res).catch(reject);
  });

console.log('\n【1】写路由只认 POST（GET 一律 405）');
{
  const writePaths = [
    '/api/forever/triggers',
    '/api/forever/bucket',
    '/api/forever/rebuild',
    '/api/forever/wizard',
    '/api/forever/reveal-agents',
    '/api/forever/inbox/mark',
    '/api/forever/proposals/apply',
    '/api/forever/proposals/reject',
    '/api/forever/qq/install',
    '/api/forever/qq/start',
    '/api/forever/qq/stop',
    '/api/forever/qq/restart',
    '/api/forever/qq/apply',
    '/api/forever/qq/tidy',
    '/api/forever/beat?action=poke',
  ];
  for (const path of writePaths) {
    const r = await request(path, { method: 'GET' });
    ok(`GET ${path} → 405`, r.status === 405 && r.body?.ok === false, `status=${r.status}`);
  }
  ok('405 的提示说得清楚（只接受 POST）', (await request('/api/forever/qq/stop')).body.error.includes('只接受 POST'));
  ok('心跳动作没有被真的执行', beatCalls.length === 0, beatCalls.join(','));

  const poke = await request('/api/forever/beat?action=poke', { method: 'POST', body: { action: 'poke' } });
  ok('POST poke 正常执行', poke.status === 200 && poke.body?.ok === true && beatCalls.includes('poke'));

  // 读接口照旧能 GET。
  const contract = await request('/api/forever/contract');
  ok('契约列表 GET 仍然可用', contract.status === 200 && Array.isArray(contract.body?.value?.items));

  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  ok('client 的心跳动作改走 POST', client.includes('call(API.beat, { action:') && !client.includes('`${API.beat}?action='));
  ok('本地栅栏仍在（同源判定没被顺手删掉）', trustedLocally({ headers: { host: '127.0.0.1:1', origin: '' } }) === true);
}

console.log('\n【2】出站图片白名单');
{
  const home = process.env.DSH_HOME;
  const mediaDir = join(home, 'forever', 'media', '2026-11-26');
  await mkdir(mediaDir, { recursive: true });
  const inside = join(mediaDir, 'ok.png');
  await writeFile(inside, 'png');
  const attach = join(home, 'attachments');
  await mkdir(attach, { recursive: true });
  const inside2 = join(attach, 'a.jpg');
  await writeFile(inside2, 'jpg');
  // 注意：`root` 本身就在系统临时目录里，而临时目录是白名单之一 ——
  // 「越界」的例子必须放到家目录下才测得出来。
  const outsideDir = await mkdtemp(join(homedir(), 'forever-guard-out-'));
  const outside = join(outsideDir, 'outside-secret.png');
  await writeFile(outside, 'secret');

  ok('media 目录里的图允许', isAllowedImagePath(inside) === true);
  ok('attachments 目录里的图允许', isAllowedImagePath(inside2) === true);
  ok('临时目录里的图允许', isAllowedImagePath(join(tmpdir(), 'x.png')) === true);
  ok('工作区里的图允许', isAllowedImagePath(join(process.cwd(), 'a.png')) === true);
  ok('别的目录不允许', isAllowedImagePath(outside) === false, outside);

  const { text, images } = extractLocalImages(
    `发你看![自拍](<${inside.replace(/\\/g, '/')}>) 还有 ![秘密](<${outside.replace(/\\/g, '/')}>)`,
  );
  ok('白名单内的图被摘出来', images.length === 1 && images[0].replace(/\\/g, '/') === inside.replace(/\\/g, '/'));
  ok('越界的图不当图片发', !images.includes(outside));
  ok('越界那张原文留在文本里（人能看见）', text.includes('秘密'), text.slice(0, 80));
  await rm(outsideDir, { recursive: true, force: true });
}

console.log('\n【3】下载：拒非 http(s)，超 12MB 边读边断');
{
  let hits = 0;
  const big = Buffer.alloc(1024 * 1024, 7);
  const server = createServer((req, res) => {
    hits += 1;
    if (req.url === '/huge.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      // 不写 Content-Length，逼它走流式读取。
      let sent = 0;
      const pump = () => {
        if (sent >= 13) {
          res.end();
          return;
        }
        sent += 1;
        res.write(big);
        setImmediate(pump);
      };
      pump();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const logs = [];
  const log = (m) => logs.push(m);
  const fileRejected = await downloadImages({
    dataDir,
    messageId: 'FILE1',
    images: [{ index: 1, url: 'file:///C:/Windows/win.ini' }],
    log,
  });
  ok('file:// 被拒', fileRejected.length === 0 && logs.some((l) => l.includes('协议')));
  ok('没为 file:// 发一次网络请求', hits === 0, `hits=${hits}`);

  const huge = await downloadImages({
    dataDir,
    messageId: 'HUGE1',
    images: [{ index: 1, url: `http://127.0.0.1:${port}/huge.png` }],
    log,
  });
  ok('超 12MB 的图不落盘', huge.length === 0, JSON.stringify(huge));
  ok('日志里写明了太大', logs.some((l) => l.includes('太大') || l.includes('超过')), logs.join(' | ').slice(0, 160));
  server.close();
}

console.log('\n【4】草稿超过 100 条，老草稿仍然点得动');
{
  const made = [];
  for (let i = 0; i < 120; i += 1) {
    const rec = await captureDraft(settings, { text: `草稿 ${i}`, intent: 'capture' });
    made.push(rec);
  }
  const first = made[0];
  const listTop = await listDrafts(settings, { limit: 100, status: null });
  ok('列表确实只给前 100 条（截断是真的）', listTop.length === 100);
  ok('最老那条不在前 100 里', !listTop.some((d) => d.id === first.id));
  const marked = await markDrafts(settings, [first.id], 'dismissed');
  ok('按 id 直接标：一条命中（不再当僵尸）', marked === 1, String(marked));
}

console.log('\n【5】提案超过 100 条，老提案仍然点得动');
{
  const made = [];
  for (let i = 0; i < 120; i += 1) {
    const p = await createProposal(settings, {
      action: 'create',
      source: 'dream',
      bucket: 'work',
      title: `批量档案 ${i}`,
      body: `正文 ${i}`,
      evidence: { kind: 'doc', rel: 'work/none.md', beforeUpdatedAt: 0, why: '压力测试' },
    });
    if (p.ok) made.push(p.proposal);
  }
  ok('建了 120 条提案', made.length === 120, String(made.length));
  const first = made[0];
  const got = await getProposal(settings, first.id);
  ok('最老那条提案能按 id 取到（不经过 100 条截断）', got !== null && got.id === first.id);
  const settled = await settleProposal(settings, first.id, 'rejected', { reason: '测试' });
  ok('最老那条能结案', settled === true);
  const after = await getProposal(settings, first.id);
  ok('结案后状态读得回来', after?.status === 'rejected', String(after?.status));
}

await rm(root, { recursive: true, force: true });
if (prevHome === undefined) delete process.env.DSH_HOME;
else process.env.DSH_HOME = prevHome;

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);