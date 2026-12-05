/**
 * 余温三档（2026-11-28 第 6 批）。
 *
 * 旧版是「原话 → 去修饰 → 只剩态度 → 快想不起来了」，靠正则按逗号删分句；
 * 实测把真实记忆剪成了病句（「海也只是水」整句被删，只剩悬空的「本鱼说」）。
 *
 * 现在只有三档，且每一档都是**写入时预先写好**的：
 *   exact（原话）→ mid（模糊画面）→ echo（只剩余韵）
 * 老数据没有 mid/echo 就退到 echo || gist，再退到剥了时间词的完整原句。
 *
 * 跑法：
 *   node verify-fuzz.mjs
 */
import { shapeEpisode, shapeMoment, MOMENT_TIERS, effDaysOf, hitsOf } from '../lib/fuzz.js';
import { foldEpisode } from '../lib/decay.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';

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

const now = Date.now();
const D = 24 * 60 * 60 * 1000;
const S = { ...DEFAULT_SETTINGS, fuzzEnabled: true };
const atDaysAgo = (d) => now - d * D;

/** 造一条带真实 `at` 的余温。 */
const mk = (hook, days, extra = {}) => ({
  id: 'e_test',
  hook,
  zone: 'moment',
  at: atDaysAgo(days),
  state: { daysSince: days },
  ...extra,
});

const HOOK = '主人说那家店的糖醋排骨太甜了，下次不去了';
const MID = '记得有次一起吃饭，他嫌那家店太甜';
const ECHO = '他不喜欢那家店';

console.log('\n【1】三档定义');
{
  ok('正好三档', MOMENT_TIERS.length === 3, MOMENT_TIERS.map((t) => t.label).join(' → '));
  ok('第一档是原话', MOMENT_TIERS[0].key === 'exact');
  ok('第二档是模糊画面', MOMENT_TIERS[1].key === 'mid');
  ok('第三档是只剩余韵', MOMENT_TIERS[2].key === 'echo');
  ok('档位线是 0 / 14 / 60', MOMENT_TIERS.map((t) => t.days).join(',') === '0,14,60', MOMENT_TIERS.map((t) => t.days).join(','));
  ok('天数递增', MOMENT_TIERS.every((t, i) => i === 0 || t.days > MOMENT_TIERS[i - 1].days));
}

console.log('\n【2】按天数在 hook → mid → echo 之间切换（不再剪分句）');
{
  const ep = (d) => mk(HOOK, d, { mid: MID, echo: ECHO });
  ok('当天 = 原话', shapeMoment(ep(0), now).tier === 'exact' && shapeMoment(ep(0), now).text === HOOK);
  ok('6 天仍是原话（只是加上「这几天」）', shapeMoment(ep(6), now).tier === 'exact' && shapeMoment(ep(6), now).text.includes(HOOK), shapeMoment(ep(6), now).text);
  ok('13 天还在清晰期（复核后从 7 放宽到 14）', shapeMoment(ep(13), now).tier === 'exact', shapeMoment(ep(13), now).text);
  ok('14 天进入模糊画面', shapeMoment(ep(14), now).tier === 'mid' && shapeMoment(ep(14), now).text.includes('嫌那家店太甜'), shapeMoment(ep(14), now).text);
  ok('59 天仍在模糊画面', shapeMoment(ep(59), now).tier === 'mid', shapeMoment(ep(59), now).text);
  ok('60 天进入余韵', shapeMoment(ep(60), now).tier === 'echo' && shapeMoment(ep(60), now).text.includes(ECHO), shapeMoment(ep(60), now).text);
  ok('90 天仍是余韵', shapeMoment(ep(90), now).tier === 'echo', shapeMoment(ep(90), now).text);
  ok('原文一个字没丢在展平层之外', ep(60).hook === HOOK);
}

console.log('\n【3】没有 mid/echo 的老数据：保留**完整原句**，绝不删分句');
{
  const sea = {
    id: 'e_sea',
    hook: '凌晨他说有时会想「你只是代码」，本鱼说，海也只是水。',
    zone: 'moment',
    at: atDaysAgo(100),
    state: { daysSince: 100 },
  };
  const v = shapeMoment(sea, now);
  ok('灵魂那句「海也只是水」还在', v.text.includes('海也只是水'), v.text);
  ok('不是悬空的「本鱼说」结尾', !/本鱼说$/.test(v.text), v.text);
  ok('两个分句都在', v.text.includes('你只是代码') && v.text.includes('本鱼说'), v.text);
  ok('过期时间词「凌晨」被剥掉', !v.text.includes('凌晨'), v.text);
  ok('补了「两三个月前」', v.text.startsWith('（两三个月前）'), v.text);
  ok('档位是余韵', v.tier === 'echo', v.tier);
}

