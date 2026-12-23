import { clamp, round, policy } from './model.js'
const B = 1e9
const billions = (n: number | null, d = 2) => (n == null ? null : round(n / B, d))
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null)
const cagr = (xs: number[]) =>
  xs.length > 1 && xs[0] > 0 && xs.at(-1)! > 0
    ? round(((xs.at(-1)! / xs[0]) ** (1 / (xs.length - 1)) - 1) * 100, 1)
    : null
export function peak(margin: number | null, normal: number | null) {
  return margin != null && normal != null && margin > Math.max(normal * 1.35, normal + 6)
}
function cycle(margins: number[], revs: number[], revenue: number, margin: number | null, flags: string[]) {
  const m = median(margins),
    r = median(revs)
  if (peak(margin, m))
    flags.push(`疑似周期高点，TTM EBIT 率 ${margin!.toFixed(1)}% 高于五年中位数 ${m!.toFixed(1)}%`)
  return {
    ebit_margin_pct: margin == null ? null : round(margin, 1),
    med_5y_opm_pct: m == null ? null : round(m, 1),
    min_5y_opm_pct: m == null ? null : round(Math.min(...margins), 1),
    max_5y_opm_pct: m == null ? null : round(Math.max(...margins), 1),
    med_5y_rev_b: billions(r),
    ttm_vs_5y_rev_ratio: r && revenue ? round(revenue / r) : 1,
  }
}
interface Fact {
  form: string
  start?: string
  end: string
  filed: string
  val: number
}
type Facts = Record<string, { units: Record<string, Fact[]> }>
export type CompanyFacts = { facts: { 'us-gaap'?: Facts; dei?: Facts } }
const filings = (facts: Facts, key: string, unit = 'USD') =>
  (facts[key]?.units?.[unit] || []).filter(
    (x) => ['10-K', '10-Q'].includes(x.form) && x.end && Number.isFinite(x.val),
  )
