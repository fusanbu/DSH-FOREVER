/**
 * 本地模型部署器的回归钉子（第 5 批 V3/V4）。
 *   node verify-vector-models.mjs
 *
 * 钉七件事：
 *   1. 空目录时 `info()` 老实说「未安装」，并列出两档可选；
 *   2. 部署 int8：文件落盘、`variant.json` 正确、回调把设置改对；
 *   3. 切换到 fp32 后，磁盘上**只剩一份**（旧 int8 文件消失）；
 *   4. 下载失败：`.staging-*` 清掉，原模型毫发无伤；
 *   5. 下载中取消：进程/临时目录都收拾干净，原模型还在；
 *   6. 卸载：目录删掉、开关关掉；
 *   7. 四个写路由只认 POST（GET 405），`local-info` 走 GET 能读。
 *
 * 全程用注入的「小文件」清单和假 fetch：不联网、不落 570MB。
 * 换名 / 校验 / 单副本 / 回滚这些**真逻辑**跑的是和线上同一份代码。
 */
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

// 别碰线上 11435：安装 / 卸载会真的去停服，测试不该把主人正在用的进程关掉。
const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
process.env.FOREVER_VECTOR_PORT = String(await freePort());

const TEST_VARIANTS = {
  int8: {
    id: 'int8',
    name: 'INT8 量化版',
    model: 'bge-m3',
    tagline: 'test',
    files: [
      { remote: 'onnx/model_quantized.onnx', name: 'model_quantized.onnx', size: 32, verify: 'atLeast' },
      { remote: 'tokenizer.json', name: 'tokenizer.json', size: 8, verify: 'exact' },
      { remote: 'config.json', name: 'config.json', size: 3, verify: 'exact' },
    ],
  },
  fp32: {
    id: 'fp32',
    name: 'FP32 全量版',
    model: 'bge-m3',
    tagline: 'test',
    files: [
      { remote: 'onnx/model.onnx', name: 'model.onnx', size: 12, verify: 'atLeast' },
      { remote: 'onnx/model.onnx_data', name: 'model.onnx_data', size: 24, verify: 'atLeast' },
      { remote: 'tokenizer.json', name: 'tokenizer.json', size: 8, verify: 'exact' },
      { remote: 'config.json', name: 'config.json', size: 3, verify: 'exact' },
    ],
  },
};

const CONTENT = {
  'onnx/model_quantized.onnx': 'A'.repeat(32),
  'onnx/model.onnx': 'B'.repeat(12),
  'onnx/model.onnx_data': 'C'.repeat(24),
  'tokenizer.json': 'D'.repeat(8),
  'config.json': 'EEE',
};

function fakeFetch(map = CONTENT) {
  return async (url) => {
    const remote = String(url).split('/resolve/main/')[1];
    const body = map[remote];
    if (body === undefined) return new Response('missing', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
  };
}

function slowFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(fakeFetch()(url)), 8000);
    init.signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });
}

const root = await mkdtemp(join(tmpdir(), 'forever-vector-models-'));
const dataDir = join(root, 'forever');
const modelsRoot = join(dataDir, 'vector', 'models');
const modelDir = join(modelsRoot, 'bge-m3-onnx');
await mkdir(dataDir, { recursive: true });

const { createVectorModels } = await import('../lib/vector-models.js');
const { DEFAULT_SETTINGS } = await import('../lib/model.js');
const calls = [];
let settings = {
  ...DEFAULT_SETTINGS,
  vectorProvider: 'local',
  vectorEnabled: false,
  vectorLocalVariant: 'int8',
  vectorModelDir: '',
};
const manager = createVectorModels({
  getSettings: () => settings,
  getDataDir: () => dataDir,
  variants: TEST_VARIANTS,
  fetchImpl: fakeFetch(),
  onInstalled: async (variant, opts = {}) => {
    calls.push(`installed:${variant}:${opts.enable ? 'enable' : 'keep'}`);
    settings = { ...settings, vectorLocalVariant: variant, ...(opts.enable ? { vectorEnabled: true } : {}) };
  },
  onUninstalled: async () => {
    calls.push('uninstalled');
    settings = { ...settings, vectorEnabled: false };
  },
});