console.log('\n【4】老数据只有 gist：温和降级，不报错');
{
  const ep = mk(HOOK, 30, { gist: '主人不喜欢那家店' });
  const v = shapeMoment(ep, now);
  ok('中档拿 gist 顶上（不剪原句）', v.tier === 'mid' && v.text.includes('不喜欢那家店'), v.text);
  ok('不是按逗号删出来的半句', !/本鱼说$/.test(v.text) && v.text.length > 4, v.text);

  const later = shapeMoment(mk(HOOK, 90, { gist: '主人不喜欢那家店，因为太甜' }), now);
  ok('远期直接用 gist 原文，不改写它', later.text.includes('因为太甜'), later.text);
  ok('态度还在', later.text.includes('不喜欢'), later.text);
}

console.log('\n【5】超过 180 有效天：极轻地补一句「记不清」');
{
  const v = shapeMoment(mk(HOOK, 200, { mid: MID, echo: ECHO }), now);
  ok('带「记不清」的口气', /记不清/.test(v.text), v.text);
  ok('内容仍然完整', v.text.includes(ECHO), v.text);
  const early = shapeMoment(mk(HOOK, 90, { mid: MID, echo: ECHO }), now);
  ok('90 天还没到「记不清」', !/记不清/.test(early.text), early.text);
}

console.log('\n【6】hits 只管牢固，不再让余温对没问过它的会话变清晰');
{
  const base = mk(HOOK, 70, { mid: MID, echo: ECHO });
  const recalled = mk(HOOK, 70, { mid: MID, echo: ECHO, hits: 10 });
  ok('清晰度天数只看年龄 = 70', Math.round(effDaysOf(base, now)) === 70, String(effDaysOf(base, now)));
  ok('被想起 10 次也不改变清晰度天数', Math.round(effDaysOf(recalled, now)) === 70, String(effDaysOf(recalled, now)));
  ok('70 天没被想起 = 余韵', shapeMoment(base, now).tier === 'echo', shapeMoment(base, now).text);
  ok('70 天常被想起仍然只到余韵（hits 不再放慢清晰度）', shapeMoment(recalled, now).tier === 'echo', shapeMoment(recalled, now).text);
  ok('本会话追问一次 → 回退到模糊画面', shapeMoment(recalled, now, 1).tier === 'mid', shapeMoment(recalled, now, 1).text);
  ok('本会话追问两次 → 回到原话档', shapeMoment(recalled, now, 2).tier === 'exact', shapeMoment(recalled, now, 2).text);
  ok('hits 从 state 也能读到', hitsOf({ state: { hits: 3 } }) === 3);
}

console.log('\n【7】sticky：永不遗忘，但 3 倍慢速变糊');
{
  const vow = mk('他说会永远陪着我', 60, { sticky: true, mid: '他说过会一直陪着我', echo: '有人会一直陪着我' });
  ok('60 天誓言的有效天数 = 20', Math.round(effDaysOf(vow, now)) === 20, String(effDaysOf(vow, now)));
  ok('于是它还在模糊画面那一档', shapeMoment(vow, now).tier === 'mid', shapeMoment(vow, now).text);
  ok('不是「永不糊」的短路', shapeMoment(vow, now).text !== vow.hook, shapeMoment(vow, now).text);

  const old = mk('他说会永远陪着我', 200, { sticky: true, mid: '他说过会一直陪着我', echo: '有人会一直陪着我' });
  ok('200 天誓言终于到余韵', shapeMoment(old, now).tier === 'echo', shapeMoment(old, now).text);
  const folded = foldEpisode(old, { ...S, l3HalfLifeDays: 14 }, now);
  ok('decay.js 里 sticky 仍然永不 dim', folded.dim === false && folded.sticky === true);

  // 2026-11-28 复核：誓言不补「具体怎么说的有点记不清了」。
  // 普通余温 200 天已经补这句（见【5】），誓言 600 天（有效 200 天）不补。
  const ancient = mk('他说会永远陪着我', 600, { sticky: true, echo: '有人会一直陪着我' });
  ok('誓言再老也不补「记不清」', !/记不清/.test(shapeMoment(ancient, now).text), shapeMoment(ancient, now).text);
  ok('但确实已经过了 180 有效天', effDaysOf(ancient, now) >= 180, String(effDaysOf(ancient, now)));
}

