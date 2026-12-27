import { symbolKey } from './model.js'
import type { Scan } from './market.js'

export type StrictCheck = { at: string; period: string; reasons: string[]; financial?: boolean }
export type StrictChecks = Record<string, Record<string, StrictCheck>>

// A loose scan, a missing quote or a partial rerun cannot clear a previously established conflict.
export function mergeStrict(previous: StrictChecks, sheet: Scan | null): StrictChecks {
  if (!sheet?.strict) return previous
  const next = { ...previous }
  for (const r of [...sheet.passed, ...sheet.rejected]) {
    const period = r.report_end
    if (!period) continue
    const key = symbolKey(r.symbol)
    const prior = next[key]?.[period]
    if (prior && prior.at > sheet.generated_at) continue
    const reasons = r.passed ? [] : r.fail_reasons?.length ? [...r.fail_reasons] : ['严格筛选未通过']
    if (r.valuation_error) reasons.push(r.valuation_error)
    if (sheet.limit && prior?.reasons.length && !reasons.length) continue
    next[key] = {
      ...next[key],
      [period]: {
        at: sheet.generated_at,
        period,
        reasons,
        financial: sheet.version ? r.is_financial : undefined,
      },
    }
  }
  return next
}
