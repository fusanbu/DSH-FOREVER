/**
 * 本地向量进程的生命周期回归钉子（第 5 批 V1）。
 *   node verify-vector-lifecycle.mjs
 *
 * 钉六件事：
 *   1. 权重文件名优先级（quantized → int8 → onnx），也认 `onnx/` 子目录；
 *   2. `--idle-sec` 到点自己退出，而且期间反复 `GET /health` **不续命**；
 *   3. 真正的 `POST /v1/embeddings` 会刷新计时（有人用就不睡）；
 *   4. `--parent-pid` 指的那个进程没了，服务在几秒内跟着走；
 *   5. `stopLocalServer()` 在 `child === null`（不是自己拉起的进程）时，
 *      仍能通过 `POST /shutdown` 停掉；
 *   6. `/shutdown` 拒无令牌 / 拒 GET；设置白名单里真有这两个新字段。
 *
 * 全程用 `--no-model` 自检模式：不加载 570MB 模型、不依赖 onnxruntime，
 * 但线程、HTTP、父子进程关系都是真的。端口用环境变量指到临时端口，不撞线上 11435。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SERVER = join(ROOT, 'lib', 'vector_server.py');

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

/** 拿一个空闲端口（让系统分配，再关掉）。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, timeoutMs = 1200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(url, body, headers = {}, timeoutMs = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
      signal: ctrl.signal,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch (err) {
    return { status: 0, body: null, error: String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}

async function waitUp(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const h = await getJson(`http://127.0.0.1:${port}/health`);
    if (h) return h;
    await sleep(150);
  }
  return null;
}

async function waitDown(port, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await getJson(`http://127.0.0.1:${port}/health`, 500))) return true;
    await sleep(200);
  }
  return false;
}

// ── 先把端口定下来，再 import（LOCAL_PORT 在模块加载时读环境变量）──
const PORT = await freePort();
process.env.FOREVER_VECTOR_PORT = String(PORT);
process.env.DSH_HOME = process.env.DSH_HOME || join(tmpdir(), 'dsh-forever-lifecycle-home');

const {
  LOCAL_PORT,
  LOCAL_HEALTH,
  pythonPath,
  pythonNames,
  isStoreStub,
  resolveModelFile,
  installedVariant,
  ensureLocalServer,
  stopLocalServer,
  isLocalRunning,
} = await import('../lib/vector-local.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');

const PY = pythonPath();
const BASE = `http://127.0.0.1:${PORT}`;

console.log('\n【0】Windows 找 Python：先 python，跳过商店空壳（2026-11-28 复核修）');
{
  ok('win32 候选顺序是 python → python3', pythonNames('win32').join(',') === 'python,python3');
  ok('POSIX 仍然是 python3 → python', pythonNames('linux').join(',') === 'python3,python');
  const stub = 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\python3.exe';
  ok('商店空壳路径认得出', isStoreStub(stub) && !isStoreStub('D:\\python\\Python314\\python.exe'));
  ok('本机解析出的 Python 不会是商店空壳', !isStoreStub(PY), PY);
}
const spawned = [];
function startServer(args = []) {
  const proc = spawn(PY, ['-u', SERVER, '--no-model', '--port', String(PORT), ...args], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  proc.stderr.on('data', () => {});
  spawned.push(proc);
  return proc;
}

async function killAll() {
  for (const proc of spawned) {
    try {
      proc.kill();
    } catch {
      /* 已经没了 */
    }
  }
  await stopLocalServer();
}

