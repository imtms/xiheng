import { analyzeRiskModule, analyzeSymbol } from './analyzer.js'
import { forensicBriefFor } from '../screener/service.js'
import type { ReviewSource } from '../lib/review.js'
import { deleteAnalysis, pushAnalyses, readAnalysis, saveAnalysis } from './repository.js'
import {
  getTask,
  listPendingDeletions,
  listTasks,
  markChangesPublished,
  removeTask,
  updateTask,
} from './tasks.js'

type JobMode = 'full' | 'risk'
interface AnalysisJob { symbol: string; mode: JobMode }

interface StoredAnalysis {
  company: { symbol: string; name: string; market: string; status: string; [key: string]: unknown }
  research: Array<{ id: string; sourceUrls?: string[]; [key: string]: unknown }>
  automation?: {
    status?: string
    generatedAt?: string
    model?: string
    nextReviewAt?: string
    reviewReason?: string
    reviewSource?: ReviewSource
    sources?: Array<{ url: string; [key: string]: unknown }>
    caveats?: string[]
    [key: string]: unknown
  }
  [key: string]: unknown
}

const pendingJobs: AnalysisJob[] = []
let workerActive = false
let pushActive = false

export class AnalysisAlreadyRunningError extends Error {}
export class PublishUnavailableError extends Error {}
export class TargetDeletionUnavailableError extends Error {}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '未知分析错误'

const mergeRiskAnalysis = (
  analysis: StoredAnalysis,
  result: Awaited<ReturnType<typeof analyzeRiskModule>>,
) => {
  const previousRisk = analysis.research.find((module) => module.id === 'risk')
  const otherResearch = analysis.research.filter((module) => module.id !== 'risk')
  const research = analysis.research.some((module) => module.id === 'risk')
    ? analysis.research.map((module) => module.id === 'risk' ? result.module : module)
    : [...analysis.research, result.module]
  const otherSourceUrls = new Set(otherResearch.flatMap((module) => module.sourceUrls ?? []))
  const previousRiskUrls = new Set(previousRisk?.sourceUrls ?? [])
  const retainedSources = (analysis.automation?.sources ?? []).filter(
    (source) => !previousRiskUrls.has(source.url) || otherSourceUrls.has(source.url),
  )
  const sourceMap = new Map(
    [...result.sources, ...retainedSources].map((source) => [source.url, source]),
  )
  const caveats = [...new Set([...(analysis.automation?.caveats ?? []), ...result.caveats])]
  const status = otherResearch.some((module) => module.rating === 'negative')
    ? '否决 / 暂停'
    : otherResearch.some((module) => module.rating === 'uncertain') || result.module.rating !== 'positive'
      ? '待验证'
      : '待人工签字'

  return {
    ...analysis,
    company: { ...analysis.company, status },
    research,
    automation: {
      ...(analysis.automation ?? {}),
      status: 'ai',
      valuationGeneratedAt: analysis.automation?.valuationGeneratedAt ?? analysis.automation?.generatedAt,
      generatedAt: result.generatedAt,
      model: result.model,
      sources: [...sourceMap.values()].slice(0, 20),
      caveats: caveats.slice(-20),
    },
  }
}

const executeAnalysis = async ({ symbol, mode }: AnalysisJob) => {
  try {
    if (mode === 'risk') {
      const existing = await readAnalysis<StoredAnalysis>(symbol)
      const result = await analyzeRiskModule(symbol)
      const analysis = mergeRiskAnalysis(existing, result)
      await saveAnalysis(analysis)
      await updateTask(symbol, {
        name: analysis.company.name,
        market: analysis.company.market,
        status: 'ready',
        lastAnalyzedAt: result.generatedAt,
        lastError: null,
        hasAnalysis: true,
        pendingPush: true,
      })
      return
    }

    const result = await analyzeSymbol(symbol, forensicBriefFor(symbol))
    const completedAt = result.analysis.automation.generatedAt
    await saveAnalysis(result.analysis)
    await updateTask(symbol, {
      name: result.analysis.company.name,
      market: result.analysis.company.market,
      status: 'ready',
      lastAnalyzedAt: completedAt,
      lastError: null,
      hasAnalysis: true,
      pendingPush: true,
      nextReviewAt: result.analysis.automation.nextReviewAt,
      reviewReason: result.analysis.automation.reviewReason,
      reviewSource: result.analysis.automation.reviewSource,
    })
  } catch (error) {
    const message = errorMessage(error).slice(0, 2000)
    console.error(`analysis failed for ${symbol}`, message)
    await updateTask(symbol, { status: 'failed', lastError: message })
  }
}

