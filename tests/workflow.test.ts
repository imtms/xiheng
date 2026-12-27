import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { decide, type Evidence } from '../src/screener/workflow.js'
import { completed } from '../src/screener/intake.js'
import { presets, isHistorical } from '../src/screener/portfolio.js'
import { evaluate } from '../src/screener/valuation.js'
import { today, sentinels, plusDays } from '../src/screener/watch.js'
import type { AnalysisTask } from '../src/services/tasks.js'

import { mergeStrict } from '../src/screener/scan-checks.js'
import type { Scan } from '../src/screener/market.js'
import { cohorts } from '../src/screener/cohorts.js'
const lii = presets.find((t) => t.symbol === 'LII')!
if (lii.model_type !== 'fcff_dcf') throw Error('fixture')
const t = { ...lii, bridge: { ...lii.bridge, bs_date: today() } }
const v = evaluate(t, 100, undefined, '2026-12-20')
const evidence: Evidence = {
  negative: [],
  missing: [],
  uncertain: ['反方论证'],
  version: today(),
  native: t,
  financialDate: today(),
}
const signal = { ...sentinels(t)[0], status: '未触发', breached: false, previousHit: false }
const input = {
  target: t,
  evidence,
  current: v,
  original: v,
  signals: [signal],
  updated: false,
  historical: false,
}
test('tracking eligibility and price signals are independent', () => {
  const draft = decide({ ...input, target: { ...t, review_status: 'draft' } })
  assert.ok(draft.ready && !draft.actionable)
  assert.equal(draft.label, '待确认')
  assert.equal(decide(input).label, '价格达标')
  assert.equal(decide(input).actionable, true)
  const expensive = decide({ ...input, current: { ...v, strict_perp_irr_pct: 10 } })
  assert.ok(expensive.ready && !expensive.actionable)
  assert.equal(expensive.label, '等待价格')
  assert.ok(decide(input).reviewNote.includes('反方论证'))
})
test('review labels preserve reasons, candidate actions and P0 veto priority', () => {
  const target = { ...t, review_status: 'draft' as const }
  const missing = decide({ ...input, target, evidence: undefined })
  assert.equal(missing.label, '待复核')
  assert.ok(missing.needsAI && !missing.ready)
  const stale = decide({ ...input, target, historical: true })
  assert.ok(!stale.needsAI && stale.missingData && !stale.ready)
  assert.equal(stale.label, '待复核')
  const due = decide({ ...input, target, evidence: { ...evidence, due: true } })
  assert.equal(due.label, '待确认')
  assert.ok(due.ready && !due.actionable && due.reasons.length)
  const blocked = decide({
    ...input,
    current: { ...v, ai_wall: 'L3' },
    signals: [{ ...signal, breached: true, status: '已触发' }],
  })
  assert.equal(blocked.label, '待复核')
  assert.equal(blocked.gate, 'VETO')
  assert.equal(blocked.hint, 'P0 已触发')
  assert.ok(blocked.reasons.includes('AI 风险 L3') && !blocked.actionable)
})
test('manual model changes cannot override the original, source evidence or veto', () => {
  assert.equal(decide({ ...input, original: { ...v, strict_perp_irr_pct: 8 } }).actionable, false)
  assert.equal(decide({ ...input, original: { ...v, ai_wall: 'L3' } }).ready, false)
  assert.equal(decide({ ...input, evidence: undefined }).ready, false)
  assert.equal(decide({ ...input, evidence: { ...evidence, missing: ['财务'] } }).ready, false)
  assert.equal(decide({ ...input, evidence: { ...evidence, negative: ['反方论证'] } }).ready, false)
  assert.equal(decide({ ...input, updated: true }).ready, false)
  assert.equal(decide({ ...input, evidence: { ...evidence, due: true } }).actionable, false)
  assert.equal(decide({ ...input, evidence: { ...evidence, financialDate: undefined } }).actionable, false)
  assert.equal(
    decide({ ...input, target: { ...t, bridge: { ...t.bridge, bs_date: plusDays(today(), 1) } } }).ready,
    false,
  )
  assert.equal(
    decide({ ...input, target: { ...t, bridge: { ...t.bridge, bs_date: plusDays(today(), -186) } } }).ready,
    false,
  )
})
test('P0 pauses price signals while retaining tracking and stale data cannot alert', () => {
  for (const s of [
    { ...signal, breached: true, status: '已触发' },
    { ...signal, status: '待核实' },
    { ...signal, status: '已暂停', previousHit: true },
  ]) {
    const state = decide({ ...input, signals: [s] })
    assert.equal(state.label, '待复核')
    assert.ok(state.ready && !state.actionable)
  }
  assert.ok(!decide({ ...input, signals: [] }).actionable)
  assert.ok(!decide({ ...input, historical: true }).actionable)
  assert.ok(isHistorical({ via: 'market', price: 100, change_pct: 0, as_of: '2020-01-01 08:00:00' }))
})
test('only newly completed reports enter the intake queue, independent of publishing', () => {
  const task = {
    symbol: '0700.HK',
    status: 'ready',
    lastAnalyzedAt: 'new',
    hasAnalysis: true,
    pendingPush: false,
  } as AnalysisTask
  assert.deepEqual([...completed(new Map(), [task])], ['00700.HK'])
  assert.equal(completed(new Map([[task.symbol, 'new']]), [{ ...task, pendingPush: true }]).size, 0)
  for (const status of ['analyzing', 'failed', 'waiting'] as const)
    assert.equal(completed(new Map(), [{ ...task, status }]).size, 0)
})

