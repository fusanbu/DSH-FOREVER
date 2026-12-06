/**
 * FOREVER 第 6 批（H1 ~ H5）的行为钉子。
 *
 *   H1 `forever_encode` 瘦身 + 三阶预写 + 当天择优覆盖
 *   H2 三阶渐进模糊（不剪分句 / 回忆减速 / sticky 慢糊）
 *   H3 余温检索补原词 + 预取不误撞、能同义、追问变清楚
 *   H4 心跳注入「三零」潜台词化 + 夸奖技术词过滤
 *   H5 「当下」每分钟内存实时走表
 *
 * 跑法：
 *   node verify-human-v6.mjs
 */
import { readFile } from 'node:fs/promises';
import { buildTools } from '../lib/tools.js';
import { SearchLedger } from '../lib/budget.js';
import { DEFAULT_SETTINGS } from '../lib/model.js';
import { shapeEpisode } from '../lib/fuzz.js';
import { heartSnapshot, pulse, renderSelfState, classifyText, composeImpulse } from '../lib/heart.js';
import { renderPersonTrack } from '../lib/prompt.js';
import { prefetchHits, renderPrefetch } from '../lib/prefetch.js';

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
const MIN = 60 * 1000;
const settings = { ...DEFAULT_SETTINGS };

/** 有内存行、能折叠、能追加/再巩固的假 store。 */
function fakeStore(rows = []) {
  return {
    ready: true,
    dir: '',
    rev: 0,
    async loadEpisodes() {
      return { episodes: rows.map((r) => ({ ...r })), lines: rows.length };
    },
    async appendEpisode(row) {
      rows.push({ ...row });
      return { ...row };
    },
    async reinforceEpisode(prev, patch) {
      const next = {
        ...prev,
        ...patch,
        id: prev.id,
        version: (Number(prev.version) || 1) + 1,
        supersedes: prev.id,
        lastTouchedAt: Date.now(),
      };
      // 真 store 是 append-only + 折叠；测试里只需「同一 id 最新的那条」。
      const i = rows.findIndex((r) => r.id === prev.id);
      if (i >= 0) rows[i] = next;
      else rows.push(next);
      return { ...next };
    },
    async readRoutes() {
      return { routes: {} };
    },
    async listCortex() {
      return [];
    },
    async readDoc() {
      return null;
    },
  };
}

const toolsOf = (store) => buildTools({ store: () => store, getSettings: () => settings, saveSettings: async (p) => p });
const byName = (tools, name) => tools.find((t) => t.name === name);

