import {
  common,
  economics,
  modelId,
  modelNames,
  planSchema,
  round,
  type Model,
  type Plan,
  type Target,
  type Macro,
  type FCFF,
} from './model.js'
import { calibrate, fieldInfo, validated, values, type Field, type Changes } from './calibration.js'
import { evaluate, owner } from './valuation.js'

type Industry = Plan['industry']
type Assumptions = Partial<Record<Field, number>>
type Template = { name: string; model: Model; notes: string; defaults: Assumptions }
export const templates: Record<Exclude<Industry, 'original'>, Template> = {
  technology: {
    name: '科技',
    model: 'fcff_dcf',
    notes: '复核研发资本化、股权激励与增量资本回报。',
    defaults: { base_wacc_pct: 10, terminal_g_pct: 2.75, ronic_pct: 22 },
  },
  consumer: {
    name: '消费',
    model: 'oe_anchor',
    notes: '核实定价权、营运资金与维持品牌所需的投入。',
    defaults: { base_wacc_pct: 9, terminal_g_pct: 2.5, second_growth_pct: 4, drag_pct: 8 },
  },
  bank: {
    name: '银行',
    model: 'insurer_excess_return',
    notes: '以普通股有形净资产为基础，核实信用成本和资本充足率。',
    defaults: { base_wacc_pct: 10, base_g1_pct: 4, terminal_g_pct: 2, terminal_rote_pct: 11 },
  },
  insurance: {
    name: '保险',
    model: 'insurer_excess_return',
    notes: '核实准备金充足性、承保盈利与投资回报。',
    defaults: { base_wacc_pct: 9.5, base_g1_pct: 5, terminal_g_pct: 2.5, terminal_rote_pct: 12 },
  },
  cycle: {
    name: '周期资源',
    model: 'fcff_dcf',
    notes: '请填入中周期利润率和常态收入，勿直接外推峰值。',
    defaults: { base_wacc_pct: 11, terminal_g_pct: 1.5, ronic_pct: 12, y1_growth_pct: 2 },
  },
  utility: {
    name: '公用事业',
    model: 'fcff_dcf',
    notes: '对照监管允许回报、负债与持续性资本开支。',
    defaults: { base_wacc_pct: 8, terminal_g_pct: 2, ronic_pct: 10 },
  },
  reit: {
    name: 'REITs',
    model: 'oe_anchor',
    notes: '使用归属普通份额的常态 AFFO，扣除经常性资本支出后避免重复扣减。',
    defaults: { base_wacc_pct: 9, terminal_g_pct: 2, y1_growth_pct: 3, second_growth_pct: 2.5, drag_pct: 0 },
  },
}
export const modelIds = modelId.options
export function planFor(t: Target): Plan {
  return (
    t.lab?.plan ?? {
      selection: 'auto',
      industry: 'original',
      inputs: { fcff_dcf: {}, insurer_excess_return: {}, oe_anchor: {} },
    }
  )
}
export function recommended(t: Target, p: Plan): Model {
  return p.industry === 'original' ? (t.lab?.origin.model_type ?? t.model_type) : templates[p.industry].model
}
export const selected = (t: Target, p: Plan) => (p.selection === 'auto' ? recommended(t, p) : p.selection)
export function suggestIndustry(t: Target): Industry {
  const text = [t.name, t.sector, t.real_factor].join(' ')
  if (/REIT|房地产信托/i.test(text)) return 'reit'
  if (/银行|bank|净息差/i.test(text)) return 'bank'
  if (/保险|承保|insurance|chubb/i.test(text)) return 'insurance'
  if (/公用事业|utilities|电网/i.test(text)) return 'utility'
  if (t.business_type === 'cyclical_leader' || /materials|energy|煤炭|金属/i.test(text)) return 'cycle'
  if (/消费|consumer|食品|白酒/i.test(text)) return 'consumer'
  if (/technology|科技|软件|半导体|互联网/i.test(text)) return 'technology'
  return 'original'
}
function sourceOf(t: Target) {
  if (t.lab) return t.lab.source
  if (t.source === 'preset') return '系统预置'
  if (t.report_symbol) return '析衡推导 · ' + t.report_date
  if (t.financial_source) return '系统推导 · ' + t.financial_source
  return '历史记录 · 来源未细分'
}
function native(t: Target): Target {
  return { ...common.parse(t), ...(t.lab?.origin ?? economics.parse(t)) }
}
export type Setup = {
  basis: Target
  required: Field[]
  defaults: Assumptions
  source: Partial<Record<Field, string>>
  original: Assumptions
  notes: string[]
  template: Assumptions
}
export function setup(t: Target, p: Plan, m: Model, macro: Macro): Setup {
  const original = native(t),
    meta = common.parse(t),
    required: Field[] = [],
    notes: string[] = []
  const source: Setup['source'] = {}
  const raw = original.forensic_summary
  const industry = p.industry === 'original' ? undefined : templates[p.industry]
  const template = industry?.model === m ? industry.defaults : {}
  const fx = t.currency === 'HKD' ? macro.hkd_cny : 1
  const shares = values(original).shares_b!
  const income =
    original.model_type === 'fcff_dcf'
      ? original.dist_oe0
      : original.model_type === 'oe_anchor'
        ? (original.oe_params.oe0_b * (1 - original.oe_params.reinv_drag)) / fx
        : original.tangible_equity_b * (original.scenarios.base.rote1 - original.scenarios.base.g1)
  const bs_date =
    original.model_type === 'fcff_dcf'
      ? original.bridge.bs_date
      : original.model_type === 'insurer_excess_return'
        ? original.bs_date
        : String(raw?.report_end || t.report_date || '')
  let basis: Target
  if (original.model_type === m) {
    basis = original
    for (const k of Object.keys(values(basis)) as Field[]) source[k] = sourceOf(t)
    if (t.report_symbol) {
      source.dist_oe0 = '析衡首年 FCFF 暂估'
      source.fixed_g10_pct = '析衡十年营收复合增速暂估'
    }
    if (t.financial_source) {
      const filing = t.financial_source + ' 财报 · ' + raw?.report_end
      if (raw?.diluted_shares_b === shares) source.shares_b = filing
      if (basis.model_type === 'fcff_dcf' && raw?.revenue_b === basis.base_rev) source.rev_b = filing
      if (basis.model_type === 'insurer_excess_return' && raw?.equity_b === basis.tangible_equity_b)
        source.equity_b = filing
    }
  } else if (m === 'oe_anchor') {
    if (!(income > 0)) required.push('oe0_b')
    notes.push('可分配盈余沿用原模型的现金流估算，需核实利息、维护性投入和非经常项。')
    source.oe0_b = '原模型可分配现金流暂估'
    basis = {
      ...meta,
      model_type: 'oe_anchor',
      oe_params: {
        oe0_b: income > 0 ? income * fx : 1,
        g1_5: 0.05,
        g6_10: 0.035,
        gt: 0.025,
        ke_base: 0.1,
        ke_bear: 0.11,
        ke_bull: 0.09,
        excess_cash_b: 0,
        diluted_shares_b: shares,
        fixed_g10: 0.0425,
        reinv_drag: 0,
      },
    }
  } else if (m === 'insurer_excess_return') {
    required.push('equity_b', 'base_rote_pct')
    notes.push('请核对归属普通股的有形净资产及常态 ROTE。非金融公司只宜作为辅助对照。')
    const scenario = (prob: number, d: number) => ({
      prob,
      ke: 0.1 - d,
      g1: 0.04,
      g2: 0.03,
      gt: 0.02,
      rote1: 0.13 + 2 * d,
      rote2: 0.12 + d,
      rotet: 0.11 + d,
    })
    basis = {
      ...meta,
      model_type: m,
      bs_date,
      tangible_equity_b: 1,
      diluted_shares: shares,
      fixed_g10: 0.035,
      scenarios: { bear: scenario(25, -0.01), base: scenario(55, 0), bull: scenario(20, 0.01) },
    }
  } else {
    required.push('rev_b', 'base_opm_pct', 'capex_pct', 'net_bridge_b')
    if (!(income > 0)) required.push('dist_oe0')
    notes.push(
      '权益净调整合计 = 可用现金和非经营资产 − 债务、少数股权和表后流出。银行和保险的 FCFF 通常不具可比性。',
    )
    source.dist_oe0 = '沿用原模型可分配现金流'
    const scenario = (prob: number, d: number): FCFF => ({
      prob,
      wacc: 0.1 - d,
      ke: 0.1 - d,
      g: 0.025,
      ronic: 0.15,
      tax: 0.22,
      da_pct: 0.04,
      dnwc_pct: 0.08,
      rev_growths: Array.from({ length: 10 }, (_, i) => 0.05 + d - (0.02 * i) / 9),
      ebit_margins: Array(10).fill(0.15 + d),
      capex_pcts: Array(10).fill(0.05),
    })
    basis = {
      ...meta,
      model_type: m,
      base_rev: 1,
      dist_oe0: Math.max(0, income),
      fixed_g10: 0.04,
      bridge: {
        bs_date,
        net_only: true,
        cash: 0,
        min_op_cash: 0,
        debt: 0,
        non_op_net: 0,
        nci: 0,
        post_bs_outflow: 0,
        diluted_shares: shares,
      },
      scenarios: { bear: scenario(25, -0.01), base: scenario(55, 0), bull: scenario(20, 0.01) },
    }
  }
  if (m !== original.model_type) source.shares_b = '沿用原模型股本'
  if (industry?.model === m) notes.unshift(industry.notes)
  const initial = values(basis)
  if (p.industry === 'reit' && m === 'oe_anchor') {
    delete initial.oe0_b
    required.splice(0, required.length, 'affo_b')
  }
  for (const k of Object.keys(initial) as Field[]) source[k] ??= '系统默认'
  for (const k of required) {
    delete initial[k]
    source[k] = '需补录'
  }
  const defaults = { ...initial, ...template }
  return { basis, required, defaults, original: initial, source, notes, template }
}
export function variant(t: Target, p: Plan, m: Model, macro: Macro, qualitative: Changes = {}) {
  const { basis, defaults, required, template } = setup(t, p, m, macro)
  const edits = p.inputs[m]
  for (const k of required) if (edits[k] == null) throw Error('请补录' + fieldInfo(m, k)[0])
  const changes: Changes = { ...template, ...edits, ...qualitative }
  if (m === 'oe_anchor') {
    if (p.industry === 'reit') changes.oe0_b = edits.affo_b
    delete changes.affo_b
  }
  if (edits.reinvest_pct != null && edits.ronic_pct == null) delete changes.ronic_pct
  // Newly supplied operating margins should not scale an independent OE estimate.
  if (basis.model_type === 'fcff_dcf' && basis.bridge.net_only)
    changes.dist_oe0 = edits.dist_oe0 ?? round(defaults.dist_oe0!, 3)
  return calibrate(basis, changes, true)
}
const qualitativeKeys = ['ai_wall', 'business_type', 'real_factor', 'analyst_memo']
export function applyPlan(t: Target, changes: Changes, requested: Plan | undefined, macro: Macro): Target {
  if (!requested && !t.lab) return calibrate(t, changes)
  if (requested)
    for (const m of modelIds)
      for (const [key, value] of Object.entries(requested.inputs[m])) {
        if (!Number.isFinite(value))
          throw Error(modelNames[m] + ' · 请填写' + fieldInfo(m, key as Field)[0] + '或恢复来源值')
      }
  const plan = structuredClone(requested ? planSchema.parse(requested) : planFor(t))
  const active = selected(t, plan)
  const qualitative: Changes = {}
  for (const [k, v] of Object.entries(changes)) {
    if (qualitativeKeys.includes(k)) qualitative[k] = v
    else if (!requested && Object.hasOwn(values(t), k))
      plan.inputs[active][k] = validated(active, k as Field, v)
    else throw Error('数值请在对应模型中填写')
  }
  for (const model of modelIds) {
    const input = plan.inputs[model]
    if (!Object.keys(input).length) continue
    try {
      const { defaults, required } = setup(t, plan, model, macro)
      for (const [k, v] of Object.entries(input)) {
        if (
          !Object.hasOwn(defaults, k) &&
          !required.includes(k as Field) &&
          !(model === 'oe_anchor' && ['affo_b', 'oe0_b'].includes(k))
        )
          throw Error('未知参数 ' + k)
        validated(model, k as Field, v)
      }
      if (model !== active && required.every((k) => input[k] != null)) variant(t, plan, model, macro)
    } catch (e) {
      throw Error(modelNames[model] + ' · ' + (e instanceof Error ? e.message : '请输入有效假设'))
    }
  }
  const next = variant(t, plan, active, macro, qualitative)
  next.lab = { origin: t.lab?.origin ?? economics.parse(t), source: sourceOf(t), plan }
  return next
}

