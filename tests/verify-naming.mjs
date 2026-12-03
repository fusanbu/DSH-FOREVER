/**
 * 「分页命名风格」验收（2026-12-01 主人要的两套门牌）。
 *
 * 只查静态证据，不跑浏览器 —— 和 verify-client-api.mjs 同一个路子。
 *
 * 钉五件事：
 *   1. 门牌有两套：神经学（TABS 那套字）+ 大白话（NAMING_PLAIN）；
 *   2. 九个页签两套都给全了，缺一个就退回神经学，不会露 id；
 *   3. 导航渲染走 tabLabelOf，不再直接吃 t.label（否则切了不生效）；
 *   4. 偏好只存本机 localStorage，默认神经学；
 *   5. **页内行话没被多改** —— 2026-12-01 主人又定了：页头的大标题跟门牌对齐
 *      （l1 →「反射」、health →「免疫」），但注入给模型的 `# 契约（…）`、
 *      正文说明、卡片标题这些行话照旧。
 *
 * 用法：node verify-naming.mjs
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const src = fs.readFileSync(join(here, 'client.js'), 'utf8')

let fail = 0
const ok = (cond, name, detail = '') => {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    fail += 1
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 取一段源码：从 anchor 起，到下一个 anchor 之前。 */
const between = (startAnchor, endAnchor) => {
  const a = src.indexOf(startAnchor)
  if (a < 0) return ''
  const b = src.indexOf(endAnchor, a + startAnchor.length)
  return b < 0 ? src.slice(a) : src.slice(a, b)
}

console.log('分页命名风格验收\n')

// ── 1. 两套门牌都在 ──
const tabsDecl = between('const TABS = [', '];')
ok(tabsDecl.length > 0, 'TABS 存在')
ok(src.includes('const NAMING_PLAIN = {'), 'NAMING_PLAIN 存在')
ok(src.includes("const NAMING_STYLES = ["), 'NAMING_STYLES 存在')
ok(src.includes("'款式 1 · 神经学'") && src.includes("'款式 2 · 大白话'"), '两套款式的名字对')

// ── 2. 九个页签两套都给全 ──
const IDS = ['beat', 'l0', 'l1', 'l2', 'l3', 'l4', 'health', 'inbox', 'items']
const plainBlock = between('const NAMING_PLAIN = {', '};')
const missingPlain = IDS.filter((id) => !new RegExp(`\\b${id}:\\s*'[^']+'`).test(plainBlock))
ok(missingPlain.length === 0, '大白话覆盖全部 9 个页签', missingPlain.join(', '))

const missingNeuro = IDS.filter((id) => !new RegExp(`id:\\s*'${id}'\\s*,\\s*label:\\s*'[^']+'`).test(tabsDecl))
ok(missingNeuro.length === 0, '神经学覆盖全部 9 个页签', missingNeuro.join(', '))

// 神经学那套的改名（反射 / 免疫）确实落到 TABS 上了
ok(/id:\s*'l1'[^}]*label:\s*'反射'/.test(tabsDecl), "TABS 里 l1 是「反射」")
ok(/id:\s*'health'[^}]*label:\s*'免疫'/.test(tabsDecl), "TABS 里 health 是「免疫」")

// ── 3. 渲染真的走 lookup ──
ok(src.includes('const tabLabelOf = (style, tabDef) =>'), 'tabLabelOf 存在')
const navBlock = between("className: 'MM_nav'", '// 外观与主题')
ok(navBlock.includes('tabLabelOf(naming, t)'), '导航渲染走 tabLabelOf(naming, t)')
ok(!/^\s*t\.label,\s*$/m.test(navBlock), '导航里不再直接吃 t.label')