test('same-period strict rejection survives loose, partial and later-period scans and never clears P0', () => {
  const period = today()
  const row = { symbol: t.symbol, report_end: period, passed: false, fail_reasons: ['周期高点'] }
  const sheet = { generated_at: period, strict: true, passed: [], rejected: [row] } as unknown as Scan
  const rejected = mergeStrict({}, sheet)
  const pass = { ...sheet, passed: [{ ...row, passed: true }], rejected: [] } as unknown as Scan
  const loose = mergeStrict(rejected, { ...pass, strict: false })
  const limited = mergeStrict(loose, { ...pass, limit: 1 })
  const other = mergeStrict(limited, {
    ...pass,
    passed: [{ ...pass.passed[0], report_end: plusDays(period, -90) }],
  })
  const blocked = decide({ ...input, strictChecks: other[t.symbol] })
  assert.equal(blocked.gate, 'WATCHLIST')
  assert.equal(blocked.actionable, false)
  assert.match(blocked.hint, /周期高点/)
  assert.ok(decide({ ...input, strictChecks: mergeStrict(other, pass)[t.symbol] }).actionable)
  assert.equal(
    decide({ ...input, strictChecks: other[t.symbol], signals: [{ ...signal, breached: true }] }).gate,
    'VETO',
  )
  const auto = { ...v, evidence_tier: 'auto_screen' as const, mos_pct: 36 }
  assert.equal(decide({ ...input, current: auto }).actionable, false)
  assert.equal(decide({ ...input, current: { ...auto, mos_pct: 35 } }).actionable, true)
})

test('dated cohorts retain rejections, ignore other scans, and do not count missing or immature returns as zero', () => {
  const scan_at = '2024-03-01 08:00:00',
    report_end = '2023-12-31'
  const scan = {
    generated_at: scan_at,
    strict: true,
    stats: { scanned_target_count: 3 },
    passed: [{ symbol: 'ABC', report_end, ni_b: 1, mkt_cap_b: 15 }],
    rejected: [{ symbol: 'XYZ', report_end, ni_b: 2, mkt_cap_b: 30 }],
  } as unknown as Scan
  const result = cohorts(scan, [
    {
      symbol: 'ABC',
      report_end,
      scan_at,
      through: '2025-03-01',
      ni_next_4q_b: 1.5,
      total_return_1y_pct: 0,
      total_return_3y_pct: 10,
    },
    { symbol: 'XYZ', report_end, scan_at: '2024-01-10', through: '2025-03-01', total_return_1y_pct: 15 },
  ])
  const all = result.summary.find((r) => r.group === '全样本')!
  assert.equal(all.count, 2)
  assert.equal(result.missing, 1)
  assert.deepEqual(all.ni_flat_mae_b, { n: 1, mean: 0.5 })
  assert.deepEqual(all.return_1y_pct, { n: 1, mean: 0 })
  assert.deepEqual(all.return_3y_pct, { n: 0, mean: null })
})
