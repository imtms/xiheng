import { listTasks, type AnalysisTask } from '../services/tasks.js'
import { symbolKey } from './model.js'
import { reportCatalog } from './reports.js'
import { syncAllReports } from './service.js'

// Observe completed valuations without changing the AI worker, publication or its error semantics.
export function completed(previous: Map<string, string | null>, tasks: AnalysisTask[]) {
  const changed = new Set<string>()
  for (const t of tasks) {
    if (
      t.status === 'ready' &&
      t.hasAnalysis &&
      t.lastAnalyzedAt &&
      t.lastAnalyzedAt !== previous.get(t.symbol)
    )
      changed.add(symbolKey(t.symbol))
  }
  return changed
}
export async function startIntake() {
  const snapshot = async () => (await listTasks()).map((t) => ({ ...t }))
  const versions = (tasks: AnalysisTask[]) => new Map(tasks.map((t) => [t.symbol, t.lastAnalyzedAt] as const))
  let previous = versions(await snapshot())
  let stopped = false
  async function poll() {
    try {
      const tasks = await snapshot()
      const changed = completed(previous, tasks)
      if (changed.size) {
        const { targets } = await reportCatalog(changed)
        const full = new Set(targets.filter((t) => t.valuationGeneratedAt === t.analyzedAt).map((t) => t.key))
        if (full.size && !stopped) await syncAllReports(undefined, full)
      }
      previous = versions(tasks)
    } catch {
      console.warn('候选接收暂未完成，将重试，不会重新调用 AI')
    }
    if (!stopped) {
      timer = setTimeout(poll, 15000)
      timer.unref()
    }
  }
  let timer = setTimeout(poll, 15000)
  timer.unref()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
