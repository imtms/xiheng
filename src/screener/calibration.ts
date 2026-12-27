import { ai, business, clamp, round, type Model, type Target } from './model.js'
import { owner } from './valuation.js'

export const fields = {
  base_wacc_pct: ['WACC / Ke (%)', 6, 18, 2],
  base_opm_pct: ['常态 EBIT 率 (%)', 0.5, 80, 2],
  y1_growth_pct: ['首年营收增速 (%)', -5, 25, 2],
  capex_pct: ['维护性 CapEx (%)', 0.5, 30, 2],
  non_op_net: ['非经营净现金 (B)', -Infinity, Infinity, 3],
  base_rote_pct: ['前 5 年 ROE / ROTE (%)', 4, 35, 2],
  base_g1_pct: ['净资产增速 (%)', 0, 15, 2],
  dist_oe0: ['可分配盈余 (B)', 0, Infinity, 3],
  fixed_g10_pct: ['恒定倍数增速 (%)', -10, 25, 2],
  affo_b: ['常态 AFFO (B)', 0.001, Infinity, 3],
  oe0_b: ['常态可分配 OE (B)', 0.001, Infinity, 3],
  terminal_g_pct: ['永续增长率 g (%)', 0, 7, 2],
  reinvest_pct: ['终值再投资率 (%)', 0.01, 95, 2],
  ronic_pct: ['终值增量 ROIC (%)', 1, 150, 2],
  tax_pct: ['有效税率 (%)', 0, 60, 2],
  da_pct: ['折旧摊销 / 营收 (%)', 0, 70, 2],
  nwc_pct: ['营运资本 / 增量营收 (%)', -100, 100, 2],
  rev_b: ['基年收入 (B)', 0.001, Infinity, 3],
  net_bridge_b: ['权益净调整合计 (B)', -Infinity, Infinity, 3],
  equity_b: ['有形普通股净资产 (B)', 0.001, Infinity, 3],
  shares_b: ['稀释股本 (十亿股)', 0.000001, Infinity, 6],
  terminal_rote_pct: ['永续 ROE / ROTE (%)', 1, 50, 2],
  second_rote_pct: ['第 6–10 年 ROTE (%)', 1, 50, 2],
  second_growth_pct: ['第 6–10 年增速 (%)', -10, 25, 2],
  drag_pct: ['再投资扣减率 (%)', 0, 95, 2],
  excess_cash_b: ['超额现金 (B)', -Infinity, Infinity, 3],
  bear_pct: ['悲观概率 (%)', 0, 100, 2],
  base_pct: ['基准概率 (%)', 0, 100, 2],
  bull_pct: ['乐观概率 (%)', 0, 100, 2],
} as const
export type Field = keyof typeof fields
export function fieldInfo(model: Model, key: Field) {
  if (model === 'oe_anchor' && key === 'y1_growth_pct') return ['前 5 年 OE 增速 (%)', 0, 20, 2] as const
  return fields[key]
}
export function values(t: Target): Partial<Record<Field, number>> {
  const [bear_pct, base_pct, bull_pct] =
    t.model_type === 'oe_anchor'
      ? (t.oe_params.probabilities ?? [25, 55, 20])
      : [t.scenarios.bear.prob, t.scenarios.base.prob, t.scenarios.bull.prob]
  const weights = { bear_pct, base_pct, bull_pct }
  if (t.model_type === 'oe_anchor')
    return {
      ...weights,
      terminal_g_pct: t.oe_params.gt * 100,
      second_growth_pct: t.oe_params.g6_10 * 100,
      fixed_g10_pct: t.oe_params.fixed_g10 * 100,
      drag_pct: t.oe_params.reinv_drag * 100,
      excess_cash_b: t.oe_params.excess_cash_b,
      shares_b: t.oe_params.diluted_shares_b,
      base_wacc_pct: t.oe_params.ke_base * 100,
      oe0_b: t.oe_params.oe0_b,
      y1_growth_pct: t.oe_params.g1_5 * 100,
    }
  if (t.model_type === 'insurer_excess_return') {
    const s = t.scenarios.base
    return {
      ...weights,
      terminal_g_pct: s.gt * 100,
      terminal_rote_pct: s.rotet * 100,
      second_rote_pct: s.rote2 * 100,
      second_growth_pct: s.g2 * 100,
      fixed_g10_pct: t.fixed_g10 * 100,
      equity_b: t.tangible_equity_b,
      shares_b: t.diluted_shares,
      base_wacc_pct: s.ke * 100,
      base_rote_pct: s.rote1 * 100,
      base_g1_pct: s.g1 * 100,
    }
  }
  const s = t.scenarios.base
  return {
    base_wacc_pct: s.wacc * 100,
    base_opm_pct: s.ebit_margins[0] * 100,
    y1_growth_pct: s.rev_growths[0] * 100,
    capex_pct: s.capex_pcts[0] * 100,
    ...weights,
    ...(t.bridge.net_only ? { net_bridge_b: t.bridge.non_op_net } : { non_op_net: t.bridge.non_op_net }),
    rev_b: t.base_rev,
    shares_b: t.bridge.diluted_shares,
    terminal_g_pct: s.g * 100,
    ronic_pct: s.ronic * 100,
    reinvest_pct: (100 * s.g) / s.ronic,
    tax_pct: s.tax * 100,
    da_pct: s.da_pct * 100,
    nwc_pct: s.dnwc_pct * 100,
    dist_oe0: t.dist_oe0,
    fixed_g10_pct: t.fixed_g10 * 100,
  }
}
export type Changes = Record<string, string | number>
export function validated(model: Model, k: Field, v: string | number) {
  const [label, min, max, precision] = fieldInfo(model, k)
  const x = Number(v)
  if (!String(v).trim() || !Number.isFinite(x) || x < min || x > max || round(x, precision) !== x)
    throw Error(
      label +
        ' 请输入有效数值' +
        (isFinite(min) ? '，最低 ' + min : '') +
        (isFinite(max) ? '，最高 ' + max : '') +
        '，最多 ' +
        precision +
        ' 位小数',
    )
  return x
}
export function calibrate(original: Target, changes: Changes, preserveAnchor = false) {
  const t = structuredClone(original),
    current = values(t),
    input: Partial<Record<Field, number>> = {}
  for (const [key, v] of Object.entries(changes)) {
    if (key === 'ai_wall') {
      t.ai_wall = ai.parse(v)
      continue
    }
    if (key === 'business_type') {
      t.business_type = business.parse(v)
      continue
    }
    if (key === 'real_factor' || key === 'analyst_memo') {
      const text = String(v).trim()
      if (text.length > (key === 'real_factor' ? 80 : 140) || (!text && key === 'real_factor'))
        throw Error('请检查宏观因子和备忘长度')
      t[key] = text
      continue
    }
    if (!Object.hasOwn(current, key)) throw Error('未知参数 ' + key)
    const k = key as Field
    input[k] = validated(t.model_type, k, v)
  }
  const rate = input.base_wacc_pct,
    growth = input.y1_growth_pct
  if (t.model_type === 'oe_anchor') {
    const o = t.oe_params
    const scale = (factor: number) => {
      for (const k of ['workspace_base_anchor', 'workspace_bear_anchor', 'workspace_bull_anchor'] as const)
        if (o[k]) o[k] = round(o[k] * factor)
    }
    if (rate != null) {
      const prev = owner(o, o.ke_base),
        delta = rate / 100 - o.ke_base
      o.ke_base = round(rate / 100, 4)
      o.ke_bear = round(clamp(o.ke_bear + delta, 0.06, 0.19), 4)
      o.ke_bull = round(clamp(o.ke_bull + delta, 0.06, 0.17), 4)
      if (prev > 0) scale(owner(o, rate / 100) / prev)
    }
    if (input.oe0_b != null) {
      scale(input.oe0_b / o.oe0_b)
      o.oe0_b = input.oe0_b
    }
    if (growth != null && round(growth / 100, 4) !== round(o.g1_5, 4)) {
      const previous = owner(o, o.ke_base)
      o.g1_5 = round(growth / 100, 4)
      o.g6_10 = round(clamp(o.g1_5 * 0.65, 0.02, 0.12), 4)
      o.fixed_g10 = round(clamp((o.g1_5 + o.g6_10) * 0.5, 0.02, 0.12), 4)
      // Scale workspace anchors consistently with WACC/advanced edits so small growth tweaks never cause a sudden jump.
      if (previous > 0) scale(owner(o, o.ke_base) / previous)
      else if (!preserveAnchor) {
        delete o.workspace_base_anchor
        delete o.workspace_bear_anchor
        delete o.workspace_bull_anchor
      }
    }
  } else if (t.model_type === 'insurer_excess_return') {
    const base = t.scenarios.base
    const dr = rate == null ? 0 : rate / 100 - base.ke,
      dg = input.base_g1_pct == null ? 0 : input.base_g1_pct / 100 - base.g1
    const dRote = input.base_rote_pct == null ? 0 : input.base_rote_pct / 100 - base.rote1
    for (const s of Object.values(t.scenarios)) {
      if (dr) s.ke = round(clamp(s.ke + dr, 0.06, 0.18), 4)
      if (dRote)
        for (const key of ['rote1', 'rote2', 'rotet'] as const)
          s[key] = round(clamp(s[key] + dRote, 0.04, 0.35), 4)
      if (dg) {
        s.g1 = round(clamp(s.g1 + dg, 0, 0.15), 4)
        s.g2 = round(clamp(s.g2 + 0.7 * dg, 0, 0.12), 4)
      }
    }
    if (dg) t.fixed_g10 = round(clamp(t.fixed_g10 + dg * 0.6, 0.01, 0.1), 4)
  } else {
    const base = t.scenarios.base,
      opm = base.ebit_margins[0]
    const dr = rate == null ? 0 : rate / 100 - base.wacc,
      dg = growth == null ? 0 : growth / 100 - base.rev_growths[0]
    const dm = input.base_opm_pct == null ? 0 : input.base_opm_pct / 100 - opm,
      dc = input.capex_pct == null ? 0 : input.capex_pct / 100 - base.capex_pcts[0]
    for (const s of Object.values(t.scenarios)) {
      if (dr) {
        s.wacc = round(clamp(s.wacc + dr, 0.06, 0.18), 4)
        s.ke = round(clamp(s.ke + dr, 0.06, 0.19), 4)
      }
      if (dm)
        s.ebit_margins = s.ebit_margins.map((m) =>
          round(s.report ? clamp(m + dm, -1, 0.95) : clamp(m + dm, 0.005, 0.8), 4),
        )
      if (dc)
        s.capex_pcts = s.capex_pcts.map((c) =>
          round(s.report ? Math.max(0, c + dc) : clamp(c + dc, 0.005, 0.3), 4),
        )
      if (dg)
        s.rev_growths = s.rev_growths.map((g, i) => {
          const adjusted = g + dg * (1 - (0.6 * i) / 9)
          return round(s.report ? Math.max(-0.99, adjusted) : clamp(adjusted, -0.05, 0.25), 4)
        })
    }
    if (!base.report && dm && opm > 0) t.dist_oe0 = round(t.dist_oe0 * ((opm + dm) / opm), 3)
    if (!base.report && dg) t.fixed_g10 = round(clamp(t.fixed_g10 + dg * 0.5, 0.01, 0.12), 4)
    if (input.dist_oe0 != null) t.dist_oe0 = input.dist_oe0
    if (input.fixed_g10_pct != null) t.fixed_g10 = input.fixed_g10_pct / 100
    if (input.non_op_net != null) t.bridge.non_op_net = input.non_op_net
  }
  // Published per-share results are valid only for the original DCF assumptions.
  if (t.model_type === 'fcff_dcf' && Object.keys(input).some((k) => !['dist_oe0', 'fixed_g10_pct'].includes(k)))
    delete t.published
  advanced(t, input)
  return t
}

