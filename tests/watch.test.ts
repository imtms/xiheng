import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { initial, monitor, presets, stateSchema } from '../src/screener/portfolio.js'
import { alerts } from '../src/screener/bark.js'
import { applyChecks, changeSchema, requestSchema, reviewPrompt } from '../src/screener/watch-service.js'
import {
  findingText,
  observeMetrics,
  observation,
  today,
  plusDays,
  ruleSchema,
  type Entry,
} from '../src/screener/watch.js'

const url = 'https://example.org/10-q'
const date = today()
const urls = new Set([url])
const rule = ruleSchema.parse({
  name: '季度营业利润率',
  priority: 'P2',
  kind: 'number',
  threshold: 18.125,
  op: 'lte',
  unit: '%',
  action: '核实提价能力',
  thesis: '毛利能覆盖成本压力',
  auto_metric: null,
  days: 30,
})
const make = (): Entry => ({ id: 'LII-custom', rule: { ...rule }, paused: false, history: [] })
const result = {
  id: 'LII-custom',
  date,
  published: date,
  url,
  unit: '%',
  value: 18.125,
  note: '分部披露',
  verdict: 'clear' as const,
  evidence: 'latest_period' as const,
}

test('numeric decisions use local thresholds, reject missing, duplicate, stale or mismatched evidence', () => {
  const entry = make()
  assert.equal(observation(entry).status, '待核实')
  assert.equal(applyChecks([entry], [result], urls), 0)
  assert.equal(observation(entry).status, '已触发')
  assert.equal(observation(entry).due, plusDays(date, 30))
  for (const bad of [
    [],
    [result, result],
    [{ ...result, id: 'CB' }],
    [{ ...result, url: url + '?other' }],
    [{ ...result, unit: 'x' }],
    [{ ...result, url: 'javascript:fake' }],
    [{ ...result, date: plusDays(date, -1) }],
    [{ ...result, published: plusDays(date, 1) }],
    [{ ...result, date: plusDays(date, -200), published: plusDays(date, -100) }],
    [{ ...result, value: null }],
  ]) {
    assert.equal(applyChecks([entry], bad, urls), 1)
    assert.equal(observation(entry).status, '待核实')
    assert.equal(observation(entry).valid?.value, 18.125)
  }
  applyChecks([entry], [{ ...result, value: 18.126, verdict: 'hit' }], urls)
  assert.equal(observation(entry).status, '未触发')
  entry.history[0].checked = plusDays(date, -30)
  assert.equal(observation(entry).status, '已到期')
})
test('event claims need searched sources and an explicit verdict, unknown never clears a hit', () => {
  const e = make()
  e.rule.kind = 'event'
  const event = { ...result, evidence: 'event' as const, verdict: 'hit' as const, value: null }
  applyChecks([e], [event], new Set())
  assert.equal(observation(e).status, '待核实')
  applyChecks([e], [event], urls)
  assert.equal(observation(e).status, '已触发')
  applyChecks([e], [{ ...event, verdict: 'unknown' }], urls)
  assert.equal(observation(e).status, '待核实')
  assert.equal(observation(e).valid?.hit, true)
  e.paused = true
  assert.equal(observation(e).status, '已暂停')
})
test('demotion freezes private observations, promotion restores them even without quotes and deduplicates alerts', () => {
  const s = initial(),
    t = presets.find((t) => t.symbol === 'LII')!
  const e = make()
  const book = { entries: [e], ideas: [] }
  e.rule.auto_metric = 'opm_pct'
  observeMetrics(book, { opm_pct: 18 }, date, '财报', 'SEC')
  s.watches = { LII: book }
  s.custom = [{ ...t, review_status: 'draft', sentinels: [] }]
  const draft = monitor(stateSchema.parse(s))
  assert.ok(draft.researchSymbols.includes('LII'))
  assert.ok(!draft.watchTargets.some((r) => r.symbol === 'LII'))
  assert.ok(!draft.observations.some((r) => r.symbol === 'LII'))
  assert.ok(!draft.sentinels.some((r) => r.symbol === 'LII'))
  s.custom = []
  const restored = monitor(s)
  assert.ok(restored.watchTargets.some((r) => r.symbol === 'LII'))
  assert.equal(restored.observations.find((r) => r.symbol === 'LII')?.status, '已触发')
  const first = alerts(restored, false, { gates: {}, sentinels: {}, ah_winners: {} })
  assert.ok(first.alerts.some((a) => a.body.includes('季度营业利润率')))
  observeMetrics(book, { opm_pct: null }, date, '财报', '缺失')
  const uncertain = alerts(monitor(s), false, first.next)
  assert.equal(uncertain.next.sentinels[e.id], true)
  observeMetrics(book, { opm_pct: 17 }, date, '财报', 'SEC')
  assert.equal(alerts(monitor(s), false, uncertain.next).alerts.length, 0)
  e.paused = true
  observeMetrics(book, { opm_pct: 33 }, date, '财报', 'SEC')
  assert.equal(e.history[0].value, 17)
  assert.ok(!monitor(s).sentinels.some((r) => r.symbol === 'LII'))
})
test('private watch requests reject client verdicts, invalid units, arbitrary model and unconfirmed AI', () => {
  const version = 'a'.repeat(64)
  for (const edit of [
    { ...rule, days: 0 },
    { ...rule, auto_metric: 'pe' },
    { ...rule, name: ' ' },
    { ...rule, hit: true },
  ]) {
    assert.throws(() => changeSchema.parse({ version, action: 'save', items: [{ rule: edit }] }))
  }
  assert.throws(() => requestSchema.parse({ version, action: 'suggest' }))
  assert.throws(() => requestSchema.parse({ version, action: 'check', confirmed: true, model: 'other' }))
})

