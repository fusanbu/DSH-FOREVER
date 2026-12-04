/**
 * 说明书和代码对得上：#28 的回归钉子。
 *   node verify-docs.mjs
 *
 * 说明书最怕的不是「写得少」，是「写得像真的」——它和代码长得一样，
 * 但半年后没人知道哪边对。所以这里两边一起读：
 *   · 文档里必须提到的现行口径；
 *   · 代码里必须真的还是那个数（0.45 / 0.50 / 6000 / 1000 / 20 份备份 …）；
 *   · 已经淘汰的说法不许再出现（按天轮换、最近 5 篇常驻、任何 type="password"）。
 */
import { readFile, readdir } from 'node:fs/promises';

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

const ROOT_URL = new URL('../', import.meta.url);
const read = (p) => readFile(new URL(p, ROOT_URL), 'utf8');
const moduleEntries = (await readdir(new URL('./docs/modules/', ROOT_URL), { withFileTypes: true }))
  .sort((a, b) => a.name.localeCompare(b.name));
const modulePaths = moduleEntries.flatMap((e) => {
  if (e.isFile() && e.name.endsWith('.md')) return [`./docs/modules/${e.name}`];
  if (e.isDirectory()) return [`./docs/modules/${e.name}/README.md`];
  return [];
});
const moduleTexts = await Promise.all(modulePaths.map((p) => read(p)));
const readme = [await read('./README.md'), ...moduleTexts].join('\n\n');
const vector = await read('./VECTOR.md');
const client = await read('./client.js');
const tools = await read('./lib/tools.js');
const store = await read('./lib/store.js');
const vectorIndex = await read('./lib/vector-index.js');
const vectorLocal = await read('./lib/vector-local.js');
const prompt = await read('./lib/prompt.js');
const fuzz = await read('./lib/fuzz.js');
const heart = await read('./lib/heart.js');

console.log('\n【1】README：现行口径都写进去了');
{
  ok('L2 讲的是「分类门牌」而不是词表', readme.includes('分类门牌'));
  ok('写明了本地全量触发词预取', readme.includes('prefetch.js') && readme.includes('撞全量触发词'));
  // 「按天轮换」只在**说明它已经不存在**的那句话里可以出现。
  const staleRotation = readme
    .split(/\r?\n/)
    .filter((l) => l.includes('按天轮换') && !l.includes('不再有') && !l.includes('淘汰'));
  ok('不再把「按天轮换」当现行规则', staleRotation.length === 0, staleRotation.join(' / '));
  ok('不再说「最近更新的 5 篇固定常驻」', !readme.includes('最近更新的 5 篇'));

  ok('L3 写明两区', readme.includes('当下 `present`') && readme.includes('余温 `moment`'));
  ok('写明了当下 4 小时 + 最多 2 条进注入', readme.includes('4 小时') && readme.includes('最多 2 条'));
  ok('写明了余温不注入、会渐进模糊', readme.includes('不注入') && readme.includes('渐进变模糊'));
  ok('模糊写成三阶（不再说四档）', readme.includes('三阶') && readme.includes('模糊画面') && readme.includes('只剩余韵'));
  ok('写明了三阶的字段与天数', readme.includes('`exact`') && readme.includes('`mid`') && readme.includes('`echo`') && readme.includes('0~14 天 / 14~60 天 / 60 天+'));
  ok('写明了当天择优覆盖（overwrite）', readme.includes('overwrite') && readme.includes('一天最多一条'));
  ok('写明了 sticky 慢速变糊', readme.includes('sticky') && readme.includes('3 倍慢速'));
  ok('当下写明每分钟内存走表', readme.includes('每分钟从内存重算'));

  ok('心情写明两条轴', readme.includes('快轴') && readme.includes('慢轴'));
  ok('写明了 2 小时半衰期', readme.includes('2 小时半衰期'));
  ok('写明了 2.5 天渗透', readme.includes('2.5 天'));
  ok('指向了 docs/心率与心情.md', readme.includes('docs/心率与心情.md'));

  // 心跳注入：README 讲的是现行的「舞台剧潜台词」，不是旧的仪表盘播报。
  ok('心跳写明舞台剧括弧潜台词', readme.includes('舞台剧') && readme.includes('潜台词'));
  ok('写明常态 0 字符注入', readme.includes('常态 0 字符') || readme.includes('一个字都不注入'));
  ok('不再教模型「不用把数字念出来」', !readme.includes('不用把数字念出来'));

  ok('写明了 QQ 从不收密码', readme.includes('QQ 从不收密码'));
  ok('写明了没有 type="password"', readme.includes('type="password"'));
  ok('说明了唯一遮字符的是向量 API Key', readme.includes('vectorApiKey'));
}

