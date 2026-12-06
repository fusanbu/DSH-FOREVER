/**
 * 生命周期回收：#17 的回归钉子。
 *   node verify-lifecycle.mjs
 *
 * 钉四件事（前两条是施工单点名的验收）：
 *   1. 回合被取消（只有 `agent/status: idle`，没有 `turn-stopping`）时，睡眠闸立刻放行；
 *   2. Python 子进程一启动就退出时，`ensureLocalServer` 在几秒内返回错误，而不是傻等 90 秒；
 *   3. 卸载/重载时定时器、本地向量进程、长按 kick、登录探活都被回收（静态钉住）；
 *   4. 冷恢复出来的 Agent 句柄在 finally 里 dispose（心跳追加 / 向导两条路）。
 *
 * 验法：挂两个**独立的插件实例**（各自临时目录），都在启动 25 秒后走一次
 * 非 force 的心跳 tick。
 *   · A：有一轮 claimed 后一直没人收尾 → tick 应该被 `busy-turn` 挡住并记账；
 *   · B：claimed 之后只发 `agent/status: idle`（模拟用户点「停止生成」）→
 *        tick 应该直接走完（不再留 `sleep-skip: busy-turn`）。
 * 两个实例并行跑，总共等一次 25 秒。
 *
 * 全程 mkdtemp + DSH_HOME 指向临时目录，不碰真库、不碰 Documents。
 */
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const prevHome = process.env.DSH_HOME;
const root = await mkdtemp(join(tmpdir(), 'forever-life-'));
process.env.DSH_HOME = root;

const { apply } = await import('../index.js');
const { ForeverStore } = await import('../lib/store.js');
const { TurnGuard } = await import('../lib/turn-guard.js');
const { ensureLocalServer, localHealth } = await import('../lib/vector-local.js');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${extra ? `  ${extra}` : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = async (p) => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (fn, ms = 8000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
};

/** 挂一个插件实例，返回观察窗口（路由、事件监听、卸载器）。 */
const mount = (tag) => {
  const dataDir = join(root, `forever-${tag}`);
  const handlers = new Map();
  const listeners = new Map();
  const disposers = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
    },
    on(name, handler) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
    get() {
      return undefined;
    },
    systemPrompt: { section: () => ({ dispose() {} }), context: () => ({ dispose() {} }) },
    tools: { register: () => () => {}, guard: () => () => {} },
    webServer: {
      register: (r) => {
        handlers.set(r.path, r.handler);
        return () => {};
      },
    },
  };
  apply(ctx, {
    dataDir,
    beatEnabled: true,
    qqEnabled: false,
    vectorEnabled: false,
    // 别把「私人分组」建到真的 Documents 里。
    qqWorkspacePath: join(root, `qq-workspace-${tag}`),
  });
  return { tag, dataDir, handlers, listeners, disposers };
};

const post = (inst, path, body = {}) =>
  new Promise((resolve, reject) => {
    const chunks = [Buffer.from(JSON.stringify(body))];
    const req = {
      method: 'POST',
      url: path,
      headers: { host: '127.0.0.1:6399', origin: '', 'content-type': 'application/json' },
      on(event, cb) {
        if (event === 'data') setImmediate(() => cb(chunks[0]));
        if (event === 'end') setImmediate(cb);
        return req;
      },
      destroy() {},
    };
    let payload = '';
    const res = {
      headersSent: false,
      writeCode: 0,
      writeHead(code) {
        this.headersSent = true;
        this.writeCode = Number(code) || 0;
      },
      end(text) {
        payload = text;
        try {
          resolve({ status: this.writeCode || 200, body: JSON.parse(text || '{}') });
        } catch (err) {
          reject(err);
        }
      },
    };
    const handler = inst.handlers.get(String(path).split('?')[0]);
    if (typeof handler !== 'function') {
      reject(new Error(`没有注册路由：${path}`));
      return;
    }
    handler(req, res).catch(reject);
  });

