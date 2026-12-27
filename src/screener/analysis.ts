import { now, round, clamp, ticker, policy, type Sentinel, type Macro, type Target } from './model.js'
import { peak, type Snapshot } from './financials.js'

const factors: Record<string, string> = {
  technology: '全球科技硬件与企业软件资本开支',
  healthcare: '全球医疗健康与刚性诊疗耗材',
  industrial: '全球工业制造与基础设施替换',
  consumer: '消费与互联网需求',
  financial: '高利率周期与金融保险浮存金',
  funds: '基金与多元资产',
  other: '待核验',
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
  /energy|oil|refin|valero|phillips|marathon|eog|chord|mining|gold|copper|lithium|aluminum|chemical|steel|coal|shipping|airline|memory|micron|materials|homebuild|drilling|exploration|fertilizer|potash|矿|金|铜|铝|锂|油|炼化|石化|煤炭|煤业|有色|钢铁|化工|化学|能源|盐湖|稀土|多晶硅|光伏|面板|航运|海运|存储|猪|养殖/i
const aiRisk =
  /adobe|accenture|salesforce|intuit|workday|software|consulting|advertising|staffing|it services|adp|paychex|gartner|h&r block|tax prep|tyler tech|bentley|synopsys|cadence|endava|clarivate|epam|cognizant|infosys|wipro|chegg|duolingo|legalzoom|outsourc|bpo|saas|软件|外包|咨询|广告|营销|人力资源|税务|信息服务|数据服务/i
const physical =
  /hardware|semiconductor|industrial|medical|health|insurance|bank|beverage|food|liquor|茅台|五粮液|医药|制造|电力|银行|保险/i
const financialRe =
  /financial|bank|insurance|insurer|capital markets|broker|securities|asset management|consumer finance|credit services|chubb|american express|wells fargo|lpl financial|银行|保险|证券|信托|期货|东方财富/i

export function isFinancialSector(name: string, sector: string) {
  const text = `${sector} ${name}`
  if (/software|data|technology|信息服务|软件/i.test(sector)) return false
  return financialRe.test(text)
}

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
    us = market === 'US',
    hk = market === 'HK'
  const volatile =
    min != null && median != null && (min < 0 || (max != null && max - min >= 14 && min < median * 0.45))
  const quality = s.pos_ni_years >= 4 ? (s.roic_pct ?? s.roe_pct ?? 0) : 0
  const negativeEquity = 'negative_equity' in s && !!s.negative_equity
  const business_type: Target['business_type'] =
    volatile || profile.cyclical
      ? 'cyclical_leader'
      : negativeEquity
        ? quality >= 10
          ? 'cash_cow'
          : 'cyclical_leader'
        : quality >= 14
          ? 'compounder'
          : quality >= 10
            ? 'cash_cow'
            : 'cyclical_leader'
  const cycle = business_type === 'cyclical_leader'
  const notes: string[] = []
  if (volatile || (profile.cyclical && peak(s.ebit_margin_pct, median, s.ttm_vs_5y_rev_ratio)))
    notes.push(`周期波动识别，五年 EBIT 率区间 ${min}% ~ ${max}%，采用中周期归一化，禁用 Gate 1。`)
  if (profile.ai_wall === 'L2') notes.push('AI 护城河初判 L2，禁用 Gate 1，Gate 2 需至少 25% 安全边际并复核席位替代风险。')
  if (negativeEquity) notes.push('账面净资产为负，自动分型不归入复利型，须核查回购与债务杠杆。')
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
    auto_metric?: Sentinel['auto_metric'],
  ) {
    signals.push({
      id: symbol.toLowerCase() + '-' + id,
      name,
      current,
      threshold,
      op,
      unit,
      priority,
      action,
      ...(auto_metric ? { auto_metric } : {}),
    })
  }
  const leverage = us && 'broad_nd_ebitda' in s ? s.broad_nd_ebitda : s.nd_ebitda
  const financialSource: Target['financial_source'] = us
    ? 'accounting_standard' in s && s.accounting_standard === 'IFRS'
      ? 'SEC-IFRS'
      : 'SEC'
    : hk
      ? '东方财富港股'
      : '东方财富'
  const shared = {
    symbol,
    name,
    market,
    currency,
    quote_code: ticker(symbol).quote_code,
    source: 'custom' as const,
    review_status: 'draft' as const,
    evidence_tier: 'auto_screen' as const,
    analyzed_at: now(),
    financial_source: financialSource,
    sector,
    business_type,
    ai_wall: profile.ai_wall,
    moat_direction: 'stable',
    real_factor: profile.factor || (us ? '北美核心行业龙头' : hk ? '港股核心行业龙头' : 'A股核心行业龙头'),
    sentinels: signals,
    analysis_notes: notes,
    forensic_summary: {
      report_end: s.report_end,
      revenue_b: s.rev_b,
      equity_b: s.equity_b,
      goodwill_b: s.goodwill_b,
      goodwill_to_equity_pct: s.goodwill_to_equity_pct ?? null,
      ni_b: ni,
      diluted_shares_b: shares,
      cash_b: s.cash_b,
      debt_b: s.debt_b,
      fcf_ex_sbc_b: s.fcf_ex_sbc_b,
      ebit_margin_pct: s.ebit_margin_pct,
      med_5y_opm_pct: s.med_5y_opm_pct,
      mkt_cap_b: s.mkt_cap_b,
      roic_pct: s.roic_pct,
      roe_pct: s.roe_pct,
      pe: s.pe,
      fcf_ex_sbc_yield_pct: s.fcf_ex_sbc_yield_pct,
      fcf_to_ni_pct: s.fcf_to_ni_pct,
      int_cov: s.int_cov,
      pos_ni_years: s.pos_ni_years,
      ev_ebit: s.ev_ebit,
      nd_ebitda: leverage,
      recent_rev_yoy_pct: s.recent_rev_yoy_pct ?? null,
      opm_trend_pp: s.opm_trend_pp ?? null,
      cum_fcf_to_ni_pct: s.cum_fcf_to_ni_pct ?? null,
      avg_capex_pct: s.avg_capex_pct ?? null,
      shareholder_payout_pct: s.shareholder_payout_pct ?? null,
      ar_vs_rev_spread_pct: s.ar_vs_rev_spread_pct ?? null,
      inv_vs_rev_spread_pct: s.inv_vs_rev_spread_pct ?? null,
      cip_to_ppe_pct: s.cip_to_ppe_pct ?? null,
      cip_yoy_pct: s.cip_yoy_pct ?? null,
      forward_eps_vs_ttm_pct: s.forward_eps_vs_ttm_pct ?? null,
      ...(us && 'sbc_pct' in s
        ? { sbc_pct: s.sbc_pct }
        : 'bps' in s && typeof s.bps === 'number'
          ? { bps: s.bps, pb: 'pb' in s && typeof s.pb === 'number' ? s.pb : null }
          : {}),
    },
  }
  const bs_date = s.bs_date || s.report_end
  const isFinEntity =
    ('is_financial' in s && !!s.is_financial) ||
    (us && isFinancialSector(name, sector) && s.equity_b > 0)

  if (isFinEntity && s.equity_b > 0) {
    const equity = round(us ? Math.max(s.equity_b - s.goodwill_b, s.equity_b * 0.45) : s.equity_b, 3)
    const raw = ni / equity,
      latest =
        ((!us && 'latest_fy_roe_pct' in s ? s.latest_fy_roe_pct : undefined) || s.roe_pct || raw * 100) / 100,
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
      signal('roe', '净资产收益率', s.roe_pct || 0, 20, '核查费率下滑或 AUM 净流出', 'lt', '%', 'P0', 'roe_pct')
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
    const roeSlip = latest < normal - 0.01
    const rote1 = us
      ? rate(raw * (roeSlip ? 0.85 : 0.9), 0.11, 0.2)
      : rate(Math.min(latest, normal) * (roeSlip ? 0.92 : 0.96), 0.08, 0.155)
    const rote2 = us ? rate(rote1 - 0.014, 0.1, 0.185) : rate(rote1 - 0.012, 0.075, 0.145)
    const rotet = us ? rate(rote2 - 0.014, 0.095, 0.17) : rate(rote2 - 0.01, 0.07, 0.13)
    const g1 = us ? rate(rote1 * 0.35, 0.035, 0.065) : rate(rote1 * 0.48, 0.03, 0.07)
    const g2 = us ? rate(g1 * 0.8, 0.025, 0.05) : rate(g1 * 0.78, 0.025, 0.05)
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
        'lt',
        '%',
        'P0',
        'rote_pct',
      )
      signal('pe', 'TTM 市盈率', s.pe || 0, 22, '核查估值', 'gt', 'x', 'P1', 'pe')
    } else {
      shared.business_type = 'cash_cow'
      shared.real_factor = name.includes('银行') ? '中国银行净息差与宏观信贷周期' : '中国金融保险与资本市场周期'
      signal(
        'roe',
        '普通股年化 ROE',
        round(latest * 100, 1),
        round(Math.max(8, latest * 100 - 2.5), 1),
        '核查净息差与不良率',
        'lt',
        '%',
        'P0',
        'roe_pct',
      )
      signal(
        'pb',
        '市净率',
        'pb' in s ? s.pb || 0 : 0,
        1.35,
        '核查银行保险估值',
        'gt',
        'x',
        'P1',
        'pb',
      )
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
            : rate(
                Math.min(
                  rote1 - 0.025,
                  ((('min_5y_roe_pct' in s ? s.min_5y_roe_pct : undefined) || latest * 100) / 100) * 0.9,
                ),
                0.065,
              ),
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
  const tax = clamp((s.eff_tax_pct || (us ? 22 : 18)) / 100, 0.14, 0.28)
  let raw = s.ebit_margin_pct
  if (raw == null) {
    raw = ni > 0 ? round((ni / (1 - tax) / rev) * 100, 1) : 10
    notes.push(`缺少独立 EBIT 披露，按净利润反推 EBIT 率约 ${raw}%，须核对年报附注。`)
  }
  const mid = s.med_5y_rev_b
  let margin = raw
  if (median != null) {
    if (cycle || s.is_peak_cycle || raw - median >= 4) {
      margin = Math.min(raw, Math.max(median, 1))
      if (cycle && mid && mid > 0 && s.ttm_vs_5y_rev_ratio > 1.25) {
        rev = round(0.45 * rev + 0.55 * mid)
        notes.push(`中周期营收回归，TTM ${s.rev_b}B 调整为 ${rev}B。`)
      }
    } else if (raw > median) margin = round(0.35 * raw + 0.65 * median, 2)
    else if (raw < median - 2 && quality >= 16 && s.pos_ni_years >= 5)
      notes.push(
        `疑似短期利润率低谷（TTM ${raw}% 低于多周期中位 ${median}%），自动估值偏保守，可在控制台试算中位利润率 (${median}%)。`,
      )
  }
  if (margin < raw - 0.5) notes.push(`中周期利润率回归，EBIT 率由 ${raw}% 下调至 ${margin}%。`)
  if (s.opm_trend_pp != null && s.opm_trend_pp <= -1.5) {
    const slide = Math.max(-2.5, round(s.opm_trend_pp * 0.4, 2))
    margin = Math.max(0.5, round(margin + slide, 2))
    notes.push(`反过拟合 · 盈利边际下滑（${s.opm_trend_pp}pp），常态 EBIT 率延续衰减至 ${margin}%。`)
  }
  if (s.forward_eps_vs_ttm_pct != null && s.forward_eps_vs_ttm_pct <= -15) {
    const fwdFactor = clamp(1 + (s.forward_eps_vs_ttm_pct / 100) * 0.5, 0.7, 0.95)
    margin = Math.max(0.5, round(margin * fwdFactor, 2))
    notes.push(`反过拟合 · 前瞻一致预期盈利下修（${s.forward_eps_vs_ttm_pct}%），下调常态 EBIT 率至 ${margin}%。`)
  }

  const sbc = us && 'sbc_pct' in s ? s.sbc_pct : 0
  // Lower clamp relaxed from 4% to 0.5% so low-margin distributors (e.g. COR/MCK 1.2%~1.5%) are not inflated 3x.
  const opm = clamp((margin - sbc * 0.85) / 100, 0.005, 0.72),
    hist = s.rev_cagr_pct
  // Anti-overfitting v2: anchor Year-1 growth to min(recent YoY, damped historical CAGR); no forced +2.5% floor.
  const histG = hist != null ? (hist / 100) * (cycle ? 0.4 : 0.6) : cycle ? 0.025 : 0.04
  const recentG = s.recent_rev_yoy_pct != null ? s.recent_rev_yoy_pct / 100 : null
  const rawY1 = recentG != null ? Math.min(recentG, histG) : histG
  const y1 = cycle ? clamp(rawY1, -0.05, 0.045) : clamp(rawY1, -0.04, 0.075)
  const y10 = cycle
    ? clamp(Math.max(0.015, y1 * 0.65), 0.015, 0.03)
    : clamp(Math.max(0.02, y1 * 0.5), 0.02, 0.038)
  if (recentG != null && hist != null && recentG < histG - 0.02)
    notes.push(
      `反过拟合 · 近期营收减速（YoY ${s.recent_rev_yoy_pct}% vs 历史 CAGR ${hist}%），首年增速下修至 ${round(y1 * 100, 1)}%。`,
    )
  const g = cycle || !us ? 0.0225 : 0.025
  // Anti-overfitting v2: never artificially cap heavy CapEx; take max(TTM, multi-year avg) + CIP wave pulse.
  const cap = clamp(Math.max(s.capex_pct || 3.5, s.avg_capex_pct || 0) / 100, 0.005, 0.28)
  const da = us ? clamp((s.da_pct || 3) / 100, 0.005, 0.16) : clamp(Math.min(cap, 0.12) * 0.68, 0.02, 0.095)
  const v2Rules = policy.stage1_forensic_rules
  const cipPulse =
    s.cip_to_ppe_pct != null &&
    s.cip_yoy_pct != null &&
    s.cip_to_ppe_pct > (v2Rules.max_cip_to_ppe_warn_pct ?? 25) &&
    s.cip_yoy_pct > (v2Rules.max_cip_yoy_warn_pct ?? 50)
  if (cipPulse)
    notes.push(`反过拟合 · 在建工程脉冲（占固资 ${s.cip_to_ppe_pct}% / +${s.cip_yoy_pct}%），前三年 CapEx 加计 +1.5%。`)
  const baseCapexPath = Array.from({ length: 10 }, (_, i) =>
    rate(cap + (cipPulse && i < 3 ? 0.015 : 0), 0.005, 0.3),
  )
  const nwc = us ? 0.08 : 0.1
  const ronic = round(
    clamp(
      (((us && 'rotic_pct' in s ? s.rotic_pct : null) || s.roic_pct || 18) / 100) * 0.7,
      0.12,
      cycle ? 0.18 : 0.25,
    ),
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
  if (!us && 'nwc_b' in s && s.nwc_b < 0) {
    const protectedCash = Math.min(s.cash_b, reserve - s.nwc_b * 0.65)
    if (protectedCash > reserve) {
      notes.push('负营运资金护栏，扣留供应商占款。')
      reserve = round(protectedCash, 3)
    }
  }
  const ebit = rev * opm,
    nopat = ebit * (1 - tax)
  if (!us && 'nci_profit_share_pct' in s && s.nci_profit_share_pct >= 5) {
    nci = round(Math.max(nci, nopat * (s.nci_profit_share_pct / 100) * 8), 3)
    if (nci > s.nci_b) notes.push(`少数股东权益按经济口径扣减 ${nci}B。`)
  }
  const scale = Math.min(1, ebit / Math.max((s.rev_b * Math.max(raw, 0.5)) / 100, 0.01)),
    fcf = s.fcf_ex_sbc_b
  const retainedHaircut = v2Rules.retained_fcf_haircut ?? 0.7
  const payoutEff =
    s.shareholder_payout_pct != null
      ? clamp(
          s.shareholder_payout_pct / 100 + (1 - s.shareholder_payout_pct / 100) * retainedHaircut,
          retainedHaircut,
          1,
        )
      : 1
  if (s.shareholder_payout_pct != null && s.shareholder_payout_pct < 50)
    notes.push(
      `资本配置摩擦 · 近三年股东真实分配率 ${s.shareholder_payout_pct}%，留存自由现金按 ${round(retainedHaircut * 100)}% 折价。`,
    )
  const dist = round(
    (fcf && fcf > 0 ? (ni > 0 ? Math.min(fcf, ni * 1.1) : fcf) * scale : Math.max(nopat * 0.78, 0.01)) *
      payoutEff,
    3,
  )
  const standardLabel = us
    ? 'accounting_standard' in s && s.accounting_standard === 'IFRS'
      ? 'IFRS 20-F'
      : 'US GAAP'
    : hk
      ? 'HKFRS'
      : 'CAS'
  notes.push(
    `${standardLabel} · 常态 EBIT 率 ${round(opm * 100)}% · ${us ? 'SBC 占营收 ' + sbc + '%' : '筹资利息 ' + ('cas_interest_b' in s ? s.cas_interest_b : 0) + 'B'} · WACC ${round(wacc * 100)}%（含第3/7年双周期消化）。`,
  )
  // Anti-overfitting v2: embed two explicit cycle digestion years (Year 3 & Year 7) & forbid auto margin expansion.
  const growth = series(y1, y10).map((v, i) =>
    i === 2 || i === 6
      ? rate(cycle ? Math.min(v - 0.04, -0.03) : Math.min(v - 0.03, 0), -0.05, 0.06)
      : v,
  )
  const endOpm = clamp(opm * (cycle ? 0.96 : 0.985), 0.005, 0.72)
  const margins = series(opm, endOpm).map((m, i) =>
    i === 2 || i === 6
      ? rate(Math.max(0.005, m - (cycle ? Math.min(0.03, m * 0.18) : Math.min(0.015, m * 0.08))), 0.005, 0.72)
      : m,
  )
  const bearMargin =
    opm < 0.04
      ? Math.max(0.005, opm * 0.75)
      : (() => {
          const trough = min != null && min > 0 ? Math.max(0.005, min / 100) : Math.max(0.005, opm - 0.035)
          return Math.min(Math.max(0.005, opm - 0.028), Math.max(0.005, trough * 0.95 + opm * 0.05))
        })()
  // In cyclical downturns, CapEx scales down toward maintenance D&A rather than staying rigidly elevated.
  const bearCapex = cycle
    ? Math.max(0.008, Math.min(cap, Math.max(da * 0.9, cap * 0.75)))
    : Math.min(0.28, cap + 0.004)
  signal(
    'opm',
    '主业营业利润率',
    raw,
    round(Math.max(0.5, raw < 5 ? raw * 0.8 : raw - 3), 1),
    '重审护城河与定价权',
    'lt',
    '%',
    'P0',
    'opm_pct',
  )
  signal(
    'fcf-conv',
    '真实 FCF / 净利润转化率',
    s.fcf_to_ni_pct || 0,
    70,
    '核查应收、存货、资本开支和稀释',
    'lt',
    '%',
    'P1',
    'fcf_to_ni_pct',
  )
  if (leverage != null)
    signal(
      'lev',
      us ? '广义净债 / EBITDA' : '净债 / EBITDA',
      leverage,
      2.2,
      '复核资本配置',
      'gt',
      'x',
      'P1',
      'nd_ebitda',
    )
  return {
    ...shared,
    model_type: 'fcff_dcf',
    base_rev: round(rev, 3),
    dist_oe0: dist,
    fixed_g10: rate((y1 + y10) * 0.5, 0.01, 0.06),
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
        capex_pcts: baseCapexPath,
      },
      bear: {
        prob: 25,
        wacc: rate(wacc + 0.006),
        ke: rate(ke + 0.006),
        g: rate(g - 0.0075, 0.015),
        ronic: round(Math.max(0.12, ronic - 0.05), 3),
        tax: rate(tax + 0.01, 0, 0.3),
        da_pct: rate(da),
        dnwc_pct: rate(nwc + 0.02),
        rev_growths: growth.map((v) => rate(v - 0.022, -0.05)),
        ebit_margins: series(bearMargin),
        capex_pcts: series(bearCapex),
      },
      bull: {
        prob: 20,
        wacc: rate(wacc - 0.004, 0.084),
        ke: rate(ke - 0.004, 0.086),
        g: rate(g + 0.003),
        ronic: round(Math.min(0.32, ronic + 0.04), 3),
        tax: rate(tax - 0.005, 0.12),
        da_pct: rate(da),
        dnwc_pct: rate(nwc - 0.02, 0.04),
        rev_growths: growth.map((v) => rate(v + 0.018, -0.02, 0.1)),
        ebit_margins: margins.map((v) => rate(v + 0.014, 0, 0.75)),
        capex_pcts: baseCapexPath.map((c) => rate(Math.max(0.005, c - 0.003), 0.005, 0.3)),
      },
    },
  }
}