const listDirs = async () => (await readdir(modelsRoot, { withFileTypes: true }).catch(() => []));
const listNames = async (dir) => (await readdir(dir).catch(() => [])).sort();

try {
  console.log('\n【1】空目录时的 info');
  {
    const info = await manager.info();
    ok('没有模型时 installed = null', info.installed === null);
    ok('列出两个档位', info.variants.length === 2 && info.variants.map((v) => v.id).join(',') === 'int8,fp32');
    ok('任务空闲', info.task.state === 'idle');
    ok('python 依赖探测能给出结论', typeof info.python?.ok === 'boolean');
  }

  console.log('\n【2】部署 int8');
  {
    const r = await manager.startInstall('int8', { enable: true });
    ok('startInstall 立即返回', r.ok === true && r.task.state === 'downloading');
    const done = await manager.waitForIdle(15_000);
    ok('任务结束为 done', done.state === 'done', done.error || '');
    const names = await listNames(modelDir);
    ok('权重落成 model_quantized.onnx', names.includes('model_quantized.onnx'));
    ok('tokenizer / config 都在', names.includes('tokenizer.json') && names.includes('config.json'));
    const meta = JSON.parse(await readFile(join(modelDir, 'variant.json'), 'utf8'));
    ok('variant.json 记的是 int8', meta.variant === 'int8');
    ok('回调把开关和档位都改了', settings.vectorEnabled === true && settings.vectorLocalVariant === 'int8');
    const leftovers = (await listDirs()).filter((d) => d.name.startsWith('.'));
    ok('没有 .staging / .trash 残留', leftovers.length === 0, leftovers.map((d) => d.name).join(','));
  }

  console.log('\n【3】切换到 fp32，磁盘只留一份');
  {
    const r = await manager.startInstall('fp32');
    ok('切换任务起来', r.ok === true);
    const done = await manager.waitForIdle(15_000);
    ok('切换完成', done.state === 'done', done.error || '');
    const names = await listNames(modelDir);
    ok('fp32 文件都在', names.includes('model.onnx') && names.includes('model.onnx_data'));
    ok('旧 int8 权重已删', !names.includes('model_quantized.onnx'));
    const meta = JSON.parse(await readFile(join(modelDir, 'variant.json'), 'utf8'));
    ok('variant.json 变成 fp32', meta.variant === 'fp32');
    const dirs = (await listDirs()).map((d) => d.name).sort();
    ok('磁盘上只有一个模型目录', dirs.join(',') === 'bge-m3-onnx', dirs.join(','));
  }

  console.log('\n【4】下载失败：原模型完好，临时目录清掉');
  {
    const broken = createVectorModels({
      getSettings: () => settings,
      getDataDir: () => dataDir,
      variants: TEST_VARIANTS,
      fetchImpl: fakeFetch({ 'onnx/model.onnx': 'B'.repeat(12) }), // tokenizer / config 全 404
      onInstalled: () => calls.push('should-not'),
    });
    const done = (await broken.startInstall('int8'), await broken.waitForIdle(20_000));
    ok('任务标成 error', done.state === 'error', done.error || '');
    const names = await listNames(modelDir);
    ok('原 fp32 模型还在', names.includes('model.onnx') && names.includes('model.onnx_data'));
    const leftovers = (await listDirs()).filter((d) => d.name.startsWith('.staging'));
    ok('staging 清干净', leftovers.length === 0);
  }

  console.log('\n【5】下载中取消');
  {
    const slow = createVectorModels({
      getSettings: () => settings,
      getDataDir: () => dataDir,
      variants: TEST_VARIANTS,
      fetchImpl: slowFetch,
      onInstalled: () => calls.push('should-not'),
    });
    await slow.startInstall('int8');
    await new Promise((r) => setTimeout(r, 150));
    const c = slow.cancelInstall();
    ok('cancelInstall 接受', c.ok === true);
    const done = await slow.waitForIdle(10_000);
    ok('任务标成 cancelled', done.state === 'cancelled', done.state);
    const names = await listNames(modelDir);
    ok('原模型没被动过', names.includes('model.onnx') && names.includes('model.onnx_data'));
    const leftovers = (await listDirs()).filter((d) => d.name.startsWith('.staging'));
    ok('临时目录清干净', leftovers.length === 0);
  }

  console.log('\n【6】卸载');
  {
    const r = await manager.uninstall();
    ok('卸载返回 ok', r.ok === true && r.removed === true);
    ok('模型目录被删掉', (await listNames(modelDir)).length === 0);
    ok('回调把开关关了', settings.vectorEnabled === false && calls.includes('uninstalled'));
  }

  console.log('\n【7】路由门禁与 local-info');
  {
    const { registerRoutes } = await import('../lib/routes.js');
    const handlers = new Map();
    const mark = [];
    const fakeModels = {
      info: async () => ({ installed: null, variants: [{ id: 'int8' }], task: { state: 'idle' } }),
      startInstall: async (variant, opts) => {
        mark.push(`install:${variant}:${opts?.enable}`);
        return { ok: true };
      },
      cancelInstall: async () => {
        mark.push('cancel');
        return { ok: true };
      },
      uninstall: async () => {
        mark.push('uninstall');
        return { ok: true };
      },
      stopNow: async () => {
        mark.push('stop');
        return { ok: true };
      },
    };
    const ctx = {
      get: () => undefined,
      webServer: { register: (r) => (handlers.set(r.path, r.handler), () => {}) },
    };
    registerRoutes({
      ctx,
      store: () => null,
      getSettings: () => settings,
      saveSettings: async (p) => ({ ...settings, ...p }),
      ledger: null,
      qq: () => null,
      beat: () => null,
      vectorService: {
        status: async () => ({ enabled: true, provider: { state: 'standby' }, index: { total: 0 } }),
        probe: async () => ({ state: 'standby' }),
        searchL4: async () => [],
        sync: async () => ({ ok: true }),
      },
      vectorModels: fakeModels,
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
            resolve({ status: this.statusCode || 200, body: JSON.parse(text || '{}') });
          },
        };
        const handler = handlers.get(String(path).split('?')[0]);
        if (!handler) return reject(new Error(`没有注册路由：${path}`));
        return handler(req, res).catch(reject);
      });

    for (const p of ['/api/forever/vector/install', '/api/forever/vector/cancel', '/api/forever/vector/uninstall', '/api/forever/vector/stop']) {
      const g = await request(p);
      ok(`${p} 拒绝 GET`, g.status === 405, `status=${g.status}`);
    }
    ok('GET 没触发任何动作', mark.length === 0, mark.join(','));
    const post = await request('/api/forever/vector/install', { method: 'POST', body: { variant: 'int8', enable: true } });
    ok('POST install 放行', post.status === 200 && mark.includes('install:int8:true'), mark.join(','));
    const bad = await request('/api/forever/vector/install', { method: 'POST', body: { variant: 'int4' } });
    ok('非法 variant 被拒', bad.body?.value?.ok === false || bad.body?.ok === false);
    const infoRes = await request('/api/forever/vector?action=local-info');
    ok('GET local-info 有回执', infoRes.status === 200 && Array.isArray(infoRes.body?.value?.variants));
  }
} finally {
  await rm(root, { recursive: true, force: true });
  await manager.uninstall().catch(() => {});
  await rm(root, { recursive: true, force: true });
}

console.log('\n【8】provider 缓存键要盖住生命周期设置（2026-11-28 复核修）');
{
  const { providerKeyOf } = await import('../lib/vector-service.js');
  const { DEFAULT_SETTINGS } = await import('../lib/model.js');
  const base = { ...DEFAULT_SETTINGS };
  const k0 = providerKeyOf(base);
  const idle = providerKeyOf({ ...base, vectorIdleMinutes: (Number(base.vectorIdleMinutes) || 10) + 5 });
  const variant = providerKeyOf({
    ...base,
    vectorLocalVariant: base.vectorLocalVariant === 'fp32' ? 'int8' : 'fp32',
  });
  ok('改「闲置自动休眠（分钟）」会换 providerKey', idle !== k0);
  ok('改本地精度档会换 providerKey', variant !== k0);
  ok('没改设置时 key 稳定', providerKeyOf({ ...base }) === k0);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);