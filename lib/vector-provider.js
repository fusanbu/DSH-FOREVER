/**
 * Embedding 提供方：把「从哪儿拿向量」和「怎么拿向量」隔开。
 *
 * ── 为什么第一版是 HTTP 而不是内置 ONNX ──
 *
 * 插件有一条铁律：**零依赖**（不 import zod、不引 yaml，profile 的 node_modules
 * 里没有的包一 import 就让 DSH 起不来）。本地推理绕不开 onnxruntime 这个原生模块，
 * 一旦把它写进 import，装不上就是开机黑屏。
 *
 * 所以这里先做「调用现成的 embedding 服务」：Ollama（本机，最适合隐私）或任何
 * OpenAI 兼容接口（云端，最省事）。`auto` 先探 Ollama，探不到再探兼容接口。
 * 内置模型的坑（下载、原生模块、WASM 回退）留到第二阶段单独解决 —— 那是另一件事，
 * 不该和「检索怎么接」一起调。
 *
 * ── local 分支（2026-11-08 加；2026-11-28 加按需唤醒）──
 *
 * 本地模型不装进插件，而是插件拉起一个 Python 子进程（`vector_server.py`，
 * 跑 bge-m3 ONNX），再用 OpenAI 兼容的 `/v1/embeddings` 跟它说话。
 *
 * **`status()` 是只读的**：面板/健康页看一眼只会得到 `standby`（已就绪、睡着），
 * 不会把 1GB 模型吵醒。真正要干活（`embed` / 同步 / 用户点检查）走 `ready()`，
 * 那条路才会 `ensureLocalServer()` 把它拉起来。
 *
 * ── 约定 ──
 *
 * `embed(texts)` 永远返回 `{ vectors: Float32Array[], dim }` 或抛错；
 * `status()` 只读缓存 / 不阻塞，返回 `{ state, provider, model, dim, detail }`。
 * 调用方（索引、检索）不认 provider 的具体名字，只认这几个方法 ——
 * 将来换成内置模型，换的是这个文件，不是调用方。
 */
import { join } from 'node:path';
import {
  ensureLocalServer,
  installedVariant,
  localHealth,
  resolveModelFile,
  LOCAL_BASE_URL,
} from './vector-local.js';

/** 探测结果的缓存时长。模型名和端口不会每轮变，但用户可能刚开 Ollama。 */
const STATUS_TTL_MS = 30 * 1000;
/** 单次 embedding 请求的超时。本地模型冷启动要几秒，别太短。 */
const EMBED_TIMEOUT_MS = 60 * 1000;
/** 云端 / Ollama 的批量上限。 */
const BATCH_SIZE = 32;
/**
 * 本地 CPU 推理的批量上限（2026-11-28 V2）。
 *
 * CPU 一次算 32 条和算 4 条总耗时差不多（算力就那么多），但 Attention 的
 * 临时内存是 O(B × L²)：32 条 × 1536 长度的峰值能顶到几个 GB，4 条就只剩零头。
 * 慢一点换内存峰值，这笔账在本机是划算的。
 */
const LOCAL_BATCH_SIZE = 4;

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
/** Ollama 上最常用的中文 embedding 模型。用户没指定时按这个试。 */
const DEFAULT_OLLAMA_MODEL = 'bge-m3';

/**
 * @param {object} settings FOREVER 的 settings（取 vector* 那几个字段）
 * @param {{ dataDir?: string, log?: Function }} [deps] 本地模式要用数据目录找模型
 */