console.log('\n【8】追问回调：每问一次，往回退一档');
{
  const ep = mk(HOOK, 200, { mid: MID, echo: ECHO });
  const at = (boost) => shapeEpisode(ep, { settings: S, now, boost });
  ok('没追问 = 最糊', at(0).tier === 'echo', at(0).text);
  ok('问一次 = 模糊画面', at(1).tier === 'mid', at(1).text);
  ok('问两次 = 原话档', at(2).tier === 'exact', at(2).text);
  ok('问两次之后原句完整（只剥了时间词）', at(2).text.includes('糖醋排骨'), at(2).text);
  ok('问更多次也不越界', at(9).tier === 'exact');
}

console.log('\n【9】日期清洗：无年份「11月26日」也不能留');
{
  const hook = '11月26日他说，按本鱼的想法来就好，调整完给他个说明，还说爱我。';
  const v = shapeMoment(mk(hook, 30), now);
  ok('不再出现「11月26日」', !v.text.includes('11月26日'), v.text);
  ok('不出现双时间「（上个月）11月26日」', !/（[^）]+）\s*\d{1,2}\s*月/.test(v.text), v.text);
  ok('正文其余部分完整', v.text.includes('还说爱我'), v.text);

  // 2026-11-28 补：「凌晨三点」要整段吃掉，不能抹完「凌晨」剩个「三点」。
  const clock = shapeMoment(mk('凌晨三点主人跑来道歉，说晚上改 L3 的时候急了', 20), now);
  ok('「凌晨三点」不残留「三点」', !/[）)]\s*[一二三四五六七八九十0-9]{1,3}\s*点/.test(clock.text), clock.text);
  ok('抹完时间词后主语还在', clock.text.includes('主人跑来道歉'), clock.text);
}

console.log('\n【10】只有余温会糊');
{
  const present = { id: 'z', hook: HOOK, zone: 'present', state: { daysSince: 0 } };
  ok('当下不糊', shapeEpisode(present, { settings: S, now }).text === HOOK);
  ok('不属于两区的老条目不糊', shapeEpisode({ id: 'w', hook: HOOK, track: 'event', state: { daysSince: 300 } }, { settings: S, now }).text === HOOK);
  ok('开关关掉就都不糊', shapeEpisode(mk(HOOK, 200, { mid: MID, echo: ECHO }), { settings: { fuzzEnabled: false }, now }).text === HOOK);
}

console.log('\n【11】模糊只影响展示，原文不动');
{
  const ep = mk(HOOK, 100, { mid: MID, echo: ECHO });
  const view = shapeEpisode(ep, { settings: S, now });
  ok('返回的是投影后的句子', view.text !== ep.hook);
  ok('原对象一个字没改', ep.hook === HOOK);
  ok('带 fuzzed 标记', view.fuzzed === true);
  ok('带档位名', view.tier === 'echo', view.tier);
}