console.log('\n【2】README：工具表与代码里的 10 个工具对得上');
{
  const names = [...tools.matchAll(/name: '(memo_[a-z]+)'/g)].map((m) => m[1]);
  const unique = [...new Set(names)];
  ok('tools.js 里正好 10 个 memo_* 工具', unique.length === 10, unique.join(', '));
  const missing = unique.filter((n) => !readme.includes(`\`${n}\``));
  ok('每一个都在 README 的工具表里', missing.length === 0, missing.join(', ') || '全都在');
}

console.log('\n【3】VECTOR：门槛 / 截断 / 模型切换 / 进程生命周期');
{
  ok('写明了 L4 门槛 0.45', /0\.45/.test(vector) && vector.includes('MIN_SCORE'));
  ok('写明了 L3 门槛 0.50', /0\.50/.test(vector));
  ok('写明了 6000 / 1000 两个截断上限', vector.includes('6000') && vector.includes('1000'));
  ok('写明了换模型自动整库重建', vector.includes('自动整库重建') && vector.includes('manifest'));
  ok('写明了进程随开关 / 卸载停掉', vector.includes('stopLocalServer') && vector.includes('卸载'));

  // 代码这边必须还是这些数，否则文档就是在撒谎
  ok('代码里 L4 门槛仍是 0.45', /l4:\s*0\.45/.test(vectorIndex));
  ok('代码里 L3 门槛仍是 0.5', /l3:\s*0\.5/.test(vectorIndex));
  ok('代码里 L4 文本上限仍是 6000 字符', /clipText\([^)]*6000\)/.test(vectorIndex));
  ok('代码里 L3 文本上限仍是 1000 字符', /clipText\([^)]*1000\)/.test(vectorIndex));
  ok('代码里换模型会先清空索引', /modelChanged[\s\S]{0,400}clearIndex/.test(vectorIndex));
  ok('代码里真的导出了 stopLocalServer', /export async function stopLocalServer/.test(vectorLocal));
}

console.log('\n【4】代码不再允许任何密码框');
{
  const code = client
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  ok('没有 type: password', !/type:\s*'password'/.test(code));
  ok('向量 API Key 用普通文本框 + CSS 圆点', /WebkitTextSecurity/.test(code));
}

console.log('\n【5】文档承诺的实现细节仍然存在');
{
  ok('备份保留 20 份（README 说「只留最近 20 份」）', /const KEEP = 20;/.test(store));
  ok('README 提到的 prefetch 文件真的在', (await readdir(new URL('./lib/', ROOT_URL))).includes('prefetch.js'));
  const rootVerify = (await readdir(ROOT_URL)).filter((f) => /^verify-.*\.mjs$/.test(f));
  ok('根目录不散落 verify-*.mjs（统一收在 tests/）', rootVerify.length === 0, rootVerify.join(', '));
  ok('L2 门牌渲染函数仍是 renderRoutes', /export function renderRoutes/.test(prompt));
  ok('当下注入的条数上限来自 zones.js', (await read('./lib/zones.js')).includes('ZONE_LIMITS'));
}

console.log('\n【6】第 6 批的新口径在代码里真的落地了');
{
  ok('fuzz.js 的三阶是 exact / mid / echo', /key: 'exact'/.test(fuzz) && /key: 'mid'/.test(fuzz) && /key: 'echo'/.test(fuzz));
  ok('fuzz.js 的三档线是 0 / 14 / 60', /days: 0/.test(fuzz) && /days: 14/.test(fuzz) && /days: 60/.test(fuzz));
  ok('sticky 不补「记不清了」那句', /effDays >= 180 && ep\?\.sticky !== true/.test(fuzz));
  ok('fuzz.js 已没有按逗号删分句的 chainFuzz', !/export function chainFuzz/.test(fuzz));
  ok('sticky 走 3 倍慢糊而不是短路', /stickyMul = ep\?\.sticky === true \? 3 : 1/.test(fuzz));
  ok('memo_encode 有当天择优覆盖', /needsChoice: true/.test(tools) && /overwrite !== true/.test(tools));
  ok('新条目的 mid / echo 会落盘', /mid: String\(ep\.mid \?\? ''\)/.test(store) && /echo: String\(ep\.echo \?\? ''\)/.test(store));
  ok('renderSelfState 里没有「心跳」二字', !/export function renderSelfState[\s\S]{0,900}?心跳/.test(heart));
  ok('renderSelfState 里没有「不用把数字念出来」', !/不用把数字念出来/.test(heart));
  ok('夸奖识别有技术宾语降级', /TECH_OBJECT_RE/.test(heart) && /praiseHit/.test(heart));
  ok('lifeLineOf 常态返回空串', /常态：一个字都不说/.test((await read('./index.js'))));
}

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail === 0 ? 0 : 1);