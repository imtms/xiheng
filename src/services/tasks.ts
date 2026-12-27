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
> &
  Partial<
    Pick<AnalysisTask, 'lastPublishedAt' | 'pendingPush' | 'nextReviewAt' | 'reviewReason' | 'reviewSource'>
  >

const tasksFile = path.resolve(process.env.TASKS_FILE?.trim() || path.resolve(process.cwd(), 'data/tasks.json'))
let tasks = new Map<string, AnalysisTask>()
let pendingDeletions = new Set<string>()
let saveQueue = Promise.resolve()

const persist = async (next = tasks, deleted = pendingDeletions) => {
  await mkdir(path.dirname(tasksFile), { recursive: true })
  const temporaryPath = `${tasksFile}.${process.pid}.tmp`
  await writeFile(
    temporaryPath,
    JSON.stringify({ tasks: [...next.values()], pendingDeletions: [...deleted].sort() }, null, 2) + '\n',
    'utf8',
  )
  await rename(temporaryPath, tasksFile)
}

// Publish a new in-memory snapshot only after it has been written successfully.
// A failed write must not poison the queue or leave a phantom running task.
function changeTasks<T>(apply: (next: Map<string, AnalysisTask>, deleted: Set<string>) => T) {
  const result = saveQueue.then(async () => {
    const next = new Map(tasks)
    const deleted = new Set(pendingDeletions)
    const value = apply(next, deleted)
    await persist(next, deleted)
    tasks = next
    pendingDeletions = deleted
    return value
  })
  saveQueue = result.then(
    () => {},
    () => {},
  )
  return result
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
        lastPublishedAt:
          task.lastPublishedAt === undefined
            ? task.hasAnalysis && !task.pendingPush
              ? task.lastAnalyzedAt
              : null
            : task.lastPublishedAt,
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
      lastPublishedAt: existing ? existing.lastPublishedAt : target.analyzedAt,
      lastError: existing?.lastError ?? null,
      hasAnalysis: true,
      pendingPush: existing?.pendingPush ?? false,
      nextReviewAt: manifestReviewAt ?? existingReviewAt ?? migratedReview.nextReviewAt,
      reviewReason: manifestReviewAt
        ? (target.reviewReason ?? '按当前分析安排复核。')
        : existingReviewAt
          ? (existing?.reviewReason ?? '按当前分析安排复核。')
          : migratedReview.reviewReason,
      reviewSource: manifestReviewAt
        ? (target.reviewSource ?? 'ai')
        : existingReviewAt
          ? (existing?.reviewSource ?? 'migration')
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
      return (
        (left.nextReviewAt ?? '').localeCompare(right.nextReviewAt ?? '') ||
        left.symbol.localeCompare(right.symbol)
      )
    }
    return (
      (right.lastAnalyzedAt ?? right.requestedAt).localeCompare(left.lastAnalyzedAt ?? left.requestedAt) ||
      right.requestedAt.localeCompare(left.requestedAt) ||
      left.symbol.localeCompare(right.symbol)
    )
  })
}

export const getTask = async (symbol: string) => {
  await saveQueue
  return (
    tasks.get(normalizeSymbol(symbol)) ??
    [...tasks.values()].find((task) => symbolKey(task.symbol) === symbolKey(symbol)) ??
    null
  )
}

export const listPendingDeletions = async () => {
  await saveQueue
  return [...pendingDeletions].sort()
}

export const createTasks = (symbols: string[]) =>
  changeTasks((next) => {
    const known = new Map([...next.values()].map((task) => [symbolKey(task.symbol), task]))
    return symbols.map((rawSymbol) => {
      const symbol = requireValidSymbol(rawSymbol)
      const existing = next.get(symbol) ?? known.get(symbolKey(symbol))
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
      next.set(symbol, task)
      known.set(symbolKey(symbol), task)
      return { task, created: true }
    })
  })

export const createTask = async (symbol: string) => (await createTasks([symbol]))[0]

export const updateTask = (rawSymbol: string, patch: Partial<Omit<AnalysisTask, 'symbol'>>) =>
  changeTasks((next, deleted) => {
    const symbol = requireValidSymbol(rawSymbol)
    const task = next.get(symbol)
    if (!task) throw new Error('标的不存在。')
    const updated = { ...task, ...patch }
    if (patch.status !== undefined) {
      const allowed =
        task.status === 'analyzing'
          ? patch.status === 'failed' || patch.status === 'ready'
          : patch.status === 'analyzing'
      if (!allowed || (patch.status === 'ready' && !updated.hasAnalysis))
        throw Error('分析状态已变化，请刷新任务。')
    }
    if (updated.pendingPush && !updated.hasAnalysis) throw Error('尚无可发布的分析。')
    if (patch.hasAnalysis === true) deleted.delete(symbol)
    next.set(symbol, updated)
    return updated
  })

export const removeTasks = (symbols: string[]) =>
  changeTasks((next, deleted) =>
    symbols.map((rawSymbol) => {
      const symbol = requireValidSymbol(rawSymbol)
      const task = next.get(symbol)
      if (!task) throw new Error('标的不存在。')
      if (task.status === 'analyzing') throw Error('请等待标的分析完成。')
      next.delete(symbol)
      if (task.lastPublishedAt) deleted.add(symbol)
      return task
    }),
  )

export const markChangesPublished = (rawSymbols: string[], rawDeletedSymbols: string[], publishedAt: string) =>
  changeTasks((next, deleted) => {
    for (const rawSymbol of rawSymbols) {
      const symbol = requireValidSymbol(rawSymbol)
      const task = next.get(symbol)
      if (!task?.pendingPush || task.status === 'analyzing') throw Error('待发布标的已变化。')
      next.set(symbol, { ...task, pendingPush: false, lastPublishedAt: publishedAt })
    }
    for (const rawSymbol of rawDeletedSymbols) deleted.delete(requireValidSymbol(rawSymbol))
  })
