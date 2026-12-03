/**
 * 本地模型部署器：下载、校验、单副本切换、卸载。
 *
 * ── 为什么单独一个文件 ──
 *
 * `vector-local.js` 只管「进程在不在」，这个文件管「磁盘上放的是哪一份权重」。
 * 两者分开，是因为下载器会写盘、会删目录，而探活/停服是纯进程操作 ——
 * 混在一起的话，`verify-vector-lifecycle` 为了测进程还得先准备一条下载链路。
 *
 * ── 单副本规则（2026-11-28 主人定）──
 *
 * 磁盘上同一时刻只允许存在**一个**档位：
 *   下载到 `.staging-<variant>-<ts>` → 校验字节数 → 写 `variant.json`
 *   → 旧目录改名为 `.trash-<ts>` → staging 改名为正式名 → 核验后再删 `.trash`。
 *
 * 先下载再换名，是为了「断网 / 校验失败」时原来的模型毫发无伤；
 * 旧目录先改名而不是先删，是为了「换到一半失败」还能退回去。
 *
 * ── 依赖 ──
 *
 * 只用 Node 内置模块（fetch / streams / fs）。插件零业务依赖这条不能破。
 */
import { createWriteStream } from 'node:fs';
import { readdir, readFile, mkdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { installedVariant, isLocalRunning, resolveModelFile, pythonPath, stopLocalServer } from './vector-local.js';

/** 托管目录名：`<dataDir>/vector/models/bge-m3-onnx`。 */
export const MODEL_DIRNAME = 'bge-m3-onnx';
/** HF 仓库。两个档位都从这里取，保证 tokenizer / config 是同一套。 */
const REPO = 'Xenova/bge-m3';
const DEFAULT_ENDPOINTS = ['https://hf-mirror.com', 'https://huggingface.co'];
const IDLE_TEXT = '已就绪（按需唤醒 / 休眠省电中）';

/**
 * 两档标准清单。`remote` 是仓库里的路径，`name` 是落盘名（根目录平铺）。
 * `size` 只做「没被截断」的下限判断，`verify: 'exact'` 的（json）必须一字节不差。
 */
export const LOCAL_VARIANTS = {
  int8: {
    id: 'int8',
    name: 'INT8 量化版（推荐）',
    model: 'bge-m3',
    tagline: '约 560 MB 硬盘 · 约 0.9 GB 运存 · 检索精度与全量几乎无差',
    files: [
      { remote: 'onnx/model_quantized.onnx', name: 'model_quantized.onnx', size: 569694530, verify: 'atLeast' },
      { remote: 'tokenizer.json', name: 'tokenizer.json', size: 17082821, verify: 'atLeast' },
      { remote: 'config.json', name: 'config.json', size: 770, verify: 'exact' },
      { remote: 'special_tokens_map.json', name: 'special_tokens_map.json', size: 964, verify: 'exact' },
      { remote: 'tokenizer_config.json', name: 'tokenizer_config.json', size: 1173, verify: 'exact' },
    ],
  },
  fp32: {
    id: 'fp32',
    name: 'FP32 全量版（高配机）',
    model: 'bge-m3',
    tagline: '约 2.2 GB 硬盘 · 约 2.5~3.5 GB 运存 · 适合 32G 以上内存',
    files: [
      { remote: 'onnx/model.onnx', name: 'model.onnx', size: 607298, verify: 'atLeast' },
      { remote: 'onnx/model.onnx_data', name: 'model.onnx_data', size: 2266820608, verify: 'atLeast' },
      { remote: 'tokenizer.json', name: 'tokenizer.json', size: 17082821, verify: 'atLeast' },
      { remote: 'config.json', name: 'config.json', size: 770, verify: 'exact' },
      { remote: 'special_tokens_map.json', name: 'special_tokens_map.json', size: 964, verify: 'exact' },
      { remote: 'tokenizer_config.json', name: 'tokenizer_config.json', size: 1173, verify: 'exact' },
    ],
  },
};

const BUSY = new Set(['downloading', 'verifying', 'switching']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 端点：环境变量最先，其次国内镜像，最后官方（海外直连，国内大概率超时）。 */
function endpoints() {
  const custom = String(process.env.FOREVER_HF_ENDPOINT ?? '').trim().replace(/\/+$/, '');
  return [...new Set([custom, ...DEFAULT_ENDPOINTS].filter(Boolean))];
}

function resolveUrl(endpoint, remote) {
  return `${endpoint}/${REPO}/resolve/main/${remote}`;
}

/**
 * @param {{
 *  getSettings: () => object,
 *  getDataDir: () => string,
 *  log?: Function,
 *  onInstalled?: (variant: string, opts: {enable?: boolean}) => Promise<void>|void,
 *  onUninstalled?: () => Promise<void>|void,
 *  fetchImpl?: typeof fetch,
 * }} deps
 */
export function createVectorModels(deps) {
  const {
    getSettings,
    getDataDir,
    log = () => {},
    onInstalled,
    onUninstalled,
    fetchImpl = fetch,
    // 测试可以注入一份「小文件」清单，跑同一套下载 / 校验 / 换名逻辑。
    variants = LOCAL_VARIANTS,
  } = deps;

  /** 当前任务快照。所有字段都是给前端轮询看的。 */
  let task = idleTask();
  let running = null; // 正在跑的 Promise
  let abort = null;
  let stagingDir = '';
  /** Python 依赖检查很贵（要起一个进程），缓存两分钟。 */
  let depsCache = { at: 0, value: null };

  function idleTask() {
    return {
      state: 'idle',
      variant: '',
      file: '',
      filesDone: 0,
      filesTotal: 0,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      error: '',
      startedAt: 0,
      finishedAt: 0,
    };
  }

  function snapshot() {
    return { ...task };
  }

  function modelsRoot() {
    return join(getDataDir(), 'vector', 'models');
  }

  function managedDir() {
    return join(modelsRoot(), MODEL_DIRNAME);
  }

  function customDir() {
    return String(getSettings().vectorModelDir ?? '').trim();
  }

  function busy() {
    return BUSY.has(task.state);
  }

  async function dirSize(dir) {
    let total = 0;
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) total += await dirSize(p);
        else total += (await stat(p)).size;
      }
    } catch {
      return 0;
    }
    return total;
  }

  async function readVariantJson(dir) {
    try {
      return JSON.parse(await readFile(join(dir, 'variant.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** 清理「同款另一档」的历史残留（`.trash-*` / `.staging-*`），保证只有一个。 */
  async function sweepLeftovers(keep = '') {
    try {
      const entries = await readdir(modelsRoot(), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!/^\.(trash|staging)-/.test(entry.name)) continue;
        const p = join(modelsRoot(), entry.name);
        if (p === keep) continue;
        await rm(p, { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      /* 目录还不存在 */
    }
  }

  async function pythonDeps(force = false) {
    const now = Date.now();
    if (!force && depsCache.value && now - depsCache.at < 120_000) return depsCache.value;
    const py = pythonPath();
    const value = await new Promise((resolve) => {
      execFile(
        py,
        ['-c', 'import onnxruntime, tokenizers, sys; print(onnxruntime.__version__ + "|" + tokenizers.__version__)'],
        { timeout: 8000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve({ ok: false, detail: `缺依赖或 python 不可用：${String(err.message ?? err).slice(0, 160)}` });
          } else {
            const [ort, tok] = String(stdout).trim().split('|');
            resolve({ ok: true, onnxruntime: ort, tokenizers: tok });
          }
        },
      );
    });
    depsCache = { at: now, value };
    return value;
  }

  /** 面板/接口要的一眼状态。**只读**，不拉起模型。 */
  async function info() {
    const dir = managedDir();
    const custom = customDir();
    const effectiveDir = custom || dir;
    const modelFile = resolveModelFile(effectiveDir);
    const variant = installedVariant(effectiveDir);
    const meta = modelFile ? await readVariantJson(effectiveDir) : null;
    const size = modelFile ? await dirSize(effectiveDir) : 0;
    const health = await isLocalRunning();
    return {
      managed: !custom,
      dir: effectiveDir,
      customDir: custom,
      installed: modelFile
        ? {
            variant,
            size,
            modelFile: modelFile.split(/[\\/]/).pop(),
            installedAt: Number(meta?.installedAtMs ?? 0) || 0,
          }
        : null,
      settingVariant: String(getSettings().vectorLocalVariant ?? 'int8'),
      enabled: getSettings().vectorEnabled === true,
      provider: String(getSettings().vectorProvider ?? ''),
      running: health
        ? {
            pid: health.pid,
            variant: health.variant,
            dim: health.dim,
            idleSec: health.idleSec,
            uptimeSec: health.uptimeSec,
            detail: '',
          }
        : null,
      standby: !health && Boolean(modelFile),
      task: snapshot(),
      python: await pythonDeps(),
      variants: Object.values(variants).map((v) => ({
        id: v.id,
        name: v.name,
        tagline: v.tagline,
        bytes: v.files.reduce((n, f) => n + f.size, 0),
      })),
    };
  }

  async function downloadOne(url, dest, onBytes) {
    const res = await fetchImpl(url, { redirect: 'follow', signal: abort.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentLength = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        onBytes(received);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(dest));
    return { bytes: received, contentLength };
  }

  async function downloadFile(file, staging, doneBytes, totalBytes, index, filesTotal) {
    let lastErr = null;
    for (const endpoint of endpoints()) {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (abort.signal.aborted) throw Object.assign(new Error('已取消'), { name: 'AbortError' });
        const dest = join(staging, file.name);
        try {
          await unlink(dest).catch(() => {});
          task.file = file.name;
          task.filesDone = index;
          task.filesTotal = filesTotal;
          const { bytes, contentLength } = await downloadOne(
            resolveUrl(endpoint, file.remote),
            dest,
            (n) => {
              task.receivedBytes = doneBytes + n;
              task.percent = totalBytes ? Math.min(100, (task.receivedBytes / totalBytes) * 100) : 0;
            },
          );
          // 校验：先对 Content-Length（服务端说多少就该收多少），再对预期下限。
          if (contentLength && bytes !== contentLength) {
            throw new Error(`${file.name} 下载不完整：${bytes}/${contentLength} 字节`);
          }
          const floor = file.verify === 'exact' ? file.size : Math.floor(file.size * 0.98);
          const okSize = file.verify === 'exact' ? bytes === file.size : bytes >= floor;
          if (!okSize) throw new Error(`${file.name} 大小不对：${bytes} 字节（预期 ${file.size}）`);
          log(`模型文件就绪：${file.name}（${(bytes / 1024 / 1024).toFixed(1)} MB）`);
          return { endpoint, bytes };
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          lastErr = err;
          log(`下载失败（${endpoint} 第 ${attempt} 次）：${file.name}｜${String(err?.message ?? err)}`);
          await sleep(400);
        }
      }
    }
    throw new Error(`下载 ${file.name} 失败：${String(lastErr?.message ?? lastErr)}`);
  }

  async function renameWithRetry(from, to, tries = 3) {
    let lastErr = null;
    for (let i = 0; i < tries; i += 1) {
      try {
        await rename(from, to);
        return;
      } catch (err) {
        lastErr = err;
        await sleep(350);
      }
    }
    throw lastErr;
  }

  async function runInstall(variantId, opts = {}) {
    const spec = variants[variantId];
    const totalBytes = spec.files.reduce((n, f) => n + f.size, 0);
    const stamp = Date.now();
    stagingDir = join(modelsRoot(), `.staging-${variantId}-${stamp}`);
    const trashDir = join(modelsRoot(), `.trash-${variantId === 'int8' ? 'fp32' : 'int8'}-${stamp}`);

    task = {
      state: 'downloading',
      variant: variantId,
      file: '',
      filesDone: 0,
      filesTotal: spec.files.length,
      receivedBytes: 0,
      totalBytes,
      percent: 0,
      error: '',
      startedAt: stamp,
      finishedAt: 0,
    };

    await mkdir(stagingDir, { recursive: true });
    await sweepLeftovers(stagingDir);

    let doneBytes = 0;
    for (let i = 0; i < spec.files.length; i += 1) {
      const file = spec.files[i];
      const r = await downloadFile(file, stagingDir, doneBytes, totalBytes, i, spec.files.length);
      doneBytes += r.bytes;
    }

    task.state = 'verifying';
    task.percent = 100;
    const meta = {
      variant: variantId,
      model: spec.model,
      source: `${REPO} @ ${endpoints()[0]}`,
      installedAt: new Date().toISOString(),
      installedAtMs: Date.now(),
      totalBytes: doneBytes,
      files: Object.fromEntries(spec.files.map((f) => [f.name, f.size])),
    };
    await writeFile(join(stagingDir, 'variant.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

    task.state = 'switching';
    // 旧进程正在读旧权重时 Windows 会锁目录 —— 先停服，再换名。
    await stopLocalServer();

    const finalDir = managedDir();
    let movedOld = false;
    try {
      await stat(finalDir);
      await renameWithRetry(finalDir, trashDir);
      movedOld = true;
    } catch {
      /* 还没有旧目录：首次部署 */
    }
    try {
      await renameWithRetry(stagingDir, finalDir);
    } catch (err) {
      // 新目录没换上去：把旧的换回来，别让用户两头空。
      if (movedOld) await renameWithRetry(trashDir, finalDir).catch(() => {});
      throw err;
    }
    stagingDir = '';
    if (movedOld) {
      // 核验点：正式目录里有新权重了，才允许删旧档。
      const hasNew = Boolean(resolveModelFile(finalDir));
      if (hasNew) {
        let deleted = false;
        for (let i = 0; i < 3 && !deleted; i += 1) {
          try {
            await rm(trashDir, { recursive: true, force: true });
            deleted = true;
          } catch {
            await sleep(400);
          }
        }
        if (!deleted) log(`旧模型目录删不掉（可能被占用）：${trashDir}，下次启动会再扫一次`);
      } else {
        await renameWithRetry(trashDir, finalDir).catch(() => {});
        throw new Error('新模型没有落到位，已回滚旧版本');
      }
    }
    await sweepLeftovers('');

    if (typeof onInstalled === 'function') {
      // 模型已经换好了：设置落盘 / 清索引失败都不该把它判成「部署失败」。
      try {
        await onInstalled(variantId, opts);
      } catch (err) {
        log(`模型已换好，但收尾失败：${String(err?.message ?? err)}`);
      }
    }
    task.state = 'done';
    task.percent = 100;
    task.finishedAt = Date.now();
    log(`模型部署完成：${spec.name}`);
    return snapshot();
  }

  /**
   * 启动一次部署。**立即返回**，前端轮询 `info().task` 看进度。
   * @returns {Promise<{ok:boolean, error?:string, task?:object}>}
   */
  async function startInstall(variantId, opts = {}) {
    if (!variants[variantId]) return { ok: false, error: 'variant 只能是 int8 / fp32' };
    if (busy()) return { ok: false, error: '已有部署任务在跑，等它结束或先取消' };
    if (customDir()) {
      return {
        ok: false,
        error: '当前用的是自定义模型目录，托管部署不会去动它；把「本地模型目录」清空后再用一键部署',
      };
    }
    abort = new AbortController();
    running = runInstall(variantId, opts)
      .catch((err) => {
        const cancelled = err?.name === 'AbortError' || abort?.signal.aborted;
        task = {
          ...task,
          state: cancelled ? 'cancelled' : 'error',
          error: cancelled ? '' : String(err?.message ?? err),
          finishedAt: Date.now(),
        };
        if (!cancelled) log(`模型部署失败：${task.error}`);
      })
      .finally(async () => {
        running = null;
        abort = null;
        if (stagingDir) {
          await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
          stagingDir = '';
        }
      });
    // 第一个 await 之前 task 已经就位，前端马上就能看到 downloading。
    return { ok: true, task: snapshot() };
  }

  function cancelInstall() {
    if (!busy() || !abort) return { ok: false, error: '没有正在跑的部署任务' };
    abort.abort();
    return { ok: true };
  }

  /** 等到当前任务结束（测试用；正常走轮询）。 */
  async function waitForIdle(timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    while (running && Date.now() < deadline) await sleep(100);
    return snapshot();
  }

  /** 卸载托管目录。自定义目录不动 —— 用户自己的东西不归我们删。 */
  async function uninstall() {
    if (busy()) return { ok: false, error: '正在部署，先取消或等它结束' };
    if (customDir()) return { ok: false, error: '当前用的是自定义模型目录，插件不会删除它' };
    await stopLocalServer();
    const dir = managedDir();
    let removed = false;
    try {
      await stat(dir);
      const trash = join(modelsRoot(), `.trash-uninstall-${Date.now()}`);
      await renameWithRetry(dir, trash);
      await rm(trash, { recursive: true, force: true }).catch(() => {});
      removed = true;
    } catch {
      /* 本来就没装 */
    }
    if (typeof onUninstalled === 'function') await onUninstalled();
    task = { ...idleTask(), state: 'idle', finishedAt: Date.now() };
    return { ok: true, removed };
  }

  /** 手动让进程立刻睡下，不关开关、不删模型。 */
  async function stopNow() {
    await stopLocalServer();
    return { ok: true, running: Boolean(await isLocalRunning()) };
  }

  return {
    info,
    startInstall,
    cancelInstall,
    uninstall,
    stopNow,
    waitForIdle,
    pythonDeps,
    LOCAL_VARIANTS,
  };
}