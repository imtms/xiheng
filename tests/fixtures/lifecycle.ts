import assert from 'node:assert/strict'
import { mkdir, rename, readFile } from 'node:fs/promises'
import path from 'node:path'
import { readManifest, saveAnalysis, deleteAnalysis, frontendRepoPath } from '../../src/services/repository.js'
import {
  createTask,
  getTask,
  updateTask,
  removeTasks,
  listTasks,
  initializeTasks,
  listPendingDeletions,
  recoverInterruptedTasks,
  markChangesPublished,
} from '../../src/services/tasks.js'
import {
  addTask,
  addTasks,
  adminSnapshot,
  deleteTargets,
  deleteTarget,
  enqueueAnalysis,
  pushPendingAnalyses,
} from '../../src/services/jobs.js'
import { commit, load, update, insert, syncAllReports, Conflict } from '../../src/screener/service.js'
import { presets, targets } from '../../src/screener/portfolio.js'
import { watchView, changeWatch } from '../../src/screener/watch-service.js'
import { ticker } from '../../src/screener/model.js'

assert.ok(path.basename(process.cwd()).startsWith('xiheng-lifecycle-'))
assert.equal(frontendRepoPath, path.join(process.cwd(), 'frontend'))
assert.equal(process.env.TASKS_FILE, path.join(process.cwd(), 'tasks.json'))
globalThis.fetch = (async () => {
  throw Error('offline fixture')
}) as typeof fetch
const s = load()
const t = presets.find((t) => t.symbol === 'LII')!
s.quotes.usLII = { price: 100, change_pct: 0 }
commit(s, 0)
const invalid = load()
invalid.custom.push({ ...t, review_status: 'draft' })
assert.throws(() => commit(invalid, 1), Conflict)
assert.throws(() => commit({ ...load(), revision: 2 }, 1), Conflict)
const old = watchView('LII')
update('LII', 1, {}, 'draft')
update('LII', 2, {}, 'remove')
assert.equal(targets(load()).get('LII')?.review_status, 'draft')
assert.throws(() => watchView('LII'), Conflict)
update('LII', 3, {}, 'verified')
update('LII', 4, {}, 'remove')
assert.notEqual(watchView('LII').version, old.version)
assert.throws(
  () => changeWatch('LII', { action: 'pause', id: old.entries[0].id, version: old.version }),
  Conflict,
)
const newTarget = { ...t, ...ticker('EXAMPLE') }
assert.throws(() => commit({ ...load(), custom: [newTarget] }, 5))
insert(load(), newTarget, { price: 12, change_pct: 0, via: 'scan', as_of: '2000-01-01 08:00:00' })
assert.throws(() => update('EXAMPLE', 6, {}, 'verified'), /刷新行情/)
update('EXAMPLE', 6, {}, 'remove')
assert.equal(load().quotes.usEXAMPLE, undefined)
assert.deepEqual(load().removedSymbols, ['EXAMPLE'])

const report = (symbol: string) => ({
  company: { symbol, name: symbol, market: 'NASDAQ', currency: 'USD', price: 100 },
  valuation: {
    scenarios: [],
    strictDcf: { applicable: true, tradingCurrency: 'USD', scenarios: [], expectedValue: 30 },
  },
})
await Promise.all(['ONE', 'TWO', 'THREE', 'FOUR', 'EXAMPLE'].map((k) => saveAnalysis(report(k))))
assert.equal((await readManifest()).targets.length, 5)
await Promise.all([deleteAnalysis('TWO'), saveAnalysis(report('FIVE')), deleteAnalysis('ONE')])
assert.deepEqual(
  (await readManifest()).targets.map((t) => t.symbol),
  ['EXAMPLE', 'FIVE', 'FOUR', 'THREE'],
)
const files = ['index.json', 'targets/EXAMPLE.json', 'targets/FIVE.json']
const snapshot = () =>
  Promise.all(files.map((f) => readFile(path.join(frontendRepoPath, 'public/data', f), 'utf8')))
