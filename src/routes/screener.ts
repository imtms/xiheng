import { Router, type ErrorRequestHandler } from 'express'
import { z } from 'zod'
import { policy, stage, planSchema } from '../screener/model.js'
import {
  addBatchFromScan,
  changeScanList,
  reviewBatch,
  restorePreset,
  find,
  Conflict,
  detail,
  decisionInputs,
  importExternalRatings,
  insert,
  latestScan,
  load,
  loadExternalRatings,
  monitorWithContext,
  prepare,
  preview,
  refresh,
  refreshFinancials,
  refreshStaleFinancials,
  syncAllReports,
  syncReport,
  sources,
  update,
} from '../screener/service.js'
import {
  batchWatches,
  changeSchema,
  changeWatch,
  requestSchema,
  startWatch,
  watchView,
} from '../screener/watch-service.js'
import { scan, technicalCheck, universe } from '../screener/market.js'
import { save } from '../screener/storage.js'
import { alerts, barkStatus, message, send } from '../screener/bark.js'
import { reportCatalog, watchEvidence } from '../screener/reports.js'
import { isReviewDue } from '../lib/review.js'
import { listTasks } from '../services/tasks.js'

const router = Router()
const symbol = z.string().trim().min(1).max(24)
const changes = z.record(z.string(), z.union([z.string(), z.number()])).default({})
const plan = planSchema.optional()
const simulation = z.strictObject({ symbol, changes, plan, price: z.number().positive().optional() })
const revision = z.number().int().nonnegative()
const symbols = z.array(symbol).min(1).max(4000)
const at = z.string().min(1).max(64)
const market = z.enum(['US', 'CN'])
const options = z.strictObject({
  market: z.enum(['US', 'CN', 'ALL']).default('ALL'),
  limit: z.number().int().min(0).max(2000).default(0),
  workers: z.number().int().min(1).max(8).default(6),
  refresh: z.boolean().default(false),
  strict: z.boolean().default(policy.stage1_forensic_rules.strict_forensic_veto ?? true),
})
let job = { running: false, done: 0, total: 0, error: '' }
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store')
  if (req.method === 'POST' && !req.is('application/json')) {
    res.status(415).json({ error: '需要 JSON 请求' })
    return
  }
  next()
})
router.get('/monitor', async (_req, res) => res.json(await monitorWithContext()))
router.post('/refresh', async (_req, res) => res.json(await refresh()))
router.get('/policy', (_req, res) => res.json(policy))
router.get('/reports', async (_req, res) => res.json(await reportCatalog()))
router.post('/watches/batch', (req, res) => {
  const p = z
    .strictObject({
      revision,
      action: z.enum(['pause', 'resume', 'remove']),
      items: z
        .array(z.strictObject({ symbol, ids: z.array(z.string().min(1).max(200)).min(1).max(40) }))
        .min(1)
        .max(1000),
    })
    .parse(req.body)
  res.json(batchWatches(p.revision, p.action, p.items))
})
router.get('/watch/:symbol', async (req, res) =>
  res.json(watchView(req.params.symbol, await watchEvidence(req.params.symbol).catch(() => undefined))),
)
router.post('/watch/:symbol', async (req, res) =>
  res.json(
    changeWatch(
      req.params.symbol,
      changeSchema.parse(req.body),
      await watchEvidence(req.params.symbol).catch(() => undefined),
    ),
  ),
)
router.post('/watch/:symbol/ai', (req, res) =>
  res.status(202).json(startWatch(req.params.symbol, requestSchema.parse(req.body))),
)
router.get('/sources/:symbol', async (req, res) => res.json(await sources(symbol.parse(req.params.symbol))))
router.get('/target/:symbol', async (req, res) => res.json(await detail(req.params.symbol)))
router.post('/target/:symbol/refresh-financials', async (req, res) =>
  res.json(await refreshFinancials(req.params.symbol)),
)
router.post('/target/:symbol/sync-report', async (req, res) =>
  res.json(await syncReport(req.params.symbol, z.strictObject({ revision }).parse(req.body || {}).revision)),
)
router.post('/reports/add-batch', async (req, res) => {
  res.json(await syncAllReports(z.strictObject({ symbols, revision }).parse(req.body)))
})
router.post('/reports/sync-all', async (_req, res) => res.json(await syncAllReports()))
router.post('/refresh-stale-financials', async (req, res) => {
  const p = z.strictObject({ max_days: z.number().int().min(30).max(730).default(120) }).parse(req.body || {})
  res.json(await refreshStaleFinancials(p.max_days))
})
router.get('/technical/:symbol', async (req, res) =>
  res.json(await technicalCheck(req.params.symbol, req.query.refresh === '1')),
)
router.get('/ratings', (_req, res) => {
  const ratings = loadExternalRatings()
  res.json({ count: Object.keys(ratings).length, ratings })
})
router.post('/ratings/import', (req, res) => {
  const p = z
    .strictObject({
      csv: z.string().min(1).max(2_000_000),
      source: z.string().trim().min(1).max(40).default('Morningstar'),
    })
    .parse(req.body)
  res.json(importExternalRatings(p.csv, p.source))
})
router.post(['/calibrate/preview', '/revalue'], (req, res) => {
  const p = simulation.parse(req.body)
  res.json(preview(p.symbol, p.changes, p.price, p.plan))
})
router.post('/watchlist/add', async (req, res) => {
  const p = z.strictObject({ symbol, source: z.enum(['report', 'scan', 'live']) }).parse(req.body)
  const s = load(),
    { target, quote } = await prepare(p.symbol, p.source, s)
  res.status(201).json(insert(s, target, quote))
})
router.post('/watchlist/add-batch', (req, res) => {
  const p = z
    .strictObject({
      symbols: symbols.optional(),
      at: at.optional(),
      revision: revision.optional(),
      limit: z.number().int().min(1).max(20).default(5),
    })
    .parse(req.body || {})
  res.status(201).json(addBatchFromScan(p))
})
router.post('/watchlist/batch', async (req, res) => {
  const p = z
    .strictObject({ symbols, revision, from: stage, status: z.enum(['draft', 'verified', 'remove']) })
    .parse(req.body)
  res.json(reviewBatch(p.symbols, p.revision, p.from, p.status, await decisionInputs()))
})
router.post('/watchlist/update', async (req, res) => {
  const p = z.strictObject({ symbol, revision, changes, plan, status: stage }).parse(req.body)
  res.json(update(p.symbol, p.revision, p.changes, p.status, p.plan, await decisionInputs()))
})
router.post('/watchlist/reset', async (req, res) => {
  const p = z.strictObject({ symbol, revision }).parse(req.body)
  res.json(update(p.symbol, p.revision, {}, 'reset', undefined, await decisionInputs()))
})
router.post('/watchlist/restore-preset', (req, res) => {
  const p = z.strictObject({ symbol, revision }).parse(req.body)
  res.json(restorePreset(p.symbol, p.revision))
})
router.post('/watchlist/remove', async (req, res) => {
  const p = z.strictObject({ symbol, revision, confirmPreset: z.boolean().optional() }).parse(req.body)
  // Older tabs sent "remove" when users clicked "恢复预置". Never delete on such a request.
  const t = find(load(), p.symbol)
  if (!p.confirmPreset && (t.source === 'preset' || t.overrides_preset))
    throw new Conflict('预置标的的移出与重置操作已分开，请刷新页面后重新选择')
  res.json(update(p.symbol, p.revision, {}, 'remove', undefined, await decisionInputs()))
})
router.get('/universe', async (req, res) => res.json(await universe(market.parse(req.query.market))))
router.get('/scan', (req, res) => {
  const state = load()
  const scan = latestScan(state, req.query.dismissed === '1')
  res.json({
    job,
    scan,
    dismissed:
      state.dismissedScan && state.dismissedScan.at === scan?.generated_at
        ? state.dismissedScan.symbols.length
        : 0,
  })
})
router.post('/scan/batch', (req, res) => {
  const p = z.strictObject({ symbols, at, revision, restore: z.boolean() }).parse(req.body)
  if (job.running) throw new Conflict('请等待扫描完成')
  res.json(changeScanList(p.symbols, p.at, p.revision, p.restore))
})
router.get('/scan/status', (_req, res) => res.json(job))
router.post('/scan/run', (req, res) => {
  const p = options.parse(req.body)
  if (job.running) throw new Conflict('已有扫描正在运行')
  job = { running: true, done: 0, total: 0, error: '' }
  void scan(
    p.market === 'ALL' ? ['CN', 'US'] : [p.market],
    p.limit,
    p.workers,
    p.refresh,
    (done, total) => Object.assign(job, { done, total }),
    p.strict,
    load().macro,
  )
    .then((data) => save('runs/latest_scan.json', data))
    .catch((e) => {
      job.error = e.message
    })
    .finally(() => {
      job.running = false
    })
  res.status(202).json(job)
})
router.get('/bark/preview', async (_req, res) => {
  const [report, tasks] = await Promise.all([monitorWithContext(), listTasks().catch(() => [])])
  const dueReviews = tasks
    .filter((t) => t.hasAnalysis && t.nextReviewAt && isReviewDue(t.nextReviewAt))
    .map((t) => ({ symbol: t.symbol, name: t.name, nextReviewAt: t.nextReviewAt! }))
  res.json({
    ...barkStatus(),
    alerts: alerts(report, true, undefined, { scan: latestScan(), dueReviews }).alerts,
  })
})
router.post('/bark/test', async (req, res) => {
  const { dry_run } = z.strictObject({ dry_run: z.boolean().default(true) }).parse(req.body)
  res.json(await send(message('析衡 · 测试通知', '研究工作台通知通道测试'), dry_run))
})
const errors: ErrorRequestHandler = (e, _req, res, _next) => {
  const error =
    e instanceof z.ZodError ? '参数校验失败 · ' + e.issues.map((i) => i.path.join('.')).join('、') : e.message
  res.status(e instanceof Conflict ? 409 : 400).json({ error })
}
router.use(errors)
export default router
