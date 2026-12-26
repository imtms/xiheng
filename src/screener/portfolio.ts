import { z } from 'zod'
import cn from './config/watchlist/cn_core.json' with { type: 'json' }
import us from './config/watchlist/us_core.json' with { type: 'json' }
import {
  targetSchema,
  macroSchema,
  quoteSchema,
  policy,
  fallbackMacro,
  round,
  now,
  type ExternalRating,
  type Target,
} from './model.js'
import { gateNames, evaluate, type Evaluation } from './valuation.js'

export const presets = [...cn, ...us].map((t) =>
  targetSchema.parse({ ...t, source: 'preset', review_status: 'verified', evidence_tier: 'audited_preset' }),
)
export const stateSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  custom: z.array(targetSchema),
  macro: macroSchema,
  quotes: z.record(z.string(), quoteSchema),
  generated_at: z.string(),
  warning: z.string().default(''),
})
export type State = z.infer<typeof stateSchema>
export const initial = (): State => ({
  version: 1,
  revision: 0,
  custom: [],
  macro: fallbackMacro,
  quotes: {},
  generated_at: '',
  warning: '',
})
export function targets(state: State) {
  const map = new Map(presets.map((t) => [t.symbol, t]))
  for (const t of state.custom)
    map.set(t.symbol, { ...t, source: 'custom', overrides_preset: presets.some((p) => p.symbol === t.symbol) })
  return map
}
export const sentinels = (t: Target) =>
  t.sentinels.map((s) => {
    const { id: sentinel_id, name: metric, current, threshold, op, ...rest } = s
    const breached = {
      lt: current < threshold,
      lte: current <= threshold,
      gt: current > threshold,
      gte: current >= threshold,
    }[op]
    return { symbol: t.symbol, name: t.name, sentinel_id, metric, current, threshold, op, breached, ...rest }
  })
