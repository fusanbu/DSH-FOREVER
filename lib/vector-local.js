/**
 * 本地 embedding 服务的进程管理：把 Python 服务拉起来、探活、叫它睡、送它走。
 *
 * ── 为什么是一个子进程 ──
 *
 * 插件必须零依赖（下面是 onnxruntime 原生模块，import 不到会让 DSH 起不来）。
 * 而 DSH 自己带了 Python，于是推理放进一个独立进程：Node 侧只通过 HTTP 说
 * OpenAI 兼容的话，插件本体仍然一行业务依赖都不加。
 *
 * ── 生命周期（2026-11-28 第 5 批 V1 重写）──
 *
 * 以前这里是「拉起来就不管」：关开关只 kill 自己手里那个句柄，可上次遗留被复用的
 * 进程 `child === null`，于是关不掉；DSH 退出也不带它走，Windows 上直接成孤儿，
 * 1GB+ 内存只能重启电脑才还回来。
 *
 * 现在四件事：
 *   1. 启动时传 `--parent-pid` / `--idle-sec`：进程自己会看父进程、会到点睡；
 *   2. `stopLocalServer()` 先发 `POST /shutdown`（**即使不是自己拉起的也能停**），
 *      再 kill 兜底，最后扫端口把没有 /shutdown 的老版本进程也清掉；
 *   3. `isLocalRunning()` 只探活不拉起 —— 设置页看一眼不会把睡着的 1GB 模型吵醒；
 *   4. 宿主异常退出时用 `process.once('exit')` 带走自己拉起的那个。
 *
 * 端口可以用 `FOREVER_VECTOR_PORT` 覆盖，只给测试用（别和线上 11435 撞）。
 */
import { spawn, execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCAL_PORT = Number(process.env.FOREVER_VECTOR_PORT || 11435) || 11435;
export const LOCAL_BASE_URL = `http://127.0.0.1:${LOCAL_PORT}/v1`;
export const LOCAL_HEALTH = `http://127.0.0.1:${LOCAL_PORT}/health`;

/** 权重文件优先级，和 `vector_server.py` 里的 `MODEL_FILES` 必须一致。 */
export const MODEL_FILES = ['model_quantized.onnx', 'model_int8.onnx', 'model.onnx'];
/** 默认闲置 10 分钟。0 = 不自动睡。 */
export const DEFAULT_IDLE_SEC = 600;

/** 进程句柄与「正在拉起」的 promise。同一个模块实例里最多一个进程。 */
let child = null;
let starting = null;
/** 最近一次子进程退出（code / stderr 尾巴）。waitReady 靠它立刻认输。 */
let lastExit = null;
/** 最近一次 spawn 的 stderr（进程崩了要把它带出去，而不是只写日志）。 */
let lastStderr = '';
/** 连续 stop 时串行化，避免两次设置保存同时发 /shutdown 把状态搅乱。 */
let stopping = null;
/** 每次进程启动一个随机令牌：只用来挡「任意网页往本地端口打 POST」。 */
const TOKEN = randomBytes(12).toString('hex');
/** exit 钩子只装一次。 */
let exitHookInstalled = false;

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

/**
 * PATH 里退回查找的名字，按平台排。
 *
 * ★ 2026-11-28 复核修：Windows 上 `python3` 极常见是微软商店的
 * App Execution Alias（`...\WindowsApps\python3.exe`）——哪怕本机装了真
 * python，execFile('python3') 也会被它截胡、秒退。所以 win32 先试 `python`；
 * 其余平台照旧 `python3` → `python`。单独导出，回归测试直接钉顺序。
 */
export function pythonNames(platform = process.platform) {
  return platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
}

/** 微软商店的 Python 空壳（App Execution Alias）路径。 */
export function isStoreStub(file) {
  return /[\\/]WindowsApps[\\/]/i.test(String(file ?? ''));
}

/** Windows：用 `where` 把 bare name 解析成真实路径，跳过商店空壳。 */
function realPythonOnPath(name) {
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf8', timeout: 2000, windowsHide: true });
    const hit = String(out)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .find((p) => !isStoreStub(p));
    return hit || '';
  } catch {
    return '';
  }
}

/**
 * 找 Python。优先环境变量，再找 DSH 自带的那个（它的 site-packages 里有
 * onnxruntime 和 tokenizers），最后才退 PATH 里的 python。
 */