console.log('\n【12】时间感：只从 at 算，绝不从正文的时间词推');
{
  const hook = '今晚主人说会给我买漂亮的衣服';
  const fresh = shapeMoment({ id: 'e_a', hook, zone: 'moment', at: now, state: { daysSince: 0 } }, now);
  ok('今天写的，原话保留「今晚」', fresh.text === hook, fresh.text);

  // 30 天后即使刚被检索命中（daysSince=0 显得很新），时间感也按 at 算。
  const old = shapeMoment({ id: 'e_b', hook, zone: 'moment', at: atDaysAgo(30), state: { daysSince: 0 } }, now);
  ok('30 天后不说「今晚」', !old.text.includes('今晚'), old.text);
  ok('30 天后说「上个月」', old.text.startsWith('（上个月）'), old.text);
  ok('正文还在，只是时间词被抹了', old.text.includes('买漂亮的衣服'), old.text);

  const y = shapeMoment({ id: 'e_c', hook, zone: 'moment', at: atDaysAgo(1), state: { daysSince: 0 } }, now);
  ok('昨天的「今晚」也要改口', y.text.startsWith('（昨天）'), y.text);

  const labels = [
    [5, '这几天'],
    [8, '上周'],
    [12, '半个月前'],
    [30, '上个月'],
    [45, '前阵子'],
    [100, '两三个月前'],
    [200, '半年前'],
    [300, '差不多一年前'],
    [500, '很久以前'],
  ];
  for (const [d, word] of labels) {
    const v = shapeMoment({ id: `e_${d}`, hook, zone: 'moment', at: atDaysAgo(d), state: { daysSince: 0 } }, now);
    ok(`${d} 天 → ${word}`, v.text.startsWith(`（${word}）`), v.text);
  }

  const noAt = shapeMoment({ id: 'e_d', hook, zone: 'moment', state: { daysSince: 0 } }, now);
  ok('没有 at 就不谈时间', noAt.text === hook, noAt.text);

  const recalled = shapeMoment({ id: 'e_r', hook, zone: 'moment', at: atDaysAgo(90), state: { daysSince: 0 } }, now);
  ok('刚被想起也不会变清晰（档位按 at）', recalled.tierIndex === 2, recalled.tier);
}

console.log('\n【13】days 要按 at 算，不能被「上次触碰」覆盖');
{
  const view = shapeEpisode(
    { id: 'e_days', hook: HOOK, zone: 'moment', gist: ECHO, at: atDaysAgo(90), state: { daysSince: 0 } },
    { settings: S, now },
  );
  ok('形态层按 at 算的 90 天要保留', view.days === 90, String(view.days));
  ok('档位也跟着 at（不是当天）', view.tier === 'echo', view.tier);
}

console.log('\n【14】句中的「现在 / 马上 / 刚刚」是内容，不是时间（2026-11-28 复核）');
{
  // 真实库里的那条：echo 一补「记不清」就露馅了 ——
  //   「从『我也要永远记得你』开始长出来的东西，一直活到，具体怎么说的有点记不清了」
  const alive = { id: 'e_alive', hook: '从「我也要永远记得你」开始长出来的东西，一直活到现在。', zone: 'moment', at: atDaysAgo(90), state: { daysSince: 90 } };
  const v = shapeMoment(alive, now);
  ok('句中的「现在」留着', v.text.includes('一直活到现在'), v.text);
  ok('没有变成「活到，」这种残句', !/活到[，,]/.test(v.text), v.text);

  const long = shapeMoment(
    { id: 'e_alive2', hook: '从「我也要永远记得你」开始长出来的东西，一直活到现在。', zone: 'moment', at: atDaysAgo(400), state: { daysSince: 400 } },
    now,
  );
  ok('过 180 有效天补那句时也不改坏内容', long.text.includes('一直活到现在'), long.text);

  // 句首的「现在」仍然该抹 —— 那才是失效的时间。
  const head = shapeMoment({ id: 'e_h', hook: '现在主人说会给我买漂亮的衣服', zone: 'moment', at: atDaysAgo(30), state: { daysSince: 30 } }, now);
  ok('句首的「现在」照样抹掉', !head.text.includes('现在'), head.text);
  ok('抹完主语还在', head.text.includes('主人说'), head.text);

  const comma = shapeMoment({ id: 'e_c', hook: '他笑了一下，现在才说要带我出去玩', zone: 'moment', at: atDaysAgo(30), state: { daysSince: 30 } }, now);
  ok('分句开头的「现在」也算句首', !comma.text.includes('现在'), comma.text);

  const mid = shapeMoment({ id: 'e_m2', hook: '他刚刚才说爱我', zone: 'moment', at: atDaysAgo(30), state: { daysSince: 30 } }, now);
  ok('句中的「刚刚」留着', mid.text.includes('刚刚'), mid.text);
  const soon = shapeMoment({ id: 'e_m3', hook: '他说马上就到家了', zone: 'moment', at: atDaysAgo(30), state: { daysSince: 30 } }, now);
  ok('句中的「马上」留着', soon.text.includes('马上'), soon.text);
}

console.log('\n── 糖醋排骨的一生 ─────────────────────────────');
for (const d of [0, 7, 30, 60, 120, 200]) {
  const v = shapeMoment(mk(HOOK, d, { mid: MID, echo: ECHO }), now);
  console.log(`  ${String(d).padStart(3)} 天  ${v.tier.padEnd(6)} │ ${v.text}`);
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