function compareAH(t: Target, a: number, h: number, fx: number) {
  const tax = policy.portfolio_guardrails.ah_dividend_tax,
    y = t.dividend_yield_pct ?? 3
  const connect = round(y * tax.hk_stock_connect * 7.5, 1),
    offshore = round(y * tax.hk_offshore * 7.5, 1)
  const discount = (1 - (h * fx) / a) * 100
  return {
    symbol: t.symbol,
    name: t.name,
    review_status: t.review_status,
    ah_pair_code: t.ah_pair_code,
    a_price_cny: round(a),
    h_price_hkd: round(h),
    h_price_cny: round(h * fx),
    hkd_cny: fx,
    h_discount_pct: round(discount),
    dividend_yield_pct: y,
    connect_breakeven_disc_pct: connect,
    offshore_breakeven_disc_pct: offshore,
    winner_connect: discount < connect ? 'A_SHARE' : 'H_SHARE',
    connect_recommendation: discount < connect ? '港股通税后倾向 A 股' : '港股通税后倾向 H 股',
    offshore_recommendation: `离岸账户平衡点 ${offshore}%，倾向 ${discount < offshore ? 'A' : 'H'} 股`,
  }
}
export function audit(items: Evaluation[]) {
  const g = policy.portfolio_guardrails
  const cap = g.max_single_real_factor_pct
  const singleCap = g.max_single_stock_cost_pct ?? 20
  const top3Cap = g.max_top3_pct ?? 55
  const groups = new Map<string, { symbols: string[]; weight: number }>()
  const stockWeights: { symbol: string; weight: number }[] = []
  let total = 0,
    count = 0
  for (const row of items) {
    if (row.review_status !== 'verified') continue
    const w = row.gate_status === 'GATE_2_ADD_CORE' ? 10 : row.gate_status === 'GATE_1_STARTER' ? 5 : 0
    if (!w) continue
    const group = groups.get(row.real_factor) || { symbols: [], weight: 0 }
    group.symbols.push(row.symbol)
    group.weight += w
    stockWeights.push({ symbol: row.symbol, weight: w })
    total += w
    count++
    groups.set(row.real_factor, group)
  }
  const factors = [...groups]
    .map(([real_factor, { symbols, weight }]) => {
      const pct = round((weight / total) * 100, 1)
      return { real_factor, symbols, indicative_share_pct: pct, breached: pct > cap }
    })
    .sort((a, b) => b.indicative_share_pct - a.indicative_share_pct)

  stockWeights.sort((a, b) => b.weight - a.weight)
  const max_single_share_pct = total > 0 ? round((stockWeights[0].weight / total) * 100, 1) : 0
  const top3_share_pct =
    total > 0
      ? round(
          (stockWeights.slice(0, 3).reduce((s, x) => s + x.weight, 0) / total) * 100,
          1,
        )
      : 0

  const warnings = factors
    .filter((f) => f.breached)
    .map((f) => `${f.real_factor} 占比 ${f.indicative_share_pct}%，超过 ${cap}% 上限`)
  if (count >= 3 && max_single_share_pct > singleCap)
    warnings.push(`单股示意权重最高 ${max_single_share_pct}%（${stockWeights[0].symbol}），超过 ${singleCap}% 上限`)
  if (count >= 4 && top3_share_pct > top3Cap)
    warnings.push(`前三大示意权重合计 ${top3_share_pct}%，超过 ${top3Cap}% 上限`)

  return {
    actionable_count: count,
    max_single_real_factor_pct: cap,
    max_single_stock_cost_pct: singleCap,
    max_top3_pct: top3Cap,
    max_single_share_pct,
    top3_share_pct,
    factors,
    warnings,
  }
}
const order = Object.keys(gateNames)
export type MonitorOptions = {
  ratings?: Record<string, ExternalRating>
  manifestDates?: Record<string, string>
}
export function monitor(state: State, markets?: string[], opts?: MonitorOptions) {
  const asOf = state.generated_at.slice(0, 10) || now().slice(0, 10)
  const members = [...targets(state).values()].filter((t) => !markets || markets.includes(t.market))
  const missing = members.filter((t) => !state.quotes[t.quote_code]).map((t) => t.symbol)
  const items = members.flatMap((t) => {
    const q = state.quotes[t.quote_code]
    if (!q) return []
    const rating = t.external_rating || opts?.ratings?.[t.symbol]
    const targetWithRating = rating && !t.external_rating ? { ...t, external_rating: rating } : t
    const latestReportDate = opts?.manifestDates?.[t.symbol]?.slice(0, 10)
    const ownDate = t.report_date || t.analyzed_at?.slice(0, 10) || ''
    const report_updated = !!(latestReportDate && ownDate && latestReportDate > ownDate)
    return [
      {
        ...evaluate(targetWithRating, q.price, state.macro, q.historical ? t.report_date : asOf),
        change_pct: q.change_pct,
        historical: !!q.historical,
        report_updated,
        latest_report_date: latestReportDate || undefined,
      },
    ]
  })
  const rank = (stage: 'draft' | 'verified') =>
    items
      .filter((x) => x.review_status === stage)
      .sort(
        (a, b) =>
          order.indexOf(a.gate_status) - order.indexOf(b.gate_status) ||
          b.excess_irr_over_wacc_pct - a.excess_irr_over_wacc_pct ||
          b.fixed_mult_irr_pct - a.fixed_mult_irr_pct,
      )
      .map((r, i) => ({ ...r, rank: i + 1 }))
  const ranked = rank('verified'),
    verified = members.filter((t) => t.review_status === 'verified')
  const ah_arbitrage = members.flatMap((t) => {
    const a = state.quotes[t.quote_code],
      h = t.ah_pair_code && state.quotes[t.ah_pair_code]
    return a && h ? [compareAH(t, a.price, h.price, state.macro.hkd_cny)] : []
  })
  return {
    ranked,
    draft_ranked: rank('draft'),
    factor_audit: audit(ranked),
    sentinels: verified.flatMap(sentinels),
    ah_arbitrage,
    generated_at: state.generated_at,
    revision: state.revision,
    macro: state.macro,
    missing,
    warning: state.warning,
  }
}
export type Monitor = ReturnType<typeof monitor>
export type Row = Monitor['ranked'][number]