// ── 4. 偏好只存本机，默认神经学 ──
ok(src.includes("const NAMING_KEY = 'dsh-forever.naming'"), 'localStorage 键名固定')
ok(/getItem\(NAMING_KEY\)\s*===\s*'plain'\s*\?\s*'plain'\s*:\s*'neuro'/.test(src), '读偏好默认 neuro')
ok(/const next = id === 'plain' \? 'plain' : 'neuro'/.test(src), '写偏好只认两值')

// ── 5. 抽屉里有这一组，且只换门牌 ──
const drawerBlock = between('function SettingsDrawer(', 'function ForeverPanel(')
ok(drawerBlock.includes("'分页命名风格'"), '抽屉里有「分页命名风格」')
ok(drawerBlock.includes('onNaming(s.id)'), '抽屉里能点着切')
ok(drawerBlock.includes('tabLabelOf(s.id, t)'), '抽屉里的预览也是现算的')
ok(
  drawerBlock.indexOf("'可选皮肤'") < drawerBlock.indexOf("'分页命名风格'"),
  '位置在「可选皮肤」后面',
)

// 页头大标题跟门牌对齐（2026-12-01 主人定），但注入和正文那套行话一个字都没动
ok(src.includes("title: '反射'"), '页头是「反射」（与门牌一致）')
ok(src.includes("title: '免疫'"), '页头是「免疫」（与门牌一致）')
ok(src.includes("title: '海马体'"), '页头还是「海马体」')
ok(!src.includes("title: '契约'"), '页头不再写「契约」（那是注入那层的行话）')
ok(src.includes('# 契约（'), '注入给模型的仍是「# 契约（…）」')
ok(!src.includes("tag: 'HEALTH'"), '页头的英文标签统一成 MODULE')

// 命名表只该被 lookup 和抽屉预览读 —— 别处再抄一份就迟早两边不一样
const namingReads = (src.match(/NAMING_PLAIN\[/g) ?? []).length
ok(namingReads === 1, 'NAMING_PLAIN 只在一个地方被查（tabLabelOf）', `出现 ${namingReads} 次`)

// ── 6. 真跑一遍：把命名那几行的源码抠出来执行，验行为不是验字面 ──
const START = 'const NAMING_PLAIN = {'
const END = '|| tabDef.label;'
const from = src.indexOf(START)
const to = src.indexOf(END, from)
const code = from >= 0 && to >= 0 ? src.slice(from, to + END.length) : ''
ok(code.length > 0, '能抠出命名逻辑源码')

let mod = null
try {
  mod = new Function('localStorage', `${code}\nreturn { tabLabelOf, readNaming, NAMING_PLAIN };`)({
    getItem: () => null,
  })
} catch (err) {
  ok(false, '命名逻辑能独立执行', String(err?.message ?? err))
}

if (mod) {
  const { tabLabelOf, readNaming, NAMING_PLAIN: plain } = mod
  ok(readNaming() === 'neuro', '没存过偏好时是款式 1')
  const plainReader = new Function('localStorage', `${code}\nreturn readNaming();`)(
    { getItem: () => 'plain' },
  )
  ok(plainReader === 'plain', '存过 plain 就读 plain')

  ok(tabLabelOf('neuro', { id: 'l1', label: '反射' }) === '反射', '神经学读 TABS 原字')
  ok(tabLabelOf('plain', { id: 'l1', label: '反射' }) === '行为规则', '大白话换到 l1')
  ok(tabLabelOf('plain', { id: 'l4', label: '皮层' }) === '知识库', '大白话换到 l4')
  ok(tabLabelOf('plain', { id: 'nope', label: '原名' }) === '原名', '没登记的 id 退回原名')
  ok(tabLabelOf('bogus', { id: 'l4', label: '皮层' }) === '皮层', '没登记的款式退回原名')

  const names = Object.values(plain)
  ok(names.every((n) => typeof n === 'string' && n.length > 0), '大白话没有空名字')
  ok(new Set(names).size === names.length, '大白话九个名字互不重复')
}

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项未通过`}`)
process.exit(fail === 0 ? 0 : 1)