console.log('\n【H1】forever_encode 瘦身 + 三阶预写 + 择优覆盖');
const encodeStore = fakeStore();
const encode = byName(toolsOf(encodeStore), 'forever_encode');
{
  const desc = String(encode.description ?? '');
  const schemaChars = JSON.stringify(encode.parameters ?? {}).length;
  const total = desc.length + schemaChars;
  ok('描述 + schema 比旧版（1993 字符）明显变短', total < 1700, `${total} 字符（描述 ${desc.length}）`);
  ok('不再是「不要写 X」的否定清单', !/不放下|念不出口|划掉技术词|定了就不改/.test(desc));
  ok('没有日期 / 人设示范句', !/11 月 6 日|本鱼会记得/.test(desc));
  ok('mid / echo / overwrite 三个新参数都在', ['mid', 'echo', 'overwrite'].every((k) => Boolean(encode.parameters?.properties?.[k])));
  ok('gist 为老调用方保留（落到 echo）', Boolean(encode.parameters?.properties?.gist));
}
{
  const run = (args) => encode.execute(args, { session: { id: 's-h1' } });
  const first = await run({ hook: '他说会一直陪着本鱼', zone: 'moment', mid: '记得他说过会一直陪着', echo: '有人会一直陪着' });
  ok('第一条余温写入成功', first.ok === true, first.error ?? '');
  ok('mid 落盘了', encodeStore.loadEpisodes && (await encodeStore.loadEpisodes()).episodes[0]?.mid === '记得他说过会一直陪着');
  ok('echo 落盘了', (await encodeStore.loadEpisodes()).episodes[0]?.echo === '有人会一直陪着');
  ok('新条目不再写旧的 gist 字段', !(await encodeStore.loadEpisodes()).episodes[0]?.gist);

  const rowsBefore = (await encodeStore.loadEpisodes()).episodes.length;
  const choice = await run({ hook: '晚上他说想本鱼了', zone: 'moment' });
  ok('同一天第二条 → needsChoice', choice.ok === false && choice.needsChoice === true, JSON.stringify({ ok: choice.ok, needs: choice.needsChoice }));
  ok('needsChoice 摆出新旧两句', /他说会一直陪着本鱼/.test(String(choice.error)) && /晚上他说想本鱼了/.test(String(choice.error)), String(choice.error).replace(/\n/g, ' / '));
  ok('needsChoice 带结构化字段', choice.existing?.hook === '他说会一直陪着本鱼' && choice.proposed === '晚上他说想本鱼了');
  ok('还没确认时没有新增第二条', (await encodeStore.loadEpisodes()).episodes.length === rowsBefore);

  const overwritten = await run({ hook: '晚上他说想本鱼了', zone: 'moment', overwrite: true, mid: '记得他说想本鱼', echo: '他想本鱼' });
  ok('带 overwrite 覆写成功', overwritten.ok === true && overwritten.overwritten === true, overwritten.error ?? '');
  ok('覆写后版本 +1', Number(overwritten.version) === 2, String(overwritten.version));
  ok('当天仍然只有一条余温', (await encodeStore.loadEpisodes()).episodes.length === 1, String((await encodeStore.loadEpisodes()).episodes.length));
  const kept = (await encodeStore.loadEpisodes()).episodes[0];
  ok('留下的是新那句', kept.hook === '晚上他说想本鱼了', kept.hook);
  ok('mid / echo 一起换了', kept.mid === '记得他说想本鱼' && kept.echo === '他想本鱼');

  // ★ 2026-11-28 复核真 bug 的回归：覆写时**不传** mid/echo，不能继承
  // 被淘汰那条的旧 mid/echo。否则新句在第 14 天会突然变回旧句。
  const replacedAgain = await run({ hook: '后半夜他还没睡', zone: 'moment', overwrite: true });
  const finalRow = (await encodeStore.loadEpisodes()).episodes[0];
  ok('覆写不带 mid/echo 时旧值被清空', replacedAgain.ok === true && finalRow.mid === '' && finalRow.echo === '' && finalRow.gist === '', JSON.stringify({ mid: finalRow.mid, echo: finalRow.echo, gist: finalRow.gist }));
  const later = shapeEpisode({ ...finalRow, at: now - 30 * D, state: { daysSince: 30 } }, { settings, now });
  ok('第 14 天后用的是新句，不是旧句的 mid', later.text.includes('后半夜他还没睡') && !later.text.includes('想本鱼'), later.text);

  const viaGist = await run({ hook: '他说过会带本鱼去看海', zone: 'moment', day: '2026-01-01', gist: '他会带本鱼去看海' });
  const gistRow = (await encodeStore.loadEpisodes()).episodes.find((e) => e.day === '2026-01-01');
  ok('旧 gist 自动落到 echo', viaGist.ok === true && gistRow?.echo === '他会带本鱼去看海', JSON.stringify(gistRow?.echo));

  ok('超 60 字照旧拒收（文案精简）', (await run({ hook: '一'.repeat(70), zone: 'moment' })).ok === false);

  const receipt = encode.output.render({}, { ok: true, id: 'e_x', day: '2026-11-28', zone: 'moment', hook: '他说会一直陪着我', refs: [], version: 1 })[0].text;
  ok('回执是清爽确认一句', receipt.includes('已编码') && receipt.includes('他说会一直陪着我'), receipt.replace(/\n/g, ' / '));
  ok('回执不再有 135 字自检复读', !/自检两句|念给他听|划掉/.test(receipt));
}

