import { solveBisection } from '../lib/bisection.js'
import {
  clamp,
  round,
  now,
  policy,
  fallbackMacro,
  type Target,
  type OE,
  type FCFF,
  type Insurer,
} from './model.js'

export const elapsedYears = (from: string, date: string) =>
  clamp((Date.parse(date) - Date.parse(from)) / 31557600000 || 0, 0, 1)
const discount = (cash: number, rate: number, time: number) => cash / (1 + rate) ** time
function enterprise(
  t: Extract<Target, { model_type: 'fcff_dcf' }>,
  s: FCFF,
  date: string,
  override?: number,
) {
  const r = override ?? s.wacc
  const b = t.bridge
  const report = s.report
  let revenue = t.base_rev,
    pv = report ? discount(report.stubFlow, r, report.stubPeriod) : 0,
    nopat = 0
  for (const [i, growth] of s.rev_growths.entries()) {
    const prior = revenue
    revenue *= 1 + growth
    const ebit = revenue * s.ebit_margins[i]
    nopat = report && ebit < 0 ? ebit : ebit * (1 - s.tax)
    const nwc = (revenue - prior) * s.dnwc_pct
    const flow =
      nopat +
      revenue * s.da_pct -
      revenue * s.capex_pcts[i] -
      (report ? nwc + revenue * report.extra[i] : Math.max(0, nwc))
    pv += discount(flow, r, report?.periods[i] ?? i + 0.5)
  }
  if (report) {
    const tv = Math.max(
      0,
      (nopat * (1 + s.g) * (1 - clamp(s.g / s.ronic, 0, 0.95))) / Math.max(0.005, r - s.g),
    )
    const equity = pv + discount(tv, r, 10 + report.stub) + report.bridgeDelta + b.non_op_net - report.nonOp
    return (Math.max(0, equity) * (1 + (override ?? s.ke)) ** elapsedYears(b.bs_date, date)) / report.shares
  }
  pv += discount((nopat * (1 + s.g) * (1 - s.g / s.ronic)) / (r - s.g), r, 10)
  const equity =
    pv * (1 + r) ** elapsedYears(b.bs_date, date) +
    Math.max(0, b.cash - b.min_op_cash) -
    b.debt +
    b.non_op_net -
    b.nci -
    b.post_bs_outflow
  return Math.max(0, equity) / b.diluted_shares
}
function zeroGrowthEnterprise(t: Extract<Target, { model_type: 'fcff_dcf' }>, s: FCFF, date: string) {
  const zeroS: FCFF = {
    ...s,
    g: 0,
    ebit_margins: Array(10).fill(s.ebit_margins[9]),
    capex_pcts: Array(10).fill(s.da_pct),
    rev_growths: Array.from({ length: 10 }, () => 0),
  }
  return enterprise(t, zeroS, date)
}
// One-at-a-time sensitivities use the identical bridge, WACC and starting revenue.
// Only the automatic model has the accounting inputs needed for these shocks.
function sensitivities(t: Extract<Target, { model_type: 'fcff_dcf' }>, date: string, base: number) {
  const s = t.scenarios.base
  const fs = t.forensic_summary
  const slide = clamp(-Number(fs?.opm_trend_pp ?? 0) * 0.004, 0, 0.025)
  const eps = Number(fs?.forward_eps_vs_ttm_pct ?? 0)
  const cyclic = t.business_type === 'cyclical_leader'
  const pulse = t.screen_risks?.some((r) => r.code === 'construction')
  const value = (operations: boolean, investment: boolean, forward: boolean) => {
    const v = enterprise(
      t,
      {
        ...s,
        rev_growths: s.rev_growths.map((g, i) =>
          operations && (i === 2 || i === 6)
            ? Math.min(g, Math.max(-0.05, cyclic ? Math.min(g - 0.04, -0.03) : Math.min(g - 0.03, 0)))
            : g,
        ),
        ebit_margins: s.ebit_margins.map((m, i) => {
          const trough = i === 2 || i === 6 ? Math.min(cyclic ? 0.03 : 0.015, m * (cyclic ? 0.18 : 0.08)) : 0
          const drift = i < 3 ? slide * (1 - i / 3) : 0
          const shock = forward && i === 0 && eps <= -15 ? m * Math.min(0.3, -eps / 200) : 0
          return m - Math.min(Math.max(m, 0), Math.max(shock, operations ? trough + drift : 0))
        }),
        capex_pcts: s.capex_pcts.map((x, i) => (investment && pulse && i < 3 ? x + 0.015 : x)),
      },
      date,
    )
    return { value: round(v), delta: round(v - base) }
  }
  return {
    operating: value(true, false, false),
    investment: value(false, true, false),
    forward: value(false, false, true),
    combined: value(true, true, true),
  }
}