const saved = await snapshot()
const fail = async () => {
  throw Error('write failed')
}
await assert.rejects(deleteAnalysis(['EXAMPLE', 'FIVE'], fail), /write failed/)
assert.deepEqual(await snapshot(), saved)
await assert.rejects(
  saveAnalysis({ ...report('EXAMPLE'), thesis: { oneLine: 'changed' } }, fail),
  /write failed/,
)
assert.deepEqual(await snapshot(), saved)
assert.ok((await syncAllReports()).skipped.includes('EXAMPLE'))
assert.ok(!targets(load()).has('EXAMPLE'))

// A failed rename must not leave an in-memory task or block subsequent saves.
await mkdir('tasks.json')
await assert.rejects(createTask('FAIL'))
assert.equal((await listTasks()).length, 0)
await rename('tasks.json', 'blocked')
const pair = await Promise.all([createTask('0700.HK'), createTask('00700.HK')])
assert.equal(pair.filter((x) => x.created).length, 1)
assert.equal((await getTask('00700.HK'))?.symbol, '0700.HK')
await assert.rejects(updateTask('0700.HK', { status: 'ready' }))
await updateTask('0700.HK', { status: 'analyzing' })
await assert.rejects(updateTask('0700.HK', { status: 'analyzing' }))
await assert.rejects(removeTasks(['0700.HK']))
await recoverInterruptedTasks()
assert.equal((await getTask('00700.HK'))?.status, 'failed')
await updateTask('0700.HK', { status: 'analyzing' })
await updateTask('0700.HK', { status: 'ready', hasAnalysis: true, pendingPush: true })
await assert.rejects(markChangesPublished(['0700.HK', 'MISSING'], [], new Date().toISOString()))
assert.equal((await getTask('0700.HK'))?.pendingPush, true)
const deleting = deleteTarget('00700.HK')
await Promise.all([
  assert.rejects(enqueueAnalysis('0700.HK')),
  assert.rejects(addTask('00700.HK')),
  assert.rejects(pushPendingAnalyses()),
])
await deleting
assert.equal((await listTasks()).length, 0)

// A restart must not mistake the first local report for a previously published report.
await createTask('FIVE')
await updateTask('FIVE', { status: 'analyzing' })
await updateTask('FIVE', {
  status: 'ready',
  hasAnalysis: true,
  lastAnalyzedAt: new Date().toISOString(),
  pendingPush: true,
})
await initializeTasks()
assert.equal((await getTask('FIVE'))?.lastPublishedAt, null)
assert.equal((await getTask('FIVE'))?.pendingPush, true)
await deleteTarget('FIVE')
assert.deepEqual(await listPendingDeletions(), [])
const prior = await adminSnapshot()
const added = await addTasks(['0700.HK', '00700.HK', 'NEWONE'])
assert.equal(added.filter((r) => r.created).length, 2)
await assert.rejects(deleteTargets(['NEWONE', '0700.HK'], prior.version))
assert.ok(await getTask('NEWONE'))
const current = await adminSnapshot()
await assert.rejects(deleteTargets(['NEWONE', 'NONE'], current.version))
assert.equal((await adminSnapshot()).version, current.version)
const deletion = deleteTargets(['NEWONE', '00700.HK'], current.version)
await assert.rejects(pushPendingAnalyses())
assert.equal((await deletion).count, 2)
assert.deepEqual(await listPendingDeletions(), [])

