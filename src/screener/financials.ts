import { clamp, round, policy } from './model.js'
const B = 1e9
const billions = (n: number | null, d = 2) => (n == null ? null : round(n / B, d))
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null)
const cagr = (xs: number[]) =>
  xs.length > 1 && xs[0] > 0 && xs.at(-1)! > 0
    ? round(((xs.at(-1)! / xs[0]) ** (1 / (xs.length - 1)) - 1) * 100, 1)
    : null

export interface AntiOverfitMetrics {
  cycle_years?: number
  recent_rev_yoy_pct?: number | null
  opm_trend_pp?: number | null
  cum_fcf_to_ni_pct?: number | null
  avg_capex_pct?: number | null
  shareholder_payout_pct?: number | null
  ar_vs_rev_spread_pct?: number | null
  inv_vs_rev_spread_pct?: number | null
  cip_to_ppe_pct?: number | null
  cip_yoy_pct?: number | null
  forward_eps_vs_ttm_pct?: number | null
}

const antiOverfit = (m: AntiOverfitMetrics): AntiOverfitMetrics => m

export function peak(margin: number | null, normal: number | null, revRatio = 1) {
  if (margin == null || normal == null) return false
  if (margin > Math.max(normal * 1.35, normal + 6)) return true
  if (normal > 0 && normal < 10 && margin > normal * 1.8 && margin - normal >= 3) return true
  if (revRatio >= 2.0 && normal > 0 && margin > normal * 1.25) return true
  if (normal > 0 && margin - normal >= 4 && margin > normal * 1.2 && revRatio >= 1.25) return true
  return false
}

