import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { initial, monitor, presets, stateSchema } from '../src/screener/portfolio.js'
import { alerts } from '../src/screener/bark.js'
import { applyChecks, changeSchema, requestSchema } from '../src/screener/watch-service.js'
import { observeMetrics, observation, today, plusDays, ruleSchema, type Entry } from '../src/screener/watch.js'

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
  const event = { ...result, verdict: 'hit' as const, value: null }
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
