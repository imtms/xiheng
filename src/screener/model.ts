import { z } from 'zod'
import policy from './config/policy.json' with { type: 'json' }
export { policy }
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
// Match round-to-even at exactly representable half steps in imported research.
export function round(n: number, digits = 2) {
  const k = 10 ** digits,
    twice = n * 2 * k
  if (Number.isSafeInteger(twice) && twice % 2 !== 0 && Number.isInteger(n * 2 ** (digits + 1)))
    return (2 * Math.round(twice / 4)) / k
  return Number(n.toFixed(digits))
}
export const now = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
export const business = z.enum(['compounder', 'cash_cow', 'cyclical_leader'])
export const ai = z.enum(['L0', 'L1', 'L2', 'L3'])
export const stage = z.enum(['draft', 'verified'])
const n = z.number(),
  positive = n.positive()
export const priority = z.enum(['P0', 'P1', 'P2'])
export const operator = z.enum(['lt', 'lte', 'gt', 'gte'])
export const autoMetric = z.enum(['pe', 'pb', 'opm_pct', 'fcf_to_ni_pct', 'nd_ebitda', 'roe_pct', 'rote_pct'])
const sentinel = z.object({
  id: z.string(),
  name: z.string(),
  priority,
  op: operator,
  current: n,
  threshold: n,
  unit: z.string(),
  action: z.string(),
  auto_metric: autoMetric.optional(),
})
export type Sentinel = z.infer<typeof sentinel>
export const externalRatingSchema = z.object({
  source: z.string().default('Morningstar'),
  star_rating: z.number().int().min(1).max(5).optional(),
  moat: z.enum(['Wide', 'Narrow', 'None']).optional(),
  fair_value: positive.optional(),
  updated_at: z.string().optional(),
})
export type ExternalRating = z.infer<typeof externalRatingSchema>
export const evidenceTier = z.enum(['audited_preset', 'xiheng_report', 'auto_screen', 'legacy'])
export type EvidenceTier = z.infer<typeof evidenceTier>
export const modelNames = {
  fcff_dcf: '企业自由现金流',
  insurer_excess_return: '超额收益',
  oe_anchor: '所有者盈余',
} as const
export const modelId = z.enum(['fcff_dcf', 'insurer_excess_return', 'oe_anchor'])
export const industryId = z.enum([
  'original',
  'technology',
  'consumer',
  'bank',
  'insurance',
  'cycle',
  'utility',
  'reit',
])
const overrides = z.record(z.string(), z.number())
export const planSchema = z.strictObject({
  selection: modelId.or(z.literal('auto')),
  industry: industryId,
  inputs: z.strictObject({ fcff_dcf: overrides, insurer_excess_return: overrides, oe_anchor: overrides }),
})
export type Plan = z.infer<typeof planSchema>
export const common = z.object({
  symbol: z.string().min(1),
  name: z.string(),
  market: z.enum(['US', 'CN', 'HK']),
  currency: z.string(),
  quote_code: z.string().regex(/^[A-Za-z0-9.]+$/),
  ah_pair_code: z.string().optional(),
  dividend_yield_pct: n.optional(),
  source: z.enum(['custom', 'preset']).default('custom'),
  review_status: stage.default('draft'),
  overrides_preset: z.boolean().optional(),
  analyst_memo: z.string().optional(),
  analyzed_at: z.string().optional(),
  verified_at: z.string().optional(),
  business_type: business,
  ai_wall: ai,
  real_factor: z.string(),
  moat_direction: z.string().default('stable'),
  screen_risks: z.array(z.object({ code: z.string(), message: z.string() })).optional(),
  strict_failures: z.array(z.string()).optional(),
  analysis_notes: z.array(z.string()).default([]),
  sentinels: z.array(sentinel).default([]),
  forensic_summary: z.record(z.string(), z.union([n, z.string(), z.null()])).optional(),
  financial_source: z.enum(['SEC', 'SEC-IFRS', '东方财富', '东方财富港股']).optional(),
  evidence_tier: evidenceTier.optional(),
  external_rating: externalRatingSchema.optional(),
  sector: z.string().optional(),
  report_symbol: z.string().optional(),
  report_date: z.string().optional(),
  report_generated_at: z.string().optional(),
  scan_at: z.string().optional(),
  edited: z.boolean().optional(),
})
const scenarios = <T extends z.ZodType>(s: T) => z.object({ bear: s, base: s, bull: s })
const projection = z.array(n).length(10)
const reportPath = z.object({
  stub: n,
  stubFlow: n,
  stubPeriod: n,
  periods: projection,
  extra: projection,
  bridgeDelta: n,
  shares: positive,
  nonOp: n,
})
const fcff = z.object({
  prob: n,
  wacc: positive,
  ke: positive,
  g: n,
  ronic: positive,
  tax: n,
  da_pct: n,
  dnwc_pct: n,
  rev_growths: projection,
  ebit_margins: projection,
  capex_pcts: projection,
  report: reportPath.optional(),
})
const insurer = z.object({ prob: n, rote1: n, rote2: n, rotet: n, g1: n, g2: n, gt: n, ke: positive })
const oe = z.object({
  oe0_b: positive,
  g1_5: n,
  g6_10: n,
  gt: n,
  ke_base: positive,
  ke_bear: positive,
  ke_bull: positive,
  excess_cash_b: n.default(0),
  diluted_shares_b: positive,
  fixed_g10: n,
  reinv_drag: n.default(0),
  probabilities: z.tuple([n, n, n]).optional(),
  workspace_bear_anchor: n.optional(),
  workspace_base_anchor: n.optional(),
  workspace_bull_anchor: n.optional(),
})
export const economics = z.discriminatedUnion('model_type', [
  z.object({
    model_type: z.literal('fcff_dcf'),
    base_rev: positive,
    published: z
      .object({
        date: z.string(),
        price: positive,
        bear: n,
        base: n,
        bull: n,
        weighted: n.nullable(),
        irr: n.nullable(),
        growth: n.nullable(),
      })
      .optional(),
    dist_oe0: n,
    fixed_g10: n,
    one_time_buyback_cash: n.optional(),
    bridge: z.object({
      bs_date: z.string(),
      net_only: z.boolean().optional(),
      cash: n,
      min_op_cash: n,
      debt: n,
      non_op_net: n.default(0),
      nci: n.default(0),
      post_bs_outflow: n.default(0),
      diluted_shares: positive,
    }),
    scenarios: scenarios(fcff),
  }),
  z.object({
    model_type: z.literal('insurer_excess_return'),
    bs_date: z.string(),
    tangible_equity_b: positive,
    diluted_shares: positive,
    fixed_g10: n,
    scenarios: scenarios(insurer),
  }),
  z.object({ model_type: z.literal('oe_anchor'), oe_params: oe }),
])
export type Economics = z.infer<typeof economics>
export const targetSchema = common
  .extend({
    lab: z.object({ origin: economics, plan: planSchema, source: z.string() }).optional(),
  })
  .and(economics)
