import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { alerts } from '../src/screener/bark.js'
import { initial, isHistorical, monitor, stateSchema, presets } from '../src/screener/portfolio.js'

test('scan quotes expire at 24 hours and historical gates stay out of allocation and alerts', () => {
  const scan = { via: 'scan' as const, price: 100, change_pct: 0, as_of: '2026-12-01 08:00:00' }
  const at = Date.parse('2026-12-01T00:00:00Z')
  assert.equal(isHistorical(scan, at - 1), true)
  assert.equal(isHistorical(scan, at), false)
  assert.equal(isHistorical(scan, at + 86400000), true)
  assert.equal(isHistorical({ ...scan, as_of: 'bad' }, at), true)
  assert.equal(isHistorical({ ...scan, via: 'report' }, at), true)
  const s = initial()
  s.quotes.usLII = { ...scan, historical: true }
  const m = monitor(s)
  assert.equal(m.ranked[0].gate_status, 'GATE_2_ADD_CORE')
  assert.equal(m.factor_audit.actionable_count, 0)
  const a = alerts(m, false, { gates: {}, sentinels: {}, ah_winners: {} })
  assert.equal(a.next.gates.LII, undefined)
  assert.ok(!a.alerts.some((x) => x.title.includes('Gate 2')))
})

test('equivalent security codes cannot coexist in custom records', () => {
  const t = presets[0]
  assert.throws(() =>
    stateSchema.parse({
      ...initial(),
      custom: [
        { ...t, symbol: '0700.HK' },
        { ...t, symbol: '00700.HK' },
      ],
    }),
  )
})

test('removed presets stay out of monitoring and re-imports require their own evidence', () => {
  const s = initial()
  const ssd = presets.find((t) => t.symbol === 'SSD')!
  s.quotes[ssd.quote_code] = { price: 100, change_pct: 0 }
  s.removedSymbols = ['SSD']
  const removed = monitor(s)
  assert.ok(!removed.researchSymbols.includes('SSD'))
  assert.deepEqual(removed.removedPresets, ['SSD'])
  assert.ok(!removed.watchTargets.some((t) => t.symbol === 'SSD'))
  assert.ok(!removed.observations.some((t) => t.symbol === 'SSD'))
  s.removedSymbols = []
  for (const evidence_tier of ['auto_screen', 'xiheng_report'] as const) {
    s.custom = [{ ...ssd, evidence_tier, source: 'custom', review_status: 'draft' }]
    const r = monitor(s).draft_ranked[0]
    assert.ok(!r.decision.ready && r.decision.needsAI && !r.decision.actionable)
  }
})

test('isolated state transitions, concurrent report writes and failed task persistence', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'xiheng-lifecycle-'))
  try {
    const p = Bun.spawn([process.execPath, path.join(import.meta.dir, 'fixtures/lifecycle.ts')], {
      cwd: dir,
      env: {
        ...process.env,
        TASKS_FILE: path.join(dir, 'tasks.json'),
        FRONTEND_REPO_PATH: path.join(dir, 'frontend'),
        OPENAI_API_KEY: '',
        BARK_WEBHOOK_URL: '',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [code, error] = await Promise.all([p.exited, new Response(p.stderr).text()])
    assert.equal(code, 0, error)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 15000)
