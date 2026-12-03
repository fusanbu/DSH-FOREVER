/**
 * 验证「回合记忆栏」不再串台。
 *
 * 背景：2026-11-01 主人在跟本鱼聊 QQ 时，回合栏底部显示的是「自拍动作库」的
 * 检索/巩固/编码 —— 那是另一个会话的事。两个原因叠在一起：
 *   1. 工具侧拿不到会话 id（DSH 现在给的是 `callCtx.agent.id`），事件全落进全局桶；
 *   2. 回合栏在时间窗为空时借全局桶，把别的会话的历史端了出来。
 * 这个脚本钉住修复后的行为。
 *
 * 跑法：node verify-activity.mjs
 */
import { SearchLedger } from '../lib/budget.js';
import { sessionOf } from '../lib/tools.js';

let fails = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✓' : '✗'} ${label}`);
  if (!ok) fails += 1;
};

// 1. 会话 id 从 agent 上取
check(sessionOf({ agent: { id: 'sess-a' } }) === 'sess-a', 'sessionOf 认 agent.id');
check(sessionOf({ session: { id: 'sess-b' } }) === 'sess-b', 'sessionOf 仍认 session.id');
check(sessionOf({}) === undefined, '拿不到时返回 undefined');

// 2. 账本：别的会话的历史不许端进本回合
const ledger = new SearchLedger();
ledger.note(undefined, 'search', { label: '自拍动作库' }); // 落进全局桶（模拟工具没拿到 id）
await new Promise((resolve) => setTimeout(resolve, 5));
const t = Date.now();
ledger.note('s1', 'read', { label: 'QQ 语音档案' });

const round = t; // 「本回合」从全局事件之后、s1 事件之前开始
const s1 = ledger.activityOf('s1', { since: round, limit: 8 });
check(s1.length === 1 && s1[0].label === 'QQ 语音档案', '本会话只看到自己的事件');

const s2 = ledger.activityOf('s2', { since: round, limit: 8 });
check(s2.length === 0, '别的会话借不到全局桶的旧事件');

const s2Relaxed = ledger.ownActivityOf('s2', { since: 0, limit: 8 });
check(s2Relaxed.length === 0, '时间窗放宽也只放宽本会话（新会话是空的）');

const s2Fallback = ledger.activityOf('s2', { since: 0, limit: 8 });
check(
  s2Fallback.length === 1 && s2Fallback[0].label === '自拍动作库',
  '全局兜底仍保留（工具真没拿到会话 id 时不至于「写了看不见」）',
);

const s1Own = ledger.ownActivityOf('s1', { since: 0, limit: 8 });
check(s1Own.length === 1 && s1Own[0].label === 'QQ 语音档案', 'ownActivityOf 只给本会话');

console.log(`\n${fails === 0 ? '全部通过' : `${fails} 项失败`}`);
process.exit(fails === 0 ? 0 : 1);