const drainQueue = async () => {
  if (workerActive) return
  workerActive = true
  try {
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift()
      if (!job) continue
      if (job.mode === 'risk') {
        const batch = [job]
        while (batch.length < 4 && pendingJobs[0]?.mode === 'risk') {
          const next = pendingJobs.shift()
          if (next) batch.push(next)
        }
        await Promise.all(batch.map(executeAnalysis))
        continue
      }
      await executeAnalysis(job)
    }
  } finally {
    workerActive = false
  }
}

const enqueue = async (symbol: string, mode: JobMode) => {
  if (pushActive) throw new AnalysisAlreadyRunningError('正在批量推送，请完成后再启动分析。')
  const task = await getTask(symbol)
  if (!task) throw new Error('标的不存在。')
  if (mode === 'risk' && !task.hasAnalysis) {
    throw new AnalysisAlreadyRunningError('该标的尚无完整分析，不能单独重跑反方。')
  }
  if (task.status === 'analyzing') {
    throw new AnalysisAlreadyRunningError('该标的正在分析。')
  }

  const requestedAt = new Date().toISOString()
  await updateTask(symbol, { status: 'analyzing', requestedAt, lastError: null })
  pendingJobs.push({ symbol, mode })
  void drainQueue().catch((error) => console.error('analysis queue failed', errorMessage(error)))

  return {
    symbol,
    trigger: mode === 'risk' ? 'risk-refresh' : task.hasAnalysis ? 'refresh' : 'initial',
    status: 'queued',
    requestedAt,
  }
}

export const enqueueAnalysis = async (symbol: string) => enqueue(symbol, 'full')
export const enqueueRiskAnalysis = async (symbol: string) => enqueue(symbol, 'risk')

export const deleteTarget = async (symbol: string) => {
  if (pushActive) throw new TargetDeletionUnavailableError('正在批量推送，请完成后再删除标的。')
  const task = await getTask(symbol)
  if (!task) throw new TargetDeletionUnavailableError('标的不存在。')
  if (task.status === 'analyzing') {
    throw new TargetDeletionUnavailableError('该标的正在分析，请完成后再删除。')
  }

  const deletion = await deleteAnalysis(symbol)
  const pendingPush = Boolean(task.lastPublishedAt)
  await removeTask(symbol, pendingPush)
  return { symbol, removedAnalysis: deletion.removed, pendingPush }
}

export const pushPendingAnalyses = async () => {
  if (pushActive) throw new PublishUnavailableError('正在批量推送，请勿重复操作。')
  pushActive = true
  try {
    const tasks = await listTasks()
    if (tasks.some((task) => task.status === 'analyzing')) {
      throw new PublishUnavailableError('仍有标的正在分析，请全部完成后再推送。')
    }

    const symbols = tasks.filter((task) => task.pendingPush).map((task) => task.symbol)
    const deletedSymbols = await listPendingDeletions()
    if (symbols.length === 0 && deletedSymbols.length === 0) {
      return { pushed: false, count: 0, symbols: [], deletedSymbols: [] }
    }

    const result = await pushAnalyses(symbols, deletedSymbols)
    const publishedAt = new Date().toISOString()
    await markChangesPublished(symbols, deletedSymbols, publishedAt)
    return {
      pushed: true,
      committed: result.committed,
      count: symbols.length + deletedSymbols.length,
      symbols,
      deletedSymbols,
      publishedAt,
    }
  } finally {
    pushActive = false
  }
}