export function pythonPath() {
  const bundled = [
    process.env.DSH_PYTHON,
    join(dshHome(), 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
    join(dshHome(), 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'bin', 'python3'),
  ];
  for (const p of bundled) {
    if (p && existsSync(p)) return p;
  }
  const names = pythonNames();
  if (process.platform === 'win32') {
    // 返回**解析后的绝对路径**：只换顺序还不够 —— 有的机器两个名字都先撞商店壳。
    for (const name of names) {
      const real = realPythonOnPath(name);
      if (real) return real;
    }
    return 'python';
  }
  return names[0];
}

function serverScript() {
  return fileURLToPath(new URL('./vector_server.py', import.meta.url));
}

/**
 * 模型目录里到底装的是哪个权重文件。找不到返回空串。
 * 支持把整个仓库指过来（权重在 `onnx/` 子目录）的布局。
 */
export function resolveModelFile(modelDir) {
  if (!modelDir) return '';
  for (const base of [modelDir, join(modelDir, 'onnx')]) {
    for (const name of MODEL_FILES) {
      const p = join(base, name);
      if (existsSync(p)) return p;
    }
  }
  return '';
}

/**
 * 已安装档位：优先 `variant.json`，没有就按文件名推断。
 * 只用于索引口径（`bge-m3:int8`）和「运行中的档位和装的不一致就重启」。
 */
export function installedVariant(modelDir) {
  if (!modelDir) return '';
  try {
    const meta = JSON.parse(readFileSync(join(modelDir, 'variant.json'), 'utf8'));
    const v = String(meta?.variant ?? '').toLowerCase();
    if (['int8', 'fp32', 'custom'].includes(v)) return v;
  } catch {
    /* 没有元数据就走文件名 */
  }
  const file = resolveModelFile(modelDir).toLowerCase();
  if (!file) return '';
  if (/quantized|int8|uint8/.test(file)) return 'int8';
  if (/model\.onnx$|fp32/.test(file)) return 'fp32';
  return 'custom';
}

/**
 * 探活。`timeoutMs` 给短一点 —— 它只是问一句「在不在」，不该拖住检索。
 * **只读**：不会拉起进程，也不会给闲置计时续命（python 侧 /health 不 touch）。
 */
export async function localHealth(timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(LOCAL_HEALTH, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 设置页用的「现在是不是在跑」：纯探活，睡着的模型不会被吵醒。 */
export async function isLocalRunning() {
  return await localHealth(800);
}

async function waitPortFree(ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!(await localHealth(300))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/**
 * 保证本地服务在跑。返回 `{ ok, detail }`，永远不抛。
 *
 * @param {{ modelDir: string, idleSec?: number, log?: Function, waitMs?: number }} opts
 */
export async function ensureLocalServer({ modelDir, idleSec = DEFAULT_IDLE_SEC, log = () => {}, waitMs = 90_000 } = {}) {
  const alive = await localHealth();
  if (alive) {
    const want = installedVariant(modelDir);
    const running = String(alive.variant ?? '');
    // 三件事都要重开：老版本没有 pid/variant（没有 /shutdown 的能力）、
    // 装的档位和跑的不一致（换过模型）、端口上是我们不认识的进程。
    if (running && (!want || running === want)) {
      return { ok: true, started: false, ...alive };
    }
    log(`本地服务档位不符（运行 ${running || '未知'} / 安装 ${want || '未知'}），重启`);
    await stopLocalServer();
    if (!(await waitPortFree())) {
      return { ok: false, detail: `端口 ${LOCAL_PORT} 被占用，停不掉也起不来` };
    }
  }

  if (starting) return starting;
  if (child && !child.killed) {
    // 进程在但健康检查不通 —— 可能还在加载模型。等它，不重复 spawn。
    return waitReady(waitMs);
  }

  const modelFile = resolveModelFile(modelDir);
  if (!modelFile) {
    return {
      ok: false,
      detail: `本地模型不在：${modelDir || '(未配置)'}（要 ${MODEL_FILES.join(' / ')} 之一，或 onnx/ 子目录）`,
    };
  }

  starting = (async () => {
    const py = pythonPath();
    const script = serverScript();
    log(`启动本地 embedding：${py} ${script}`);
    lastExit = null;
    lastStderr = '';
    try {
      child = spawn(
        py,
        [
          '-u', script,
          '--model-dir', modelDir,
          '--port', String(LOCAL_PORT),
          '--parent-pid', String(process.pid),
          '--idle-sec', String(Math.max(0, Math.round(Number(idleSec) || 0))),
          '--token', TOKEN,
        ],
        {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
    } catch (err) {
      child = null;
      return { ok: false, detail: `spawn 失败：${err?.message ?? err}` };
    }
    installExitHook();
    // spawn 找不到 python 时是**异步**报错（error 事件），不是 throw ——
    // 不接住的话 `child` 一直非空，下次调进来会以为「它还在加载」，白等 90 秒。
    child.on('error', (err) => {
      const detail = `本地 embedding 拉不起来：${err?.message ?? err}`;
      lastExit = { code: null, detail };
      child = null;
      log(detail);
    });
    child.stderr?.on('data', (buf) => {
      const text = String(buf ?? '');
      lastStderr = (lastStderr + text).slice(-2000);
      if (text.includes('[vector-server]')) log(text.trim());
    });
    child.on('exit', (code) => {
      const detail = code === 0 ? '' : `本地 embedding 退出：code ${code}${lastStderr ? `｜${lastStderr.slice(-300)}` : ''}`;
      if (code !== 0) log(detail || `本地 embedding 退出：code ${code}`);
      // 记下来：正在 waitReady 的那一轮要据此**立刻**返回错误，而不是傻等满 90 秒。
      lastExit = { code, detail, stderr: lastStderr.slice(-300) };
      child = null;
    });
    return waitReady(waitMs);
  })().finally(() => {
    starting = null;
  });
  return starting;
}

async function waitReady(waitMs) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    // 子进程先死了：别再把「没就绪」等成「超时」，把 stderr 带回去。
    if (lastExit) {
      return {
        ok: false,
        exited: true,
        detail:
          lastExit.detail ||
          `本地 embedding 进程退出了（code ${lastExit.code ?? '?'}）${lastExit.stderr ? `｜${lastExit.stderr.slice(-300)}` : ''}`,
      };
    }
    const health = await localHealth();
    if (health) return { ok: true, started: true, ...health };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, detail: `本地 embedding ${Math.round(waitMs / 1000)} 秒内没就绪` };
}

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    // 退出钩子里只能做同步的事：kill 一下。异步的 POST /shutdown 在这里来不及。
    // 真被强杀了（钩子都不跑）也没关系 —— python 侧的父进程守望会补刀。
    try {
      if (child && !child.killed) child.kill();
    } catch {
      /* 已经没了 */
    }
  });
}

function waitExit(proc, ms) {
  if (!proc || proc.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const deadline = Date.now() + ms;
    const tick = () => {
      if (proc.exitCode !== null) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function postShutdown(timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/shutdown`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vector-token': TOKEN },
      body: '{}',
      signal: ctrl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function run(file, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      resolve(err ? '' : String(stdout ?? ''));
    });
  });
}

/**
 * 兜底：端口上那个进程没有 /shutdown（上一版代码留下的）。
 * 只认监听 11435 的 python，别误伤别的程序。
 */
async function killPortOwner() {
  if (process.platform !== 'win32') return false;
  const out = await run('netstat', ['-ano', '-p', 'tcp']);
  const line = out
    .split(/\r?\n/)
    .find((l) => l.includes(`:${LOCAL_PORT}`) && /LISTENING/i.test(l));
  if (!line) return false;
  const pid = line.trim().split(/\s+/).pop();
  if (!pid || !/^\d+$/.test(pid)) return false;
  const list = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
  if (!/python/i.test(list)) return false;
  await run('taskkill', ['/F', '/PID', pid]);
  return true;
}

/**
 * 叫本地服务立刻停：关开关 / 换档位 / 插件卸载 / 退出 DSH 都走这里。
 *
 * 顺序是「先请求、再 kill、最后扫端口」：
 *   · `POST /shutdown` 对**不是自己拉起来的**进程也有效（老版本留下的就靠这条）；
 *   · 自己拉起的那个 1.5 秒还没走，再 kill 兜底；
 *   · 连 /shutdown 都没有的老版本，按端口找 PID。
 *
 * @returns {Promise<boolean>} 是否确认已停（端口上没人了）
 */
export async function stopLocalServer() {
  if (stopping) return stopping;
  stopping = (async () => {
    const owned = child;
    child = null;
    starting = null;
    lastExit = null;

    if (!owned && !(await localHealth(500))) {
      // 本来就没在跑（或已睡着）：不用惊动任何东西。
      lastStderr = '';
      return true;
    }

    const asked = await postShutdown();
    if (asked) {
      if (owned) return await waitExit(owned, 3000);
      // 不是自己拉起的：等端口真空出来再算「停好了」，别乐观地回 true。
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        if (!(await localHealth(400))) return true;
        await new Promise((r) => setTimeout(r, 120));
      }
      return false;
    }

    if (owned) {
      try {
        owned.kill();
      } catch {
        /* 已经没了 */
      }
      if (await waitExit(owned, 2500)) return true;
      try {
        owned.kill('SIGKILL');
      } catch {
        /* 已经没了 */
      }
      return !(await localHealth(500));
    }

    // 不是自己拉起的：可能是上一版没有 /shutdown 的进程。
    await killPortOwner();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (!(await localHealth(400))) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  })().finally(() => {
    stopping = null;
    lastStderr = '';
  });
  return stopping;
}