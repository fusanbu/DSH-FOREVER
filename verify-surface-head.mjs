/**
 * 心跳不许抢「系统提示」的第一位；空会话要自己补门牌。
 *
 * ── 这条钉的是什么 ──
 *
 * 主人 2026-11-12 报：点进 26.11.11 / 26.11.12，历史加载失败，
 * `SessionFormatError: system/message requires a protected first surface head`。
 *
 * 根因：宿主 `foldSurface` 规定 surface 第一条必须是 system/message
 * （`protectedHead` 只能由「surface 还空着时的 system/message」设置），
 * 而 system/message 只有真跑一次模型回合才写。心跳不跑模型、直接
 * `session.append` —— 新的一天如果心跳先开口，那句 assistant/message
 * 就占了第一位，系统提示从此进不来，整份日志打不开。
 *
 * 为什么 26.11.10 没坏：那天心跳说了两句、主人一句没回，系统提示压根没进日志。
 * **坏不坏取决于主人回没回，不是心跳说没说。**
 *
 * ── 2026-11-13 主人的问题：补一次还是每条都补？ ──
 *
 * 只补第一条。宿主的规矩只管第一位，`protectedHead` 定下来之后 append 什么都合法。
 * 每条都补只会在上下文里塞一堆没用的系统消息。
 *
 * 而「补的那条会不会污染上下文」：不会。主人第一次说话、宿主真跑一轮时，
 * 它自己的 `systemPrompt.project()` 会**替换**掉 surface 上那条系统提示
 * （26.11.11 日志里 seq 48 替换 seq 13、seq 83 替换 seq 48 就是这个动作）。
 *
 * ── 钉四件事 ──
 *   1. 三态判定：空会话 empty / 已是系统提示 system / 被别的占了 other；
 *   2. 空会话 → 补一条 system/message 门牌，然后才写她那句；
 *   3. 门牌的 source.kind 必须是 'system-prompt'（宿主的 project() 认这个才会替换）；
 *   4. 位置已被占（日志已坏）→ 不写，带 NO_SURFACE_HEAD 码。
 *
 * 跑法：
 *   node verify-surface-head.mjs
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

const root = process.argv[2] ?? '.';
const src = readFileSync(join(root, 'index.js'), 'utf8');

/** 从源码里抠一个箭头函数出来跑（插件零依赖，函数是自足的）。 */
function lift(name) {
  const at = src.indexOf(`const ${name} = `);
  if (at < 0) return undefined;
  const body = src.slice(at);
  const end = body.indexOf('\n  };');
  if (end < 0) return undefined;
  // eslint-disable-next-line no-new-func
  return new Function(`${body.slice(0, end + 4)}; return ${name};`)();
}

// ---------- 1) 结构 ----------
console.log('结构：');
ok('有 surfaceHeadState()', /const surfaceHeadState = \(session\) =>/.test(src));
ok('有 writeSurfaceHeadPlaceholder()', /const writeSurfaceHeadPlaceholder = \(session, turn, step\) =>/.test(src));
ok('旧的 hasSurfaceHead 已移除', !/hasSurfaceHead/.test(src));

const stateAt = src.indexOf('surfaceHeadState(session)');
const turnAt = src.indexOf('const turn = lastTurnOf(session) + 1');
ok('三态判定在开回合之前', stateAt > 0 && turnAt > 0 && stateAt < turnAt);

const placeholderAt = src.indexOf('writeSurfaceHeadPlaceholder(session, turn, step)');
const herLineAt = src.indexOf("session.append(\n      'assistant/message'");
ok('补门牌在写她那句之前', placeholderAt > 0 && herLineAt > 0 && placeholderAt < herLineAt);

ok("门牌的 source.kind 是 'system-prompt'", /source: \{ kind: 'system-prompt' \}/.test(src));
ok('位置已坏时不写、带 NO_SURFACE_HEAD 码', /err\.code = 'NO_SURFACE_HEAD'/.test(src));
ok('跳过不报 warn（避免假红灯）', /if \(err\?\.code === 'NO_SURFACE_HEAD'\)/.test(src));

// ---------- 2) 三态行为 ----------
const surfaceHeadState = lift('surfaceHeadState');
ok('能抠出 surfaceHeadState', typeof surfaceHeadState === 'function');

const fake = (events) => ({ snapshotEvents: () => events });

console.log('三态：');
ok('空会话 → empty', surfaceHeadState?.(fake([])) === 'empty');
ok(
  '第一条是系统提示 → system',
  surfaceHeadState?.(fake([{ type: 'system/message', seq: 6 }])) === 'system',
);
ok(
  '第一条是心跳那句 → other（26.11.11/12 的坏形状）',
  surfaceHeadState?.(fake([
    { type: 'assistant/message', seq: 6 },
    { type: 'system/message', seq: 13 },
  ])) === 'other',
);
ok(
  '第一条是主人的话 → other',
  surfaceHeadState?.(fake([{ type: 'user/message', seq: 4 }])) === 'other',
);
ok(
  '无关事件（turn/start 等）不算 surface，跳过继续找',
  surfaceHeadState?.(fake([
    { type: 'turn/start', seq: 1 },
    { type: 'step/start', seq: 2 },
    { type: 'system/message', seq: 3 },
  ])) === 'system',
);

// ---------- 3) 补门牌的行为（用假 session 跑一遍） ----------
const writeSurfaceHeadPlaceholder = lift('writeSurfaceHeadPlaceholder');
ok('能抠出 writeSurfaceHeadPlaceholder', typeof writeSurfaceHeadPlaceholder === 'function');

const appended = [];
const fakeSession = { append: (...args) => appended.push(args) };
writeSurfaceHeadPlaceholder?.(fakeSession, 3, 1);

console.log('补门牌：');
ok('写了恰好一条', appended.length === 1);
const [type, data, intent] = appended[0] ?? [];
ok("类型是 system/message", type === 'system/message');
ok('turn/step 跟着开场回合', data?.turn === 3 && data?.step === 1);
ok('role 是 system', data?.message?.role === 'system');
ok("source.kind 是 system-prompt", data?.message?.source?.kind === 'system-prompt');
ok("surfaceOp 是 append（第一位才定得住）", intent?.surfaceOp === 'append');

// ---------- 4) 补完之后第一位就合法了 ----------
const afterHead = [
  { type: 'system/message', seq: 0 },
  { type: 'assistant/message', seq: 1 },
];
ok('补完门牌后判定为 system（后面每条都不用再补）', surfaceHeadState?.(fake(afterHead)) === 'system');

// ---------- 5) 修复脚本也在 ----------
console.log('修复脚本：');
ok(
  'eval/repair-surface-head.mjs 存在',
  readFileSync(join(root, 'eval/repair-surface-head.mjs'), 'utf8').length > 0,
);

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
