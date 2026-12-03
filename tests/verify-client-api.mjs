/**
 * client.js 「HTTP 收口 + 分区目录」验收。
 *
 * 只查静态证据，不跑浏览器：这一层是渲染代码，跑不起来才是常态。
 *
 * 用法：node verify-client-api.mjs
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const src = fs.readFileSync(join(here, 'client.js'), 'utf8')
const lines = src.split('\n')

let fail = 0
const ok = (cond, name, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    fail += 1
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const slice = (needle, len) => {
  const i = src.indexOf(needle)
  return i < 0 ? '' : src.slice(i, i + len)
}
/** 从某个锚点之后再找 needle —— 同名函数（比如每个面板都有 load）不能取第一个。 */
const sliceAfter = (anchor, needle, len) => {
  const a = src.indexOf(anchor)
  if (a < 0) return ''
  const i = src.indexOf(needle, a)
  return i < 0 ? '' : src.slice(i, i + len)
}
const lineOf = (needle) => {
  const i = src.indexOf(needle)
  return i < 0 ? -1 : src.slice(0, i).split('\n').length
}

console.log('client.js 验收\n')

// ── 1. 裸 fetch 只剩两处：call() 与 qqCall() 各自的内部实现 ──────────
console.log('1) HTTP 封装的边界')
const fetchHits = []
for (let i = 0; i < lines.length; i += 1) if (lines[i].includes('fetch(')) fetchHits.push(i + 1)
ok(fetchHits.length === 2, `裸 fetch 只剩 2 处（现 ${fetchHits.length}）`, fetchHits.join(', '))

const callDecl = lineOf('async function call(')
const qqDecl = lineOf('async function qqCall(')
const near = (line, decl) => decl > 0 && line >= decl && line - decl <= 30
ok(near(fetchHits[0], callDecl), 'call() 保留自己的 fetch')
ok(near(fetchHits[1], qqDecl), 'qqCall() 保留自己的 fetch（第二封装，故意不合并）')
ok(src.includes('async function qqCall('), 'qqCall 还在')
ok(/return \{ ok: false, error: String\(err\?\.message \?\? err\) \}/.test(src), 'qqCall 仍然永不抛（返回 {ok,error}）')

// ── 2. 五个业务点位都走 call ─────────────────────────────────────────
console.log('\n2) 五处业务点位')
// DraftPane 里也有一个 load；ForeverPanel 那个名字一样，取错了会假通过。
const draftLoad = sliceAfter('const [proposals, setProposals]', 'const load = React.useCallback(async () => {', 1200)
ok(draftLoad.includes('Promise.allSettled(['), '草稿箱 load 用 allSettled（半坏不拖成全坏）')
ok(!draftLoad.includes('fetch('), '草稿箱 load 里没有裸 fetch')
ok(draftLoad.includes('call(`${API.inbox}?limit=50`)'), '草稿箱那一路走 call')
ok(draftLoad.includes('call(`${API.proposals}?status=pending&limit=50`)'), '提案那一路走 call')

const drop = slice('const drop = React.useCallback(async (id) => {', 700)
ok(drop.includes('await call(`${API.inbox}/mark`'), 'drop 走 call（4xx/5xx 现在会真的抛）')

const settle = slice('const settle = React.useCallback(async (id, verdict) => {', 1100)
ok(settle.includes('await call(`${API.proposals}/${verdict}`'), 'settle 走 call')
ok(/catch \(err\)[\s\S]{0,200}?await load\(\)/.test(settle), 'settle 失败后也刷新列表（stale 标记要跟上）')

const captureTo = slice('const captureTo = React.useCallback(async (intent) => {', 800)
ok(captureTo.includes('await call(API.inbox'), 'captureTo 走 call')

// 切片给宽一点：2026-11-26 #23 之后这段多了「turnClosed 才停 / 降频 / 5 分钟兜底」，
// 但「call 抛错由链尾 catch 接」这条判据没变。
const activity = slice('call(`${ACTIVITY}?${qs.toString()}`)', 2200)
ok(activity.includes('.catch('), 'activity 轮询保留了链尾 catch（call 抛错由它接）')
ok(!activity.includes('d?.ok'), 'activity 不再自己判 ok（call 已经把失败变成异常）')
ok(!activity.includes('r.json()'), 'activity 不再自己解 JSON')

// ── 3. 目录与分区编号一一对应 ────────────────────────────────────────
console.log('\n3) 分区目录')
// 2026-12-01：这里以前写死「正好 17 个」，而目录本身也在成长（两套白质皮肤就是
// 那次被补进 §11/§12 的）。写死数字只会把「加一节」变成「改测试」——
// 现在改成从目录**反推**应有的编号：目录列出几个、正文就几个，且两边都从 1 连续。
const head = lines.slice(0, 100).join('\n')
const headLines = lines.slice(0, 100)
const tocNums = headLines
  .map((l) => l.match(/^\s*\*\s+§(\d+)\s/))
  .filter(Boolean)
  .map((m) => Number(m[1]))
ok(tocNums.length > 0, `目录里有编号条目（现 ${tocNums.length} 个）`)
ok(tocNums.every((v, i) => v === i + 1), '目录编号从 1 起连续', tocNums.join(','))

const bodyHits = lines
  .map((line, i) => ({ line, no: i + 1 }))
  .filter((x) => /^\s{4}\/\/ ── §\d+ /.test(x.line))
const nums = bodyHits.map((x) => Number(x.line.match(/§(\d+)/)[1]))
ok(nums.every((v, i) => v === i + 1), '正文 § 编号连续递增', nums.join(','))
ok(
  nums.length === tocNums.length,
  `正文顶层分区数 = 目录条目数（目录 ${tocNums.length} / 正文 ${nums.length}）`,
  bodyHits.map((x) => x.no).join(', '),
)

// 页签速查：TABS 的 9 个 id 都得在目录里出现
const tabs = ['beat', 'l0', 'l1', 'l2', 'l3', 'l4', 'inbox', 'items', 'health']
const missing = tabs.filter((id) => !head.includes(` ${id} `))
ok(missing.length === 0, '页签速查覆盖 TABS 全部 9 项', missing.join(', '))

// 页签说明不能飘：每个页签指向的组件得真的存在
const paneOf = {
  beat: 'function BeatPane',
  l0: 'function GenomePane',
  l1: 'function ContractPane',
  l2: 'function RoutePane',
  l3: 'function EpisodePane',
  l4: 'function CortexPane',
  inbox: 'function DraftPane',
  items: 'function ItemsPane',
  health: 'function HealthPane',
}
const gone = Object.entries(paneOf).filter(([, decl]) => !src.includes(decl)).map(([id]) => id)
ok(gone.length === 0, '目录里的组件名都真实存在', gone.join(', '))

console.log('')
if (fail === 0) console.log('全部通过。')
else console.log(`${fail} 项没过。`)
process.exit(fail === 0 ? 0 : 1)