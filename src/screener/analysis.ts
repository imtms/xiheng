import { now, round, clamp, ticker, type Sentinel, type Macro, type Target } from './model.js'
import { peak, type Snapshot } from './financials.js'

const factors: Record<string, string> = {
  'information technology': '全球科技硬件与企业软件资本开支',
  financials: '高利率周期与金融保险浮存金',
  'health care': '全球医疗健康与刚性诊疗耗材',
  industrials: '全球工业制造与基础设施替换',
  'consumer staples': '大众必选消费与品牌定价权',
  'consumer discretionary': '可选消费与品牌渠道周期',
  'communication services': '数字广告、内容生态与通信网络',
  energy: '全球能源上游与大宗商品周期',
  materials: '基础化工与工业原材料周期',
  utilities: '公用事业管制回报与电力需求',
  'real estate': '商业地产租金与利率敏感周期',
}
const cyclical =
  /energy|oil|refin|valero|phillips|marathon|eog|mining|gold|copper|lithium|aluminum|chemical|steel|coal|shipping|airline|memory|micron|materials|矿|金|铜|铝|锂|油|炼化|石化|煤炭|有色|钢铁|化工|航运|存储|猪|养殖/i
const aiRisk =
  /adobe|accenture|salesforce|intuit|workday|software|consulting|advertising|staffing|it services|adp|paychex|gartner/i
const physical =
  /hardware|semiconductor|industrial|medical|health|insurance|bank|beverage|food|liquor|茅台|五粮液|医药|制造|电力|银行|保险/i
export function classify(name: string, sector: string) {
  const text = sector + ' ' + name
  const ai_wall: Target['ai_wall'] = aiRisk.test(text) ? 'L2' : physical.test(text) ? 'L0' : 'L1'
  return { ai_wall, cyclical: cyclical.test(text), factor: factors[sector.toLowerCase()] || sector }
}
const rate = (n: number, min = -Infinity, max = Infinity) => round(clamp(n, min, max), 4)
const series = (a: number, b = a) => Array.from({ length: 10 }, (_, i) => rate(a + ((b - a) * i) / 9))

