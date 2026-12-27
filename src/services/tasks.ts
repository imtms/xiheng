import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createMigrationReviewSchedule,
  isReviewDue,
  isValidReviewAt,
  type ReviewSource,
} from '../lib/review.js'
import { symbolKey } from '../screener/model.js'
import { normalizeSymbol, requireValidSymbol } from '../lib/symbol.js'
import { readManifest } from './repository.js'

export type TaskStatus = 'waiting' | 'analyzing' | 'ready' | 'failed'

export interface AnalysisTask {
  symbol: string
  name: string | null
  market: string | null
  status: TaskStatus
  requestedAt: string
  lastAnalyzedAt: string | null
  lastPublishedAt: string | null
  lastError: string | null
  hasAnalysis: boolean
  pendingPush: boolean
  nextReviewAt: string | null
  reviewReason: string | null
  reviewSource: ReviewSource | null
}

type StoredAnalysisTask = Omit<
  AnalysisTask,
  'lastPublishedAt' | 'pendingPush' | 'nextReviewAt' | 'reviewReason' | 'reviewSource'
> & Partial<Pick<
  AnalysisTask,
  'lastPublishedAt' | 'pendingPush' | 'nextReviewAt' | 'reviewReason' | 'reviewSource'
>>

const tasksFile = path.resolve(process.env.TASKS_FILE?.trim() || path.resolve(process.cwd(), 'data/tasks.json'))
const tasks = new Map<string, AnalysisTask>()
const pendingDeletions = new Set<string>()
let saveQueue = Promise.resolve()

const persist = () => {
  const snapshot = [...tasks.values()]
  const deletionSnapshot = [...pendingDeletions].sort()
  saveQueue = saveQueue.then(async () => {
    await mkdir(path.dirname(tasksFile), { recursive: true })
    const temporaryPath = `${tasksFile}.${process.pid}.tmp`
    await writeFile(
      temporaryPath,
      `${JSON.stringify({ tasks: snapshot, pendingDeletions: deletionSnapshot }, null, 2)}\n`,
      'utf8',
    )
    await rename(temporaryPath, tasksFile)
  })
  return saveQueue
}