export function sensitivity(t: Target, price: number, macro: Macro, date?: string, operating = false) {
  const raw = values(t)
  const driver: Field = !operating
    ? 'terminal_g_pct'
    : t.model_type === 'fcff_dcf'
      ? 'base_opm_pct'
      : t.model_type === 'oe_anchor'
        ? 'y1_growth_pct'
        : 'base_rote_pct'
  const deltas = [-2, -1, 0, 1, 2]
  const columns = deltas.map((i) => round(raw[driver]! + i * (operating ? 1 : 0.25)))
  const rows = deltas.map((i) => {
    const rate = round(raw.base_wacc_pct! + i * 0.5)
    const cells = columns.map((driverValue, j) => {
      try {
        const delta: Changes = {}
        if (i) delta.base_wacc_pct = rate
        if (j !== 2) delta[driver] = driverValue
        // Change only the two axes. Do not remove an existing owner's earnings
        // anchor or refit the later growth and return phases around a neighboring cell.
        if (operating && j !== 2) {
          validated(t.model_type, driver, driverValue)
          delete delta[driver]
        }
        const perturbed = calibrate(t, delta, true)
        if (operating && j !== 2) {
          if (perturbed.model_type === 'oe_anchor') {
            const o = perturbed.oe_params,
              before = owner(o, o.ke_base)
            o.g1_5 = driverValue / 100
            if (o.workspace_base_anchor && before > 0) o.workspace_base_anchor *= owner(o, o.ke_base) / before
          } else if (perturbed.model_type === 'insurer_excess_return') {
            const s = perturbed.scenarios.base
            if (driverValue / 100 < s.g1) return null
            s.rote1 = driverValue / 100
          } else {
            delete perturbed.published
            const s = perturbed.scenarios.base,
              shift = driverValue / 100 - s.ebit_margins[0]
            s.ebit_margins = s.ebit_margins.map((x) => x + shift)
          }
        }
        return evaluate(perturbed, price, macro, date)
      } catch {
        return null
      }
    })
    return { rate, cells }
  })
  return { driver, columns, rows }
}
