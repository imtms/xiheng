import 'dotenv/config'
import { access } from 'node:fs/promises'
import path from 'node:path'
import express, { type ErrorRequestHandler } from 'express'
import { analysisModel, analysisReasoningEffort } from './lib/analysis-config.js'
import { adminPage } from './lib/admin-page.js'
import { isValidSymbol, normalizeSymbol } from './lib/symbol.js'
import adminRoutes from './routes/admin.js'
import { startIntake } from './screener/intake.js'
import { refreshDueWatches } from './screener/service.js'
import screenerRoutes from './routes/screener.js'
import { frontendRepoPath, readManifest } from './services/repository.js'
import { initializeTasks, recoverInterruptedTasks } from './services/tasks.js'

const app = express()
const port = Number(process.env.PORT) || 8787
const host = process.env.HOST?.trim() || '127.0.0.1'
const frontendDistPath = path.join(frontendRepoPath, 'dist')
const frontendIndexPath = path.join(frontendDistPath, 'index.html')

app.disable('x-powered-by')
app.use((_request, response, next) => {
  response.set({
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  })
  next()
})
app.use(express.json({ limit: '64kb' }))

app.use('/assets', express.static(path.join(frontendDistPath, 'assets'), { immutable: true, maxAge: '1y' }))
app.use('/data', express.static(path.join(frontendRepoPath, 'public/data'), { etag: true, maxAge: 0 }))
app.get('/favicon.svg', (_request, response) => response.sendFile(path.join(frontendRepoPath, 'public/favicon.svg')))
app.get('/', (_request, response) => response.type('html').send(adminPage))
app.get('/preview/:symbol', (request, response, next) => {
  const symbol = normalizeSymbol(request.params.symbol)
  if (!isValidSymbol(symbol)) {
    next()
    return
  }
  response.redirect(302, `/${encodeURIComponent(symbol)}`)
})
app.get('/api/health', async (_request, response) => {
  const manifest = await readManifest()
  response.json({
    ok: true,
    service: 'xiheng-analysis-admin',
    analysisModel,
    analysisReasoningEffort,
    publishedTargets: manifest.targets.length,
    time: new Date().toISOString(),
  })
})
app.use('/api/admin', adminRoutes)
app.use('/api/screener', screenerRoutes)
app.use('/workbench', express.static(path.resolve(import.meta.dir, import.meta.path.endsWith('.ts') ? '../dist/workbench' : 'workbench')))
app.get('/:symbol', (request, response, next) => {
  if (!isValidSymbol(request.params.symbol)) {
    next()
    return
  }
  response.sendFile(frontendIndexPath)
})
app.use((_request, response) => response.status(404).json({ error: 'Not found' }))

const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  const message = error instanceof Error ? error.message : 'Unknown server error'
  console.error('server error', message)
  if (!response.headersSent) response.status(500).json({ error: message })
}
app.use(errorHandler)

await access(frontendIndexPath)
await initializeTasks()
await recoverInterruptedTasks()
const stopIntake = await startIntake()

const server = app.listen(port, host, () => {
  console.log(`析衡研究后台：http://${host}:${port}`)
})

// Only user-managed automatic observations are eligible. Never schedule paid analysis.
async function pollObservations() {
  try {
    const failed = await refreshDueWatches()
    if (failed.length) console.warn('自动观察刷新失败', failed.length)
  } catch {
    console.warn('自动观察暂时不可用')
  }
  watchTimer = setTimeout(pollObservations, 3600000)
  watchTimer.unref()
}
let watchTimer = setTimeout(pollObservations, 60000)
watchTimer.unref()
const shutdown = () => {
  stopIntake()
  clearTimeout(watchTimer)
  server.close()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