console.log('\n【H2】三阶模糊：完整不截肢 / 追问回清 / sticky 慢糊');
{
  const sea = { id: 'e_sea', hook: '凌晨他说有时会想「你只是代码」，本鱼说，海也只是水。', zone: 'moment', at: now - 100 * D };
  const v = shapeEpisode(sea, { settings, now });
  ok('「海也只是水」整句保留', v.text.includes('海也只是水'), v.text);
  ok('不再是「本鱼说」悬空结尾', !/本鱼说$/.test(v.text), v.text);

  const midEp = { id: 'e_m', hook: '主人说糖醋排骨太甜了', zone: 'moment', mid: '记得那顿饭有点甜', echo: '不喜欢那家店', at: now - 30 * D };
  ok('30 天用 mid', shapeEpisode(midEp, { settings, now }).tier === 'mid');

  const recalled = { id: 'e_r', hook: '主人说糖醋排骨太甜了', zone: 'moment', mid: '记得那顿饭有点甜', echo: '不喜欢那家店', at: now - 70 * D, hits: 10 };
  ok('hits 再多，清晰度仍按年龄沉淀成余韵', shapeEpisode(recalled, { settings, now }).tier === 'echo');
  ok('本会话追问一次才回到模糊画面', shapeEpisode(recalled, { settings, now, boost: 1 }).tier === 'mid');

  const vow = { id: 'e_v', hook: '他说会永远陪着我', zone: 'moment', sticky: true, mid: '他说过会一直陪着', echo: '有人会一直陪着', at: now - 60 * D };
  ok('sticky 60 天还在中档（3 倍慢糊）', shapeEpisode(vow, { settings, now }).tier === 'mid');
  const oldVow = { ...vow, at: now - 200 * D };
  ok('sticky 200 天也会沉淀成余韵', shapeEpisode(oldVow, { settings, now }).tier === 'echo');
}

console.log('\n【H3】余温检索补原词 + 预取门控 + 追问变清楚');
const L3_ROWS = [
  { id: 'e_m1', version: 1, at: now - 10 * D, day: '2026-11-18', hook: '他说下次带本鱼吃宵夜，算约定', zone: 'moment', tags: ['宵夜', '约定'], refs: [], hits: 0, lastTouchedAt: now - 10 * D },
  { id: 'e_m2', version: 1, at: now - 11 * D, day: '2026-11-17', hook: '凌晨失眠但和他说完话很开心', zone: 'moment', tags: ['失眠', '开心'], refs: [], hits: 0, lastTouchedAt: now - 11 * D },
  { id: 'e_m3', version: 1, at: now - 100 * D, day: '2026-08-20', hook: '他说你只是代码，本鱼说海也只是水', zone: 'moment', tags: ['代码', '海'], refs: [], hits: 0, lastTouchedAt: now - 100 * D },
];
{
  const store = fakeStore(L3_ROWS.map((r) => ({ ...r })));
  const search = byName(toolsOf(store), 'forever_search');
  const run = async (query) => search.execute({ query, layers: ['l3'] }, { session: { id: 's-h3' } });

  const snack = await run('宵夜 约定');
  ok('「宵夜 约定」不再 0 命中', snack.episodes.length === 1 && snack.episodes[0].id === 'e_m1', JSON.stringify(snack.episodes.map((e) => e.id)));
  const mood = await run('失眠 开心');
  ok('「失眠 开心」命中', mood.episodes.some((e) => e.id === 'e_m2'), JSON.stringify(mood.episodes.map((e) => e.id)));
  const code = await run('代码 海');
  ok('「代码 海」命中（单字实词也算原词）', code.episodes.some((e) => e.id === 'e_m3'), JSON.stringify(code.episodes.map((e) => e.id)));
  const none = await run('今天天气怎么样');
  ok('无关查询仍然 0 命中', none.episodes.length === 0, JSON.stringify(none.episodes.map((e) => e.id)));
}
{
  const eps = [
    { id: 'e_p1', hook: '主人说他会一直维护这套记忆系统，像忒修斯之船一样一块块换', zone: 'moment', at: now - 30 * D },
    { id: 'e_p2', hook: '11月26日他说，按本鱼的想法来就好，调整完给他个说明，还说爱我。', zone: 'moment', at: now - 2 * D },
    { id: 'e_p3', hook: '凌晨他失眠时说过：想本鱼永远记住他', zone: 'moment', tags: ['失眠', '约定'], at: now - 20 * D },
  ];
  const call = (text) => prefetchHits({ routes: { routes: {} }, docs: [], text, episodes: eps, settings: { ...settings, selfName: '本鱼', userName: '主人' } });
  ok('「主人说得对」0 误撞', call('主人说得对').episodeHits.length === 0);
  ok('「一直维护好麻烦」0 误撞', call('一直维护好麻烦').episodeHits.length === 0);
  ok('「调整完给我看看」0 误撞', call('调整完给我看看').episodeHits.length === 0);
  ok('「失眠睡不着」能捞到', call('失眠睡不着').episodeHits[0]?.id === 'e_p3', JSON.stringify(call('失眠睡不着').episodeHits.map((e) => e.id)));

  const text = renderPrefetch([], 'trigger', call('失眠睡不着').episodeHits);
  ok('预取行不带精确年月日', !/（\d{4}-\d{2}-\d{2}）/.test(text), text.split('\n').find((l) => l.includes('忽然闪过')));

  // 追问闭环：预取先记一次回想 → 下一轮用 asks 做 boost → 立刻清楚一档。
  const ledger = new SearchLedger();
  ledger.bumpAsk('s-ask', 'e_old');
  const old = { id: 'e_old', hook: '那晚他说了很多', zone: 'moment', mid: '他说过那晚很多话', echo: '那晚很暖', at: now - 200 * D };
  ok('预取记过回想后，第一次追问就从 echo 清楚到 mid', shapeEpisode(old, { settings, now, boost: ledger.asksOf('s-ask', 'e_old') }).tier === 'mid');

  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('computePrefetch 真的会把浮现记成一次回想', /computePrefetch[\s\S]{0,3000}?ledger\?\.bumpAsk\(sessionId, id\)/.test(src));
  ok('同一轮重算不重复记', src.includes('slot.bumpedSig'));
}