test('a 30-day reminder accepts the latest half-year report and expires at the data limit', () => {
  const e = make()
  const interim = { ...result, date: plusDays(date, -180), published: plusDays(date, -120) }
  assert.equal(applyChecks([e], [interim], urls), 0)
  assert.equal(observation(e).status, '已触发')
  assert.equal(observation(e).due, plusDays(date, 6))
  assert.equal(e.history[0].model, 'gpt-6.3-astra')
  assert.equal(e.history[0].published, interim.published)
  assert.ok(reviewPrompt([e]).includes('days 只表示下次检查间隔'))
  assert.ok(reviewPrompt([e]).includes(url))
  for (const [change, reason] of [
    [{ published: plusDays(date, -122) }, '同一期已有更新披露'],
    [{ date: plusDays(date, -186) }, '超过 185 天'],
    [{ date: plusDays(date, -181) }, '早于上次有效数据期'],
    [{ url: url + '?unverified' }, '来源未在本次检索中核实'],
    [{ unit: '百分点' }, '单位不符'],
    [{ date: plusDays(date, -90) }, '数据期晚于披露日期'],
    [{ date: '' }, '数据期缺失'],
    [{ value: null }, '缺少可比较的实际数值'],
    [{ evidence: 'not_due' }, '观察期未到，但返回了矛盾的读数'],
    [{ evidence: 'not_disclosed' }, '尚未披露'],
    [{ evidence: 'mismatch' }, '披露口径不符'],
    [{ evidence: 'incomplete' }, '证据不完整'],
    [{ verdict: 'unknown' }, '无法确认结论'],
  ] as const) {
    assert.equal(applyChecks([e], [{ ...interim, ...change }], urls), 1)
    assert.ok(e.history[0].issue?.includes(reason))
    assert.equal(observation(e).status, '待核实')
    assert.equal(observation(e).valid?.hit, true)
  }
  assert.equal(applyChecks([e], [], urls), 1)
  assert.match(e.history[0].issue!, /遗漏/)
  assert.equal(applyChecks([e], [interim, interim], urls), 1)
  assert.match(e.history[0].issue!, /重复/)
})

test('current readings cannot borrow quarterly validity, and legacy notes keep context', () => {
  const e = make()
  e.rule.auto_metric = 'pe'
  e.rule.unit = 'x'
  const market = { ...result, unit: 'x' }
  assert.equal(applyChecks([e], [market], urls), 1)
  assert.equal(applyChecks([e], [{ ...market, evidence: 'current', date: plusDays(date, -8) }], urls), 1)
  assert.equal(applyChecks([e], [{ ...market, evidence: 'current', date: plusDays(date, -7) }], urls), 0)
  assert.equal(observation(e).due, plusDays(date, 1))
  const legacy = { ...e.history[0], hit: null, note: '缺少可核验的同口径新证据。中报已超30天窗口，未见更新。' }
  assert.equal(findingText(legacy).issue, '旧版披露时限限制')
  assert.equal(findingText(legacy).note, '中报已超30天窗口，未见更新。')
  assert.match(legacy.note, /^缺少可核验/)
})