export const initializeTasks = async () => {
  try {
    const stored = JSON.parse(await readFile(tasksFile, 'utf8')) as {
      tasks?: StoredAnalysisTask[]
      pendingDeletions?: string[]
    }
    for (const task of stored.tasks ?? []) {
      tasks.set(task.symbol, {
        ...task,
        lastPublishedAt: task.lastPublishedAt ?? (task.hasAnalysis ? task.lastAnalyzedAt : null),
        pendingPush: task.pendingPush === true,
        nextReviewAt: task.nextReviewAt ?? null,
        reviewReason: task.reviewReason ?? null,
        reviewSource: task.reviewSource ?? null,
      })
    }
    for (const rawSymbol of stored.pendingDeletions ?? []) {
      try {
        pendingDeletions.add(requireValidSymbol(rawSymbol))
      } catch {
        console.warn(`Ignoring invalid pending deletion symbol: ${rawSymbol}`)
      }
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : ''
    if (code !== 'ENOENT') throw error
  }

  const manifest = await readManifest()
  for (const target of manifest.targets) {
    const existing = tasks.get(target.symbol)
    const migratedReview = createMigrationReviewSchedule(target.analyzedAt)
    const manifestReviewAt = isValidReviewAt(target.nextReviewAt) ? target.nextReviewAt : null
    const existingReviewAt = isValidReviewAt(existing?.nextReviewAt) ? existing.nextReviewAt : null
    tasks.set(target.symbol, {
      symbol: target.symbol,
      name: target.name,
      market: target.market,
      status: existing?.status === 'analyzing' || existing?.status === 'failed' ? existing.status : 'ready',
      requestedAt: existing?.requestedAt ?? target.analyzedAt,
      lastAnalyzedAt: existing?.lastAnalyzedAt ?? target.analyzedAt,
      lastPublishedAt: existing?.lastPublishedAt ?? (existing?.pendingPush ? null : target.analyzedAt),
      lastError: existing?.lastError ?? null,
      hasAnalysis: true,
      pendingPush: existing?.pendingPush ?? false,
      nextReviewAt: manifestReviewAt ?? existingReviewAt ?? migratedReview.nextReviewAt,
      reviewReason: manifestReviewAt
        ? target.reviewReason ?? '按当前分析安排复核。'
        : existingReviewAt
          ? existing?.reviewReason ?? '按当前分析安排复核。'
          : migratedReview.reviewReason,
      reviewSource: manifestReviewAt
        ? target.reviewSource ?? 'ai'
        : existingReviewAt
          ? existing?.reviewSource ?? 'migration'
          : migratedReview.reviewSource,
    })
  }
  await persist()
}

export const recoverInterruptedTasks = async () => {
  let changed = false
  for (const task of tasks.values()) {
    if (task.status === 'analyzing') {
      task.status = 'failed'
      task.lastError = '后台服务重启，之前的分析任务已中断，请重新启动。'
      changed = true
    }
  }
  if (changed) await persist()
}

export const listTasks = async () => {
  await saveQueue
  const sortGroup = (task: AnalysisTask) => {
    if (task.status === 'analyzing') return 0
    if (task.pendingPush) return 1
    if (isReviewDue(task.nextReviewAt)) return 2
    if (task.status === 'waiting') return 3
    if (task.status === 'failed') return 4
    return 5
  }

  return [...tasks.values()].sort((left, right) => {
    const groupOrder = sortGroup(left) - sortGroup(right)
    if (groupOrder !== 0) return groupOrder
    if (isReviewDue(left.nextReviewAt) && isReviewDue(right.nextReviewAt)) {
      return (left.nextReviewAt ?? '').localeCompare(right.nextReviewAt ?? '')
        || left.symbol.localeCompare(right.symbol)
    }
    return (right.lastAnalyzedAt ?? right.requestedAt).localeCompare(
      left.lastAnalyzedAt ?? left.requestedAt,
    )
      || right.requestedAt.localeCompare(left.requestedAt)
      || left.symbol.localeCompare(right.symbol)
  })
}

export const getTask = async (symbol: string) => {
  await saveQueue
  return tasks.get(normalizeSymbol(symbol)) ?? null
}

export const listPendingDeletions = async () => {
  await saveQueue
  return [...pendingDeletions].sort()
}

export const createTask = async (rawSymbol: string) => {
  const symbol = requireValidSymbol(rawSymbol)
  const existing =
    tasks.get(symbol) ?? [...tasks.values()].find((task) => symbolKey(task.symbol) === symbolKey(symbol))
  if (existing) return { task: existing, created: false }

  const task: AnalysisTask = {
    symbol,
    name: null,
    market: null,
    status: 'waiting',
    requestedAt: new Date().toISOString(),
    lastAnalyzedAt: null,
    lastPublishedAt: null,
    lastError: null,
    hasAnalysis: false,
    pendingPush: false,
    nextReviewAt: null,
    reviewReason: null,
    reviewSource: null,
  }
  tasks.set(symbol, task)
  await persist()
  return { task, created: true }
}

export const updateTask = async (rawSymbol: string, patch: Partial<Omit<AnalysisTask, 'symbol'>>) => {
  const symbol = requireValidSymbol(rawSymbol)
  const task = tasks.get(symbol)
  if (!task) throw new Error('标的不存在。')
  Object.assign(task, patch)
  if (patch.hasAnalysis === true) pendingDeletions.delete(symbol)
  await persist()
  return task
}

export const removeTask = async (rawSymbol: string, publishDeletion: boolean) => {
  const symbol = requireValidSymbol(rawSymbol)
  const task = tasks.get(symbol)
  if (!task) throw new Error('标的不存在。')
  tasks.delete(symbol)
  if (publishDeletion) pendingDeletions.add(symbol)
  await persist()
  return task
}

export const markChangesPublished = async (
  rawSymbols: string[],
  rawDeletedSymbols: string[],
  publishedAt: string,
) => {
  for (const rawSymbol of rawSymbols) {
    const symbol = requireValidSymbol(rawSymbol)
    const task = tasks.get(symbol)
    if (!task) throw new Error(`标的 ${symbol} 不存在。`)
    task.pendingPush = false
    task.lastPublishedAt = publishedAt
  }
  for (const rawSymbol of rawDeletedSymbols) {
    pendingDeletions.delete(requireValidSymbol(rawSymbol))
  }
  await persist()
}
