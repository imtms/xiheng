import { Router } from 'express'
import { z } from 'zod'
import { isValidSymbol, normalizeSymbol } from '../lib/symbol.js'
import {
  addTask,
  AnalysisAlreadyRunningError,
  deleteTarget,
  enqueueAnalysis,
  enqueueRiskAnalysis,
  PublishUnavailableError,
  pushPendingAnalyses,
  TargetDeletionUnavailableError,
} from '../services/jobs.js'
import { listPendingDeletions, listTasks } from '../services/tasks.js'

const router = Router()
const symbolInput = z.object({ symbol: z.string().min(1).max(24) })

router.get('/targets', async (_request, response) => {
  const [targets, pendingDeletions] = await Promise.all([listTasks(), listPendingDeletions()])
  response.json({ targets, pendingDeletions })
})

router.post('/targets', async (request, response) => {
  const parsed = symbolInput.safeParse(request.body)
  const symbol = parsed.success ? normalizeSymbol(parsed.data.symbol) : ''
  if (!parsed.success || !isValidSymbol(symbol)) {
    response.status(400).json({ error: '请输入有效证券代码，例如 AAPL、0700.HK 或 600519.SH。' })
    return
  }
  try {
    const result = await addTask(symbol)
    response.status(result.created ? 201 : 200).json(result)
  } catch (error) {
    if (!(error instanceof AnalysisAlreadyRunningError)) throw error
    response.status(409).json({ error: error.message })
  }
})

router.post('/targets/:symbol/analyze', async (request, response) => {
  const symbol = normalizeSymbol(request.params.symbol)
  if (!isValidSymbol(symbol)) {
    response.status(400).json({ error: '证券代码无效。' })
    return
  }

  try {
    const run = await enqueueAnalysis(symbol)
    response.status(202).json({ ok: true, run })
  } catch (error) {
    if (error instanceof AnalysisAlreadyRunningError) {
      response.status(409).json({ error: error.message })
      return
    }
    throw error
  }
})

router.post('/targets/:symbol/analyze-risk', async (request, response) => {
  const symbol = normalizeSymbol(request.params.symbol)
  if (!isValidSymbol(symbol)) {
    response.status(400).json({ error: '证券代码无效。' })
    return
  }

  try {
    const run = await enqueueRiskAnalysis(symbol)
    response.status(202).json({ ok: true, run })
  } catch (error) {
    if (error instanceof AnalysisAlreadyRunningError) {
      response.status(409).json({ error: error.message })
      return
    }
    throw error
  }
})

router.delete('/targets/:symbol', async (request, response) => {
  const symbol = normalizeSymbol(request.params.symbol)
  if (!isValidSymbol(symbol)) {
    response.status(400).json({ error: '证券代码无效。' })
    return
  }

  try {
    response.json({ ok: true, result: await deleteTarget(symbol) })
  } catch (error) {
    if (error instanceof TargetDeletionUnavailableError) {
      response.status(409).json({ error: error.message })
      return
    }
    throw error
  }
})

router.post('/publish', async (_request, response) => {
  try {
    response.json({ ok: true, result: await pushPendingAnalyses() })
  } catch (error) {
    if (error instanceof PublishUnavailableError) {
      response.status(409).json({ error: error.message })
      return
    }
    throw error
  }
})

export default router