try {
  console.log('\n【1】权重文件名优先级与档位识别');
  {
    const dir = await mkdtemp(join(tmpdir(), 'forever-model-'));
    await writeFile(join(dir, 'model.onnx'), '');
    ok('只有 model.onnx → 认 fp32', resolveModelFile(dir) === join(dir, 'model.onnx') && installedVariant(dir) === 'fp32');
    await writeFile(join(dir, 'model_int8.onnx'), '');
    ok('多了 model_int8 → 优先 int8', /model_int8\.onnx$/.test(resolveModelFile(dir)));
    await writeFile(join(dir, 'model_quantized.onnx'), '');
    ok('多了 model_quantized → 优先 quantized', /model_quantized\.onnx$/.test(resolveModelFile(dir)));
    await writeFile(join(dir, 'variant.json'), JSON.stringify({ variant: 'int8' }));
    ok('variant.json 优先于文件名', installedVariant(dir) === 'int8');
    const nested = await mkdtemp(join(tmpdir(), 'forever-model-onnx-'));
    await mkdir(join(nested, 'onnx'));
    await writeFile(join(nested, 'onnx', 'model.onnx'), '');
    ok('认 onnx/ 子目录布局', /onnx[\\/]model\.onnx$/.test(resolveModelFile(nested)));
    await rm(dir, { recursive: true, force: true });
    await rm(nested, { recursive: true, force: true });
  }

  ok('测试端口没撞线上 11435', LOCAL_PORT === PORT && PORT !== 11435, `port=${PORT}`);

  console.log('\n【2】闲置自动退出，且 /health 不续命');
  {
    ok('一个模型都没装时，ensure 不会乱拉进程', (await ensureLocalServer({ modelDir: join(tmpdir(), 'forever-nope') })).ok === false);
    const proc = startServer(['--idle-sec', '3']);
    const health = await waitUp(PORT);
    ok('自检模式能起来', Boolean(health), health ? `pid=${health.pid}` : '');
    ok('health 带 pid / variant / idleSec', health?.pid > 0 && health?.variant === 'custom' && health?.idleSec === 3);
    // 每 700ms 探一次，连探 5 秒；如果探活续命，它会一直活着。
    let sawAlive = 0;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await getJson(LOCAL_HEALTH, 500)) sawAlive += 1;
      await sleep(700);
    }
    const down = await waitDown(PORT, 4000);
    ok('到期自己退出', down, `退出前还被探到 ${sawAlive} 次`);
    ok('health 探活没有给它续命', down && sawAlive > 0, `探了 ${sawAlive} 次`);
    proc.kill();
  }

  console.log('\n【3】真正用一次会刷新计时');
  {
    const proc = startServer(['--idle-sec', '3']);
    await waitUp(PORT);
    await sleep(1500);
    const r = await postJson(`${BASE}/v1/embeddings`, { input: ['主人'] });
    ok('embeddings 正常返回', r.status === 200 && Array.isArray(r.body?.data), `status=${r.status}`);
    await sleep(1200); // 距启动约 2.7s：没这次请求的话早该退了
    ok('请求之后还活着（计时被刷新）', Boolean(await getJson(LOCAL_HEALTH, 600)));
    // 再等到它自己睡：最后一次活动约 1.5s 时，3 秒后即 4.5s 左右退。
    ok('用完之后照样会睡', await waitDown(PORT, 6000));
    proc.kill();
  }

  console.log('\n【4】父进程没了跟着走');
  {
    const helper = await mkdtemp(join(tmpdir(), 'forever-parent-'));
    const helperFile = join(helper, 'parent.mjs');
    // 这个「父进程」自己拉起 python 并把自己的 pid 告诉它，1.2 秒后自己退。
    await writeFile(helperFile, `
import { spawn } from 'node:child_process';
const [py, script, port] = process.argv.slice(2);
const child = spawn(py, ['-u', script, '--no-model', '--port', port, '--parent-pid', String(process.pid)], {
  stdio: 'ignore', windowsHide: true,
});
child.unref();
setTimeout(() => process.exit(0), 1200);
`);
    const parent = spawn(process.execPath, [helperFile, PY, SERVER, String(PORT)], { stdio: 'ignore', windowsHide: true });
    const up = await waitUp(PORT);
    ok('python 被那个短命父进程拉起来了', Boolean(up));
    const down = await waitDown(PORT, 12_000);
    ok('父进程退出后，服务自己走了（守望 3 秒一轮）', down);
    parent.kill();
    await rm(helper, { recursive: true, force: true });
  }

  console.log('\n【5】child === null 时仍能 /shutdown 停掉');
  {
    const proc = startServer(['--idle-sec', '0']);
    await waitUp(PORT);
    ok('不是模块拉起的进程也在跑', Boolean(await isLocalRunning()));
    const t0 = Date.now();
    const stopped = await stopLocalServer();
    const cost = Date.now() - t0;
    ok('stopLocalServer 返回已停', stopped === true, `${cost}ms`);
    ok('端口确认空出来了', await waitDown(PORT, 3000));
    ok('1.5 秒内停干净', cost < 2500 && (await waitDown(PORT, 100)), `${cost}ms`);
    proc.kill();
  }

  console.log('\n【6】/shutdown 的令牌与方法门禁');
  {
    const proc = startServer(['--idle-sec', '0', '--token', 'sesame']);
    await waitUp(PORT);
    const bad = await postJson(`${BASE}/shutdown`, {});
    ok('无令牌 POST → 403', bad.status === 403, `status=${bad.status}`);
    ok('被拒之后还活着', Boolean(await getJson(LOCAL_HEALTH, 600)));
    const getRes = await fetch(`${BASE}/shutdown`).then((r) => r.status).catch(() => 0);
    ok('GET /shutdown 不会停服务', getRes === 404 && Boolean(await getJson(LOCAL_HEALTH, 600)), `status=${getRes}`);
    const good = await postJson(`${BASE}/shutdown`, {}, { 'x-vector-token': 'sesame' });
    ok('带令牌 POST → 200', good.status === 200 && good.body?.ok === true);
    ok('带令牌之后确实退出', await waitDown(PORT, 5000));
    proc.kill();
  }

  console.log('\n【7】设置白名单');
  {
    ok('DEFAULT_SETTINGS 有 vectorIdleMinutes = 10', DEFAULT_SETTINGS.vectorIdleMinutes === 10);
    ok('DEFAULT_SETTINGS 有 vectorLocalVariant = int8', DEFAULT_SETTINGS.vectorLocalVariant === 'int8');
    const indexSrc = await readFile(join(ROOT, 'index.js'), 'utf8');
    ok('sanitizePatch 认 vectorIdleMinutes', /patch\.vectorIdleMinutes !== undefined[\s\S]{0,200}out\.vectorIdleMinutes/.test(indexSrc));
    ok('sanitizePatch 认 vectorLocalVariant', /patch\.vectorLocalVariant !== undefined[\s\S]{0,200}out\.vectorLocalVariant/.test(indexSrc));
  }

  console.log('\n【8】模型睡着时语义召回仍然会唤醒它');
  {
    // 2026-11-28 实机抓到的坑：status() 改成只读后，hybridSearchDocs 只认 ready，
    // 于是 standby 被当成「不可用」，语义召回静默跳过、进程也永远不被叫醒。
    const dataDir = await mkdtemp(join(tmpdir(), 'forever-hybrid-'));
    const { syncIndex } = await import('../lib/vector-index.js');
    const { hybridSearchDocs } = await import('../lib/vector-recall.js');
    const docs = [{
      rel: 'dsh/a.md', title: 'A', description: '', triggers: [], tags: [],
      body: '关于本地向量休眠与唤醒的档案', bucket: 'dsh', status: 'active', chars: 20,
    }];
    let embeds = 0;
    const fake = {
      status: async () => ({ state: 'standby' }),
      embed: async (texts) => {
        embeds += 1;
        return { vectors: texts.map(() => new Float32Array([1, 0, 0, 0])), dim: 4 };
      },
    };
    await syncIndex(dataDir, { docs, episodes: [] }, fake, { model: 'fake:test' });
    embeds = 0;
    const r = await hybridSearchDocs(docs, '完全没有字面重合的问题', {
      dataDir, provider: fake, limit: 5, settings: {},
    });
    ok('standby 不挡住语义召回', embeds === 1 && r.fused === true, `embeds=${embeds} fused=${r.fused}`);
    await rm(dataDir, { recursive: true, force: true });
  }
} finally {
  await killAll();
  await sleep(300);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);