// Fixed exit multiple, annual net cash distributions and retained cash realised at year ten.
// Do not apply a second haircut to the enterprise DCF.
function holderReturn(t: Extract<Target, { model_type: 'fcff_dcf' }>, price: number) {
  const payout = t.forensic_summary?.shareholder_payout_pct
  if (typeof payout !== 'number' || payout < 0 || t.dist_oe0 <= 0) return null
  const paid = clamp(payout / 100, 0, 1)
  const kept = (1 - paid) * policy.stage1_forensic_rules.retained_fcf_haircut
  const annual = t.dist_oe0 / (paid + kept) / t.bridge.diluted_shares
  const pv = (r: number) => {
    let retained = 0,
      cash = 0
    for (let i = 1; i <= 10; i++) {
      const f = annual * (1 + t.fixed_g10) ** i
      cash += discount(f * paid, r, i)
      retained += f * kept
    }
    return cash + discount(price * (1 + t.fixed_g10) ** 10 + retained, r, 10)
  }
  const r = solveBisection(pv, price, -0.9, 2, false)
  return r == null ? null : round(100 * r)
}

function implied10yRevCagr(
  t: Extract<Target, { model_type: 'fcff_dcf' }>,
  price: number,
  date: string,
): { pct: number | null; bound: '' | '≤' | '≥' } {
  const s = t.scenarios.base
  const evalAt = (gRev: number) =>
    enterprise(t, { ...s, rev_growths: Array.from({ length: 10 }, () => gRev) }, date)
  const lo = -0.25,
    hi = 0.4
  const vLo = evalAt(lo),
    vHi = evalAt(hi)
  if (!(vHi > vLo)) return { pct: null, bound: '' }
  const solved = solveBisection(evalAt, price, lo, hi, true, 60, 0)
  if (solved !== null) return { pct: round(solved * 100, 1), bound: '' }
  return price <= vLo ? { pct: round(lo * 100, 1), bound: '≤' } : { pct: round(hi * 100, 1), bound: '≥' }
}
function financial(
  t: Extract<Target, { model_type: 'insurer_excess_return' }>,
  s: Insurer,
  date: string,
  r = s.ke,
) {
  let capital = t.tangible_equity_b,
    pv = 0
  for (let i = 0; i < 10; i++) {
    const growth = i < 5 ? s.g1 : s.g2,
      rote = i < 5 ? s.rote1 : s.rote2
    pv += discount(capital * (rote - growth), r, i + 0.5)
    capital *= 1 + growth
  }
  pv += discount((capital * (s.rotet - s.gt)) / (r - s.gt), r, 10)
  return (pv * (1 + r) ** elapsedYears(t.bs_date, date)) / t.diluted_shares
}
export function owner(o: OE, r: number, fx = 1) {
  let earnings = o.oe0_b * fx,
    pv = 0
  for (let i = 0; i < 10; i++) {
    earnings *= 1 + (i < 5 ? o.g1_5 : o.g6_10)
    pv += discount(earnings * (1 - o.reinv_drag), r, i + 0.5)
  }
  pv += discount((earnings * (1 + o.gt) * (1 - o.reinv_drag)) / (r - o.gt), r, 10)
  return (pv + o.excess_cash_b * fx) / o.diluted_shares_b
}
function projection(t: Target, price: number, date: string, hkd: number) {
  if (t.model_type === 'fcff_dcf') {
    const { base, bear, bull } = t.scenarios,
      cap = price * t.bridge.diluted_shares
    return {
      value: (r?: number) => enterprise(t, base, date, r),
      bear: enterprise(t, bear, date),
      bull: enterprise(t, bull, date),
      hurdle: base.wacc,
      g: base.g,
      growth: t.fixed_g10,
      yield: t.dist_oe0 / Math.max(cap - (t.one_time_buyback_cash || 0), cap * 0.5),
    }
  }
  if (t.model_type === 'insurer_excess_return') {
    const { base, bear, bull } = t.scenarios
    return {
      value: (r = base.ke) => financial(t, base, date, r),
      bear: financial(t, bear, date),
      bull: financial(t, bull, date),
      hurdle: base.ke,
      g: base.gt,
      growth: t.fixed_g10,
      yield: (t.tangible_equity_b * (base.rote1 - base.g1)) / (price * t.diluted_shares),
    }
  }
  const o = t.oe_params,
    fx = t.currency === 'HKD' ? 1 / hkd : 1
  const raw = owner(o, o.ke_base, fx),
    scale = raw > 0 ? (o.workspace_base_anchor || raw) / raw : 1
  const bear =
    o.workspace_bear_anchor ||
    owner(
      {
        ...o,
        oe0_b: o.oe0_b * 0.85,
        g1_5: Math.max(0, o.g1_5 - 0.025),
        g6_10: Math.max(0, o.g6_10 - 0.015),
        gt: Math.max(0.015, o.gt - 0.005),
      },
      o.ke_bear,
      fx,
    ) * scale
  const bull =
    o.workspace_bull_anchor ||
    owner({ ...o, g1_5: o.g1_5 + 0.015, g6_10: o.g6_10 + 0.01 }, o.ke_bull, fx) * scale
  return {
    raw,
    value: (r = o.ke_base) => owner(o, r, fx) * scale,
    bear,
    bull,
    hurdle: o.ke_base,
    g: o.gt,
    growth: o.fixed_g10,
    yield: (o.oe0_b * fx * (1 - o.reinv_drag)) / (price * o.diluted_shares_b),
  }
}