export function createProvider(settings = {}, deps = {}) {
  const kind = normalizeKind(settings.vectorProvider);
  const baseUrl = String(settings.vectorBaseUrl ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(settings.vectorApiKey ?? '').trim();
  const model = String(settings.vectorModel ?? '').trim();
  const dataDir = String(deps.dataDir ?? '').trim();

  let cached = null;
  let cachedAt = 0;
  /** 最近一次确认可用时，进程报回来的身份（维度 / 档位 / 模型名）。 */
  const last = { model: model || DEFAULT_OLLAMA_MODEL, variant: '' };

  const ollamaUrl = baseUrl && kind === 'ollama' ? baseUrl : DEFAULT_OLLAMA;
  const ollamaModel = model || DEFAULT_OLLAMA_MODEL;

  /** 本地模式：模型目录（设置里可覆盖，默认跟着数据目录走）。 */
  const modelDirOf = () =>
    String(settings.vectorModelDir ?? '').trim() ||
    (dataDir ? join(dataDir, 'vector', 'models', 'bge-m3-onnx') : '');

  /** 闲置多少秒自动睡。0 = 不睡。 */
  const idleSecOf = () => {
    const minutes = Number(settings.vectorIdleMinutes);
    if (!Number.isFinite(minutes)) return 600;
    return Math.max(0, Math.round(minutes)) * 60;
  };

  /**
   * 真正要用模型了：本地走 ensure（会拉起进程），远端走 status（带缓存）。
   * 和 `status()` 分开，是为了让「只是看一眼」不触发冷启动。
   */
  async function ready() {
    if (kind !== 'local') return provider.status(false);
    const dir = modelDirOf();
    const r = await ensureLocalServer({ modelDir: dir, idleSec: idleSecOf(), log: deps.log ?? (() => {}) });
    if (!r.ok) return { state: 'error', provider: 'local', model: model || last.model, detail: r.detail };
    last.variant = String(r.variant || installedVariant(dir) || '');
    last.model = String(r.model || model || 'bge-m3');
    return {
      state: 'ready',
      provider: 'local',
      model: last.model,
      variant: last.variant,
      dim: r.dim,
      pid: r.pid,
      idleSec: r.idleSec,
      uptimeSec: r.uptimeSec,
      detail: '',
    };
  }

  async function probe(force = false) {
    // local：插件拉起 Python 子进程（bge-m3 ONNX）。
    if (kind === 'local') {
      const dir = modelDirOf();
      const installed = installedVariant(dir);
      if (!force) {
        // 只读探活：睡着就报 standby，绝不为了画一个状态条把模型叫醒。
        const health = await localHealth(800);
        if (health) {
          last.variant = String(health.variant || installed || '');
          last.model = String(health.model || model || 'bge-m3');
          return {
            state: 'ready',
            provider: 'local',
            model: last.model,
            variant: last.variant,
            dim: health.dim,
            pid: health.pid,
            idleSec: health.idleSec,
            uptimeSec: health.uptimeSec,
            detail: '',
          };
        }
        if (!resolveModelFile(dir)) {
          return {
            state: 'error',
            provider: 'local',
            model: model || 'bge-m3',
            detail: `本地模型未安装：${dir || '(未配置)'}，先在设置页部署，或把模型文件放进去`,
          };
        }
        return {
          state: 'standby',
          provider: 'local',
          model: model || 'bge-m3',
          variant: installed,
          dim: 0,
          detail: '已就绪（按需唤醒 / 休眠省电中）',
        };
      }
      return ready();
    }
    // auto：先看 Ollama（本机、隐私、免 key），再退兼容接口。
    if (kind === 'auto' || kind === 'ollama') {
      const r = await probeOllama(ollamaUrl, ollamaModel);
      if (r.state === 'ready') return { ...r, provider: 'ollama' };
      if (kind === 'ollama') return { ...r, provider: 'ollama' };
    }
    if (kind === 'auto' || kind === 'openai') {
      if (!baseUrl || !apiKey) {
        return {
          state: kind === 'openai' ? 'error' : 'absent',
          provider: 'openai',
          model,
          detail: kind === 'openai' ? '缺少 baseUrl 或 apiKey' : 'Ollama 不在，兼容接口也未配置',
        };
      }
      return { state: 'ready', provider: 'openai', model, detail: '' };
    }
    return { state: 'absent', provider: kind, model, detail: '' };
  }

  const provider = {
    kind,

    /** 只读。`force` 用于「用户刚点了检查」—— 那一次会真的把本地模型叫醒。 */
    async status(force = false) {
      const now = Date.now();
      if (!force && cached && now - cachedAt < STATUS_TTL_MS) return cached;
      try {
        cached = await probe(force);
      } catch (err) {
        cached = { state: 'error', provider: kind, model, detail: String(err?.message ?? err) };
      }
      cachedAt = now;
      return cached;
    },

    /** 要干活了：本地会确保进程在跑（冷启动），远端就是带缓存的 status。 */
    async ready() {
      return await ready.call(provider);
    },

    /**
     * 索引口径：`bge-m3:int8` / `bge-m3:fp32`。
     *
     * 换精度必须换这把尺子 —— 同一条文本在 int8 和 fp32 下的向量不是一回事，
     * 混着用会让「语义最近」变成随机数。`syncIndex` 靠 `modelChanged` 清库重嵌。
     */
    modelTag() {
      if (kind !== 'local') return model || last.model;
      const base = (model || last.model || 'bge-m3').trim();
      const variant = last.variant || installedVariant(modelDirOf());
      return variant ? `${base}:${variant}` : base;
    },

    /**
     * 把一批文本变成向量。逐批发，任何一批失败整次抛错 ——
     * 静默吞掉会让索引里一半有向量一半没有，那种坏法比直接失败难查得多。
     */
    async embed(texts) {
      const st = await this.ready();
      if (st.state !== 'ready') throw new Error(`embedding 未就绪：${st.detail || st.state}`);
      const size = st.provider === 'local' ? LOCAL_BATCH_SIZE : BATCH_SIZE;
      const out = [];
      let dim = 0;
      for (let i = 0; i < texts.length; i += size) {
        const batch = texts.slice(i, i + size);
        const vectors = st.provider === 'ollama'
          ? await embedOllama(ollamaUrl, ollamaModel, batch)
          : st.provider === 'local'
            ? await embedOpenAI(LOCAL_BASE_URL, '', model || last.model || 'bge-m3', batch)
            : await embedOpenAI(baseUrl, apiKey, model, batch);
        for (const v of vectors) {
          if (!v || v.length === 0) throw new Error('embedding 返回了空向量');
          if (dim === 0) dim = v.length;
          else if (v.length !== dim) throw new Error(`向量维度不一致：${dim} vs ${v.length}`);
          out.push(v);
        }
      }
      return { vectors: out, dim };
    },
  };

  return provider;
}

function normalizeKind(kind) {
  if (kind === 'ollama' || kind === 'openai' || kind === 'local') return kind;
  return 'auto';
}

async function probeOllama(baseUrl, model) {
  try {
    const res = await fetchJson(`${baseUrl}/api/tags`, { method: 'GET', timeoutMs: 3000 });
    if (!res.ok) {
      return { state: 'error', model, detail: `Ollama 返回 HTTP ${res.status}` };
    }
    const names = (res.body?.models ?? []).map((m) => String(m?.name ?? ''));
    if (names.length === 0) {
      return { state: 'error', model, detail: 'Ollama 在，但一个模型都没拉' };
    }
    // 用户指定的模型可以带 tag（bge-m3:latest），前缀匹配也算。
    const hit = names.some((n) => n === model || n.startsWith(`${model}:`) || n === `${model}:latest`);
    if (!hit) {
      return { state: 'error', model, detail: `Ollama 里没有 ${model}，先 ollama pull ${model}` };
    }
    return { state: 'ready', model, detail: '' };
  } catch {
    return { state: 'absent', model, detail: 'Ollama 未运行' };
  }
}

async function embedOllama(baseUrl, model, texts) {
  // 新接口 /api/embed 支持批量；老版本的 /api/embeddings 只能单条。
  try {
    const res = await fetchJson(`${baseUrl}/api/embed`, {
      method: 'POST',
      body: { model, input: texts },
      timeoutMs: EMBED_TIMEOUT_MS,
    });
    if (res.ok && Array.isArray(res.body?.embeddings)) {
      return res.body.embeddings.map((v) => new Float32Array(v));
    }
  } catch {
    // 落到老接口再试一次。
  }
  const out = [];
  for (const text of texts) {
    const res = await fetchJson(`${baseUrl}/api/embeddings`, {
      method: 'POST',
      body: { model, prompt: text },
      timeoutMs: EMBED_TIMEOUT_MS,
    });
    if (!res.ok || !Array.isArray(res.body?.embedding)) {
      throw new Error(`Ollama embedding 失败：HTTP ${res.status}`);
    }
    out.push(new Float32Array(res.body.embedding));
  }
  return out;
}

async function embedOpenAI(baseUrl, apiKey, model, texts) {
  const res = await fetchJson(`${baseUrl}/embeddings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: { model, input: texts },
    timeoutMs: EMBED_TIMEOUT_MS,
  });
  if (!res.ok) {
    throw new Error(`embedding 接口 HTTP ${res.status}：${res.text.slice(0, 200)}`);
  }
  const data = Array.isArray(res.body?.data) ? res.body.data : [];
  return data
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((d) => new Float32Array(d.embedding));
}

/** 小包装：统一超时、统一「先把 body 读成文本再解析」，解析失败也能看到原文。 */
async function fetchJson(url, { method = 'GET', headers = {}, body, timeoutMs = 10_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json', ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, body: json, text };
  } finally {
    clearTimeout(timer);
  }
}