// Simulate the same interim filing on the first batch, a repeated check and a provider rollback.
const { refreshStaleFinancials, refreshFinancials } = await import('../../src/screener/service.js')
const oldNow = Date.now
Date.now = () => Date.parse('2026-12-27T08:00:00Z')
const state = load()
const hk = {
  ...t,
  ...ticker('02020.HK'),
  currency: 'HKD',
  review_status: 'draft' as const,
  analyst_memo: 'keep',
  bridge: { ...t.bridge, bs_date: '2026-06-30' },
  forensic_summary: { report_end: '2025-12-31' },
}
state.custom.push(hk)
state.quotes = { [hk.quote_code]: { price: 87, change_pct: 0 } }
commit(state, state.revision)
const filing = (REPORT_DATE: string, DATE_TYPE_CODE: string, profit: number) => ({
  REPORT_DATE,
  DATE_TYPE_CODE,
  CURRENCY: 'HKD',
  HOLDER_PROFIT: profit * 1e9,
  OPERATE_PROFIT: null as number | null,
  OPERATE_INCOME: profit * 6e9,
  BASIC_EPS: profit / 3,
  BPS: 17,
})
const annual = filing('2025-12-31', '001', 13)
let rows = [filing('2026-06-30', '002', 9), annual, filing('2025-06-30', '002', 7)]
let calls = 0
globalThis.fetch = (async (url: string) => {
  assert.match(url, /RPT_HKF10_FN_MAININDICATOR/)
  calls++
  return Response.json({ result: { data: rows } })
}) as typeof fetch
const first = await refreshStaleFinancials()
assert.deepEqual(first.refreshed, [hk.symbol])
assert.equal(first.monitor.draft_ranked[0].staleness_days, 180)
assert.equal(first.monitor.draft_ranked[0].checked_today, true)
assert.equal(
  first.monitor.observations.some((x) => x.symbol === hk.symbol),
  false,
)
const checked = load().custom.find((x) => x.symbol === hk.symbol)!
assert.equal(checked.forensic_summary?.report_end, '2026-06-30')
assert.equal(checked.forensic_summary?.ni_b, 15)
assert.equal(checked.analyst_memo, 'keep')
assert.deepEqual(checked.bridge, hk.bridge)
assert.deepEqual(checked.scenarios, hk.scenarios)
assert.deepEqual((await refreshStaleFinancials()).details, [])
assert.equal(calls, 1)
assert.equal((await refreshFinancials(hk.symbol)).financialUpdate?.advanced, false)
Date.now = () => Date.parse('2026-12-28T08:00:00Z')
const repeat = await refreshStaleFinancials()
assert.deepEqual(repeat.unchanged, [hk.symbol])
assert.equal(repeat.refreshed.length, 0)
const beforeFailure = load()
rows = [annual]
await assert.rejects(refreshFinancials(hk.symbol), /已保留/)
rows = []
await assert.rejects(refreshFinancials(hk.symbol), /未获取/)
assert.deepEqual(load(), beforeFailure)
// The proxy for screening must never resolve a P0. Only the reported period may do that.
const active = load()
const tracked = active.custom.find((x) => x.symbol === hk.symbol)!
tracked.review_status = 'verified'
active.watches ??= {}
active.watches[hk.symbol] = {
  ideas: [],
  entries: [
    {
      id: 'hk-opm',
      paused: false,
      history: [],
      rule: {
        name: '营业利润率',
        kind: 'number',
        priority: 'P0',
        unit: '%',
        threshold: 22,
        op: 'lt',
        days: 30,
        auto_metric: 'opm_pct',
        action: '检查',
        thesis: '复核',
      },
    },
  ],
}
const evidence = new Map([[hk.symbol, { version: '2026-12-27', missing: [], negative: [], uncertain: [] }]])
commit(active, active.revision, { evidence }, { symbols: [hk.symbol], status: 'verified' })
rows = [filing('2026-06-30', '002', 9), annual, filing('2025-06-30', '002', 7)]
const checkOp = async () =>
  (await refreshFinancials(hk.symbol)).observations.find((s) => s.sentinel_id === 'hk-opm')!
assert.equal((await checkOp()).status, '待核实')
rows[0].OPERATE_PROFIT = 13.5e9
const reported = await checkOp()
assert.equal(reported.status, '未触发')
assert.equal(reported.current, 25)
assert.equal(reported.asOf, '2026-06-30')
rows[0].OPERATE_PROFIT = 10.8e9
assert.equal((await checkOp()).status, '已触发')
Date.now = oldNow