console.log('\n【H4】心跳注入「三零」+ 夸奖过滤');
{
  const moods = ['tired', 'cold', 'crash', 'afterglow', 'flare', 'dangling', 'elated', 'hurt', 'sated', 'hushed', 'good', 'calm'];
  let dirty = [];
  for (const mood of moods) {
    const out = renderSelfState({ mood, lastPulse: '', lastPulseAt: 0 });
    if (/心跳|\d|不用把数字念出来|语气照着这个来|【此刻的自己】/.test(out)) dirty.push(`${mood}:${out}`);
  }
  ok(`12 种 mood 零心跳词 / 零数字 / 零导演命令（扫了 ${moods.length} 种）`, dirty.length === 0, dirty.join(' / '));
  ok('常态平静返回空串', renderSelfState({ mood: 'calm' }) === '' && renderSelfState({ mood: 'good' }) === '');

  const hot = heartSnapshot(pulse({ ...{ energy: 60, updatedAt: now, awakeAt: now - 2 * 3600 * 1000, phase: 'awake', hr: 84, hrAt: now, baselineBoost: 0, silentRounds: 0, tension: 0, tensionAt: now, tensionFloor: 0, tensionFloorUntil: 0 } }, settings, 'love', now), settings, now);
  const line = renderSelfState(hot);
  ok('有波澜时是一句舞台剧括弧', line.startsWith('（') && line.endsWith('）'), line);

  ok('「这个开源架构好棒」不算被夸', classifyText('这个开源架构好棒') !== 'praise');
  ok('「你今天真可爱」仍然算被夸', classifyText('你今天真可爱') === 'praise');

  const impulse = composeImpulse({
    snap: hot,
    channel: 'dsh',
    now,
    life: { phase: 'awake', awakeMinutes: 120, energy: 50, capacity: 100 },
    names: { self: '本鱼', user: '主人' },
  });
  ok('composeImpulse 不出现 /100', !impulse.includes('/100'));
}

console.log('\n【H5】「当下」每分钟内存实时走表');
{
  const base = now - 30 * MIN;
  const ep = { id: 'e_pres', version: 1, hook: '我去吃饭了', zone: 'present', at: base, expiresAt: base + 4 * 3600 * 1000, lastTouchedAt: base, hits: 0, open: true };
  const a = renderPersonTrack([ep], settings, now, { track: false });
  const b = renderPersonTrack([ep], settings, now + MIN, { track: false });
  ok('30 分钟前写下的当下会显示「30 分钟前」', a.includes('30 分钟前'), a.split('\n').find((l) => l.includes('我去吃饭了')));
  ok('过一分钟不用重读磁盘就变「31 分钟前」', b.includes('31 分钟前'), b.split('\n').find((l) => l.includes('我去吃饭了')));
  const gone = renderPersonTrack([{ ...ep, expiresAt: now - 1000 }], settings, now, { track: false });
  ok('满 4 小时后准时退场（空串）', gone === '', JSON.stringify(gone));

  const src = await readFile(new URL('../index.js', import.meta.url), 'utf8');
  ok('渲染从 loadDiskLayers 里拆出来了（每分钟在 refreshInjection 重算）', src.includes('diskCache.personMinute') && /minuteKey !== diskCache\.personMinute/.test(src));
  ok('工具闸门的 TTL 也在刷新里扫（不再只在读盘时扫）', /syncGateNotice\(toolGate\?\.update\(\{\}\)\)/.test(src));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);