const newer = (a: Fact, b: Fact) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed)
export function instant(facts: Facts, keys: string[], unit = 'USD') {
  const r = keys
    .flatMap((key) => filings(facts, key, unit))
    .filter((x) => !x.start)
    .sort(newer)[0]
  return { amount: r?.val ?? 0, date: r?.end || '' }
}
const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000
// Reconstruct TTM using the latest annual plus current YTD minus the comparable prior YTD.
export function flow(facts: Facts, ...keys: string[]) {
  let best: { amount: number | null; date: string; annual: Map<string, number> } = {
    amount: null,
    date: '',
    annual: new Map(),
  }
  for (const key of keys) {
    const rows = filings(facts, key)
      .filter((x) => x.start)
      .map((x) => ({ ...x, days: days(x.end, x.start!) }))
    const fy = rows
      .filter((x) => x.form === '10-K' && x.days >= 330 && x.days <= 385)
      .sort(newer)
      .filter((r, i, all) => i === 0 || r.end !== all[i - 1].end)
    if (!fy.length) continue
    let { val: amount, end: date } = fy[0]
    const q = rows
      .filter((x) => x.form === '10-Q' && x.end > date && x.days >= 70 && x.days <= 300)
      .sort((a, b) => b.end.localeCompare(a.end) || b.days - a.days || newer(a, b))[0]
    if (q) {
      const prev = rows
        .filter(
          (x) => Math.abs(x.days - q.days) <= 15 && days(q.end, x.end) >= 350 && days(q.end, x.end) <= 380,
        )
        .sort((a, b) => b.filed.localeCompare(a.filed))[0]
      if (prev) {
        amount += q.val - prev.val
        date = q.end
      }
    }
    if (date > best.date)
      best = {
        amount,
        date,
        annual: new Map(
          fy
            .slice(0, 5)
            .reverse()
            .map((x) => [x.end.slice(0, 4), x.val]),
        ),
      }
  }
  return best
}
function sharesAtPrice(
  shares: number,
  price: number,
  cap: number | undefined | null,
  limit: number,
  flags: string[],
) {
  if (cap && cap > 0 && (!shares || Math.abs((shares * price) / (cap * B) - 1) > limit)) {
    flags.push(`股本口径差异超过 ${limit * 100}%，按交易所总市值 ${cap}B 校准，核对面值及多类别股本`)
    return (cap * B) / price
  }
  return shares
}
export function usSnapshot(symbol: string, price: number, cf: CompanyFacts, cap?: number | null) {
  const ug = cf.facts?.['us-gaap']
  if (!ug) return null
  const item = (...keys: string[]) => instant(ug, keys)
  const amount = (...keys: string[]) => flow(ug, ...keys).amount
  const sales = flow(
    ug,
    'RevenueFromContractWithCustomerExcludingAssessedTax',
    'Revenues',
    'SalesRevenueNet',
    'RevenueFromContractWithCustomerIncludingAssessedTax',
  )
  const op = flow(ug, 'OperatingIncomeLoss'),
    income = flow(ug, 'NetIncomeLoss')
  const operating = flow(
    ug,
    'NetCashProvidedByUsedInOperatingActivities',
    'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
  )
  const rev = sales.amount,
    ebit = op.amount,
    ni = income.amount,
    cfo = operating.amount
  if (ni == null) return null
  const ppe = Math.abs(
    amount(
      'PaymentsToAcquirePropertyPlantAndEquipment',
      'PaymentsToAcquireProductiveAssets',
      'PaymentsForCapitalImprovements',
    ) ?? 0,
  )
  const soft = Math.abs(amount('PaymentsToDevelopSoftware') ?? 0),
    capex = ppe + soft
  const sbc = amount('ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense') ?? 0
  const da = amount('DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'Depreciation') ?? 0
  const interest = amount('InterestExpense', 'InterestExpenseDebt')
  const cash = item(
    'CashAndCashEquivalentsAtCarryingValue',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
    'CashAndDueFromBanks',
    'Cash',
  )
  const liquid =
    cash.amount +
    item(
      'ShortTermInvestments',
      'MarketableSecuritiesCurrent',
      'AvailableForSaleSecuritiesDebtSecuritiesCurrent',
    ).amount
  let debt = item('DebtLongtermAndShorttermCombinedAmount', 'DebtAndCapitalLeaseObligations')
  if (!debt.amount) {
    const lt = item('LongTermDebt', 'LongTermDebtNoncurrent'),
      st = item('LongTermDebtCurrent', 'ShortTermBorrowings', 'DebtCurrent').amount,
      cp = item('CommercialPaper').amount
    debt = { amount: (lt.amount > st * 2 ? lt.amount : lt.amount + st) + (cp <= st ? 0 : cp), date: lt.date }
  }
  const lease = item('OperatingLeaseLiabilityNoncurrent').amount + item('OperatingLeaseLiabilityCurrent').amount
  const eq = item('StockholdersEquity'),
    pref = item('PreferredStockValue', 'PreferredStockValueOutstanding').amount
  const equity = eq.amount - (pref > 0 && pref < eq.amount * 0.5 ? pref : 0),
    goodwill = item('Goodwill').amount
  const date = [eq.date, cash.date, debt.date, sales.date, income.date].sort().at(-1)!
  let nci = item(
    'MinorityInterest',
    'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
  ).amount
  if (nci > equity * 0.8) nci = Math.max(0, nci - equity)
  const tax = amount('IncomeTaxExpenseBenefit'),
    pretax = amount(
      'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
      'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
    )
  const diluted = filings(ug, 'WeightedAverageNumberOfDilutedSharesOutstanding', 'shares')
    .filter((x) => x.start)
    .sort(newer)
  const flags: string[] = []
  const shares = sharesAtPrice(
    Math.max(0, ...diluted.filter((x) => x.end === diluted[0].end).map((x) => x.val)) ||
      instant(cf.facts.dei || {}, ['EntityCommonStockSharesOutstanding'], 'shares').amount,
    price,
    cap,
    0.12,
    flags,
  )
  if (shares <= 0) return null
  const mcap = price * shares,
    net = debt.amount - liquid,
    broad = net + lease,
    fcf = cfo == null ? null : cfo - capex - sbc
  const ebitda = ebit == null ? 0 : ebit + da,
    ic = equity + debt.amount
  if (soft > ppe * 0.5) flags.push('软件开发资本化偏高，已并入真实 CapEx')
  if (rev && sbc / rev > 0.05) flags.push('SBC 占营收 ' + ((sbc / rev) * 100).toFixed(1) + '% (>5%)')
  if (equity <= 0) flags.push('账面净资产为负，核查回购杠杆')
  if (ebitda > 0 && broad / ebitda > 2) flags.push('含租赁广义净债 / EBITDA 超过 2 倍')
  const years = [...sales.annual].filter(([, v]) => v > 0)
  const margins = years.filter(([yr]) => op.annual.has(yr)).map(([yr, v]) => (op.annual.get(yr)! / v) * 100)
  return {
    symbol,
    market: 'US' as const,
    currency: 'USD',
    price,
    report_end: sales.date || income.date || date,
    bs_date: date,
    mkt_cap_b: round(mcap / B),
    ev_b: round((mcap + net) / B),
    rev_b: billions(rev || null),
    ebit_b: billions(ebit),
    ni_b: round(ni / B),
    cfo_b: billions(cfo),
    da_b: round(da / B),
    true_capex_b: round(capex / B),
    soft_capex_b: round(soft / B),
    sbc_b: round(sbc / B),
    fcf_ex_sbc_b: billions(fcf),
    cash_b: round(liquid / B, 3),
    debt_b: round(debt.amount / B, 3),
    op_lease_b: round(lease / B, 3),
    equity_b: round(equity / B, 3),
    goodwill_b: round(goodwill / B, 3),
    nci_b: round(nci / B, 3),
    diluted_shares_b: round(shares / B, 5),
    net_debt_b: round(net / B),
    broad_net_debt_b: round(broad / B),
    roic_pct: ebit && ic > 0 ? round(((ebit * 0.79) / ic) * 100, 1) : null,
    rotic_pct: ebit && ic > goodwill ? round(((ebit * 0.79) / Math.max(1, ic - goodwill)) * 100, 1) : null,
    roe_pct: equity > 0 ? round((ni / equity) * 100, 1) : null,
    rev_cagr_pct: cagr([...sales.annual.values()]),
    ...cycle(
      margins,
      years.map(([, v]) => v),
      rev || 0,
      ebit != null && rev && rev > 0 ? (ebit / rev) * 100 : null,
      flags,
    ),
    sbc_pct: rev && rev > 0 ? round((sbc / rev) * 100) : 0,
    capex_pct: rev && rev > 0 ? round((capex / rev) * 100) : 3.5,
    da_pct: rev && rev > 0 ? round((da / rev) * 100) : 3,
    eff_tax_pct: tax && tax > 0 && pretax && pretax > 0 ? round(clamp((tax / pretax) * 100, 12, 30), 1) : 22,
    pe: ni > 0 ? round(mcap / ni, 1) : null,
    ev_ebit: ebit && ebit > 0 ? round((mcap + net) / ebit, 1) : null,
    fcf_ex_sbc_yield_pct: fcf == null ? null : round((fcf / mcap) * 100),
    nd_ebitda: ebitda > 0 ? round(net / ebitda) : null,
    broad_nd_ebitda: ebitda > 0 ? round(broad / ebitda) : null,
    int_cov: ebit && interest && interest > 0 ? round(ebit / interest, 1) : null,
    fcf_to_ni_pct: fcf != null && ni > 0 ? round((fcf / ni) * 100, 1) : null,
    pos_ni_years: [...income.annual.values()].filter((v) => v > 0).length,
    pos_cfo_years: [...operating.annual.values()].filter((v) => v > 0).length,
    red_flags: flags,
  }
}

export type Statement = Record<string, string | number | null>
const dateOf = (r: Statement) => String(r.REPORT_DATE).slice(0, 10)
const annual = (rows: Statement[]) => rows.filter((r) => dateOf(r).endsWith('12-31')).slice(0, 5)
const num = (r: Statement, key: string) => Number(r[key]) || 0
function ttm(rows: Statement[]) {
  const recent = rows[0],
    date = dateOf(recent),
    year = Number(date.slice(0, 4)) - 1
  const fy = rows.find((r) => dateOf(r) === year + '-12-31'),
    prior = rows.find((r) => dateOf(r) === year + date.slice(4))
  const useAnnual = date.endsWith('12-31') || !fy
  return {
    date: !useAnnual && !prior ? dateOf(fy) : date,
    amount: (key: string) =>
      useAnnual ? num(recent, key) : num(fy, key) + (prior ? num(recent, key) - num(prior, key) : 0),
  }
}
export function cnSnapshot(
  symbol: string,
  price: number,
  main: Statement[],
  balance: Statement[],
  income: Statement[],
  cashFlow: Statement[],
  cap?: number | null,
) {
  if (!main.length) return null
  const fin = !balance.length || !income.length || !cashFlow.length,
    latest = main[0],
    bs = fin ? latest : balance[0]
  const b = (...keys: string[]) => keys.reduce((sum, k) => sum + num(bs, k), 0)
  const profits = ttm(fin ? main : income),
    inc = profits.amount
  const ni = inc(fin ? 'PARENTNETPROFIT' : 'PARENT_NETPROFIT'),
    rev = fin ? inc('TOTALOPERATEREVE') : inc('TOTAL_OPERATE_INCOME') || inc('OPERATE_INCOME')
  const flags: string[] = [],
    bps = b('BPS'),
    eps = b('EPSJB')
  if (!ni || (fin && bps <= 0)) return null
  const shares = fin
    ? cap
      ? (cap * B) / price
      : eps > 0
        ? b('PARENTNETPROFIT') / eps
        : 0
    : sharesAtPrice(b('SHARE_CAPITAL') || num(latest, 'A_FREE_SHARE'), price, cap, 0.1, flags)
  if (shares <= 0) return null
  const mcap = price * shares,
    history = annual(main)
  const series = (key: string) => history.filter((r) => r[key] != null).map((r) => num(r, key))
  const roes = series('ROEJQ'),
    roe = median(roes) ?? num(latest, 'ROEJQ'),
    last = roes[0] ?? roe
  const common = {
    symbol,
    market: 'CN' as const,
    currency: 'CNY',
    price,
    report_end: profits.date,
    bs_date: dateOf(bs),
    mkt_cap_b: round(mcap / B),
    mkt_cap_yi: round(mcap / 1e8, 1),
    rev_b: billions(rev || null),
    ni_b: round(ni / B),
    diluted_shares_b: round(shares / B, 5),
    roe_pct: round(roe, 1),
    rev_cagr_pct: cagr(
      series('TOTALOPERATEREVE')
        .filter((x) => x > 0)
        .reverse(),
    ),
    pe: ni > 0 ? round(mcap / ni, 1) : null,
    pos_ni_years: history.filter((r) => num(r, 'PARENTNETPROFIT') > 0).length,
    red_flags: flags,
  }
  if (fin) {
    flags.push(`金融机构按普通股 BPS ${bps} 元与超额收益模型估值，核查永续债和优先股`)
    if (last < roe - 1.5) flags.push('ROE 呈下行趋势，核查净息差与利差')
    return {
      ...common,
      is_financial: true as const,
      ev_b: common.mkt_cap_b,
      ebit_b: null,
      cfo_b: null,
      true_capex_b: null,
      cas_interest_b: 0,
      fcf_ex_sbc_b: null,
      cash_b: 0,
      debt_b: 0,
      equity_b: round((bps * shares) / B, 3),
      bps: round(bps),
      pb: round(price / bps),
      goodwill_b: 0,
      nci_b: 0,
      net_debt_b: 0,
      nwc_b: 0,
      cd_proxy_b: 0,
      nci_profit_share_pct: 0,
      roic_pct: null,
      latest_fy_roe_pct: round(last, 1),
      min_5y_roe_pct: round(roes.length ? Math.min(...roes) : roe, 1),
      ...cycle([], [], rev, null, flags),
      capex_pct: null,
      da_pct: null,
      eff_tax_pct: 18,
      ev_ebit: null,
      fcf_ex_sbc_yield_pct: ni > 0 ? round(((ni * 0.35) / mcap) * 100) : null,
      nd_ebitda: null,
      int_cov: null,
      fcf_to_ni_pct: null,
    }
  }
  const cash = b('MONETARYFUNDS', 'TRADE_FINASSET_NOTFVTPL', 'TRADE_FINASSET'),
    cd = b('NONCURRENT_ASSET_1YEAR', 'OTHER_NONCURRENT_ASSET')
  const debt = b(
      'SHORT_LOAN',
      'NONCURRENT_LIAB_1YEAR',
      'SHORT_BOND_PAYABLE',
      'LONG_LOAN',
      'BOND_PAYABLE',
      'LEASE_LIAB',
    ),
    net = debt - cash
  const nwc =
    Math.max(b('NOTE_ACCOUNTS_RECE'), b('ACCOUNTS_RECE', 'NOTE_RECE')) +
    b('INVENTORY') -
    Math.max(b('NOTE_ACCOUNTS_PAYABLE'), b('ACCOUNTS_PAYABLE', 'NOTE_PAYABLE')) -
    b('CONTRACT_LIAB')
  const cf = ttm(cashFlow).amount,
    cfo = cf('NETCASH_OPERATE'),
    capex = Math.abs(cf('CONSTRUCT_LONG_ASSET')),
    interest = Math.abs(inc('FE_INTEREST_EXPENSE'))
  const fcf = cfo - capex - interest,
    ebit = inc('OPERATE_PROFIT') + interest
  const minority = inc('MINORITY_INTEREST'),
    share = ni + minority ? Math.abs(minority / (ni + minority)) * 100 : 0,
    deduct = inc('DEDUCT_PARENT_NETPROFIT')
  const hist = annual(income)
    .map((r) => ({
      v: num(r, 'TOTAL_OPERATE_INCOME') || num(r, 'OPERATE_INCOME'),
      e: num(r, 'OPERATE_PROFIT') + Math.abs(num(r, 'FE_INTEREST_EXPENSE')),
    }))
    .filter((x) => x.v > 0)
  const stats = cycle(
    hist.map((x) => (x.e / x.v) * 100),
    hist.map((x) => x.v),
    rev,
    rev > 0 ? (ebit / rev) * 100 : null,
    flags,
  )
  if (nwc < 0 && cash > debt && -nwc > (cash - debt) * 0.5) flags.push('负营运资金占款，净现金不可全部认列')
  if (cd > cash * 0.35) flags.push('存在大额存单或非流动金融资产，穿透附注')
  if (share >= 5) flags.push('少数股东损益占比 ' + share.toFixed(1) + '%，须按经济口径扣减 NCI')
  if (deduct && Math.abs((ni - deduct) / ni) > 0.2) flags.push('归母与扣非净利劈叉超过 20%，核查汇兑套保')
  if (ebit > 0 && net / ebit > 2.5) flags.push('净债 / EBIT 偏高')
  return {
    ...common,
    ev_b: round((mcap + net) / B),
    ebit_b: round(ebit / B),
    cfo_b: round(cfo / B),
    true_capex_b: round(capex / B),
    cas_interest_b: round(interest / B),
    fcf_ex_sbc_b: round(fcf / B),
    cash_b: round(cash / B, 3),
    debt_b: round(debt / B, 3),
    equity_b: round(b('TOTAL_PARENT_EQUITY') / B, 3),
    goodwill_b: round(b('GOODWILL') / B, 3),
    nci_b: round(b('MINORITY_EQUITY') / B, 3),
    net_debt_b: round(net / B),
    nwc_b: round(nwc / B),
    cd_proxy_b: round(cd / B),
    nci_profit_share_pct: round(share, 1),
    roic_pct: round(median(series('ROIC')) ?? num(latest, 'ROIC'), 1),
    ...stats,
    capex_pct: rev > 0 ? round((capex / rev) * 100) : 4,
    da_pct: 3,
    eff_tax_pct:
      inc('TOTAL_PROFIT') > 0
        ? round(clamp((Math.abs(inc('INCOME_TAX')) / inc('TOTAL_PROFIT')) * 100, 10, 28), 1)
        : 18,
    ev_ebit: ebit > 0 ? round((mcap + net) / ebit, 1) : null,
    fcf_ex_sbc_yield_pct: round((fcf / mcap) * 100),
    nd_ebitda: ebit > 0 ? round(net / (ebit * 1.15)) : null,
    int_cov: interest ? round(ebit / interest, 1) : null,
    fcf_to_ni_pct: ni > 0 ? round((fcf / ni) * 100, 1) : null,
  }
}
export type Snapshot = NonNullable<ReturnType<typeof usSnapshot> | ReturnType<typeof cnSnapshot>>
export function screen(s: Snapshot) {
  const us = s.market === 'US',
    p = policy.stage0_quality_screen,
    q = policy.stage1_forensic_rules,
    c = us ? p.us : p.cn
  const floor = us ? p.us.min_market_cap_usd_b : p.cn.min_market_cap_cny_b
  const fail_reasons: string[] = [],
    warnings = [...s.red_flags]
  if (s.mkt_cap_b < floor) fail_reasons.push(`市值低于 ${floor}B`)
  if ((s.roic_pct ?? -1) < c.min_5y_roic_pct && (s.roe_pct ?? -1) < c.min_5y_roe_fin_pct)
    fail_reasons.push('ROIC 与 ROE 均未达标')
  if (s.pos_ni_years < c.min_positive_ni_years) fail_reasons.push('近五年盈利年数不足')
  if (!s.pe || s.pe < 0) fail_reasons.push('TTM 净利润非正')
  else if (s.pe > c.max_pe_extreme_cap) fail_reasons.push('PE 超过极值上限')
  if (((us ? s.broad_nd_ebitda : s.nd_ebitda) ?? 0) > q.max_net_debt_to_ebitda)
    fail_reasons.push('净债 / EBITDA 偏高')
  if (s.fcf_to_ni_pct != null && s.fcf_to_ni_pct < q.min_5y_fcf_to_ni_pct) warnings.push('真实 FCF / 净利偏低')
  if (s.int_cov != null && s.int_cov < q.min_interest_coverage) warnings.push('利息覆盖倍数偏低')
  const score =
    Math.min(s.roic_pct ?? s.roe_pct ?? 0, 32) * 0.45 +
    clamp(s.fcf_ex_sbc_yield_pct || 0, -5, 9) * 3 -
    warnings.length * 3.5 -
    (warnings.some((x) => x.includes('疑似周期高点')) ? 18 : 0)
  return { ...s, passed: !fail_reasons.length, fail_reasons, warnings, triage_score: round(score, 1) }
}