export const gateNames = {
  GATE_2_ADD_CORE: 'Gate 2 重仓',
  GATE_1_STARTER: 'Gate 1 观察',
  WATCHLIST: '等待',
  VETO: '一票否决',
}
export type Gate = keyof typeof gateNames
export function modelPeriod(t: Target) {
  const model = t.lab?.origin ?? t
  if (model.model_type === 'fcff_dcf') return model.bridge.bs_date
  if (model.model_type === 'insurer_excess_return') return model.bs_date
  return String(t.forensic_summary?.report_end || '')
}

// Quote dates and financial check timestamps must never reset a filing's age.
export function filingStatus(t: Target, day = now().slice(0, 10)) {
  const model_period = modelPeriod(t)
  const financial_period = String(t.forensic_summary?.report_end || model_period).slice(0, 10)
  const checked_at = String(t.forensic_summary?.checked_at || '')
  const age = (Date.parse(day) - Date.parse(financial_period)) / 86400000
  const staleness_days = Number.isInteger(age) && age >= 0 ? age : null
  return {
    model_period,
    financial_period,
    checked_at,
    checked_today: checked_at.slice(0, 10) === day,
    staleness_days,
  }
}

export function evaluate(t: Target, price: number, macro = fallbackMacro, date = now().slice(0, 10)) {
  if (!Number.isFinite(price) || price <= 0) throw Error('价格必须为正数')
  const p = projection(t, price, date, macro.hkd_cny)
  // Never reconstruct the original snapshot from rounded years and FX.
  const published = t.model_type === 'fcff_dcf' && t.published?.date === date ? t.published : undefined
  const samePrice = published?.price === price
  const base = published?.base ?? p.value()
  if (published) {
    p.bear = published.bear
    p.bull = published.bull
  }
  const { gate1_starter: g1, gate2_add_core: g2 } = policy.two_gate_policy
  const low = p.g + 0.005
  // Legacy screen clips implied returns to the solver bounds. Expose clipping explicitly.
  const high = t.model_type === 'fcff_dcf' && t.scenarios.base.report ? 0.45 : 0.35
  const solved =
    samePrice && published.irr != null
      ? published.irr / 100
      : solveBisection(p.value, price, low, high, false, 60, 0)
  const rate = solved ?? (price > p.value(low) ? low : high)
  const irr = rate * 100,
    fixed = ((1 + p.growth) * (1 + p.yield) - 1) * 100,
    mos = base > 0 ? (1 - price / base) * 100 : -100
  const compound = t.business_type === 'compounder'
  const baseMinMos = compound ? g2.min_mos_pct_compounder : g2.min_mos_pct_non_compounder
  const minMos = t.ai_wall === 'L2' ? Math.max(baseMinMos, g2.min_mos_pct_l2 ?? 25) : baseMinMos
  const first =
    g1.allowed_business_types.includes(t.business_type) && g1.allowed_ai_wall_levels.includes(t.ai_wall)
  const secondValue =
    compound && t.ai_wall !== 'L2'
      ? irr >= g2.min_strict_perp_irr_pct || mos >= minMos
      : irr >= g2.min_strict_perp_irr_pct && mos >= minMos
  let gate: Gate = 'WATCHLIST'
  if (!g2.allowed_ai_wall_levels.includes(t.ai_wall)) gate = 'VETO'
  else if (
    g2.allowed_business_types.includes(t.business_type) &&
    secondValue &&
    fixed >= g2.min_fixed_mult_10y_irr_pct
  )
    gate = 'GATE_2_ADD_CORE'
  else if (
    first &&
    mos >= g1.min_mos_pct &&
    irr >= g1.min_strict_perp_irr_pct &&
    fixed >= g1.min_fixed_mult_10y_irr_pct
  )
    gate = 'GATE_1_STARTER'
  const revImplied =
    samePrice && published.growth != null
      ? { pct: published.growth, bound: '' as const }
      : t.model_type === 'fcff_dcf'
        ? implied10yRevCagr(t, price, date)
        : { pct: null, bound: '' as const }
  const evidence_tier =
    t.evidence_tier ||
    (t.source === 'preset'
      ? 'audited_preset'
      : t.report_symbol
        ? 'xiheng_report'
        : t.financial_source || t.forensic_summary
          ? 'auto_screen'
          : 'legacy')
  const probs =
    t.model_type === 'oe_anchor'
      ? (t.oe_params.probabilities ?? [25, 55, 20])
      : [t.scenarios.bear.prob, t.scenarios.base.prob, t.scenarios.bull.prob]
  const risks = new Map((t.screen_risks || []).map((r) => [r.code, r.message]))
  const maxAutoMos = policy.stage1_forensic_rules.max_auto_mos_sanity_pct
  const extreme = evidence_tier === 'auto_screen' && mos > maxAutoMos
  if (extreme)
    risks.set('extreme_discount', '自动初估折价超 ' + maxAutoMos + '%，需复核一次性收益、预测期和股权桥')
  for (const [i, msg] of (t.strict_failures || []).entries()) risks.set('strict_' + i, msg)
  if (evidence_tier === 'auto_screen' && (extreme || t.strict_failures?.length) && gate !== 'VETO')
    gate = 'WATCHLIST'
  const overfit_warnings = [...new Set(risks.values())]
  const auto = evidence_tier === 'auto_screen' && t.model_type === 'fcff_dcf' && !t.scenarios.base.report
  const zeroGrowthRaw = t.model_type === 'fcff_dcf' ? zeroGrowthEnterprise(t, t.scenarios.base, date) : null
  const zero_growth_val =
    zeroGrowthRaw != null && Number.isFinite(zeroGrowthRaw) ? round(zeroGrowthRaw) : null
  const zero_growth_mos_pct =
    zero_growth_val != null && zero_growth_val > 0 ? round((1 - price / zero_growth_val) * 100) : null
  const verdict =
    t.ai_wall === 'L3'
      ? '初估否决(L3)'
      : round(mos) >= -5 && round(irr) >= 9
        ? t.ai_wall === 'L2' || risks.size > 0
          ? '折价待排雷'
          : '初估值得精算'
        : round(mos) >= -20
          ? '待附注复核'
          : '初估偏贵'
  const result = {
    symbol: t.symbol,
    name: t.name,
    market: t.market,
    currency: t.currency,
    quote_code: t.quote_code,
    model_type: t.model_type,
    source: t.source,
    business_type: t.business_type,
    ai_wall: t.ai_wall,
    real_factor: t.real_factor,
    review_status: t.review_status,
    evidence_tier,
    ...filingStatus(t),
    external_rating: t.external_rating,
    flag_count: risks.size,
    risk_codes: [...risks.keys()],
    extreme_discount: extreme,
    unanchored_oe_val: p.raw != null ? round(p.raw) : null,
    stress: auto ? sensitivities(t, date, base) : null,
    holder_irr_pct: auto ? holderReturn(t, price) : null,
    price: round(price),
    bear_val: round(p.bear),
    base_val: round(base),
    bull_val: round(p.bull),
    zero_growth_val,
    zero_growth_mos_pct,
    overfit_warnings,
    valuation_date: date,
    from_published: !!published,
    pw_val:
      published?.weighted ??
      round(p.bear * (probs[0] / 100) + base * (probs[1] / 100) + p.bull * (probs[2] / 100)),
    probabilities: probs,
    mos_pct: round(mos),
    strict_perp_irr_pct: round(irr),
    irr_bound: solved === null ? (rate === low ? '≤' : '≥') : '',
    implied_10y_rev_cagr_pct: revImplied.pct,
    implied_rev_bound: revImplied.bound,
    fixed_mult_irr_pct: round(fixed),
    hurdle_rate_pct: round(p.hurdle * 100),
    excess_irr_over_wacc_pct: round((rate - p.hurdle) * 100),
    bear_downside_pct: round((p.bear / price - 1) * 100, 1),
    gate1_price: first
      ? round(Math.min(base * (1 - g1.min_mos_pct / 100), p.value(g1.min_strict_perp_irr_pct / 100)))
      : null,
    gate2_price: round(
      (compound && t.ai_wall !== 'L2' ? Math.max : Math.min)(
        base * (1 - minMos / 100),
        p.value(g2.min_strict_perp_irr_pct / 100),
      ),
    ),
    gate_status: gate,
    draft_verdict: t.review_status === 'draft' ? verdict : undefined,
  }
  if (Object.values(result).some((v) => typeof v === 'number' && !Number.isFinite(v)))
    throw Error(t.symbol + ' 的估值参数无效')
  return result
}
export type Evaluation = ReturnType<typeof evaluate>
