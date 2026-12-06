/**
 * 按需工具的验收：闸门什么时候挂、什么时候撤。
 *
 *   node verify-tool-gate.mjs
 *
 * 这里只测**决策**，不碰真的 ctx.tools —— 注册/注销由宿主负责，
 * 我们能保证的是「给同样的状态，得到同样的挂载集合」。
 */
import { createToolGate, toolsForText, ALWAYS_ON, ON_DEMAND } from '../lib/tool-gate.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => {
  if (c) {
    pass += 1;
    console.log(`  ✓ ${n}${e ? `  ${e}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${n}${e ? `  ${e}` : ''}`);
  }
};

const defs = [
  ...ALWAYS_ON.map((name) => ({ name, description: 'core', parameters: { type: 'object' } })),
  ...Object.keys(ON_DEMAND).map((name) => ({ name, description: 'on-demand', parameters: { type: 'object' } })),
];

let clock = 1_000_000;
const now = () => clock;
const registered = new Map(); // name → dispose 调过几次
const makeGate = () =>
  createToolGate({
    defs: defs.filter((d) => !ALWAYS_ON.includes(d.name)),
    register: (def) => {
      const rec = { disposed: 0 };
      registered.set(def.name, rec);
      return () => {
        rec.disposed += 1;
        registered.delete(def.name);
      };
    },
    now,
  });

console.log('\n【1】触发词只认该认的');
ok('「做个梦」挂梦', toolsForText('做个梦吧').includes('forever_dream'));
ok('「整理一下记忆」挂梦', toolsForText('整理一下记忆').includes('forever_dream'));
ok('「存进记忆」挂草稿箱', toolsForText('这段存进记忆').includes('forever_inbox'));
ok('「技能」挂工坊', toolsForText('帮我改改这个技能').includes('forever_skill'));
ok('普通闲聊不挂', toolsForText('今天吃什么').length === 0);
ok('空串不炸', toolsForText('').length === 0);
ok('null 不炸', toolsForText(null).length === 0);

console.log('\n【2】梦：到点挂、做完撤');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: true, drafts: 0 });
  ok('到点后工具在', gate.names().includes('forever_dream'), gate.names().join(','));
  gate.update({ dueDream: false, drafts: 0 });
  ok('做完就撤', !gate.names().includes('forever_dream'));
  ok('撤的时候真的注销了', registered.has('forever_dream') === false);
}

console.log('\n【3】草稿箱：有货才挂');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: false, drafts: 0 });
  ok('没草稿不挂', !gate.names().includes('forever_inbox'));
  gate.update({ dueDream: false, drafts: 3 });
  ok('有草稿就挂', gate.names().includes('forever_inbox'));
  gate.update({ dueDream: false, drafts: 0 });
  ok('清空后撤', !gate.names().includes('forever_inbox'));
}

console.log('\n【4】用户提到：挂上并保留一段时间');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ userText: '帮我整理一下记忆' });
  ok('提了就挂', gate.names().includes('forever_dream'));
  clock += 30 * 60 * 1000;
  gate.update({});
  ok('半小时后还在（宽限期）', gate.names().includes('forever_dream'));
  clock += ON_DEMAND.forever_dream * 60 * 1000;
  gate.update({});
  ok('过了宽限期撤掉', !gate.names().includes('forever_dream'));
}

console.log('\n【5】不传的键 = 这次不管，不能误撤');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: true, drafts: 2 });
  ok('先两样都在', gate.names().length === 2, gate.names().join(','));
  gate.update({ userText: '随便说一句' });
  ok('只聊一句不会把梦撤掉', gate.names().includes('forever_dream'));
  ok('也不会把草稿箱撤掉', gate.names().includes('forever_inbox'));
}

console.log('\n【6】主干工具永远不该被闸门碰');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: true, drafts: 1, userText: '做个梦' });
  ok('闸门只碰按需的三个', gate.names().every((n) => n in ON_DEMAND), gate.names().join(','));
  ok('没去注册 search', !registered.has('forever_search'));
}

console.log('\n【7】重复触发不会重复注册');
{
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: true });
  const first = registered.get('forever_dream');
  gate.update({ dueDream: true });
  ok('还是同一个注册', registered.get('forever_dream') === first);
  ok('没有被撤过', first.disposed === 0);
}

console.log('\n【8】用户点名唤出的工具，不能被 5 秒轮询当场收走（2026-11-26）');
{
  registered.clear();
  const gate = makeGate();
  // 主人说「做个梦」→ 工具挂上（userUntil 24h）
  const said = gate.update({ userText: '做个梦' });
  ok('说了就挂上', said.added.includes('forever_dream'), JSON.stringify(said));
  ok('确实在场', gate.names().includes('forever_dream'));
  // 5 秒后的注入刷新：梦还没到排期、草稿箱是空的
  const tick = gate.update({ dueDream: false, drafts: 0 });
  ok('轮询说「梦没到点」也不撤', gate.names().includes('forever_dream'), JSON.stringify(tick));
  ok('这次没有任何撤场', tick.removed.length === 0, JSON.stringify(tick.removed));
  ok('也没被注销', registered.has('forever_dream'));

  // 再来十次模拟 5 秒轮询（一分钟），仍然不许撤
  for (let i = 0; i < 10; i += 1) {
    clock += 5000;
    gate.update({ dueDream: false, drafts: 0 });
  }
  ok('连续轮询一分钟后还在', gate.names().includes('forever_dream'));

  // 用户点名的期限到了才撤
  clock += ON_DEMAND.forever_dream * 60 * 1000;
  const expired = gate.update({ dueDream: false, drafts: 0 });
  ok('点名期限过了才撤', !gate.names().includes('forever_dream'), JSON.stringify(expired.removed));
}

{
  // 反向：**自动**挂上的（非用户点名）该撤还是照撤。
  registered.clear();
  const gate = makeGate();
  gate.update({ dueDream: true });
  ok('自动挂上', gate.names().includes('forever_dream'));
  const r = gate.update({ dueDream: false });
  ok('自动挂上的照常撤', !gate.names().includes('forever_dream'), JSON.stringify(r.removed));
}

{
  // 草稿箱同理：用户说「整理草稿」→ 挂上；草稿数归零不许撤。
  registered.clear();
  const gate = makeGate();
  gate.update({ userText: '把草稿整理一下' });
  ok('草稿工具挂上', gate.names().includes('forever_inbox'));
  const r = gate.update({ dueDream: false, drafts: 0 });
  ok('草稿数归零也不撤', gate.names().includes('forever_inbox'), JSON.stringify(r.removed));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
if (fail > 0) process.exitCode = 1;