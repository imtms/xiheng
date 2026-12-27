import type { StrictCheck } from './scan-checks.js'
import type { CnYtdEbit } from './financials.js'
import { policy, type Target } from './model.js'
import { today, validDay, plusDays, type Signal } from './watch.js'
import { modelPeriod, type Evaluation, type Gate } from './valuation.js'

// The report lifecycle is independent. Only evidence from the private copy is read here.
export type Evidence = {
  version: string
  status?: string
  missing: string[]
  negative: string[]
  uncertain: string[]
  native?: Target
  financialDate?: string
  baselineDates?: Record<string, string>
  semiannualIds?: string[]
  cnYtdEbit?: CnYtdEbit
  due?: boolean
}
type Input = {
  target: Target
  preset?: Target
  evidence?: Evidence
  current: Evaluation
  original?: Evaluation
  historical: boolean
  updated: boolean
  strictChecks?: Record<string, StrictCheck>
  signals: Signal[]
}
export function decide({
  target: t,
  preset,
  evidence: e,
  current,
  original,
  historical,
  updated,
  signals,
  strictChecks,
}: Input) {
  const final = t.review_status === 'verified'
  const veto: string[] = [],
    gaps: string[] = [],
    holds: string[] = []
  if (current.ai_wall === 'L3' || original?.ai_wall === 'L3') veto.push('AI 风险 L3')
  if (e?.status?.includes('否决') || e?.negative.length)
    veto.push('报告否决或负面证据' + (e.negative.length ? ' · ' + e.negative.join('、') : ''))
  if (!e && !preset) gaps.push('缺少析衡 AI 报告')
  if (e?.missing.length && !preset) gaps.push('缺少有来源的证据 · ' + e.missing.join('、'))
  if (updated) gaps.push('估值报告已更新，需同步')
  if (t.report_symbol && !e?.native) gaps.push('关联报告估值不可用')
  if (historical) gaps.push('请刷新行情')
  const fs = t.forensic_summary
  const rules = policy.stage1_forensic_rules
  const financial =
    (t.lab?.origin.model_type ?? t.model_type) === 'insurer_excess_return' || fs?.financial_entity === 1
  if (!financial && fs) {
    if (typeof fs.nd_ebitda === 'number' && fs.nd_ebitda > rules.max_net_debt_to_ebitda)
      veto.push('净债 / EBITDA 超过 ' + rules.max_net_debt_to_ebitda + ' 倍')
    if (typeof fs.int_cov === 'number' && fs.int_cov < rules.min_interest_coverage)
      veto.push('利息覆盖低于 ' + rules.min_interest_coverage + ' 倍')
    if (typeof fs.sbc_pct === 'number' && fs.sbc_pct > rules.max_sbc_to_rev_veto_pct)
      veto.push('股权激励占比超过 ' + rules.max_sbc_to_rev_veto_pct + '%')
  }
  const period =
    modelPeriod(t) || ((t.lab?.origin ?? t).model_type === 'oe_anchor' ? e?.financialDate || '' : '')
  const conflicts = new Set<string>()
  for (const day of new Set([period, current.financial_period])) {
    const check = strictChecks?.[day]
    if (!day || !check || check.period !== day) continue
    for (const msg of check.reasons) conflicts.add('同期严格筛选 ' + day + ' · ' + msg)
    if (current.evidence_tier === 'auto_screen' && check.financial != null && check.financial !== financial)
      conflicts.add('同期主营分类与原自动估值冲突，需重新核实模型')
  }
  if (current.evidence_tier === 'auto_screen') {
    if (current.extreme_discount || current.mos_pct > rules.max_auto_mos_sanity_pct)
      conflicts.add('自动估值折价超过 ' + rules.max_auto_mos_sanity_pct + '%，需独立复核')
    if (current.financial_period && period && current.financial_period !== period)
      conflicts.add('财报已变更，自动估值仍基于原期间')
    for (const msg of t.strict_failures || []) conflicts.add('模型财报核查 · ' + msg)
    if (
      !financial &&
      typeof fs?.cum_fcf_to_ni_pct === 'number' &&
      fs.cum_fcf_to_ni_pct < rules.min_cum_fcf_to_ni_pct
    )
      conflicts.add('模型近五年累计现金转化低于 ' + rules.min_cum_fcf_to_ni_pct + '%')
  }
  holds.push(...conflicts)
  const day = today()
  const stale = (value: string) => !validDay(value) || value > day || value < plusDays(day, -185)
  if (stale(period)) (preset ? holds : gaps).push('估值财报期末无效或超过 185 天')
  if (!preset && e?.native && stale(e.financialDate || ''))
    (t.report_symbol ? gaps : holds).push('原报告财报期末无效或超过 185 天')
  if (e?.due) holds.push('析衡报告复核到期')
  // An AI opinion is disclosed separately from data checks and never counts as verification.
  const reviewNote = e?.uncertain.length
    ? 'AI 待验证 · ' + e.uncertain.join('、')
    : e?.status === '待验证'
      ? 'AI 仍有待验证项'
      : ''
  // A frozen P0 on a returned draft can only be checked after reactivation.
  const ready = !veto.length && !gaps.length && !conflicts.size
  const p0 = signals.filter((s) => s.priority === 'P0')
  if (final) {
    if (p0.some((s) => s.breached)) veto.unshift('P0 已触发')
    else if (p0.some((s) => s.previousHit && s.status !== '未触发')) holds.push('P0 上次触发尚未排除')
    else if (!p0.some((s) => s.status !== '已暂停')) holds.push('未启用 P0 条件')
    else if (p0.some((s) => s.status === '待核实' || s.status === '已到期')) holds.push('P0 缺少有效结论')
  }
  if (!original) holds.push('原始估值依据不足')
  const reasons = [...veto, ...gaps, ...holds]
  const threshold = policy.two_gate_policy.gate2_add_core.min_strict_perp_irr_pct
  const passes = (v: Evaluation) =>
    v.irr_bound !== '≤' &&
    v.strict_perp_irr_pct > threshold &&
    (v.gate_status === 'GATE_1_STARTER' || v.gate_status === 'GATE_2_ADD_CORE')
  const pricePass = !!original && passes(original) && passes(current)
  // Overrides may tighten a signal, never upgrade the original valuation.
  const gate: Gate =
    final && !reasons.length && pricePass
      ? original!.gate_status === 'GATE_2_ADD_CORE' && current.gate_status === 'GATE_2_ADD_CORE'
        ? 'GATE_2_ADD_CORE'
        : 'GATE_1_STARTER'
      : veto.length
        ? 'VETO'
        : 'WATCHLIST'
  const actionable = gate === 'GATE_1_STARTER' || gate === 'GATE_2_ADD_CORE'
  const label = !final
    ? ready
      ? '待确认'
      : '待复核'
    : reasons.length
      ? '待复核'
      : actionable
        ? '价格达标'
        : '等待价格'
  const hint =
    reasons[0] ||
    (!final
      ? '确认后开启证伪跟踪'
      : actionable
        ? '原始模型和当前模型均达标'
        : '两套口径均需满足估值门槛且基准隐含折现率 > ' + threshold + '%')
  return {
    label,
    needsAI: !e && !preset,
    missingData: !!gaps.length && !!(e || preset),
    ready,
    actionable,
    hint,
    reasons,
    reviewNote,
    gate,
    pricePass,
    screenConflicts: [...conflicts],
    period,
    source_irr: original?.strict_perp_irr_pct,
    source_bound: original?.irr_bound,
  }
}
