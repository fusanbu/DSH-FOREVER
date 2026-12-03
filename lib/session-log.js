/**
 * 读 DSH 的会话日志。
 *
 * **文件是多个 zstd 帧首尾相接**，不是一个帧 —— DSH 每次 flush 追加一帧。
 * `zstdDecompressSync` 只解第一帧就停（那帧里只有 session header），
 * 所以整读会得到「只有 1 行」的假象。必须按 magic 切开逐帧解。
 *
 * 这个坑值得记：排查「消息丢了」时，第一反应是去看日志，
 * 而日志读法错了会得出「什么都没写进去」的错误结论。
 */
import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

/** zstd 帧魔数：28 b5 2f fd。 */
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

/** 找出所有帧的起始偏移。 */
export function zstdFrameOffsets(buf) {
  const out = [];
  for (let i = 0; i + 3 < buf.length; i += 1) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) {
      out.push(i);
    }
  }
  return out;
}

/**
 * 读一个多帧 zstd 文件，返回全部文本。
 * 逐帧解，坏帧跳过（末尾可能有一个写了一半的帧）。
 * @param {string} path
 */
export function readMultiFrameZstd(path) {
  const buf = readFileSync(path);
  const starts = zstdFrameOffsets(buf);
  if (starts.length === 0) {
    // 不是多帧（或根本不是 zstd）：整体试一次
    try {
      return zstdDecompressSync(buf).toString('utf8');
    } catch {
      return '';
    }
  }
  const parts = [];
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : buf.length;
    try {
      parts.push(zstdDecompressSync(buf.subarray(from, to)).toString('utf8'));
    } catch {
      /* 半帧（写到一半）跳过 */
    }
  }
  return parts.join('');
}

/**
 * 把会话文件读成事件数组。
 * @param {string} path
 * @returns {Array<object>}
 */
export function readSessionEvents(path) {
  const text = readMultiFrameZstd(path);
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