export function buildTarget(s: Snapshot, name: string, sector: string, macro: Macro): Target {
  const {
    symbol,
    market,
    currency,
    ni_b: ni,
    diluted_shares_b: shares,
    med_5y_opm_pct: median,
    min_5y_opm_pct: min,
    max_5y_opm_pct: max,
  } = s
  if (shares <= 0) throw Error('缺少有效股本')
  const profile = classify(name, sector),
    us = market === 'US'
  const volatile =
    min != null && median != null && (min < 0 || (max != null && max - min >= 14 && min < median * 0.45))
  const quality = s.pos_ni_years >= 4 ? (s.roic_pct ?? s.roe_pct ?? 0) : 0
  const business_type: Target['business_type'] =
    volatile || profile.cyclical
      ? 'cyclical_leader'
      : quality >= 14
        ? 'compounder'
        : quality >= 10
          ? 'cash_cow'
          : 'cyclical_leader'
  const cycle = business_type === 'cyclical_leader'
  const notes: string[] = []
  if (volatile || (profile.cyclical && peak(s.ebit_margin_pct, median)))
    notes.push(`周期波动识别，五年 EBIT 率区间 ${min}% ~ ${max}%，采用中周期归一化，禁用 Gate 1。`)
  if (profile.ai_wall === 'L2') notes.push('AI 护城河初判 L2，复核席位收费及知识服务替代风险。')
  notes.push(...s.red_flags.map((w) => '法证预警 · ' + w))
  const signals: Sentinel[] = []
  function signal(
    id: string,
    name: string,
    current: number,
    threshold: number,
    action: string,
    op: 'lt' | 'gt' = 'lt',
    unit = '%',
    priority: 'P0' | 'P1' = 'P0',
  ) {
    signals.push({ id: symbol.toLowerCase() + '-' + id, name, current, threshold, op, unit, priority, action })
  }
  const leverage = us ? s.broad_nd_ebitda : s.nd_ebitda
  const shared = {
    symbol,
    name,
    market,
    currency,
    quote_code: ticker(symbol).quote_code,
    source: 'custom' as const,
    review_status: 'draft' as const,
    analyzed_at: now(),
    financial_source: us ? ('SEC' as const) : ('东方财富' as const),
    sector,
    business_type,
    ai_wall: profile.ai_wall,
    moat_direction: 'stable',
    real_factor: profile.factor || (us ? '北美核心行业龙头' : 'A股核心行业龙头'),
    sentinels: signals,
    analysis_notes: notes,
    forensic_summary: {
      report_end: s.report_end,
      revenue_b: s.rev_b,
      equity_b: s.equity_b,
      goodwill_b: s.goodwill_b,
      ni_b: ni,
      diluted_shares_b: shares,
      cash_b: s.cash_b,
      debt_b: s.debt_b,
      fcf_ex_sbc_b: s.fcf_ex_sbc_b,
      ebit_margin_pct: s.ebit_margin_pct,
      mkt_cap_b: s.mkt_cap_b,
      roic_pct: s.roic_pct,
      roe_pct: s.roe_pct,
      pe: s.pe,
      fcf_ex_sbc_yield_pct: s.fcf_ex_sbc_yield_pct,
      pos_ni_years: s.pos_ni_years,
      ev_ebit: s.ev_ebit,
      nd_ebitda: leverage,
      ...(us ? { sbc_pct: s.sbc_pct } : 'is_financial' in s ? { bps: s.bps, pb: s.pb } : {}),
    },
  }
  const bs_date = s.bs_date || s.report_end
  if (
    (!us && 'is_financial' in s) ||
    (us && (s.ebit_b == null || s.roic_pct == null) && s.roe_pct != null && s.equity_b > 0)
  ) {
    const equity = round(us ? Math.max(s.equity_b - s.goodwill_b, s.equity_b * 0.45) : s.equity_b, 3)
    const raw = ni / equity,
      latest = ((!us && s.latest_fy_roe_pct) || s.roe_pct || raw * 100) / 100,
      normal = (s.roe_pct || latest * 100) / 100
    const ke = us
      ? rate(macro.us_10y_rf + 0.044, 0.09, 0.106)
      : rate(macro.cn_10y_rf + 0.078 + (latest < normal - 0.015 ? 0.005 : 0), 0.095, 0.112)
    if (us && raw > 0.35 && ni > 0) {
      const oe0_b = round(
        s.fcf_ex_sbc_b && s.fcf_ex_sbc_b > 0 ? Math.min(s.fcf_ex_sbc_b, ni * 1.15) : ni * 0.85,
        3,
      )
      const g1_5 = rate(s.rev_cagr_pct ? (s.rev_cagr_pct / 100) * 0.65 : 0.055, 0.035, 0.085),
        g6_10 = rate(g1_5 * 0.65, 0.025, 0.055)
      notes.push(`轻资产金融 ROTE 超过 35%，按所有者盈余 ${oe0_b}B 估值，核查管理费及资金净流出。`)
      signal('roe', '净资产收益率', s.roe_pct || 0, 20, '核查费率下滑或 AUM 净流出')
      return {
        ...shared,
        model_type: 'oe_anchor',
        oe_params: {
          oe0_b,
          g1_5,
          g6_10,
          gt: 0.0275,
          ke_base: ke,
          ke_bear: rate(ke + 0.008),
          ke_bull: rate(ke - 0.006, 0.085),
          excess_cash_b: 0,
          diluted_shares_b: shares,
          fixed_g10: rate((g1_5 + g6_10) * 0.5, 0.035, 0.065),
          reinv_drag: 0.08,
        },
      }
    }
    const rote1 = us ? rate(raw * 0.9, 0.11, 0.21) : rate(Math.min(latest, normal) * 0.96, 0.08, 0.165)
    const rote2 = us ? rate(rote1 - 0.012, 0.1, 0.19) : rate(rote1 - 0.01, 0.075, 0.15)
    const rotet = us ? rate(rote2 - 0.012, 0.095, 0.175) : rate(rote2 - 0.008, 0.07, 0.135)
    const g1 = us ? rate(rote1 * 0.35, 0.04, 0.07) : rate(rote1 * 0.5, 0.035, 0.075),
      g2 = us ? rate(g1 * 0.8, 0.03, 0.055) : rate(g1 * 0.78, 0.025, 0.055)
    notes.push(
      `按普通股超额收益估值，资本 ${equity}B，基准回报率 ${round(rote1 * 100)}% 收敛至 ${round(rotet * 100)}%。`,
    )
    if (us) {
      signal(
        'rote',
        '有形净资产回报率',
        round(raw * 100, 1),
        round(Math.max(10, raw * 100 - 4), 1),
        '核查承保盈利或资产质量',
      )
      signal('pe', 'TTM 市盈率', s.pe || 0, 22, '核查估值', 'gt', 'x', 'P1')
    } else {
      shared.business_type = 'cash_cow'
      shared.real_factor = name.includes('银行') ? '中国银行净息差与宏观信贷周期' : '中国金融保险与资本市场周期'
      signal(
        'roe',
        '普通股年化 ROE',
        round(latest * 100, 1),
        round(Math.max(8, latest * 100 - 2.5), 1),
        '核查净息差与不良率',
      )
      signal('pb', '市净率', s.pb || 0, 1.35, '核查银行保险估值', 'gt', 'x', 'P1')
    }
    return {
      ...shared,
      model_type: 'insurer_excess_return',
      tangible_equity_b: equity,
      diluted_shares: shares,
      bs_date,
      fixed_g10: us ? rate(g1 * 0.9, 0.035, 0.065) : rate((g1 + g2) * 0.5, 0.03, 0.065),
      scenarios: {
        base: { prob: 55, rote1, rote2, rotet, g1, g2, gt: us ? 0.03 : 0.025, ke },
        bear: {
          prob: 25,
          rote1: us
            ? rate(rote1 - 0.028, 0.09)
            : rate(Math.min(rote1 - 0.025, ((s.min_5y_roe_pct || latest * 100) / 100) * 0.9), 0.065),
          rote2: rate(rote2 - 0.025, us ? 0.085 : 0.06),
          rotet: rate(rotet - 0.022, us ? 0.08 : 0.055),
          g1: rate(g1 - 0.02, us ? 0.025 : 0.02),
          g2: rate(g2 - 0.015, us ? 0.02 : 0.015),
          gt: us ? 0.025 : 0.02,
          ke: rate(ke + (us ? 0.007 : 0.008)),
        },
        bull: {
          prob: 20,
          rote1: us ? rate(rote1 + 0.02, 0, 0.24) : rate(rote1 + 0.018, 0, 0.19),
          rote2: us ? rate(rote2 + 0.018, 0, 0.22) : rate(rote2 + 0.015, 0, 0.175),
          rotet: us ? rate(rotet + 0.015, 0, 0.2) : rate(rotet + 0.012, 0, 0.16),
          g1: rate(g1 + 0.015, 0, 0.085),
          g2: rate(g2 + (us ? 0.012 : 0.01), 0, 0.07),
          gt: us ? 0.032 : 0.028,
          ke: rate(ke - 0.005, us ? 0.085 : 0.09),
        },
      },
    }
  }
  if (!s.rev_b || s.rev_b <= 0) throw Error('缺少有效营业收入')
  let rev = s.rev_b
  const raw = s.ebit_margin_pct || 12,
    mid = s.med_5y_rev_b
  let margin = raw
  if (median != null) {
    if (cycle) {
      margin = Math.min(raw, Math.max(median, 3))
      if (mid && mid > 0 && s.ttm_vs_5y_rev_ratio > 1.25) {
        rev = round(0.45 * rev + 0.55 * mid)
        notes.push(`中周期营收回归，TTM ${s.rev_b}B 调整为 ${rev}B。`)
      }
    } else if (raw > median) margin = round(0.55 * raw + 0.45 * median)
  }
  if (margin < raw - 0.5) notes.push(`中周期利润率回归，EBIT 率由 ${raw}% 下调至 ${margin}%。`)
  const sbc = us ? s.sbc_pct : 0,
    opm = clamp((margin - sbc * 0.85) / 100, 0.04, 0.72),
    hist = s.rev_cagr_pct
  const y1 = cycle
    ? clamp(((hist || 3.5) / 100) * 0.4, 0.02, 0.048)
    : hist != null
      ? clamp((hist / 100) * 0.65, 0.025, 0.095)
      : 0.048
  const y10 = cycle ? clamp(y1 * 0.65, 0.02, 0.032) : hist != null ? clamp(y1 * 0.48, 0.025, 0.042) : 0.028
  const g = cycle || !us ? 0.025 : 0.0275
  let cap = clamp((s.capex_pct || 3.5) / 100, 0.01, 0.22)
  const da = us ? clamp((s.da_pct || 3) / 100, 0.008, 0.16) : clamp(cap * 0.68, 0.025, 0.095)
  const maxCap = da + Math.max(0.02, y1 * 0.65)
  if (cap > maxCap) {
    cap = maxCap
    notes.push(`资本开支按折旧与增长再投资归一化至 ${round(cap * 100)}%。`)
  }
  const tax = clamp((s.eff_tax_pct || (us ? 22 : 18)) / 100, 0.14, 0.28),
    nwc = us ? 0.08 : 0.1
  const ronic = round(
    clamp((((us && s.rotic_pct) || s.roic_pct || 18) / 100) * 0.75, 0.13, cycle ? 0.2 : 0.32),
    3,
  )
  const wacc = rate(
    (us ? macro.us_10y_rf + 0.042 : macro.cn_10y_rf + 0.074) +
      ((leverage || 0) > 1.5 ? 0.005 : 0) +
      (cycle ? 0.012 : 0) +
      (profile.ai_wall === 'L2' ? 0.006 : 0) +
      (sbc > 5 ? 0.004 : 0),
    0.09,
    0.118,
  )
  const ke = rate(wacc + (us ? ((leverage || 0) > 0.5 ? 0.005 : 0.002) : 0.004))
  let reserve = round(Math.min(s.cash_b, rev * 0.03), 3),
    nci = s.nci_b
  if (!us && s.nwc_b < 0) {
    const protectedCash = Math.min(s.cash_b, reserve - s.nwc_b * 0.65)
    if (protectedCash > reserve) {
      notes.push('负营运资金护栏，扣留供应商占款。')
      reserve = round(protectedCash, 3)
    }
  }
  const ebit = rev * opm,
    nopat = ebit * (1 - tax)
  if (!us && s.nci_profit_share_pct >= 5) {
    nci = round(Math.max(nci, nopat * (s.nci_profit_share_pct / 100) * 8), 3)
    if (nci > s.nci_b) notes.push(`少数股东权益按经济口径扣减 ${nci}B。`)
  }
  const scale = Math.min(1, ebit / Math.max((s.rev_b * Math.max(raw, 1)) / 100, 0.01)),
    fcf = s.fcf_ex_sbc_b
  const dist = round(
    fcf && fcf > 0 ? (ni > 0 ? Math.min(fcf, ni * 1.1) : fcf) * scale : Math.max(nopat * 0.78, 0.01),
    3,
  )
  notes.push(
    `${us ? 'US GAAP' : 'CAS'} · 常态 EBIT 率 ${round(opm * 100)}% · ${us ? 'SBC 占营收 ' + sbc + '%' : '筹资利息 ' + s.cas_interest_b + 'B'} · WACC ${round(wacc * 100)}%。`,
  )
  const growth = series(y1, y10),
    margins = series(opm, clamp(opm * (cycle ? 0.98 : 1.01), 0.04, 0.73))
  const trough = min != null && min > 0 ? Math.max(0.025, min / 100) : Math.max(0.03, opm - 0.035)
  const bearMargin = Math.min(Math.max(0.03, opm - 0.028), Math.max(0.03, trough * 0.95 + opm * 0.05))
  signal('opm', '主业营业利润率', raw, round(Math.max(4, raw - 3), 1), '重审护城河与定价权')
  signal(
    'fcf-conv',
    '真实 FCF / 净利润转化率',
    s.fcf_to_ni_pct || 0,
    70,
    '核查应收、存货、资本开支和稀释',
    'lt',
    '%',
    'P1',
  )
  if (leverage != null)
    signal('lev', us ? '广义净债 / EBITDA' : '净债 / EBITDA', leverage, 2.2, '复核资本配置', 'gt', 'x', 'P1')
  return {
    ...shared,
    model_type: 'fcff_dcf',
    base_rev: round(rev, 3),
    dist_oe0: dist,
    fixed_g10: rate((y1 + y10) * 0.5, 0.022, 0.068),
    bridge: {
      bs_date,
      cash: s.cash_b,
      min_op_cash: reserve,
      debt: s.debt_b,
      non_op_net: 0,
      nci,
      post_bs_outflow: 0,
      diluted_shares: shares,
    },
    scenarios: {
      base: {
        prob: 55,
        wacc,
        ke,
        g,
        ronic,
        tax: rate(tax),
        da_pct: rate(da),
        dnwc_pct: nwc,
        rev_growths: growth,
        ebit_margins: margins,
        capex_pcts: series(cap),
      },
      bear: {
        prob: 25,
        wacc: rate(wacc + 0.006),
        ke: rate(ke + 0.006),
        g: rate(g - 0.0075, 0.018),
        ronic: round(Math.max(0.14, ronic - 0.05), 3),
        tax: rate(tax + 0.01, 0, 0.3),
        da_pct: rate(da),
        dnwc_pct: rate(nwc + 0.02),
        rev_growths: growth.map((v) => rate(v - 0.022, 0)),
        ebit_margins: series(bearMargin),
        capex_pcts: series(Math.min(0.22, cap + 0.004)),
      },
      bull: {
        prob: 20,
        wacc: rate(wacc - 0.004, 0.084),
        ke: rate(ke - 0.004, 0.086),
        g: rate(g + 0.003),
        ronic: round(Math.min(0.4, ronic + 0.04), 3),
        tax: rate(tax - 0.005, 0.12),
        da_pct: rate(da),
        dnwc_pct: rate(nwc - 0.02, 0.04),
        rev_growths: growth.map((v) => rate(v + 0.018, 0, 0.12)),
        ebit_margins: margins.map((v) => rate(v + 0.016, 0, 0.75)),
        capex_pcts: series(Math.max(0.008, cap - 0.003)),
      },
    },
  }
}