function cycle(margins: number[], revs: number[], revenue: number, margin: number | null, flags: string[]) {
  const m = median(margins),
    r = median(revs)
  const ratio = r && revenue ? round(revenue / r) : 1
  const isPeak = peak(margin, m, ratio)
  const span = margins.length >= 6 ? `${margins.length}年中位数` : '五年中位数'
  if (isPeak)
    flags.push(
      `疑似周期高点，TTM EBIT 率 ${margin!.toFixed(1)}% 高于${span} ${m!.toFixed(1)}%` +
        (ratio >= 2 ? `（营收为${span} ${ratio}x）` : ''),
    )
  return {
    ebit_margin_pct: margin == null ? null : round(margin, 1),
    med_5y_opm_pct: m == null ? null : round(m, 1),
    min_5y_opm_pct: m == null ? null : round(Math.min(...margins), 1),
    max_5y_opm_pct: m == null ? null : round(Math.max(...margins), 1),
    med_5y_rev_b: billions(r),
    ttm_vs_5y_rev_ratio: ratio,
    is_peak_cycle: isPeak,
    cycle_years: margins.length,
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
export type CompanyFacts = { facts: { 'us-gaap'?: Facts; 'ifrs-full'?: Facts; dei?: Facts } }
const secForms = new Set(['10-K', '10-Q', '20-F', '6-K'])
const annualForms = new Set(['10-K', '20-F'])
const interimForms = new Set(['10-Q', '6-K'])

const filings = (facts: Facts, key: string, unit = 'USD') =>
  (facts[key]?.units?.[unit] || []).filter((x) => secForms.has(x.form) && x.end && Number.isFinite(x.val))

const newer = (a: Fact, b: Fact) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed)

export function instant(facts: Facts, keys: string[], unit = 'USD') {
  const r = keys
    .flatMap((key) => filings(facts, key, unit))
    .filter((x) => !x.start)
    .sort(newer)[0]
  return { amount: r?.val ?? 0, date: r?.end || '' }
}

function instantPair(facts: Facts, keys: string[], unit = 'USD') {
  const rows = keys
    .flatMap((key) => filings(facts, key, unit))
    .filter((x) => !x.start)
    .sort(newer)
  const cur = rows[0]
  if (!cur) return { current: null as number | null, prior: null as number | null, date: '' }
  const prev = rows.find((x) => {
    const gap = days(cur.end, x.end)
    return gap >= 330 && gap <= 400
  })
  return { current: cur.val, prior: prev?.val ?? null, date: cur.end }
}

const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000

// Reconstruct TTM using the latest annual plus current YTD minus the comparable prior YTD.
export function flow(facts: Facts, ...keys: string[]) {
  return flowUnit(facts, 'USD', ...keys)
}

export function flowUnit(facts: Facts, unit: string, ...keys: string[]) {
  let best: { amount: number | null; date: string; annual: Map<string, number> } = {
    amount: null,
    date: '',
    annual: new Map(),
  }
  for (const key of keys) {
    const rows = filings(facts, key, unit)
      .filter((x) => x.start)
      .map((x) => ({ ...x, days: days(x.end, x.start!) }))
    const fy = rows
      .filter((x) => annualForms.has(x.form) && x.days >= 330 && x.days <= 385)
      .sort(newer)
      .filter((r, i, all) => i === 0 || r.end !== all[i - 1].end)
    if (!fy.length) continue
    let { val: amount, end: date } = fy[0]
    const q = rows
      .filter((x) => interimForms.has(x.form) && x.end > date && x.days >= 70 && x.days <= 300)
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
            .slice(0, 10)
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

const fallbackFxToUsd: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  TWD: 0.031,
  DKK: 0.145,
  JPY: 0.0066,
  CHF: 1.12,
  CNY: 0.141,
  CAD: 0.73,
  AUD: 0.65,
  HKD: 0.128,
  SEK: 0.095,
  KRW: 0.00072,
  BRL: 0.18,
  INR: 0.0118,
}

function detectIfrsCurrency(ifrs: Facts) {
  for (const key of ['Revenue', 'ProfitLoss', 'ProfitLossAttributableToOwnersOfParent', 'Assets', 'Equity']) {
    const units = Object.keys(ifrs[key]?.units || {}).filter((u) => /^[A-Z]{3}$/.test(u))
    if (units.includes('USD')) return 'USD'
    if (units.length) return units[0]
  }
  return 'USD'
}

export function usSnapshot(
  symbol: string,
  price: number,
  cf: CompanyFacts,
  cap?: number | null,
  fxToUsd?: Record<string, number>,
) {
  const ug = cf.facts?.['us-gaap']
  const ifrs = cf.facts?.['ifrs-full']
  const useIfrs = (!ug || flow(ug, 'NetIncomeLoss').amount == null) && !!ifrs
  const facts = useIfrs ? ifrs : ug
  if (!facts) return null

  const reportCurrency = useIfrs ? detectIfrsCurrency(facts) : 'USD'
  const fx = useIfrs ? (fxToUsd?.[reportCurrency] ?? fallbackFxToUsd[reportCurrency] ?? 1) : 1
  const scale = (v: number | null) => (v == null ? null : v * fx)
  const scaleAnnual = (m: Map<string, number>) => new Map([...m].map(([k, v]) => [k, v * fx]))
  const item = (...keys: string[]) => {
    const res = instant(facts, keys, reportCurrency)
    return { amount: res.amount * fx, date: res.date }
  }
  const flowScaled = (...keys: string[]) => {
    const res = flowUnit(facts, reportCurrency, ...keys)
    return { amount: scale(res.amount), date: res.date, annual: scaleAnnual(res.annual) }
  }
  const amount = (...keys: string[]) => flowScaled(...keys).amount

  const sales = useIfrs
    ? flowScaled('Revenue', 'RevenueFromContractsWithCustomers', 'RevenueFromSaleOfGoods')
    : flowScaled(
        'RevenueFromContractWithCustomerExcludingAssessedTax',
        'Revenues',
        'SalesRevenueNet',
        'RevenueFromContractWithCustomerIncludingAssessedTax',
      )
  const op = useIfrs
    ? flowScaled('ProfitLossFromOperatingActivities', 'OperatingIncomeLoss')
    : flowScaled('OperatingIncomeLoss')
  const income = useIfrs
    ? flowScaled('ProfitLossAttributableToOwnersOfParent', 'ProfitLoss')
    : flowScaled('NetIncomeLoss')
  const operating = useIfrs
    ? flowScaled(
        'CashFlowsFromUsedInOperatingActivities',
        'CashFlowsFromUsedInOperatingActivitiesContinuingOperations',
      )
    : flowScaled(
        'NetCashProvidedByUsedInOperatingActivities',
        'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
      )

  const rev = sales.amount,
    ebit = op.amount,
    ni = income.amount,
    cfo = operating.amount
  if (ni == null) return null

  const ppeFlow = useIfrs
    ? flowScaled(
        'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
        'AdditionsOtherThanThroughBusinessCombinationsPropertyPlantAndEquipment',
        'PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets',
      )
    : (() => {
        const generic = flowScaled(
          'PaymentsToAcquirePropertyPlantAndEquipment',
          'PaymentsToAcquireProductiveAssets',
          'PaymentsForCapitalImprovements',
        )
        const oilGas = flowScaled(
          'PaymentsToExploreAndDevelopOilAndGasProperties',
          'PaymentsToAcquireOilAndGasPropertyAndEquipment',
          'PaymentsToExploreAndDevelopOilAndGasPropertiesAndEquipment',
        )
        const gAmt = Math.abs(generic.amount ?? 0)
        const oAmt = Math.abs(oilGas.amount ?? 0)
        if (gAmt > 0 && oAmt > 0) {
          const annualMap = new Map<string, number>()
          for (const yr of new Set([...generic.annual.keys(), ...oilGas.annual.keys()])) {
            const gv = Math.abs(generic.annual.get(yr) ?? 0)
            const ov = Math.abs(oilGas.annual.get(yr) ?? 0)
            annualMap.set(yr, ov > gv * 3 ? gv + ov : Math.max(gv, ov))
          }
          return {
            amount: oAmt > gAmt * 3 ? gAmt + oAmt : Math.max(gAmt, oAmt),
            date: generic.date > oilGas.date ? generic.date : oilGas.date,
            annual: annualMap,
          }
        }
        return oAmt > gAmt ? oilGas : generic
      })()
  const softFlow = useIfrs
    ? flowScaled('PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities')
    : flowScaled('PaymentsToDevelopSoftware')
  const ppe = Math.abs(ppeFlow.amount ?? 0)
  const soft = Math.abs(softFlow.amount ?? 0)
  const capex = ppe + soft
  const sbcFlow = useIfrs
    ? flowScaled('ExpenseFromSharebasedPaymentTransactionsWithEmployees', 'SharebasedPaymentExpense')
    : flowScaled('ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense')
  const sbc = Math.abs(sbcFlow.amount ?? 0)
  const da = useIfrs
    ? Math.abs(
        amount(
          'DepreciationAndAmortisationExpense',
          'DepreciationExpense',
          'AdjustmentsForDepreciationAndAmortisationExpense',
        ) ?? 0,
      )
    : (amount('DepreciationDepletionAndAmortization', 'DepreciationAndAmortization', 'Depreciation') ?? 0)
  const interest = useIfrs
    ? Math.abs(amount('FinanceCosts', 'InterestExpense', 'InterestExpenseOnBorrowings') ?? 0) || null
    : amount('InterestExpense', 'InterestExpenseDebt')
  const cash = useIfrs
    ? item('CashAndCashEquivalents', 'Cash')
    : item(
        'CashAndCashEquivalentsAtCarryingValue',
        'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
        'CashAndDueFromBanks',
        'Cash',
      )
  const liquid =
    cash.amount +
    (useIfrs
      ? item('CurrentFinancialAssetsAtFairValueThroughProfitOrLoss', 'OtherCurrentFinancialAssets').amount
      : item(
          'ShortTermInvestments',
          'MarketableSecuritiesCurrent',
          'AvailableForSaleSecuritiesDebtSecuritiesCurrent',
        ).amount)

  let debt = useIfrs
    ? item('Borrowings', 'FinancialLiabilities')
    : item('DebtLongtermAndShorttermCombinedAmount', 'DebtAndCapitalLeaseObligations')
  if (!debt.amount) {
    if (useIfrs) {
      const lt = item('NoncurrentPortionOfNoncurrentBorrowings', 'NoncurrentFinancialLiabilities', 'LongtermBorrowings')
      const st = item('CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings', 'ShorttermBorrowings').amount
      debt = { amount: lt.amount + st, date: lt.date }
    } else {
      const lt = item(
        'LongTermDebt',
        'LongTermDebtNoncurrent',
        'SeniorNotes',
        'LongTermNotesPayable',
        'NotesPayable',
        'LoansPayable',
      )
      const st = item('LongTermDebtCurrent', 'ShortTermBorrowings', 'DebtCurrent', 'NotesPayableCurrent').amount
      const cp = item('CommercialPaper').amount
      debt = { amount: (lt.amount > st * 2 ? lt.amount : lt.amount + st) + (cp <= st ? 0 : cp), date: lt.date }
    }
  }
  const lease = useIfrs
    ? item('NoncurrentLeaseLiabilities').amount + item('CurrentLeaseLiabilities').amount
    : item('OperatingLeaseLiabilityNoncurrent').amount + item('OperatingLeaseLiabilityCurrent').amount
  const eq = useIfrs ? item('EquityAttributableToOwnersOfParent', 'Equity') : item('StockholdersEquity')
  const pref = useIfrs ? 0 : item('PreferredStockValue', 'PreferredStockValueOutstanding').amount
  const equity = eq.amount - (pref > 0 && pref < eq.amount * 0.5 ? pref : 0)
  const goodwill = item('Goodwill').amount
  const date = [eq.date, cash.date, debt.date, sales.date, income.date].sort().at(-1)!
  let nci = useIfrs
    ? item('NoncontrollingInterests').amount
    : item('MinorityInterest', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest').amount
  if (nci > equity * 0.8 && equity > 0) nci = Math.max(0, nci - equity)
  const tax = useIfrs ? amount('IncomeTaxExpenseContinuingOperations') : amount('IncomeTaxExpenseBenefit')
  const pretax = useIfrs
    ? amount('ProfitLossBeforeTax')
    : amount(
        'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
        'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
      )
  const diluted = useIfrs
    ? filings(facts, 'AdjustedWeightedAverageShares', 'shares')
        .concat(filings(facts, 'WeightedAverageShares', 'shares'))
        .filter((x) => x.start)
        .sort(newer)
    : filings(facts, 'WeightedAverageNumberOfDilutedSharesOutstanding', 'shares')
        .filter((x) => x.start)
        .sort(newer)
  const flags: string[] = []
  if (useIfrs)
    flags.push(
      `20-F IFRS 财报（原报币种 ${reportCurrency}` +
        (reportCurrency !== 'USD' ? `，按 ${round(fx, 4)} 折算 USD` : '') +
        '），核对 ADR 换股比例',
    )
  const rawShares =
    (diluted.length ? Math.max(0, ...diluted.filter((x) => x.end === diluted[0].end).map((x) => x.val)) : 0) ||
    instant(cf.facts.dei || {}, ['EntityCommonStockSharesOutstanding'], 'shares').amount
  const shares = sharesAtPrice(rawShares, price, cap, 0.12, flags)
  if (shares <= 0) return null
  const mcap = price * shares,
    net = debt.amount - liquid,
    broad = net + lease,
    fcf = cfo == null ? null : cfo - capex - sbc
  const ebitda = ebit == null ? 0 : ebit + da
  const negativeEquity = equity <= 0
  // Prevent buyback-driven negative book equity from collapsing invested capital and fabricating absurd ROIC.
  const ic = negativeEquity ? debt.amount : equity + debt.amount
  if (soft > ppe * 0.5) flags.push('软件开发资本化偏高，已并入真实 CapEx')
  if (rev && sbc / rev > 0.05) flags.push('SBC 占营收 ' + ((sbc / rev) * 100).toFixed(1) + '% (>5%)')
  if (negativeEquity) flags.push('账面净资产为负，投入资本按总债务口径保守估算，核查回购杠杆')
  if (ebitda > 0 && broad / ebitda > 2) flags.push('含租赁广义净债 / EBITDA 超过 2 倍')
  const years = [...sales.annual].filter(([, v]) => v > 0)
  const margins = years.filter(([yr]) => op.annual.has(yr)).map(([yr, v]) => (op.annual.get(yr)! / v) * 100)
  const recentSales5 = [...sales.annual.values()].slice(-5)
  const recentNi5 = [...income.annual.values()].slice(-5)
  const recentCfo5 = [...operating.annual.values()].slice(-5)

  // Anti-overfitting v2: marginal revenue deceleration & OPM slide
  const lastYrRev = years.at(-1)?.[1] ?? null
  const prevYrRev = years.at(-2)?.[1] ?? null
  const isInterimSales = !!(sales.date && years.length && Number(sales.date.slice(0, 4)) > Number(years.at(-1)![0]))
  const recentRevYoy =
    rev != null && lastYrRev && lastYrRev > 0
      ? isInterimSales
        ? round(((rev - lastYrRev) / lastYrRev) * 100, 1)
        : prevYrRev && prevYrRev > 0
          ? round(((lastYrRev - prevYrRev) / prevYrRev) * 100, 1)
          : null
      : null
  const ttmOpm = ebit != null && rev && rev > 0 ? (ebit / rev) * 100 : null
  const priorFyOpm = isInterimSales ? (margins.at(-1) ?? null) : (margins.at(-2) ?? null)
  const opmTrendPp = ttmOpm != null && priorFyOpm != null ? round(ttmOpm - priorFyOpm, 1) : null

  // Anti-overfitting v2: 5-year cumulative FCF/NI & multi-year CapEx%
  const overlapYrs = [...income.annual.keys()].slice(-5).filter((yr) => operating.annual.has(yr))
  let cumFcf = 0,
    cumNi = 0
  const capexPcts: number[] = []
  for (const yr of overlapYrs) {
    const cfoY = operating.annual.get(yr)!
    const capY = Math.abs(ppeFlow.annual.get(yr) ?? 0) + Math.abs(softFlow.annual.get(yr) ?? 0)
    const sbcY = Math.abs(sbcFlow.annual.get(yr) ?? 0)
    cumFcf += cfoY - capY - sbcY
    cumNi += income.annual.get(yr)!
    const revY = sales.annual.get(yr)
    if (revY && revY > 0 && capY > 0) capexPcts.push((capY / revY) * 100)
  }
  const cumFcfToNi = overlapYrs.length >= 3 && cumNi > 0 ? round((cumFcf / cumNi) * 100, 1) : null
  const avgCapexPct = capexPcts.length >= 2 ? round(capexPcts.reduce((a, b) => a + b, 0) / capexPcts.length, 2) : null

  // Anti-overfitting v2: 3-year real shareholder payout (dividends + buybacks - stock issuance) / FCF
  const divFlow = useIfrs
    ? flowScaled('DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid')
    : flowScaled('PaymentsOfDividendsCommonStock', 'PaymentsOfDividends')
  const buybackFlow = useIfrs
    ? flowScaled('PaymentsToAcquireOrRedeemEntitysShares')
    : flowScaled('PaymentsForRepurchaseOfCommonStock')
  const issueFlow = useIfrs
    ? flowScaled('ProceedsFromIssuingShares')
    : flowScaled('ProceedsFromIssuanceOfCommonStock')
  const payYrs = [...operating.annual.keys()].slice(-3)
  let payTotal = 0,
    payFcf = 0,
    hasPayData = false
  for (const yr of payYrs) {
    const d = Math.abs(divFlow.annual.get(yr) ?? 0)
    const bb = Math.abs(buybackFlow.annual.get(yr) ?? 0)
    const iss = Math.abs(issueFlow.annual.get(yr) ?? 0)
    if (d > 0 || bb > 0) hasPayData = true
    payTotal += d + bb - iss
    const capY = Math.abs(ppeFlow.annual.get(yr) ?? 0) + Math.abs(softFlow.annual.get(yr) ?? 0)
    const sbcY = Math.abs(sbcFlow.annual.get(yr) ?? 0)
    payFcf += (operating.annual.get(yr) ?? 0) - capY - sbcY
  }
  const shareholderPayout =
    hasPayData && payFcf > 0 ? round(clamp((payTotal / payFcf) * 100, 0, 100), 1) : null

  // Anti-overfitting v2: working-capital & CIP leading indicators
  const arPair = useIfrs
    ? instantPair(facts, ['TradeAndOtherCurrentReceivables', 'CurrentTradeReceivables'], reportCurrency)
    : instantPair(facts, ['AccountsReceivableNetCurrent', 'ReceivablesNetCurrent'], reportCurrency)
  const invPair = useIfrs
    ? instantPair(facts, ['Inventories'], reportCurrency)
    : instantPair(facts, ['InventoryNet', 'InventoryFinishedGoods'], reportCurrency)
  const cipPair = useIfrs
    ? instantPair(facts, ['ConstructionInProgress'], reportCurrency)
    : instantPair(facts, ['ConstructionInProgressGross', 'PropertyPlantAndEquipmentConstructionInProgress'], reportCurrency)
  const ppeNet = useIfrs
    ? item('PropertyPlantAndEquipment').amount
    : item('PropertyPlantAndEquipmentNet').amount
  const arYoy =
    arPair.current != null && arPair.prior && arPair.prior > 0
      ? ((arPair.current - arPair.prior) / arPair.prior) * 100
      : null
  const invYoy =
    invPair.current != null && invPair.prior && invPair.prior > 0
      ? ((invPair.current - invPair.prior) / invPair.prior) * 100
      : null
  const arSpread = arYoy != null && recentRevYoy != null ? round(arYoy - recentRevYoy, 1) : null
  const invSpread = invYoy != null && recentRevYoy != null ? round(invYoy - recentRevYoy, 1) : null
  const cipToPpe =
    cipPair.current != null && cipPair.current > 0 && ppeNet > 0
      ? round(((cipPair.current * fx) / ppeNet) * 100, 1)
      : null
  const cipYoy =
    cipPair.current != null && cipPair.prior && cipPair.prior > 0
      ? round(((cipPair.current - cipPair.prior) / cipPair.prior) * 100, 1)
      : null
  const v2Rules = policy.stage1_forensic_rules
  if (arSpread != null && arSpread > (v2Rules.max_ar_vs_rev_spread_pct ?? 20))
    flags.push(`应收增速高于营收 ${arSpread}pp，核查渠道放账期或回款恶化`)
  if (invSpread != null && invSpread > (v2Rules.max_inv_vs_rev_spread_pct ?? 15))
    flags.push(`存货增速高于营收 ${invSpread}pp，核查滞销压货或跌价风险`)
  if (
    cipToPpe != null &&
    cipYoy != null &&
    cipToPpe > (v2Rules.max_cip_to_ppe_warn_pct ?? 25) &&
    cipYoy > (v2Rules.max_cip_yoy_warn_pct ?? 50)
  )
    flags.push(`在建工程脉冲（占固定资产 ${cipToPpe}%、同比 +${cipYoy}%），防范重资产扩产周期陷阱`)
  return {
    symbol,
    market: 'US' as const,
    currency: 'USD',
    accounting_standard: useIfrs ? ('IFRS' as const) : ('US-GAAP' as const),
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
    negative_equity: negativeEquity,
    goodwill_b: round(goodwill / B, 3),
    goodwill_to_equity_pct: equity > 0 ? round((goodwill / equity) * 100, 1) : null,
    nci_b: round(nci / B, 3),
    diluted_shares_b: round(shares / B, 5),
    net_debt_b: round(net / B),
    broad_net_debt_b: round(broad / B),
    roic_pct: ebit && ic > 0 ? round(((ebit * 0.79) / ic) * 100, 1) : null,
    rotic_pct:
      ebit && !negativeEquity && ic > goodwill
        ? round(((ebit * 0.79) / Math.max(1, ic - goodwill)) * 100, 1)
        : null,
    roe_pct: equity > 0 ? round((ni / equity) * 100, 1) : null,
    rev_cagr_pct: cagr(recentSales5),
    ...cycle(
      margins,
      years.map(([, v]) => v),
      rev || 0,
      ttmOpm,
      flags,
    ),
    ...antiOverfit({
      recent_rev_yoy_pct: recentRevYoy,
      opm_trend_pp: opmTrendPp,
      cum_fcf_to_ni_pct: cumFcfToNi,
      avg_capex_pct: avgCapexPct,
      shareholder_payout_pct: shareholderPayout,
      ar_vs_rev_spread_pct: arSpread,
      inv_vs_rev_spread_pct: invSpread,
      cip_to_ppe_pct: cipToPpe,
      cip_yoy_pct: cipYoy,
    }),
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
    pos_ni_years: recentNi5.filter((v) => v > 0).length,
    pos_cfo_years: recentCfo5.filter((v) => v > 0).length,
    red_flags: flags,
  }
}

export type Statement = Record<string, string | number | null>
const dateOf = (r: Statement) => String(r.REPORT_DATE || '').slice(0, 10)
const annual = (rows: Statement[], limit = 8) => rows.filter((r) => dateOf(r).endsWith('12-31')).slice(0, limit)
const num = (r: Statement, key: string) => Number(r[key]) || 0
const cnFinancialNameRe = /银行|证券|保险|信托|期货|东方财富|申万宏源|中金公司|中信建投/i

// Consolidated year-to-date EBIT. The scanner's trailing operating profit is a different measure.
export function cnYtdEbit(symbol: string, row?: Statement) {
  if (!row || row.SECUCODE !== symbol || row.CURRENCY !== 'CNY' || row.ORG_TYPE !== '通用') return
  const date = dateOf(row)
  const published = String(row.NOTICE_DATE ?? '').slice(0, 10)
  const { TOTAL_PROFIT: profit, FE_INTEREST_EXPENSE: interest, OPERATE_INCOME: revenue } = row
  if (
    !/-(03-31|06-30|09-30|12-31)$/.test(date) ||
    published < date ||
    typeof profit !== 'number' ||
    typeof interest !== 'number' ||
    typeof revenue !== 'number' ||
    ![profit, interest, revenue].every(Number.isFinite) ||
    revenue <= 0 ||
    interest < 0
  )
    return
  return {
    symbol,
    date,
    published,
    value: ((profit + interest) / revenue) * 100,
    note: `东方财富合并利润表 · 年初至期末 EBIT 率 =（利润总额 ${profit} + 利息费用 ${interest}）÷ 营业收入 ${revenue} × 100%`,
  }
}
export type CnYtdEbit = NonNullable<ReturnType<typeof cnYtdEbit>>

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

// Fast Stage 0 pre-filter on Eastmoney MAINFINADATA alone so scan() can skip ~65% of 3-statement fetches.
export function cnQuickStage0(
  symbol: string,
  price: number,
  main: Statement[],
  cap?: number | null,
  meta?: { name?: string; sector?: string },
) {
  if (!main.length) return { pass: false, reason: '缺少主指标数据', snapshot: null }
  const c = policy.stage0_quality_screen.cn
  const latest = main[0]
  const profits = ttm(main)
  const ni = profits.amount('PARENTNETPROFIT')
  const rev = profits.amount('TOTALOPERATEREVE')
  const bps = num(latest, 'BPS')
  const eps = num(latest, 'EPSJB')
  const shares = cap ? (cap * B) / price : eps > 0 ? num(latest, 'PARENTNETPROFIT') / eps : 0
  if (shares <= 0) return { pass: false, reason: '缺少有效股本', snapshot: null }
  const mcap = price * shares
  const mktCapB = round(mcap / B)
  const history = annual(main, 5)
  const series = (key: string) => history.filter((r) => r[key] != null).map((r) => num(r, key))
  const roes = series('ROEJQ')
  const roe = round(median(roes) ?? num(latest, 'ROEJQ'), 1)
  const roics = series('ROIC')
  const roic = roics.length || latest.ROIC != null ? round(median(roics) ?? num(latest, 'ROIC'), 1) : null
  const posNi = history.filter((r) => num(r, 'PARENTNETPROFIT') > 0).length
  const pe = ni > 0 ? round(mcap / ni, 1) : null
  const isFin = cnFinancialNameRe.test(`${meta?.name || ''} ${meta?.sector || ''}`)
  const fail: string[] = []
  if (mktCapB < c.min_market_cap_cny_b) fail.push(`市值低于 ${c.min_market_cap_cny_b}B`)
  if ((roic ?? -1) < c.min_5y_roic_pct && roe < c.min_5y_roe_fin_pct) fail.push('ROIC 与 ROE 均未达标')
  if (posNi < c.min_positive_ni_years) fail.push('近五年盈利年数不足')
  if (!pe || pe < 0) fail.push('TTM 净利润非正')
  else if (pe > c.max_pe_extreme_cap) fail.push('PE 超过极值上限')
  if (!fail.length) return { pass: true, reason: '', snapshot: null }
  return {
    pass: false,
    reason: fail[0],
    snapshot: {
      symbol,
      market: 'CN' as const,
      currency: 'CNY',
      price,
      report_end: profits.date,
      bs_date: dateOf(latest),
      mkt_cap_b: mktCapB,
      mkt_cap_yi: round(mcap / 1e8, 1),
      ev_b: mktCapB,
      rev_b: billions(rev || null),
      ebit_b: null,
      ni_b: round(ni / B),
      cfo_b: null,
      true_capex_b: null,
      cas_interest_b: 0,
      fcf_ex_sbc_b: null,
      cash_b: 0,
      debt_b: 0,
      equity_b: bps > 0 ? round((bps * shares) / B, 3) : 0,
      goodwill_b: 0,
      goodwill_to_equity_pct: null,
      nci_b: 0,
      diluted_shares_b: round(shares / B, 5),
      net_debt_b: 0,
      nwc_b: 0,
      cd_proxy_b: 0,
      nci_profit_share_pct: 0,
      roic_pct: roic,
      roe_pct: roe,
      rev_cagr_pct: cagr(
        series('TOTALOPERATEREVE')
          .filter((x) => x > 0)
          .reverse(),
      ),
      ebit_margin_pct: null,
      med_5y_opm_pct: null,
      min_5y_opm_pct: null,
      max_5y_opm_pct: null,
      med_5y_rev_b: null,
      ttm_vs_5y_rev_ratio: 1,
      is_peak_cycle: false,
      capex_pct: null,
      da_pct: null,
      eff_tax_pct: 18,
      pe,
      ev_ebit: null,
      fcf_ex_sbc_yield_pct: null,
      nd_ebitda: null,
      int_cov: null,
      fcf_to_ni_pct: null,
      pos_ni_years: posNi,
      red_flags: ['Stage 0 快速剪枝跳过三表拉取'],
      latest_fy_roe_pct: round(roes[0] ?? roe, 1),
      min_5y_roe_pct: round(roes.length ? Math.min(...roes) : roe, 1),
      bps: round(bps),
      pb: bps > 0 ? round(price / bps) : 0,
      ...(isFin ? { is_financial: true as const } : {}),
    },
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
  meta?: { name?: string; sector?: string },
) {
  if (!main.length) return null
  const hasBrokerLines =
    balance.length > 0 &&
    (num(balance[0], 'AGENT_TRADE_SECURITY') > 0 ||
      num(balance[0], 'SETTLE_EXCESS_RESERVE') > 0 ||
      num(balance[0], 'ACCEPT_DEPOSIT_INTERBANK') > 0)
  const fin =
    !balance.length ||
    !income.length ||
    !cashFlow.length ||
    hasBrokerLines ||
    cnFinancialNameRe.test(`${meta?.name || ''} ${meta?.sector || ''}`)
  const latest = main[0],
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
    history = annual(main, 5),
    longHistory = annual(main, 8)
  const series = (key: string) => history.filter((r) => r[key] != null).map((r) => num(r, key))
  const roes = series('ROEJQ'),
    roe = median(roes) ?? num(latest, 'ROEJQ'),
    last = roes[0] ?? roe
  const revHist5 = series('TOTALOPERATEREVE').filter((x) => x > 0)
  const isInterimCn = !profits.date.endsWith('12-31')
  const recentRevYoyCn =
    rev > 0 && revHist5.length > 0
      ? isInterimCn
        ? round(((rev - revHist5[0]) / revHist5[0]) * 100, 1)
        : revHist5.length > 1
          ? round(((revHist5[0] - revHist5[1]) / revHist5[1]) * 100, 1)
          : null
      : null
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
    rev_cagr_pct: cagr([...revHist5].reverse()),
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
      goodwill_to_equity_pct: 0,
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
  const equityRaw = b('TOTAL_PARENT_EQUITY'),
    goodwillRaw = b('GOODWILL')
  const gwRatio = equityRaw > 0 ? round((goodwillRaw / equityRaw) * 100, 1) : null
  const hist = annual(income, 8)
    .map((r) => ({
      yr: dateOf(r).slice(0, 4),
      v: num(r, 'TOTAL_OPERATE_INCOME') || num(r, 'OPERATE_INCOME'),
      e: num(r, 'OPERATE_PROFIT') + Math.abs(num(r, 'FE_INTEREST_EXPENSE')),
      ni: num(r, 'PARENT_NETPROFIT'),
      int: Math.abs(num(r, 'FE_INTEREST_EXPENSE')),
    }))
    .filter((x) => x.v > 0)
  const ttmOpmCn = rev > 0 ? (ebit / rev) * 100 : null
  const priorFyOpmCn =
    hist.length > 0
      ? isInterimCn
        ? (hist[0].e / hist[0].v) * 100
        : hist.length > 1
          ? (hist[1].e / hist[1].v) * 100
          : null
      : null
  const opmTrendCn = ttmOpmCn != null && priorFyOpmCn != null ? round(ttmOpmCn - priorFyOpmCn, 1) : null

  // Anti-overfitting v2 (CN): 5-year cumulative FCF/NI & multi-year CapEx%
  const cfAnnual = new Map(annual(cashFlow, 5).map((r) => [dateOf(r).slice(0, 4), r]))
  let cnCumFcf = 0,
    cnCumNi = 0,
    cnOverlap = 0
  const cnCapexPcts: number[] = []
  let cnDivTotal = 0,
    cnDivFcf = 0,
    cnDivYrs = 0
  for (const h of hist.slice(0, 5)) {
    const cfr = cfAnnual.get(h.yr)
    if (!cfr) continue
    const cfoY = num(cfr, 'NETCASH_OPERATE')
    const capY = Math.abs(num(cfr, 'CONSTRUCT_LONG_ASSET'))
    const fcfY = cfoY - capY - h.int
    cnCumFcf += fcfY
    cnCumNi += h.ni
    cnOverlap++
    if (h.v > 0 && capY > 0) cnCapexPcts.push((capY / h.v) * 100)
    if (cnDivYrs < 3) {
      const divPaid = Math.abs(num(cfr, 'ASSIGN_DIVIDEND_PORFIT'))
      if (divPaid > 0) {
        cnDivTotal += Math.max(0, divPaid - h.int)
        cnDivFcf += fcfY
        cnDivYrs++
      }
    }
  }
  const cnCumFcfToNi = cnOverlap >= 3 && cnCumNi > 0 ? round((cnCumFcf / cnCumNi) * 100, 1) : null
  const cnAvgCapexPct =
    cnCapexPcts.length >= 2 ? round(cnCapexPcts.reduce((a, x) => a + x, 0) / cnCapexPcts.length, 2) : null
  const cnPayout = cnDivYrs >= 2 && cnDivFcf > 0 ? round(clamp((cnDivTotal / cnDivFcf) * 100, 0, 100), 1) : null

  // Anti-overfitting v2 (CN): YoY receivables / inventory / CIP leading red flags
  const bsDate = dateOf(bs)
  const priorBsDate = bsDate ? `${Number(bsDate.slice(0, 4)) - 1}${bsDate.slice(4)}` : ''
  const priorBs = priorBsDate ? balance.find((r) => dateOf(r) === priorBsDate) : undefined
  const arNow = Math.max(b('NOTE_ACCOUNTS_RECE'), b('ACCOUNTS_RECE', 'NOTE_RECE'))
  const arPrev = priorBs
    ? Math.max(num(priorBs, 'NOTE_ACCOUNTS_RECE'), num(priorBs, 'ACCOUNTS_RECE') + num(priorBs, 'NOTE_RECE'))
    : 0
  const invNow = b('INVENTORY')
  const invPrev = priorBs ? num(priorBs, 'INVENTORY') : 0
  const cipNow = b('CIP') || b('CONSTRUCTION_IN_PROCESS')
  const cipPrev = priorBs ? num(priorBs, 'CIP') || num(priorBs, 'CONSTRUCTION_IN_PROCESS') : 0
  const ppeNow = b('FIXED_ASSET')
  const cnArSpread =
    arNow > 0 && arPrev > 0 && recentRevYoyCn != null
      ? round(((arNow - arPrev) / arPrev) * 100 - recentRevYoyCn, 1)
      : null
  const cnInvSpread =
    invNow > 0 && invPrev > 0 && recentRevYoyCn != null
      ? round(((invNow - invPrev) / invPrev) * 100 - recentRevYoyCn, 1)
      : null
  const cnCipToPpe = cipNow > 0 && ppeNow > 0 ? round((cipNow / ppeNow) * 100, 1) : null
  const cnCipYoy = cipNow > 0 && cipPrev > 0 ? round(((cipNow - cipPrev) / cipPrev) * 100, 1) : null

  const stats = cycle(
    hist.map((x) => (x.e / x.v) * 100),
    hist.map((x) => x.v),
    rev,
    ttmOpmCn,
    flags,
  )
  const v2Rules = policy.stage1_forensic_rules
  if (nwc < 0 && cash > debt && -nwc > (cash - debt) * 0.5) flags.push('负营运资金占款，净现金不可全部认列')
  if (cd > cash * 0.35) flags.push('存在大额存单或非流动金融资产，穿透附注')
  if (share >= 5) flags.push('少数股东损益占比 ' + share.toFixed(1) + '%，须按经济口径扣减 NCI')
  if (deduct && Math.abs((ni - deduct) / ni) > 0.2) flags.push('归母与扣非净利劈叉超过 20%，核查汇兑套保')
  if (gwRatio != null && gwRatio > (v2Rules.max_cn_goodwill_to_equity_pct ?? 35))
    flags.push(`商誉占净资产 ${gwRatio}% (>35%)，警惕减值风险`)
  if (ebit > 0 && net / ebit > 2.5) flags.push('净债 / EBIT 偏高')
  if (cnArSpread != null && cnArSpread > (v2Rules.max_ar_vs_rev_spread_pct ?? 20))
    flags.push(`应收增速高于营收 ${cnArSpread}pp，核查渠道放账期或年底回款`)
  if (cnInvSpread != null && cnInvSpread > (v2Rules.max_inv_vs_rev_spread_pct ?? 15))
    flags.push(`存货增速高于营收 ${cnInvSpread}pp，核查渠道压货或跌价风险`)
  if (
    cnCipToPpe != null &&
    cnCipYoy != null &&
    cnCipToPpe > (v2Rules.max_cip_to_ppe_warn_pct ?? 25) &&
    cnCipYoy > (v2Rules.max_cip_yoy_warn_pct ?? 50)
  )
    flags.push(`在建工程脉冲（占固定资产 ${cnCipToPpe}%、同比 +${cnCipYoy}%），防范重资产扩产周期陷阱`)
  return {
    ...common,
    ev_b: round((mcap + net) / B),
    ebit_b: round(ebit / B),
    cfo_b: round(cfo / B),
    true_capex_b: round(capex / B),
    cas_interest_b: round(interest / B),
    cn_ytd_ebit: cnYtdEbit(symbol, income[0]),
    fcf_ex_sbc_b: round(fcf / B),
    cash_b: round(cash / B, 3),
    debt_b: round(debt / B, 3),
    equity_b: round(equityRaw / B, 3),
    goodwill_b: round(goodwillRaw / B, 3),
    goodwill_to_equity_pct: gwRatio,
    nci_b: round(b('MINORITY_EQUITY') / B, 3),
    net_debt_b: round(net / B),
    nwc_b: round(nwc / B),
    cd_proxy_b: round(cd / B),
    nci_profit_share_pct: round(share, 1),
    roic_pct: round(median(longHistory.filter((r) => r.ROIC != null).map((r) => num(r, 'ROIC'))) ?? num(latest, 'ROIC'), 1),
    ...stats,
    ...antiOverfit({
      recent_rev_yoy_pct: recentRevYoyCn,
      opm_trend_pp: opmTrendCn,
      cum_fcf_to_ni_pct: cnCumFcfToNi,
      avg_capex_pct: cnAvgCapexPct,
      shareholder_payout_pct: cnPayout,
      ar_vs_rev_spread_pct: cnArSpread,
      inv_vs_rev_spread_pct: cnInvSpread,
      cip_to_ppe_pct: cnCipToPpe,
      cip_yoy_pct: cnCipYoy,
    }),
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

// Parse Eastmoney HK F10 main indicator rows (RPT_HKF10_FN_MAININDICATOR) into a standardized HKD snapshot.
export function hkSnapshot(
  symbol: string,
  price: number,
  main: Statement[],
  macro: { hkd_cny: number; usd_cny: number },
  cap?: number | null,
  meta?: { name?: string; sector?: string },
) {
  if (!main.length) return null
  // Keep history annual, but roll cumulative interim flows to trailing twelve months.
  const ordered = main
    .filter((r) => Number.isFinite(Date.parse(dateOf(r))))
    .sort((a, b) => dateOf(b).localeCompare(dateOf(a)))
  const rows = ordered
    .filter((r) => {
      if (r.DATE_TYPE_CODE) return String(r.DATE_TYPE_CODE).padStart(3, '0') === '001'
      if (r.REPORT_TYPE)
        return /年报|年度报告/.test(String(r.REPORT_TYPE)) && !/半年/.test(String(r.REPORT_TYPE))
      return dateOf(r).endsWith(String(r.FISCAL_YEAR || '12-31'))
    })
    .slice(0, 5)
  const annual = rows[0],
    recent = ordered[0]
  if (!annual) return null
  const lastYear = (day: string) => String(Number(day.slice(0, 4)) - 1) + day.slice(4)
  const prior = ordered.find((r) => dateOf(r) === lastYear(dateOf(recent)))
  const currency = (r: Statement) => String(r.CURRENCY || 'CNY').toUpperCase()
  const metric = (r: Statement, ...keys: string[]) => {
    for (const key of keys) {
      const value = r[key]
      if (value != null && value !== '' && Number.isFinite(Number(value))) return Number(value)
    }
    return null
  }
  const sales = (r: Statement) => metric(r, 'OPERATE_INCOME', 'TOTAL_OPERATE_INCOME')
  const profit = (r: Statement) => metric(r, 'HOLDER_PROFIT', 'PARENT_NETPROFIT')
  const interim =
    recent !== annual &&
    prior &&
    dateOf(prior) < dateOf(annual) &&
    (!recent.START_DATE ||
      !prior.START_DATE ||
      lastYear(String(recent.START_DATE).slice(0, 10)) === String(prior.START_DATE).slice(0, 10)) &&
    [recent, annual, prior].every(
      (r) => currency(r) === currency(recent) && profit(r) != null && sales(r) != null,
    )
  const latest = interim ? recent : annual
  const trailing = (read: (r: Statement) => number | null) => {
    const fy = read(annual)
    if (!interim || !prior) return fy
    const current = read(recent),
      previous = read(prior)
    return fy == null || current == null || previous == null ? null : fy + current - previous
  }
  const operating = metric(latest, 'OPERATE_PROFIT')
  const revenue = sales(latest)
  const reportedMargin =
    latest === recent && operating != null && revenue != null && revenue > 0
      ? round((100 * operating) / revenue, 2)
      : null
  const rawCurr = currency(latest)
  const fxToHkd =
    rawCurr.includes('HKD') || rawCurr.includes('港')
      ? 1
      : rawCurr.includes('USD') || rawCurr.includes('美')
        ? macro.usd_cny / macro.hkd_cny
        : 1 / macro.hkd_cny
  const rev = (trailing(sales) ?? 0) * fxToHkd
  const ni = (trailing(profit) ?? 0) * fxToHkd
  const bps = (num(latest, 'BPS') || num(latest, 'BVPS')) * fxToHkd
  const eps = (trailing((r) => metric(r, 'BASIC_EPS', 'EPS_BASIC')) ?? 0) * fxToHkd
  if (!ni) return null
  const flags: string[] = []
  if (fxToHkd !== 1) flags.push(`港股财报原币种 ${rawCurr}，按汇率 ${round(fxToHkd, 4)} 折算 HKD`)
  const shares = sharesAtPrice(
    num(latest, 'ISSUED_COMMON_SHARES') || (eps > 0 ? ni / eps : 0),
    price,
    cap,
    0.12,
    flags,
  )
  if (shares <= 0) return null
  const mcap = price * shares
  const roes = rows.map((r) => num(r, 'ROE_AVG') || num(r, 'ROE_YEARLY')).filter((v) => v !== 0)
  const roe = round(median(roes) ?? (roes[0] || 0), 1)
  const roics = rows.map((r) => num(r, 'ROIC_YEARLY') || num(r, 'ROIC')).filter((v) => v !== 0)
  const roic = roics.length ? round(median(roics)!, 1) : null
  const revSeries = rows
    .map((r) => num(r, 'OPERATE_INCOME') || num(r, 'TOTAL_OPERATE_INCOME'))
    .filter((v) => v > 0)
    .reverse()
  const margins = rows
    .map((r) => {
      const rVal = num(r, 'OPERATE_INCOME') || num(r, 'TOTAL_OPERATE_INCOME')
      const op = metric(r, 'OPERATE_PROFIT')
      if (op != null && rVal > 0) return (100 * op) / rVal
      const np = num(r, 'HOLDER_PROFIT') || num(r, 'PARENT_NETPROFIT')
      const npm = num(r, 'NET_PROFIT_RATIO')
      return npm > 0 ? npm / 0.82 : rVal > 0 ? (np / rVal / 0.82) * 100 : 0
    })
    .filter((v) => v > 0)
  const isFin = cnFinancialNameRe.test(`${meta?.name || ''} ${meta?.sector || ''}`)
  const cfo =
    (trailing((r) => metric(r, 'NETCASH_OPERATE')) ??
      (trailing((r) => metric(r, 'PER_NETCASH_OPERATE')) ?? 0) * shares) * fxToHkd
  const trailingOperating = trailing((r) => metric(r, 'OPERATE_PROFIT'))
  const margin =
    trailingOperating != null && rev > 0
      ? (100 * trailingOperating * fxToHkd) / rev
      : interim && rev > 0
        ? (ni / rev / 0.82) * 100
        : (margins[0] ?? null)
  const estEbit = margin && rev > 0 ? (rev * margin) / 100 : ni / 0.82
  const equity = bps > 0 ? bps * shares : 0
  const stats = cycle(
    margins,
    revSeries.map((n) => n * fxToHkd),
    rev,
    margin,
    flags,
  )
  const hkLastRev = revSeries.at(-1) ? revSeries.at(-1)! * fxToHkd : null
  const hkPrevRev = revSeries.at(-2) ? revSeries.at(-2)! * fxToHkd : null
  const hkRecentYoy =
    rev > 0 && hkLastRev && hkLastRev > 0
      ? interim
        ? round(((rev - hkLastRev) / hkLastRev) * 100, 1)
        : hkPrevRev && hkPrevRev > 0
          ? round(((hkLastRev - hkPrevRev) / hkPrevRev) * 100, 1)
          : null
      : null
  const hkPriorOpm = interim ? (margins[0] ?? null) : (margins[1] ?? null)
  const hkOpmTrend = margin != null && hkPriorOpm != null ? round(margin - hkPriorOpm, 1) : null
  return {
    symbol,
    market: 'HK' as const,
    currency: 'HKD',
    price,
    report_end: dateOf(latest),
    bs_date: dateOf(latest),
    latest_disclosed: dateOf(recent),
    reported_opm_pct: reportedMargin,
    mkt_cap_b: round(mcap / B),
    ev_b: round(mcap / B),
    rev_b: billions(rev || null),
    ebit_b: isFin ? null : billions(estEbit),
    ni_b: round(ni / B),
    cfo_b: cfo ? billions(cfo) : null,
    true_capex_b: rev > 0 ? round((rev * 0.04) / B) : null,
    cas_interest_b: 0,
    fcf_ex_sbc_b: cfo ? round((cfo - rev * 0.04) / B) : round((ni * 0.85) / B),
    cash_b: 0,
    debt_b: 0,
    equity_b: round(equity / B, 3),
    goodwill_b: 0,
    goodwill_to_equity_pct: null,
    nci_b: 0,
    diluted_shares_b: round(shares / B, 5),
    net_debt_b: 0,
    nwc_b: 0,
    cd_proxy_b: 0,
    nci_profit_share_pct: 0,
    roic_pct: isFin ? null : roic ?? roe,
    roe_pct: roe,
    rev_cagr_pct: cagr(revSeries),
    ...stats,
    ...antiOverfit({
      recent_rev_yoy_pct: hkRecentYoy,
      opm_trend_pp: hkOpmTrend,
    }),
    capex_pct: 4,
    da_pct: 3,
    eff_tax_pct: 18,
    pe: ni > 0 ? round(mcap / ni, 1) : null,
    ev_ebit: !isFin && estEbit > 0 ? round(mcap / estEbit, 1) : null,
    fcf_ex_sbc_yield_pct: round(((cfo ? cfo - rev * 0.04 : ni * 0.85) / mcap) * 100),
    nd_ebitda: null,
    int_cov: null,
    fcf_to_ni_pct: cfo && ni > 0 ? round(((cfo - rev * 0.04) / ni) * 100, 1) : null,
    pos_ni_years: rows.filter((r) => (num(r, 'HOLDER_PROFIT') || num(r, 'PARENT_NETPROFIT')) > 0).length,
    red_flags: flags,
    ...(isFin
      ? {
          is_financial: true as const,
          bps: round(bps),
          pb: bps > 0 ? round(price / bps) : 0,
          latest_fy_roe_pct: round(roes[0] || roe, 1),
          min_5y_roe_pct: round(roes.length ? Math.min(...roes) : roe, 1),
        }
      : {}),
  }
}

export type Snapshot = NonNullable<
  | ReturnType<typeof usSnapshot>
  | ReturnType<typeof cnSnapshot>
  | ReturnType<typeof hkSnapshot>
  | ReturnType<typeof cnQuickStage0>['snapshot']
> &
  AntiOverfitMetrics

export function screen(s: Snapshot, opts?: { strict?: boolean }) {
  const us = s.market === 'US',
    p = policy.stage0_quality_screen,
    q = policy.stage1_forensic_rules,
    c = us ? p.us : p.cn
  const strict = opts?.strict ?? q.strict_forensic_veto ?? true
  const floor = us ? p.us.min_market_cap_usd_b : p.cn.min_market_cap_cny_b
  const isFin = 'is_financial' in s && !!s.is_financial
  const fail_reasons: string[] = [],
    warnings = [...s.red_flags]
  const pushRule = (msg: string, veto: boolean) => (veto ? fail_reasons : warnings).push(msg)

  if (s.mkt_cap_b < floor) fail_reasons.push(`市值低于 ${floor}B`)
  if ((s.roic_pct ?? -1) < c.min_5y_roic_pct && (s.roe_pct ?? -1) < c.min_5y_roe_fin_pct)
    fail_reasons.push('ROIC 与 ROE 均未达标')
  if (s.pos_ni_years < c.min_positive_ni_years) fail_reasons.push('近五年盈利年数不足')
  if (!s.pe || s.pe < 0) fail_reasons.push('TTM 净利润非正')
  else if (s.pe > c.max_pe_extreme_cap) fail_reasons.push('PE 超过极值上限')
  if (((us && 'broad_nd_ebitda' in s ? s.broad_nd_ebitda : s.nd_ebitda) ?? 0) > q.max_net_debt_to_ebitda)
    fail_reasons.push('净债 / EBITDA 偏高')

  if (!isFin && s.fcf_to_ni_pct != null && s.fcf_to_ni_pct < q.min_5y_fcf_to_ni_pct)
    pushRule(`真实 FCF / 净利偏低 (${s.fcf_to_ni_pct}% < ${q.min_5y_fcf_to_ni_pct}%)`, strict)
  const minCumFcf = q.min_cum_fcf_to_ni_pct ?? 75
  if (!isFin && s.cum_fcf_to_ni_pct != null && s.cum_fcf_to_ni_pct < minCumFcf)
    pushRule(`近五年累计 FCF / 净利偏低 (${s.cum_fcf_to_ni_pct}% < ${minCumFcf}%)，防范重资产/单年粉饰`, strict)
  if (!isFin && s.int_cov != null && s.int_cov < q.min_interest_coverage)
    pushRule(`利息覆盖倍数偏低 (${s.int_cov}x < ${q.min_interest_coverage}x)`, strict)
  if (us && 'sbc_pct' in s && s.sbc_pct > (q.max_sbc_to_rev_veto_pct ?? 8))
    pushRule(`SBC 占营收过高 (${s.sbc_pct}% > ${q.max_sbc_to_rev_veto_pct ?? 8}%)`, strict)
  if (
    !us &&
    !isFin &&
    s.goodwill_to_equity_pct != null &&
    s.goodwill_to_equity_pct > (q.max_cn_goodwill_to_equity_pct ?? 35)
  )
    pushRule(
      `商誉占净资产过高 (${s.goodwill_to_equity_pct}% > ${q.max_cn_goodwill_to_equity_pct ?? 35}%)`,
      strict,
    )
  if (s.is_peak_cycle && (q.veto_peak_cycle ?? true))
    pushRule('疑似周期高点，禁止外推峰值盈利', strict)

  // Anti-overfitting v2: marginal deceleration & forward deterioration warnings
  const decel =
    s.recent_rev_yoy_pct != null &&
    s.rev_cagr_pct != null &&
    s.rev_cagr_pct >= 8 &&
    s.recent_rev_yoy_pct < s.rev_cagr_pct * 0.4
  if (decel)
    warnings.push(
      `营收显著失速（近期 YoY ${s.recent_rev_yoy_pct}% 远低于历史 CAGR ${s.rev_cagr_pct}%），防范后视镜过拟合`,
    )
  const marginSlide = s.opm_trend_pp != null && s.opm_trend_pp <= -2.5
  if (marginSlide) warnings.push(`盈利能力边际下滑（EBIT 率同比 ${s.opm_trend_pp}pp），按减速惯性保守估值`)
  const fwdDrop = s.forward_eps_vs_ttm_pct != null && s.forward_eps_vs_ttm_pct <= -15
  if (fwdDrop)
    warnings.push(`前瞻一致预期盈利下修（Forward EPS 较 TTM ${s.forward_eps_vs_ttm_pct}%），警惕盈利见顶`)

  const payoutBonus =
    s.shareholder_payout_pct != null && s.shareholder_payout_pct >= 60 ? 3 : 0
  const score =
    Math.min(s.roic_pct ?? s.roe_pct ?? 0, 32) * 0.45 +
    clamp(s.fcf_ex_sbc_yield_pct || 0, -5, 9) * 3 +
    payoutBonus -
    warnings.length * 3.5 -
    (s.is_peak_cycle ? 18 : 0) -
    (decel ? 6 : 0) -
    (marginSlide ? 5 : 0) -
    (fwdDrop ? 10 : 0)
  return { ...s, passed: !fail_reasons.length, fail_reasons, warnings, triage_score: round(score, 1) }
}
