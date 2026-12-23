import { Router, type ErrorRequestHandler } from 'express'
import { z } from 'zod'
import { policy, stage, planSchema } from '../screener/model.js'
import { monitor } from '../screener/portfolio.js'
import {
  Conflict,
  detail,
  insert,
  latestScan,
  load,
  prepare,
  preview,
  refresh,
  update,
} from '../screener/service.js'
import { scan, universe } from '../screener/market.js'
import { save } from '../screener/storage.js'
import { alerts, barkStatus, message, send } from '../screener/bark.js'
import { readManifest } from '../services/repository.js'

const router = Router()
const symbol = z.string().trim().min(1).max(24)
const changes = z.record(z.string(), z.union([z.string(), z.number()])).default({})
const plan = planSchema.optional()
const simulation = z.strictObject({ symbol, changes, plan, price: z.number().positive().optional() })
const revision = z.number().int().nonnegative()
const market = z.enum(['US', 'CN'])
const options = z.strictObject({
  market: z.enum(['US', 'CN', 'ALL']).default('ALL'),
  limit: z.number().int().min(0).max(2000).default(0),
  workers: z.number().int().min(1).max(8).default(6),
  refresh: z.boolean().default(false),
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
router.get('/monitor', (_req, res) => res.json(monitor(load())))
router.post('/refresh', async (_req, res) => res.json(await refresh()))
router.get('/policy', (_req, res) => res.json(policy))
router.get('/reports', async (_req, res) => res.json(await readManifest()))
router.get('/target/:symbol', async (req, res) => res.json(await detail(req.params.symbol)))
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
router.post('/watchlist/update', (req, res) => {
  const p = z.strictObject({ symbol, revision, changes, plan, status: stage }).parse(req.body)
  res.json(update(p.symbol, p.revision, p.changes, p.status, p.plan))
})
router.post('/watchlist/remove', (req, res) => {
  const p = z.strictObject({ symbol, revision }).parse(req.body)
  res.json(update(p.symbol, p.revision, {}, 'remove'))
})
router.get('/universe', async (req, res) => res.json(await universe(market.parse(req.query.market))))
router.get('/scan', (_req, res) => res.json({ job, scan: latestScan() }))
router.get('/scan/status', (_req, res) => res.json(job))
router.post('/scan/run', (req, res) => {
  const p = options.parse(req.body)
  if (job.running) throw new Conflict('已有扫描正在运行')
  job = { running: true, done: 0, total: 0, error: '' }
  void scan(p.market === 'ALL' ? ['CN', 'US'] : [p.market], p.limit, p.workers, p.refresh, (done, total) =>
    Object.assign(job, { done, total }),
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
router.get('/bark/preview', (_req, res) =>
  res.json({ ...barkStatus(), alerts: alerts(monitor(load()), true).alerts }),
)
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
