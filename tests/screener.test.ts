import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { calibrate } from '../src/screener/calibration.js'
import { ticker } from '../src/screener/model.js'
import { evaluate } from '../src/screener/valuation.js'
import { initial, monitor, presets } from '../src/screener/portfolio.js'
import { alerts } from '../src/screener/bark.js'
import { instant, peak } from '../src/screener/financials.js'
import { parseQuotes } from '../src/screener/market.js'
const preset = (symbol: string) => presets.find((t) => t.symbol === symbol)!
for (const [symbol, base, irr, fixed] of [
  ['LII', 362.93, 22.08, 26.06],
  ['CB', 353.42, 25.2, 23.48],
  ['300750.SZ', 250.08, 21.17, 18.92],
] as const) {
  test(symbol + ' model and discount calibration', () => {
    const t = preset(symbol)
    const value = (target: typeof t) => evaluate(target, 100, undefined, '2026-12-20')
    const v = value(t)
    assert.deepEqual([v.base_val, v.strict_perp_irr_pct, v.fixed_mult_irr_pct], [base, irr, fixed])
    assert.equal(v.gate_status, 'GATE_2_ADD_CORE')
    assert.equal(value(calibrate(t, { ai_wall: 'L3' })).gate_status, 'VETO')
    assert.ok(value(calibrate(t, { base_wacc_pct: '12.15' })).base_val < v.base_val)
    assert.deepEqual(value(t), v)
  })
}
test('validates precision and rejects unrelated fields', () => {
  const t = preset('LII')
  const updated = calibrate(t, { base_wacc_pct: 10.18, capex_pct: 1, base_opm_pct: 28.43, non_op_net: -0.271 })
  assert.ok(updated.model_type === 'fcff_dcf')
  assert.equal(updated.bridge.non_op_net, -0.271)
  assert.equal(updated.scenarios.base.wacc, 0.1018)
  for (const change of [
    { base_wacc_pct: '' },
    { base_wacc_pct: 10.111 },
    { oe0_b: 1 },
    { price: 10 },
    { ai_wall: 'bad' },
  ])
    assert.throws(() => calibrate(t, change))
})
test('draft overrides are excluded from exposure, sentinels, and deduplicated Bark alerts', () => {
  const s = initial(),
    t = preset('LII')
  s.quotes[t.quote_code] = { price: 100, change_pct: 0 }
  const previous = { gates: {}, sentinels: {}, ah_winners: {} }
  const report = monitor(s)
  const first = alerts(report, false, previous)
  assert.ok(first.alerts.length)
  assert.equal(alerts(report, false, first.next).alerts.length, 0)
  s.custom.push({ ...t, review_status: 'draft' })
  const draft = monitor(s)
  assert.equal(draft.draft_ranked.length, 1)
  assert.equal(draft.factor_audit.actionable_count, 0)
  assert.ok(!draft.sentinels.some((x) => x.symbol === 'LII'))
  assert.ok(!JSON.stringify(alerts(draft, true, previous).alerts).includes('LII'))
})
test('quotes, identifiers and SEC alternate-tag recency', () => {
  assert.equal(ticker('600000').symbol, '600000.SH')
  assert.equal(ticker('BRK-B').quote_code, 'usBRK.B')
  assert.throws(() => ticker('../bad'))
  assert.equal(parseQuotes('v_usAAPL="1~Apple~AAPL~120~100"').usAAPL.change_pct, 20)
  assert.ok(peak(25, 10))
  const fact = (end: string, val: number) => ({ units: { USD: [{ end, val, form: '10-Q', filed: end }] } })
  assert.equal(
    instant({ old: fact('2025-10-01', 2), fresh: fact('2026-02-01', 4) }, ['old', 'fresh']).amount,
    4,
  )
})
