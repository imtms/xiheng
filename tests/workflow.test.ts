import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { decide, type Evidence } from '../src/screener/workflow.js'
import { completed } from '../src/screener/intake.js'
import { presets, isHistorical } from '../src/screener/portfolio.js'
import { evaluate } from '../src/screener/valuation.js'
import { today, sentinels, plusDays } from '../src/screener/watch.js'
import type { AnalysisTask } from '../src/services/tasks.js'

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
