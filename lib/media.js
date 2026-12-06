/**
 * QQ 入站媒体：下载、存档、交给宿主的附件服务。
 *
 * ── 为什么分两步 ──
 *
 * 「存下来」和「给她看」是两件事，成本也完全不同：
 *   · 存档：零 token，只是磁盘。**默认永远做** —— 图丢了就再也拿不回来。
 *   · 看：每张都要过模型，真金白银。**默认关**，由设置里的开关控制。
 *
 * 所以就算开关关着，图照样落盘、正文里照样有 `[图1]`，
 * 只是模型收到的消息里**没有那个 image part** —— 它会说「看不到图」，
 * 而不会假装看到了。这条边界比功能本身重要。
 *
 * ── 铁律：下载失败绝不影响文字 ──
 *
 * QQ 的图片 URL 几分钟就过期。抓不到是常态，不是异常。
 * 抓不到就返回空，正文照常投递 —— 不能因为一张图挂了，把整条消息也弄丢。
 */
import { mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';

/** 单张图上限。QQ 原图很少超过这个；超了就是有人在整活，不接。 */
const MAX_BYTES = 12 * 1024 * 1024;
/** 下载超时。QQ 的 CDN 通常很快，8 秒拿不到就别等了。 */
const FETCH_TIMEOUT_MS = 8000;

/** 允许的图片扩展名 → 声明给宿主附件的 mediaType。 */
const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** 从 URL 或文件名里猜扩展名。猜不到就按 jpeg 算（QQ 最常见）。 */
function guessExt(...candidates) {
  for (const raw of candidates) {
    if (!raw) continue;
    const value = String(raw);
    const clean = value.split('?')[0];
    const ext = extname(clean).toLowerCase();
    if (MEDIA_TYPES[ext]) return ext;
  }
  return '.jpg';
}

/** 本地日期目录名 `YYYY-MM-DD`（本地时区，不是 UTC —— 跨零点对不上会很难查）。 */
export function dayDir(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 存档根目录：跟记忆同根，`<dataDir>/media`。
 *
 * 为什么不放临时目录：图是「证据材料」，将来 L4 整理、归档、清理都要能找到它。
 * 也不放会话目录 —— 那是宿主管的，插件不该往里写。
 */
export function mediaRootOf(dataDir) {
  return join(dataDir, 'media');
}

/**
 * 把一条消息里的图片下载并落盘。
 *
 * @param {object} opts
 * @param {string} opts.dataDir   FOREVER 数据根
 * @param {string} opts.messageId QQ 的 message_id（幂等键，也是文件名前缀）
 * @param {Array<{index:number,url:string|null,file:string|null,fileId:string|null}>} opts.images
 * @param {(m:string)=>void} [opts.log]
 * @param {typeof fetch} [opts.fetchImpl] 测试注入用
 * @returns {Promise<Array<{index:number, path:string, bytes:number, mediaType:string}>>}
 *   下载失败的图**不在**返回值里 —— 调用方按 index 对，缺了就是没拿到。
 */
export async function downloadImages({ dataDir, messageId, images, log = () => {}, fetchImpl }) {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) return [];

  const dir = join(mediaRootOf(dataDir), dayDir());
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== 'function') return [];

  const safeId = String(messageId || `noid-${Date.now()}`).replace(/[^\w-]/g, '').slice(0, 40);
  const out = [];

  for (const img of list) {
    const url = img?.url ? String(img.url) : '';
    if (!url) continue;
    // ── 只认 http/https（2026-11-26 #22）──
    // file:// 读本机文件、data: 塞一段任意 payload，对「下载一张 QQ 图片」来说
    // 都不是该走的协议；协议不对就跳过，绝不让 fetch 去碰。
    let scheme = '';
    try {
      scheme = new URL(url).protocol;
    } catch {
      log(`图片地址不合法，跳过：图${img.index}`);
      continue;
    }
    if (scheme !== 'http:' && scheme !== 'https:') {
      log(`图片地址协议不支持（${scheme}），跳过：图${img.index}`);
      continue;
    }

    const ext = guessExt(url, img.file);
    const mediaType = MEDIA_TYPES[ext] ?? 'image/jpeg';
    const path = join(dir, `${safeId}_${img.index}${ext}`);

    try {
      // 幂等：同一个 message_id 的第 N 张，落盘过一次就不再下。
      // 通道层已经有 seen 集合挡重推，这里是第二道 —— 重启之后 seen 是空的。
      try {
        const info = await stat(path);
        if (info.size > 0) {
          out.push({ index: img.index, path, bytes: info.size, mediaType });
          continue;
        }
      } catch {
        /* 没有就是没下过，往下走 */
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      timer?.unref?.();
      let res;
      try {
        res = await fetcher(url, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }

      if (!res?.ok) {
        log(`图片下载失败（HTTP ${res?.status ?? '?'}）：图${img.index}`);
        continue;
      }

      // ── 边读边量（2026-11-26 #22）──
      //
      // 旧写法 `await res.arrayBuffer()` 会先把整张图**全量读进内存**，
      // 之后再判断是不是太大 —— 一个 500MB 的响应已经吃掉了 500MB 才被拒。
      // 现在流式读，一超过 MAX_BYTES 就 cancel，内存峰值封在 12MB。
      const declared = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > MAX_BYTES) {
        log(`图片太大（声明 ${Math.round(declared / 1048576)}MB），跳过：图${img.index}`);
        continue;
      }
      const chunks = [];
      let total = 0;
      const reader = res.body?.getReader?.();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value?.length ?? 0;
          if (total > MAX_BYTES) {
            try {
              await reader.cancel();
            } catch {
              /* 取消失败不影响「这张不要了」 */
            }
            throw new Error(`超过 ${Math.round(MAX_BYTES / 1048576)}MB`);
          }
          chunks.push(Buffer.from(value));
        }
      } else {
        // 测试里注入的极简 fetch 可能没有 body 流，退回整块读。
        chunks.push(Buffer.from(await res.arrayBuffer()));
        total = chunks[0].byteLength;
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.byteLength === 0) {
        log(`图片是空的：图${img.index}`);
        continue;
      }
      if (buffer.byteLength > MAX_BYTES) {
        log(`图片太大（${Math.round(buffer.byteLength / 1048576)}MB），跳过：图${img.index}`);
        continue;
      }

      await mkdir(dir, { recursive: true });
      await writeFile(path, buffer);
      out.push({ index: img.index, path, bytes: buffer.byteLength, mediaType });
    } catch (err) {
      // 超时、DNS、被墙、URL 过期 —— 全走这条路。**不抛**。
      log(`图片下载出错（图${img.index}）：${err?.message ?? err}`);
    }
  }

  return out;
}

