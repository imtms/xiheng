import type { Scan, ScanRow } from './market.js'
import { round, symbolKey } from './model.js'

// Outcomes are supplied separately. Never backfill the membership of an old cohort.
export type Outcome = {
  symbol: string
  scan_at: string
  report_end: string
  through: string
  ni_next_4q_b?: number
  fcf_next_4q_b?: number
  total_return_1y_pct?: number
  total_return_3y_pct?: number
  total_return_5y_pct?: number
}

export function cohorts(scan: Scan, outcomes: Outcome[] = []) {
  const bySymbol = new Map<string, Outcome>()
  for (const o of outcomes) {
    if (o.scan_at !== scan.generated_at || !Number.isFinite(Date.parse(o.through))) continue
    const key = symbolKey(o.symbol)
    if (bySymbol.has(key)) throw Error('同一快照随访记录重复 ' + key)
    bySymbol.set(key, o)
  }
  const top = new Set(scan.passed.slice(0, 10).map((r) => r.symbol))
  const rows = [...scan.passed, ...scan.rejected]
  const groups = new Map<string, ScanRow[]>()
  for (const r of rows) {
    const size = r.mkt_cap_b < 10 ? '<10B' : r.mkt_cap_b < 100 ? '10–100B' : '≥100B'
    const pools = ['全样本', r.passed ? '通过' : '未通过']
    if (top.has(r.symbol)) pools.push('前十')
    if (r.draft_verdict === '初估值得精算') pools.push('首选')
    if (r.pe && r.pe > 0 && r.pe <= 15) pools.push('简单对照 PE≤15')
    for (const pool of pools) {
      for (const key of [
        pool,
        [pool, r.market, r.sector || '行业未知', size, r.report_end.slice(0, 4)].join('/'),
      ]) {
        const group = groups.get(key) || []
        group.push(r)
        groups.set(key, group)
      }
    }
  }
  const average = (xs: number[]) => ({
    n: xs.length,
    mean: xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null,
  })
  const summary = [...groups].map(([group, members]) => {
    const metric = (years: number, read: (r: ScanRow, o: Outcome) => number | undefined) =>
      average(
        members.flatMap((r) => {
          const o = bySymbol.get(symbolKey(r.symbol))
          if (!o || o.report_end !== r.report_end) return []
          const due = new Date((years ? scan.generated_at.slice(0, 10) : r.report_end) + 'T00:00:00Z')
          due.setUTCFullYear(due.getUTCFullYear() + (years || 1))
          if (!(Date.parse(o.through) >= +due)) return []
          const x = read(r, o)
          return x != null && Number.isFinite(x) ? [x] : []
        }),
      )
    return {
      group,
      count: members.length,
      // Flat TTM forecast is a reproducible baseline. Do not compare an enterprise forecast to net income.
      ni_flat_mae_b: metric(0, (r, o) =>
        !r.quick_only && !r.data_gaps?.length && o.ni_next_4q_b != null
          ? Math.abs(o.ni_next_4q_b - r.ni_b)
          : undefined,
      ),
      fcf_flat_mae_b: metric(0, (r, o) =>
        !r.is_financial && r.fcf_ex_sbc_b != null && o.fcf_next_4q_b != null
          ? Math.abs(o.fcf_next_4q_b - r.fcf_ex_sbc_b)
          : undefined,
      ),
      return_1y_pct: metric(1, (_, o) => o.total_return_1y_pct),
      return_3y_pct: metric(3, (_, o) => o.total_return_3y_pct),
      return_5y_pct: metric(5, (_, o) => o.total_return_5y_pct),
    }
  })
  const top_sectors: Record<string, number> = {}
  for (const r of scan.passed.slice(0, 10)) {
    const sector = r.sector || '行业未知'
    top_sectors[sector] = (top_sectors[sector] || 0) + 1
  }
  return {
    scan_at: scan.generated_at,
    version: scan.version,
    strict: scan.strict,
    missing: scan.stats.scanned_target_count - rows.length,
    top_sectors,
    summary,
  }
}