const waiting = {
  ...result,
  date: '',
  published: '',
  url: '',
  value: null,
  evidence: 'not_due' as const,
  verdict: 'unknown' as const,
  note: '下季尚未结束',
  nextCheck: plusDays(date, 14),
}
test('a scheduling check carries a valid clear or hit without extending evidence deadlines', () => {
  for (const hit of [true, false]) {
    const e = make()
    e.rule.priority = 'P0'
    applyChecks([e], [{ ...result, value: hit ? 17 : 20 }], urls)
    e.history[0].checked = plusDays(date, -21)
    e.history[0].date = e.history[0].published = plusDays(date, -22)
    assert.equal(applyChecks([e], [waiting], urls), 0)
    assert.equal(observation(e).carried, true)
    assert.equal(observation(e).status, hit ? '已触发' : '未触发')
    assert.equal(observation(e).due, plusDays(date, 9))
    assert.equal(e.history[0].hit, null)
    assert.equal(e.history[1].hit, hit)
    applyChecks([e], [{ ...waiting, nextCheck: plusDays(date, 2) }], urls)
    assert.equal(observation(e).due, plusDays(date, 2))
    e.history[0].nextCheck = date
    assert.equal(observation(e).status, '已到期')
    assert.equal(observation(e).carried, false)
    e.paused = true
    assert.equal(observation(e).status, '已暂停')
  }
})
test('not due cannot clear absent, superseded, failed or expired evidence', () => {
  const e = make()
  assert.equal(applyChecks([e], [waiting], urls), 1)
  assert.equal(observation(e).status, '待核实')
  applyChecks([e], [{ ...result, value: 22, date: plusDays(date, -185) }], urls)
  applyChecks([e], [waiting], urls)
  assert.equal(observation(e).due, plusDays(date, 1))
  assert.equal(
    observation(e, undefined, { financialDate: date, version: '1', negative: [], missing: [], uncertain: [] })
      .status,
    '待核实',
  )
  e.history[1].expires = date
  assert.equal(observation(e).status, '已到期')
  for (const evidence of ['not_disclosed', 'incomplete', 'mismatch'] as const) {
    applyChecks([e], [{ ...result, value: 24 }], urls)
    applyChecks([e], [{ ...waiting, evidence }], urls)
    for (let i = 0; i < 24; i++) applyChecks([e], [{ ...waiting, note: '检查' + i }], urls)
    assert.equal(e.history.length, 20)
    assert.equal(observation(e).status, '待核实')
    assert.equal(observation(e).valid?.value, 24)
  }
})
test('only matching and explicitly dated report KPI snapshots can carry through a waiting period', () => {
  const s = initial()
  const t = presets.find((t) => t.symbol === 'LII')!
  const prev = plusDays(date, -88)
  const e = make()
  e.rule.priority = 'P0'
  const k = {
    id: e.id,
    name: e.rule.name,
    op: e.rule.op,
    threshold: e.rule.threshold,
    unit: e.rule.unit,
    current: 24,
    priority: 'P0' as const,
    action: '复核',
  }
  const target = { ...t, report_symbol: t.symbol, report_date: date, sentinels: [k] }
  e.history = [{ checked: date, date, source: '原快照', value: 24, hit: false, note: '历史快照', url: '' }]
  applyChecks([e], [waiting], urls)
  assert.equal(observation(e, target).status, '待核实')
  const report = {
    version: date,
    missing: [],
    negative: [],
    uncertain: [],
    native: target,
    financialDate: prev,
    baselineDates: { [e.id]: prev },
  }
  assert.equal(observation(e, target, report).valid?.date, prev)
  assert.equal(observation(e, target, { ...report, baselineDates: {} }).status, '待核实')
  assert.equal(
    observation(e, target, { ...report, native: { ...target, sentinels: [{ ...k, current: 25 }] } }).status,
    '待核实',
  )
  s.custom = [target]
  s.watches = { LII: { ideas: [], entries: [e] } }
  s.quotes[t.quote_code] = { price: 100, change_pct: 0 }
  const read = () => monitor(s, undefined, { evidence: new Map([['LII', report]]) })
  const m = read()
  assert.equal(m.observations.find((o) => o.symbol === 'LII')?.status, '未触发')
  assert.ok(!m.ranked[0].decision.reasons.some((r) => r.includes('P0')))
  assert.equal(e.history[1].date, date)
  k.current = 15
  e.history[1].value = 15
  e.history[1].hit = true
  assert.equal(read().ranked[0].decision.gate, 'VETO')
  assert.ok(read().observations.find((o) => o.symbol === 'LII')?.breached)
})

test('scheduling cannot bury an earlier deadline or hide a newer filing', () => {
  const e = make()
  const past = plusDays(date, -4)
  applyChecks([e], [{ ...result, date: past, published: past, value: 21 }], urls)
  e.history[0].checked = past
  const newer = { financialDate: date, missing: [], negative: [], uncertain: [], version: date }
  assert.equal(observation(e, undefined, newer).status, '待核实')
  applyChecks([e], [{ ...waiting, nextCheck: plusDays(date, 1) }], urls)
  for (let i = 0; i < 24; i++) applyChecks([e], [{ ...waiting, note: '下一期' + i }], urls)
  assert.equal(observation(e).due, plusDays(date, 1))
  assert.equal(observation(e).status, '未触发')
  assert.equal(observation(e, undefined, newer).status, '待核实')
  assert.equal(e.history.length, 20)
})