// Keep the base-case adjustment and the original scenario spreads. Reject invalid
// economics rather than collapsing the denominator or silently reweighting cases.
function advanced(t: Target, x: Partial<Record<Field, number>>) {
  const raw = values(t)
  const probs: [number, number, number] = [
    x.bear_pct ?? raw.bear_pct!,
    x.base_pct ?? raw.base_pct!,
    x.bull_pct ?? raw.bull_pct!,
  ]
  if (Math.abs(probs.reduce((a, b) => a + b, 0) - 100) > 1e-7)
    throw Error('悲观、基准和乐观概率合计必须为 100%')
  if (t.model_type === 'oe_anchor') {
    const o = t.oe_params
    if (x.bear_pct != null || x.base_pct != null || x.bull_pct != null) o.probabilities = probs
    if (x.fixed_g10_pct != null) o.fixed_g10 = x.fixed_g10_pct / 100
    if (
      [x.second_growth_pct, x.terminal_g_pct, x.drag_pct, x.excess_cash_b, x.shares_b].some((v) => v != null)
    ) {
      const before = owner(o, o.ke_base)
      if (x.second_growth_pct != null) o.g6_10 = x.second_growth_pct / 100
      if (x.terminal_g_pct != null) o.gt = x.terminal_g_pct / 100
      if (x.drag_pct != null) o.reinv_drag = x.drag_pct / 100
      if (x.excess_cash_b != null) o.excess_cash_b = x.excess_cash_b
      if (x.shares_b != null) o.diluted_shares_b = x.shares_b
      if (o.gt >= o.ke_base || o.gt >= o.ke_bull || Math.max(0.015, o.gt - 0.005) >= o.ke_bear)
        throw Error('所有情景的股权成本必须高于永续增长率')
      if (o.workspace_base_anchor && before > 0) {
        const ratio = owner(o, o.ke_base) / before
        if (ratio <= 0) throw Error('所有者盈余估值非正，请复核超额现金')
        for (const k of ['workspace_bear_anchor', 'workspace_base_anchor', 'workspace_bull_anchor'] as const)
          if (o[k]) o[k] *= ratio
      }
    }
    if (o.gt >= o.ke_base || o.gt >= o.ke_bull || Math.max(0.015, o.gt - 0.005) >= o.ke_bear)
      throw Error('所有情景的股权成本必须高于永续增长率')
    return
  }
  ;[t.scenarios.bear.prob, t.scenarios.base.prob, t.scenarios.bull.prob] = probs
  const delta = (k: Field) => (x[k] == null ? 0 : (x[k]! - raw[k]!) / 100)
  if (x.fixed_g10_pct != null) t.fixed_g10 = x.fixed_g10_pct / 100
  if (t.model_type === 'insurer_excess_return') {
    if (x.equity_b != null) t.tangible_equity_b = x.equity_b
    if (x.shares_b != null) t.diluted_shares = x.shares_b
    for (const s of Object.values(t.scenarios)) {
      s.gt += delta('terminal_g_pct')
      s.rote2 += delta('second_rote_pct')
      s.rotet += delta('terminal_rote_pct')
      s.g2 += delta('second_growth_pct')
      if (s.gt >= s.ke || s.gt >= s.rotet) throw Error('各情景永续增速需低于股权成本和永续 ROTE')
      if (s.rote1 < s.g1 || s.rote2 < s.g2) throw Error('分阶段留存增长不能高于对应 ROTE')
    }
  } else {
    const b = t.bridge,
      ratio = x.shares_b == null ? 1 : x.shares_b / b.diluted_shares
    if (x.rev_b != null) t.base_rev = x.rev_b
    if (x.shares_b != null) b.diluted_shares = x.shares_b
    if (x.net_bridge_b != null) b.non_op_net = x.net_bridge_b
    let dRonic = delta('ronic_pct')
    if (x.reinvest_pct != null) {
      if (x.ronic_pct != null) throw Error('终值增量 ROIC 和再投资率仅指定一个')
      const implied = (x.terminal_g_pct ?? raw.terminal_g_pct!) / x.reinvest_pct
      if (implied < 0.01 || implied > 1.5) throw Error('请检查增长率和再投资率，反推 ROIC 需在 1% 至 150% 之间')
      dRonic = implied - t.scenarios.base.ronic
    }
    for (const s of Object.values(t.scenarios)) {
      if (s.report) s.report.shares *= ratio
      s.g += delta('terminal_g_pct')
      s.ronic += dRonic
      s.tax += delta('tax_pct')
      s.da_pct += delta('da_pct')
      s.dnwc_pct += delta('nwc_pct')
      if (s.wacc <= s.g || s.ronic <= s.g || s.ronic <= 0)
        throw Error('各情景永续增速需低于 WACC 和终值增量 ROIC')
      if (s.tax < 0 || s.tax > 1 || s.da_pct < 0) throw Error('请检查各情景的税率和折旧率')
    }
  }
}
