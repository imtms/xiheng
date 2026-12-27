import { createHash } from 'node:crypto'
import { analyzeRiskModule, analyzeSymbol } from './analyzer.js'
import { forensicBriefFor } from '../screener/service.js'
import { symbolKey } from '../screener/model.js'
import type { ReviewSource } from '../lib/review.js'
import { deleteAnalysis, pushAnalyses, readAnalysis, saveAnalysis } from './repository.js'
import {
  createTask,
  createTasks,
  getTask,
  listPendingDeletions,
  listTasks,
  markChangesPublished,
  removeTasks,
  updateTask,
} from './tasks.js'

type JobMode = 'full' | 'risk'
interface AnalysisJob {
  symbol: string
  mode: JobMode
}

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
const changing = new Set<string>()

// Reserve before the first await, including for alternate exchange spellings.
async function withTarget<T>(
  symbol: string | string[],
  run: () => Promise<T>,
  Failure: new (message: string) => Error,
) {
  const keys = (typeof symbol === 'string' ? [symbol] : symbol).map(symbolKey)
  if (pushActive || keys.some((key) => changing.has(key)))
    throw new Failure('正在发布或处理该标的，请稍后再试。')
  for (const key of keys) changing.add(key)
  try {
    return await run()
  } finally {
    for (const key of keys) changing.delete(key)
  }
}

export class AnalysisAlreadyRunningError extends Error {}
export class PublishUnavailableError extends Error {}
export class TargetDeletionUnavailableError extends Error {}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '未知分析错误')

const mergeRiskAnalysis = (analysis: StoredAnalysis, result: Awaited<ReturnType<typeof analyzeRiskModule>>) => {
  const previousRisk = analysis.research.find((module) => module.id === 'risk')
  const otherResearch = analysis.research.filter((module) => module.id !== 'risk')
  const research = analysis.research.some((module) => module.id === 'risk')
    ? analysis.research.map((module) => (module.id === 'risk' ? result.module : module))
    : [...analysis.research, result.module]
  const otherSourceUrls = new Set(otherResearch.flatMap((module) => module.sourceUrls ?? []))
  const previousRiskUrls = new Set(previousRisk?.sourceUrls ?? [])
  const retainedSources = (analysis.automation?.sources ?? []).filter(
    (source) => !previousRiskUrls.has(source.url) || otherSourceUrls.has(source.url),
  )
  const sourceMap = new Map([...result.sources, ...retainedSources].map((source) => [source.url, source]))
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
      if (symbolKey(existing.company.symbol) !== symbolKey(symbol))
        throw Error('原报告与分析任务的证券代码不一致。')
      const result = await analyzeRiskModule(symbol)
      const analysis = mergeRiskAnalysis(existing, result)
      analysis.company.symbol = symbol
      await saveAnalysis(analysis, () =>
        updateTask(symbol, {
          name: analysis.company.name,
          market: analysis.company.market,
          status: 'ready',
          lastAnalyzedAt: result.generatedAt,
          lastError: null,
          hasAnalysis: true,
          pendingPush: true,
        }),
      )
      return
    }

    const result = await analyzeSymbol(symbol, forensicBriefFor(symbol))
    const completedAt = result.analysis.automation.generatedAt
    await saveAnalysis(result.analysis, () =>
      updateTask(symbol, {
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
      }),
    )
  } catch (error) {
    const message = errorMessage(error).slice(0, 2000)
    console.error(`analysis failed for ${symbol}`, message)
    try {
      await updateTask(symbol, { status: 'failed', lastError: message })
    } catch (writeError) {
      // A persistence failure on this symbol must not strand the rest of the queue.
      console.error(`failed to record analysis failure for ${symbol}`, errorMessage(writeError))
    }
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

export const addTasks = (symbols: string[]) =>
  withTarget(symbols, () => createTasks(symbols), AnalysisAlreadyRunningError)

export const addTask = (symbol: string) =>
  withTarget(symbol, () => createTask(symbol), AnalysisAlreadyRunningError)

const enqueue = (raw: string, mode: JobMode) =>
  withTarget(
    raw,
    async () => {
      const task = mode === 'full' ? (await createTask(raw)).task : await getTask(raw)
      if (!task) throw new AnalysisAlreadyRunningError('标的不存在。')
      const symbol = task.symbol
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
    },
    AnalysisAlreadyRunningError,
  )

export const enqueueAnalysis = async (symbol: string) => enqueue(symbol, 'full')
export const enqueueRiskAnalysis = async (symbol: string) => enqueue(symbol, 'risk')

export async function adminSnapshot() {
  const [targets, pendingDeletions] = await Promise.all([listTasks(), listPendingDeletions()])
  const version = createHash('sha256')
    .update(JSON.stringify([targets, pendingDeletions]))
    .digest('hex')
  return { targets, pendingDeletions, version }
}

export const deleteTargets = (raw: string[], version?: string) =>
  withTarget(
    raw,
    async () => {
      const snapshot = await adminSnapshot()
      if (version !== undefined && version !== snapshot.version)
        throw new TargetDeletionUnavailableError('分析列表已变化，请刷新后核对。')
      const tasks = raw.map((symbol) => {
        const task =
          snapshot.targets.find((t) => t.symbol === symbol) ??
          snapshot.targets.find((t) => symbolKey(t.symbol) === symbolKey(symbol))
        if (!task || task.status === 'analyzing')
          throw new TargetDeletionUnavailableError('标的不存在或正在分析。')
        return task
      })
      const symbols = [...new Set(tasks.map((t) => t.symbol))]
      const deletion = await deleteAnalysis(symbols, () => removeTasks(symbols))
      return {
        symbol: symbols[0],
        count: symbols.length,
        removedAnalysis: deletion.removed,
        pendingPush: tasks.some((t) => !!t.lastPublishedAt),
      }
    },
    TargetDeletionUnavailableError,
  )

export const deleteTarget = (raw: string) => deleteTargets([raw])

export const pushPendingAnalyses = async (version?: string) => {
  if (pushActive || changing.size) throw new PublishUnavailableError('正在处理标的或批量推送，请稍后再试。')
  pushActive = true
  try {
    const { targets: tasks, pendingDeletions: deletedSymbols, version: current } = await adminSnapshot()
    if (version !== undefined && version !== current)
      throw new PublishUnavailableError('待发布内容已变化，请刷新后核对。')
    if (tasks.some((task) => task.status === 'analyzing')) {
      throw new PublishUnavailableError('仍有标的正在分析，请全部完成后再推送。')
    }

    const symbols = tasks.filter((task) => task.pendingPush).map((task) => task.symbol)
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