export type Target = z.infer<typeof targetSchema>
export type Model = Target['model_type']
export type FCFF = z.infer<typeof fcff>
export type Insurer = z.infer<typeof insurer>
export type OE = z.infer<typeof oe>
export const macroSchema = z.object({ hkd_cny: positive, usd_cny: positive, us_10y_rf: n, cn_10y_rf: n })
export type Macro = z.infer<typeof macroSchema>
export const fallbackMacro: Macro = { hkd_cny: 0.8558, usd_cny: 7.05, us_10y_rf: 0.0498, cn_10y_rf: 0.0175 }
export const quoteSchema = z.object({
  price: positive,
  change_pct: n.default(0),
  total_mcap_b: positive.nullish(),
  name: z.string().optional(),
  historical: z.boolean().optional(),
  as_of: z.string().optional(),
  via: z.enum(['scan', 'report', 'market']).optional(),
})
export type Quote = z.infer<typeof quoteSchema>
export function ticker(raw: string) {
  const text = raw
    .trim()
    .toUpperCase()
    .replace(/^(\d{6})\.SS$/, '$1.SH')
    .replace(/^(SH|SZ|BJ)(\d{6})$/, '$2.$1')
  const cn = /^(\d{6})(?:\.(SH|SZ|BJ))?$/.exec(text)
  if (cn) {
    const code = cn[1],
      suffix = cn[2] || (/^[69]/.test(code) ? 'SH' : /^[48]/.test(code) ? 'BJ' : 'SZ')
    return { symbol: code + '.' + suffix, market: 'CN' as const, quote_code: suffix.toLowerCase() + code }
  }
  if (/^\d{1,5}\.HK$/.test(text)) {
    const code = text.split('.')[0].padStart(5, '0')
    return { symbol: code + '.HK', market: 'HK' as const, quote_code: 'hk' + code }
  }
  if (text.endsWith('.L') || !/^[A-Z][A-Z0-9]{0,9}([.-][A-Z])?$/.test(text))
    throw Error('请输入有效的美股、A 股或港股代码')
  return { symbol: text.replace('.', '-'), market: 'US' as const, quote_code: 'us' + text.replace('-', '.') }
}
export const marketCurrency = { CN: 'CNY', US: 'USD', HK: 'HKD' } as const
export function symbolKey(raw: string) {
  try {
    return ticker(raw).symbol
  } catch {
    return raw.toUpperCase()
  }
}