/**
 * 把存档的图交给宿主的 `attachments` 服务，换回 `ImageAttachmentRef`。
 *
 * 为什么必须走宿主：模型请求里的图片不是随便一个路径就能用的，
 * 得是宿主认识的不变引用。自己拼 base64 塞进去，宿主的校验会拒。
 *
 * @param {object} opts
 * @param {any} opts.attachments  `ctx.get('attachments')`；没有就返回空（降级成看不到）
 * @param {Array<{index:number,path:string,mediaType:string}>} opts.files
 * @param {(m:string)=>void} [opts.log]
 * @returns {Promise<Array<{index:number, ref:object}>>}
 */
export async function admitImages({ attachments, files, log = () => {} }) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return [];
  if (!attachments || typeof attachments.saveImage !== 'function') {
    log('宿主没有 attachments 服务，图片只能存档、不能给她看');
    return [];
  }

  const out = [];
  for (const file of list) {
    try {
      const data = await readFile(file.path);
      const ref = await attachments.saveImage({
        data: new Uint8Array(data),
        mediaType: file.mediaType,
        name: file.path.split(/[\\/]/).pop(),
      });
      out.push({ index: file.index, ref });
    } catch (err) {
      // 单张失败不影响其它张，也不影响正文。
      log(`图片交给宿主失败（图${file.index}）：${err?.message ?? err}`);
    }
  }
  return out;
}

/**
 * 把存档的图拼成消息 content blocks。
 *
 * 顺序很重要：文字在前、图在后 —— 模型先读到「他发了什么」，
 * 再看图，理解会更准；反过来容易把图当成开场白。
 *
 * @param {string} text
 * @param {Array<{index:number, ref:object}>} admitted
 * @returns {Array<object>} ContentBlock[]
 */
export function buildUserContent(text, admitted) {
  const blocks = [];
  const body = String(text ?? '').trim();
  if (body) blocks.push({ type: 'text', text: body });
  for (const item of admitted ?? []) {
    if (!item?.ref) continue;
    blocks.push({ type: 'image', attachment: item.ref });
  }
  // 极端情况：文字空、图也全失败。给一个占位，别投一条空消息进去。
  if (blocks.length === 0) blocks.push({ type: 'text', text: '[图片]' });
  return blocks;
}

/**
 * 统计 media 目录占了多少 —— 面板上要能看见，不能是个黑箱。
 *
 * @param {string} dataDir
 * @returns {Promise<{files:number, bytes:number, days:number}>}
 */
export async function mediaUsage(dataDir) {
  const root = mediaRootOf(dataDir);
  let files = 0;
  let bytes = 0;
  let days = 0;
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return { files: 0, bytes: 0, days: 0 };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    days += 1;
    try {
      const inner = await readdir(join(root, entry.name), { withFileTypes: true });
      for (const file of inner) {
        if (!file.isFile()) continue;
        files += 1;
        try {
          bytes += (await stat(join(root, entry.name, file.name))).size;
        } catch {
          /* 统计失败不算错 */
        }
      }
    } catch {
      /* 目录读不了就跳过 */
    }
  }
  return { files, bytes, days };
}