const readBeatLogOf = async (inst) => {
  const store = await new ForeverStore({ dir: inst.dataDir, log: () => {} }).init();
  try {
    return (await readFile(store.beatLogPath, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
};

console.log('\n【1】被取消的回合（只有 idle，没有 turn-stopping）必须让睡眠闸立刻放行');
{
  // 先做一个纯单测：begin 挡住 → end 之后立刻放行。
  const guard = new TurnGuard();
  guard.begin('sid');
  ok('有回合在跑时不让入睡', guard.canSleep({ energy: 80 }).allowed === false);
  guard.end('sid'); // 这正是 agent/status:idle 那条监听做的事
  const after = guard.canSleep({ energy: 80 });
  ok('end 之后 canSleep 立刻放行', after.allowed === true, after.reason);

  const A = mount('a');
  const B = mount('b');
  const readyA = await waitFor(() => exists(join(A.dataDir, 'index', 'triggers.json')));
  const readyB = await waitFor(() => exists(join(B.dataDir, 'index', 'triggers.json')));
  ok('两个实例的 store 都起来了', readyA && readyB);

  const storeA = await new ForeverStore({ dir: A.dataDir, log: () => {} }).init();
  const storeB = await new ForeverStore({ dir: B.dataDir, log: () => {} }).init();
  const seed = {
    energy: 90,
    phase: 'awake',
    awakeAt: Date.now(),
    lastTickAt: Date.now(),
    updatedAt: Date.now(),
  };
  await storeA.writeBeat(seed);
  await storeB.writeBeat(seed);

  // A：claimed 之后没人收尾。
  A.listeners.get('agent/inbox/claimed')?.({ agent: { id: 'sid-a' }, turn: 1 });
  // B：claimed 之后立刻只发 idle（用户点「停止生成」的真实形状）。
  B.listeners.get('agent/inbox/claimed')?.({ agent: { id: 'sid-b' }, turn: 1 });
  B.listeners.get('agent/status')?.({ agent: { id: 'sid-b' }, status: 'idle' });
  // 顺手把 error 那条也走一遍：claimed 之后 agent/error（不是 idle 那条路）。
  B.listeners.get('agent/inbox/claimed')?.({ agent: { id: 'sid-b2' }, turn: 2 });
  B.listeners.get('agent/error')?.({ agent: { id: 'sid-b2' }, error: new Error('stopped') });

  console.log('  · 等两个实例启动 25 秒后的那一次自动 tick …');
  const gotA = await waitFor(
    async () => (await readBeatLogOf(A)).some((e) => e.type === 'sleep-skip' && e.reason === 'busy-turn'),
    40000,
  );
  ok('A：有回合一在跑，tick 记了 sleep-skip: busy-turn（闸确实拦住了）', gotA);

  // B 的 tick 应该走完全程 —— 这里必然在更后面失败（没有 sessionController），
  // 那正好证明它没被睡眠闸拦在半路。
  //
  // 2026-11-28：等待从 8 秒放宽到 20 秒。A 那边最多等 40 秒，机器忙时 B 的
  // 25 秒自动 tick 会被挤到 A 的等待窗口末尾；8 秒曾偶发「0 条」假红。
  const gotB = await waitFor(async () => (await readBeatLogOf(B)).length > 0, 20000);
  const logB = await readBeatLogOf(B);
  ok('B：tick 走过了睡眠闸（有账可查）', gotB, `${logB.length} 条`);
  ok('B：没有 busy-turn 的睡眠跳过', !logB.some((e) => e.type === 'sleep-skip' && e.reason === 'busy-turn'));

  for (const inst of [A, B]) {
    for (const d of inst.disposers.reverse()) {
      try {
        await d();
      } catch {
        /* 卸载清理失败不影响断言 */
      }
    }
  }
}

console.log('\n【2】本地 embedding 进程秒崩：几秒内返回错误，不卡 90 秒');
{
  const healthy = await localHealth(800);
  if (healthy) {
    console.log('  · 端口 11435 上已经有服务在跑，跳过这一项（否则测的是它）');
  } else {
    const modelDir = join(root, 'model');
    await mkdir(modelDir, { recursive: true });
    await writeFile(join(modelDir, 'model.onnx'), 'dummy');
    // 用 node 冒充 python：`-u` 是 node 的非法参数，进程会立刻以非 0 退出。
    process.env.DSH_PYTHON = process.execPath;
    const t0 = Date.now();
    const r = await ensureLocalServer({ modelDir, waitMs: 90000, log: () => {} });
    const took = Date.now() - t0;
    ok('返回的是失败（不是假装就绪）', r.ok === false, JSON.stringify(r).slice(0, 160));
    ok('几秒内就返回（旧代码要等满 90 秒）', took < 10000, `${took}ms`);
    ok('错误里带得出「进程退出了」的原因', /退出|exit|spawn|拉不起来/i.test(String(r.detail ?? '')), String(r.detail ?? '').slice(0, 120));
    delete process.env.DSH_PYTHON;
  }
}

console.log('\n【3】回收与句柄释放（静态钉住，防止以后又漏）');
{
  const index = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  const wizard = await readFile(new URL('../lib/wizard.js', import.meta.url), 'utf8');
  const onebot = await readFile(new URL('../lib/channel-onebot.js', import.meta.url), 'utf8');
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const vectorLocal = await readFile(new URL('../lib/vector-local.js', import.meta.url), 'utf8');

  ok('卸载时 clearInterval(loginWatch)', /clearInterval\(loginWatch\)/.test(index));
  ok('卸载时 stopLocalServer()', /stopLocalServer\(\)/.test(index));
  ok('长按 kick 被跟踪清理', index.includes('heartbeatKick') && /clearTimeout\(heartbeatKick\)/.test(index));
  ok('向量巡检定时器不再只建在 vectorEnabled 分支里', /无论启动时开关开没开都挂上/.test(index));
  ok('agent/status idle 与 agent/error 都会放行睡眠闸', /offAgentStatus/.test(index) && /offAgentError/.test(index));
  ok('appendAssistantMessage 的句柄在 finally 里 dispose', /const synced = syncAgentTurn[\s\S]{0,200}finally[\s\S]{0,120}handle\.dispose/.test(index));
  ok('wizard 的冷恢复句柄也会 dispose', /finally\s*\{[\s\S]{0,300}handle\.dispose/.test(wizard));
  ok('OneBot WS 四个监听都有新旧连接校验', (onebot.match(/this\.ws !== ws/g) ?? []).length >= 4);
  ok('音效 stop 会停 LFO', /n\.lfo\.stop/.test(client));
  ok('waitReady 在子进程退出时立刻认输', /if \(lastExit\)/.test(vectorLocal) && /exited: true/.test(vectorLocal));
  ok('spawn 的 error 事件也有处理（找不到 python 不再白等）', /child\.on\('error'/.test(vectorLocal));
}

await rm(root, { recursive: true, force: true });
if (prevHome === undefined) delete process.env.DSH_HOME;
else process.env.DSH_HOME = prevHome;

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);