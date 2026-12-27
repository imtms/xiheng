import { clamp, round, policy } from './model.js'
const B = 1e9
const billions = (n: number | null, d = 2) => (n == null ? null : round(n / B, d))
const median = (xs: number[]) => {
  if (!xs.length) return null
  const sorted = [...xs].sort((a, b) => a - b)
  return (sorted[Math.floor((xs.length - 1) / 2)] + sorted[Math.floor(xs.length / 2)]) / 2
}
const cagr = (xs: number[]) =>
  xs.length > 1 && xs[0] > 0 && xs.at(-1)! > 0
    ? round(((xs.at(-1)! / xs[0]) ** (1 / (xs.length - 1)) - 1) * 100, 1)
    : null

export type ScreenRisk = { code: string; message: string }
function riskList() {
  const messages: string[] = [],
    risks: ScreenRisk[] = []
  function add(code: string, message: string) {
    if (risks.some((r) => r.code === code)) return
    risks.push({ code, message })
    messages.push(message)
  }
  return { add, messages, risks }
}

export interface AntiOverfitMetrics {
  financial_risks?: ScreenRisk[]
  cycle_years?: number
  data_gaps?: string[]
  data_notes?: string[]
  fcf_years?: number
  sources?: Record<string, { tag: string; end: string; filed: string; years: number; currency: string }>
  income_period?: string
  cfo_period?: string
  filing_date?: string
  income_tag?: string
  statement_currency?: string
  forward_checked_at?: string
  forward_period?: string
  payout_years?: number
  is_financial?: boolean
  latest_fy_roe_pct?: number | null
  cyclical_industry?: boolean
  quick_only?: boolean
  payout_basis?: string
  forward_status?: string
  financial_review?: string
  classification_sector?: string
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

function cycle(
  margins: number[],
  revs: number[],
  revenue: number,
  margin: number | null,
  flags: ReturnType<typeof riskList>,
) {
  const m = median(margins),
    r = median(revs)
  const ratio = r && revenue ? round(revenue / r) : 1
  const isPeak = peak(margin, m, ratio)
  const span = `${margins.length}年中位数`
  if (isPeak)
    flags.add(
      'peak',
      `利润率偏高，TTM EBIT 率 ${margin!.toFixed(1)}% 高于${span} ${m!.toFixed(1)}%` +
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
const annualForms = new Set(['10-K', '20-F', '40-F', '10-K/A', '20-F/A', '40-F/A'])
const interimForms = new Set(['10-Q', '6-K', '10-Q/A', '6-K/A'])
const secForms = new Set([...annualForms, ...interimForms])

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

const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000
const yearApart = (a: string, b: string) => days(a, b) >= 350 && days(a, b) <= 380

function instantPair(facts: Facts, keys: string[], unit: string, at: string, comparison?: string) {
  for (const key of keys) {
    const rows = filings(facts, key, unit)
      .filter((x) => !x.start)
      .sort(newer)
    const cur = rows.find((x) => x.end === at)
    if (!cur) continue
    const prev = rows.find((x) => yearApart(cur.end, x.end) && (!comparison || x.end === comparison))
    return { current: cur.val, prior: prev?.val ?? null }
  }
  return { current: null, prior: null }
}

export function flow(facts: Facts, ...keys: string[]) {
  return flowUnit(facts, 'USD', ...keys)
}

// Align by actual fiscal period, including 52/53-week years. Prefer the first alias
// within a period, but keep history across tag transitions. Never splice a lone
// quarter or an obsolete FY into a year-to-date bridge.
export function flowUnit(facts: Facts, unit: string, ...keys: string[]) {
  // Convert consolidated profit per FY/YTD component before connecting aliases.
  const nciTag = keys.includes('NetIncomeLoss')
    ? 'NetIncomeLossAttributableToNoncontrollingInterest'
    : 'ProfitLossAttributableToNoncontrollingInterests'
  const minorities = keys.includes('ProfitLoss') ? filings(facts, nciTag, unit).sort(newer) : []
  const periods = new Map<string, Fact & { key: string }>()
  for (const key of keys) {
    for (const x of filings(facts, key, unit)) {
      if (!x.start) continue
      const id = x.start + '/' + x.end
      const old = periods.get(id)
      if (old && (old.key !== key || x.filed <= old.filed)) continue
      const minority =
        key === 'ProfitLoss' && keys.length > 1
          ? minorities.find((m) => m.start === x.start && m.end === x.end)
          : undefined
      periods.set(id, { ...x, val: x.val - (minority?.val ?? 0), key })
    }
  }
  const rows = [...periods.values()].sort(newer)
  const annualRows = rows
    .filter((x) => annualForms.has(x.form) && yearApart(x.end, x.start!))
    .filter((x, i, xs) => i === 0 || x.end !== xs[i - 1].end)
  const annual = new Map(
    annualRows
      .slice(0, 10)
      .reverse()
      .map((x) => [x.end, x.val]),
  )
  function trailing(cutoff: string) {
    const fy = annualRows.find((x) => x.end <= cutoff)
    if (!fy) return null
    for (const q of rows) {
      if (q.end > cutoff || q.end <= fy.end || !interimForms.has(q.form)) continue
      const duration = days(q.end, q.start!)
      if (duration < 70 || duration > 300 || Math.abs(days(q.start!, fy.end) - 1) > 7) continue
      const prior = rows.find(
        (x) =>
          yearApart(q.end, x.end) &&
          Math.abs(days(x.start!, fy.start!)) <= 7 &&
          Math.abs(days(x.end, x.start!) - duration) <= 12,
      )
      if (prior)
        return {
          amount: fy.val + q.val - prior.val,
          date: q.end,
          key: q.key,
          components: [fy, q, prior],
          filed: [fy.filed, q.filed, prior.filed].sort().at(-1)!,
        }
    }
    return { amount: fy.val, date: fy.end, key: fy.key, filed: fy.filed, components: [fy] }
  }
  const cur = trailing('9999-12-31')
  const prior = cur && trailing(new Date(Date.parse(cur.date) - 350 * 86400000).toISOString().slice(0, 10))
  return {
    amount: cur?.amount ?? null,
    date: cur?.date || '',
    key: cur?.key || '',
    filed: cur?.filed || '',
    prior: cur && prior && yearApart(cur.date, prior.date) ? prior.amount : null,
    priorDate: cur && prior && yearApart(cur.date, prior.date) ? prior.date : '',
    latestEnd: rows[0]?.end || '',
    components: cur?.components ?? [],
    annual,
  }
}

function sharesAtPrice(
  shares: number,
  price: number,
  cap: number | undefined | null,
  limit: number,
  flags: ReturnType<typeof riskList>,
) {
  if (cap && cap > 0 && (!shares || Math.abs((shares * price) / (cap * B) - 1) > limit)) {
    flags.add('shares', `股本口径差异超过 ${limit * 100}%，按交易所总市值 ${cap}B 校准，核对面值及多类别股本`)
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

// Financial statement currency is independent of the exchange and accounting standard.
function statementCurrency(facts: Facts) {
  const latest = new Map<string, string>()
  for (const key of [
    'NetIncomeLoss',
    'ProfitLossAttributableToOwnersOfParent',
    'ProfitLoss',
    'Revenues',
    'Revenue',
    'Assets',
  ]) {
    for (const unit of Object.keys(facts[key]?.units || {})) {
      if (!/^[A-Z]{3}$/.test(unit)) continue
      for (const x of filings(facts, key, unit)) if (x.end > (latest.get(unit) || '')) latest.set(unit, x.end)
    }
    if (latest.size && key !== 'NetIncomeLoss' && key !== 'ProfitLossAttributableToOwnersOfParent') break
  }
  return (
    [...latest.keys()].sort(
      (a, b) => latest.get(b)!.localeCompare(latest.get(a)!) || Number(b === 'USD') - Number(a === 'USD'),
    )[0] ?? 'USD'
  )
}

export function usSnapshot(
  symbol: string,
  price: number,
  cf: CompanyFacts,
  cap?: number | null,
  fxToUsd?: Record<string, number>,
  meta?: { name?: string; sector?: string },
) {
  const ug = cf.facts?.['us-gaap']
  const ifrs = cf.facts?.['ifrs-full']
  const useIfrs =
    !!ifrs &&
    (!ug ||
      flowUnit(ifrs, statementCurrency(ifrs), 'ProfitLossAttributableToOwnersOfParent', 'ProfitLoss').date >
        flowUnit(ug, statementCurrency(ug), 'NetIncomeLoss', 'ProfitLoss').date)
  const facts = useIfrs ? ifrs : ug
  if (!facts) return null

  const reportCurrency = statementCurrency(facts)
  const fx = reportCurrency === 'USD' ? 1 : (fxToUsd?.[reportCurrency] ?? fallbackFxToUsd[reportCurrency])
  if (!(fx > 0 && Number.isFinite(fx))) return null
  const scale = (v: number | null) => (v == null ? null : v * fx)
  const scaleAnnual = (m: Map<string, number>) => new Map([...m].map(([k, v]) => [k, v * fx]))
  const gaps: string[] = []
  const notes: string[] = []
  if (reportCurrency !== 'USD' && !fxToUsd?.[reportCurrency]) notes.push('使用静态参考汇率，需复核估值日汇率')
  const fin = routing(meta).is_financial
  let period = ''
  const item = (...keys: string[]) => {
    const match = keys
      .flatMap((key) => filings(facts, key, reportCurrency))
      .filter((x) => !x.start && x.end === period)
      .sort(newer)[0]
    return { amount: (match?.val ?? 0) * fx, date: match?.end || '' }
  }
  const flowScaled = (...keys: string[]) => {
    const res = flowUnit(facts, reportCurrency, ...keys)
    return {
      ...res,
      amount: period && res.date !== period ? null : scale(res.amount),
      prior: scale(res.prior),
      annual: scaleAnnual(res.annual),
    }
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
    : flowScaled('NetIncomeLoss', 'ProfitLoss')
  const operating = useIfrs
    ? flowScaled(
        'CashFlowsFromUsedInOperatingActivities',
        'CashFlowsFromUsedInOperatingActivitiesContinuingOperations',
      )
    : flowScaled(
        'NetCashProvidedByUsedInOperatingActivities',
        'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
      )

  const lastBalance = instant(
    facts,
    useIfrs
      ? ['Assets', 'Equity']
      : [
          'Assets',
          'StockholdersEquity',
          'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
        ],
    reportCurrency,
  )
  period = [lastBalance.date, sales.latestEnd, income.latestEnd, operating.latestEnd, op.latestEnd]
    .sort()
    .at(-1)!
  if (income.amount == null) return null
  if (income.date !== period) gaps.push('净利润与最新报告期不一致')
  if (!fin && sales.date !== period) gaps.push('营业收入与最新报告期不一致')
  if (!fin && operating.date !== period) gaps.push('经营现金流与最新报告期不一致')
  if (!fin && op.date && op.date !== period) gaps.push('营业利润与最新报告期不一致')
  const rev = sales.date === period ? sales.amount : null
  const ebit = op.date === period ? op.amount : null
  const cfo = operating.date === period ? operating.amount : null
  const ni = income.date === period ? income.amount : 0
  const consolidated = income.components.filter((x) => x.key === 'ProfitLoss')
  if (consolidated.length) notes.push('使用合并利润标签，按相同年度和中期逐段扣除披露的少数股东损益')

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
            key: generic.key + '+' + oilGas.key,
            filed: [generic.filed, oilGas.filed].sort().at(-1)!,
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
  const fiscal = [...income.annual.keys()].slice(-5)
  const tracksSoftware = fiscal.some((yr) => softFlow.annual.has(yr))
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
      const lt = item(
        'NoncurrentPortionOfNoncurrentBorrowings',
        'NoncurrentFinancialLiabilities',
        'LongtermBorrowings',
      )
      const st = item(
        'CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings',
        'ShorttermBorrowings',
      ).amount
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
      const st = item(
        'LongTermDebtCurrent',
        'ShortTermBorrowings',
        'DebtCurrent',
        'NotesPayableCurrent',
      ).amount
      const cp = item('CommercialPaper').amount
      debt = {
        amount: (lt.amount > st * 2 ? lt.amount : lt.amount + st) + (cp <= st ? 0 : cp),
        date: lt.date,
      }
    }
  }
  const lease = useIfrs
    ? item('NoncurrentLeaseLiabilities').amount + item('CurrentLeaseLiabilities').amount
    : item('OperatingLeaseLiabilityNoncurrent').amount + item('OperatingLeaseLiabilityCurrent').amount
  const parent = item(useIfrs ? 'EquityAttributableToOwnersOfParent' : 'StockholdersEquity')
  const total = item(
    useIfrs ? 'Equity' : 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
  )
  const direct = item(useIfrs ? 'NoncontrollingInterests' : 'MinorityInterest')
  const redeemable = useIfrs ? 0 : item('RedeemableNoncontrollingInterestEquityCarryingAmount').amount
  const permanentNci = direct.date
    ? direct.amount
    : total.date && parent.date
      ? total.amount - parent.amount
      : 0
  if (!direct.date && !(total.date && parent.date)) notes.push('本期少数权益未单列，不跨期推算')
  if (permanentNci < 0) notes.push('少数权益为负，未计入股权增值')
  const nci = Math.max(0, permanentNci) + Math.max(0, redeemable)
  const grossEquity = parent.date ? parent.amount : total.amount - permanentNci
  if (!parent.date && !total.date) gaps.push('本期权益缺失')
  if (consolidated.length) {
    const minorityRows = filings(
      facts,
      useIfrs
        ? 'ProfitLossAttributableToNoncontrollingInterests'
        : 'NetIncomeLossAttributableToNoncontrollingInterest',
      reportCurrency,
    )
    if (
      (nci > 0 || minorityRows.length) &&
      consolidated.some((x) => !minorityRows.some((m) => m.start === x.start && m.end === x.end))
    )
      gaps.push('合并利润存在少数权益，归母金额待核')
  }
  const pref = useIfrs ? 0 : item('PreferredStockValue', 'PreferredStockValueOutstanding').amount
  const equity = grossEquity - (pref > 0 && pref < grossEquity * 0.5 ? pref : 0)
  const goodwill = item('Goodwill').amount
  const date = period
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
  const flags = riskList()
  if (useIfrs || reportCurrency !== 'USD')
    flags.add(
      'foreign_statement',
      (useIfrs ? 'IFRS' : 'US GAAP') +
        ` 财报（原报币种 ${reportCurrency}` +
        (reportCurrency !== 'USD' ? `，按 ${round(fx, 4)} 折算 USD` : '') +
        '），核对 ADR 换股比例',
    )
  const rawShares =
    (diluted[0]?.end === period
      ? Math.max(0, ...diluted.filter((x) => x.end === diluted[0].end).map((x) => x.val))
      : 0) ||
    (() => {
      const issued = instant(cf.facts.dei || {}, ['EntityCommonStockSharesOutstanding'], 'shares')
      return Math.abs(days(issued.date, period)) <= 90 ? issued.amount : 0
    })()
  const shares = sharesAtPrice(rawShares, price, cap, 0.12, flags)
  if (shares <= 0) return null
  const mcap = price * shares,
    net = debt.amount - liquid,
    broad = net + lease,
    fcf =
      cfo == null ||
      ppeFlow.amount == null ||
      sbcFlow.amount == null ||
      (tracksSoftware && softFlow.amount == null)
        ? null
        : cfo - capex - sbc
  const ebitda = ebit == null ? 0 : ebit + da
  const negativeEquity = equity <= 0
  // Prevent buyback-driven negative book equity from collapsing invested capital and fabricating absurd ROIC.
  const ic = negativeEquity ? debt.amount : equity + debt.amount
  if (!fin && soft > ppe * 0.5) flags.add('software', '软件开发资本化偏高，已并入真实 CapEx')
  if (rev && sbc / rev > 0.05) flags.add('sbc', 'SBC 占营收 ' + ((sbc / rev) * 100).toFixed(1) + '% (>5%)')
  if (negativeEquity) flags.add('equity', '账面净资产为负，投入资本按总债务口径保守估算，核查回购杠杆')
  if (!fin && ebitda > 0 && broad / ebitda > 2) flags.add('leverage', '含租赁广义净债 / EBITDA 超过 2 倍')
  const years = [...sales.annual].filter(([, v]) => v > 0)
  const margins = years.filter(([yr]) => op.annual.has(yr)).map(([yr, v]) => (op.annual.get(yr)! / v) * 100)
  const recentSales5 = [...sales.annual.values()].slice(-5)
  const recentNi5 = [...income.annual.values()].slice(-5)
  const recentCfo5 = [...operating.annual.values()].slice(-5)

  const recentRevYoy =
    rev != null && sales.prior != null && sales.prior > 0 ? round((rev / sales.prior - 1) * 100, 1) : null
  const ttmOpm = ebit != null && rev && rev > 0 ? (ebit / rev) * 100 : null
  const priorOpm =
    sales.prior && sales.prior > 0 && op.prior != null && op.priorDate === sales.priorDate
      ? (op.prior / sales.prior) * 100
      : null
  const opmTrendPp = ttmOpm != null && priorOpm != null ? round(ttmOpm - priorOpm, 1) : null
  const contiguous = fiscal.every((yr, i) => i === 0 || yearApart(yr, fiscal[i - 1]))
  if (!fin && (!contiguous || !fiscal.length || days(period, fiscal.at(-1)!) > 320))
    gaps.push('年度净利润窗口不连续')
  if (!fin && ppeFlow.amount == null) gaps.push('本期资本开支缺失')
  if (!fin && tracksSoftware && softFlow.amount == null) gaps.push('本期软件资本开支口径中断')
  if (!fin && sbcFlow.amount == null && sbcFlow.annual.size) gaps.push('本期股权激励口径中断')
  if (!fin && !sbcFlow.annual.size) gaps.push('未见股权激励标签，需核实是否适用')
  const overlapYrs = fiscal.filter(
    (yr) =>
      operating.annual.has(yr) &&
      ppeFlow.annual.has(yr) &&
      sbcFlow.annual.has(yr) &&
      (!tracksSoftware || softFlow.annual.has(yr)),
  )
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
    if (revY && revY > 0) capexPcts.push((capY / revY) * 100)
  }
  if (!fin && overlapYrs.length === 5 && cumNi <= 0) gaps.push('近五年净利润合计非正，累计转化率无意义')
  const cumFcfToNi =
    contiguous && overlapYrs.length === 5 && cumNi > 0 ? round((cumFcf / cumNi) * 100, 1) : null
  const avgCapexPct =
    capexPcts.length >= 2 ? round(capexPcts.reduce((a, b) => a + b, 0) / capexPcts.length, 2) : null

  // Three consecutive fiscal years of reported cash distributions (dividends + buybacks - stock issuance) / FCF
  const divFlow = useIfrs
    ? flowScaled('DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid')
    : flowScaled('PaymentsOfDividendsCommonStock', 'PaymentsOfDividends')
  const buybackFlow = useIfrs
    ? flowScaled('PaymentsToAcquireOrRedeemEntitysShares')
    : flowScaled('PaymentsForRepurchaseOfCommonStock')
  const issueFlow = useIfrs
    ? flowScaled('ProceedsFromIssuingShares')
    : flowScaled('ProceedsFromIssuanceOfCommonStock')
  const payYrs = fiscal.slice(-3)
  const disclosed = [divFlow, buybackFlow, issueFlow].filter((f) => payYrs.some((yr) => f.annual.has(yr)))
  let payTotal = 0,
    payFcf = 0,
    payCount = 0
  for (const yr of payYrs) {
    const d = Math.abs(divFlow.annual.get(yr) ?? 0)
    const bb = Math.abs(buybackFlow.annual.get(yr) ?? 0)
    const iss = Math.abs(issueFlow.annual.get(yr) ?? 0)
    if (overlapYrs.includes(yr) && disclosed.length && disclosed.every((f) => f.annual.has(yr))) payCount++
    payTotal += d + bb - iss
    const capY = Math.abs(ppeFlow.annual.get(yr) ?? 0) + Math.abs(softFlow.annual.get(yr) ?? 0)
    const sbcY = Math.abs(sbcFlow.annual.get(yr) ?? 0)
    payFcf += (operating.annual.get(yr) ?? 0) - capY - sbcY
  }
  const shareholderPayout =
    contiguous && payCount === 3 && payFcf > 0 ? round((payTotal / payFcf) * 100, 1) : null

  // Anti-overfitting v2: working-capital & CIP leading indicators
  const arPair = useIfrs
    ? instantPair(
        facts,
        ['TradeAndOtherCurrentReceivables', 'CurrentTradeReceivables'],
        reportCurrency,
        period,
        sales.priorDate,
      )
    : instantPair(
        facts,
        ['AccountsReceivableNetCurrent', 'ReceivablesNetCurrent'],
        reportCurrency,
        period,
        sales.priorDate,
      )
  const invPair = useIfrs
    ? instantPair(facts, ['Inventories'], reportCurrency, period, sales.priorDate)
    : instantPair(facts, ['InventoryNet', 'InventoryFinishedGoods'], reportCurrency, period, sales.priorDate)
  const cipPair = useIfrs
    ? instantPair(facts, ['ConstructionInProgress'], reportCurrency, period, sales.priorDate)
    : instantPair(
        facts,
        ['ConstructionInProgressGross', 'PropertyPlantAndEquipmentConstructionInProgress'],
        reportCurrency,
        period,
        sales.priorDate,
      )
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
    flags.add('receivables', `应收增速高于营收 ${arSpread}pp，核查渠道放账期或回款恶化`)
  if (invSpread != null && invSpread > (v2Rules.max_inv_vs_rev_spread_pct ?? 15))
    flags.add('inventory', `存货增速高于营收 ${invSpread}pp，核查滞销压货或跌价风险`)
  if (
    cipToPpe != null &&
    cipYoy != null &&
    cipToPpe > (v2Rules.max_cip_to_ppe_warn_pct ?? 25) &&
    cipYoy > (v2Rules.max_cip_yoy_warn_pct ?? 50)
  )
    flags.add(
      'construction',
      `在建工程脉冲（占固定资产 ${cipToPpe}%、同比 +${cipYoy}%），防范重资产扩产周期陷阱`,
    )
  const fyRoes = fiscal.flatMap((end) => {
    const e = filings(
      facts,
      useIfrs ? 'EquityAttributableToOwnersOfParent' : 'StockholdersEquity',
      reportCurrency,
    )
      .filter((x) => x.end === end && !x.start)
      .sort(newer)[0]?.val
    const prefY = useIfrs
      ? 0
      : (filings(facts, 'PreferredStockValue', reportCurrency)
          .filter((x) => !x.start && x.end === end)
          .sort(newer)[0]?.val ?? 0)
    return e && e > prefY ? [{ end, roe: (income.annual.get(end)! / ((e - prefY) * fx)) * 100 }] : []
  })
  const sources = Object.fromEntries(
    Object.entries({
      sales,
      op,
      income,
      operating,
      ppeFlow,
      softFlow,
      sbcFlow,
      divFlow,
      buybackFlow,
      issueFlow,
    }).map(([id, f]) => [
      id,
      { tag: f.key, end: f.date, filed: f.filed, years: f.annual.size, currency: reportCurrency },
    ]),
  )
  if (fin && (fyRoes.length < 3 || fyRoes.at(-1)?.end !== fiscal.at(-1)))
    gaps.push('缺少至少三年同日普通股权益与年度盈利')
  return {
    symbol,
    market: 'US' as const,
    currency: 'USD',
    accounting_standard: useIfrs ? ('IFRS' as const) : ('US-GAAP' as const),
    price,
    report_end: period,
    bs_date: date,
    mkt_cap_b: round(mcap / B),
    ev_b: round((mcap + net) / B),
    rev_b: billions(rev || null),
    ebit_b: billions(ebit),
    ni_b: round(ni / B),
    cfo_b: billions(cfo),
    da_b: round(da / B),
    true_capex_b: ppeFlow.amount == null ? null : round(capex / B),
    soft_capex_b: round(soft / B),
    sbc_b: sbcFlow.amount == null ? null : round(sbc / B),
    fcf_ex_sbc_b: billions(fcf),
    cash_b: round(liquid / B, 3),
    debt_b: round(debt.amount / B, 3),
    op_lease_b: round(lease / B, 3),
    equity_b: round(equity / B, 3),
    negative_equity: negativeEquity,
    goodwill_b: round(goodwill / B, 3),
    goodwill_to_equity_pct: equity > 0 ? round((goodwill / equity) * 100, 1) : null,
    nci_b: round(nci / B, 6),
    redeemable_nci_b: round(redeemable / B, 6),
    diluted_shares_b: round(shares / B, 5),
    net_debt_b: round(net / B),
    broad_net_debt_b: round(broad / B),
    roic_pct: !fin && ebit && ic > 0 ? round(((ebit * 0.79) / ic) * 100, 1) : null,
    rotic_pct:
      ebit && !negativeEquity && ic > goodwill
        ? round(((ebit * 0.79) / Math.max(1, ic - goodwill)) * 100, 1)
        : null,
    roe_pct:
      fin && fyRoes.length >= 3
        ? round(median(fyRoes.map((x) => x.roe))!, 1)
        : equity > 0
          ? round((ni / equity) * 100, 1)
          : null,
    rev_cagr_pct: cagr(recentSales5),
    ...cycle(
      fin ? [] : margins,
      years.map(([, v]) => v),
      rev || 0,
      ttmOpm,
      flags,
    ),
    ...antiOverfit({
      ...routing(meta),
      sources,
      payout_basis: '已披露现金股息及回购减发行，未校正股权激励和注销',
      latest_fy_roe_pct:
        fyRoes.length && fyRoes.at(-1)?.end === fiscal.at(-1) ? round(fyRoes.at(-1)!.roe, 1) : null,
      income_period: income.date,
      cfo_period: operating.date,
      income_tag: income.key,
      statement_currency: reportCurrency,
      filing_date: [income.filed, sales.filed, operating.filed].sort().at(-1),
      data_gaps: gaps,
      data_notes: notes,
      fcf_years: overlapYrs.length,
      payout_years: payCount,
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
    sbc_pct: sbcFlow.amount != null && rev && rev > 0 ? round((sbc / rev) * 100) : null,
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
    red_flags: flags.messages,
    financial_risks: flags.risks,
  }
}

export type Statement = Record<string, string | number | null>
const dateOf = (r: Statement) => String(r.REPORT_DATE || '').slice(0, 10)
const annual = (rows: Statement[], limit = 8) =>
  rows.filter((r) => dateOf(r).endsWith('12-31')).slice(0, limit)
const num = (r: Statement, key: string) => Number(r[key]) || 0
export const cyclical =
  /energy|oil|refin|valero|phillips|marathon|eog|chord|mining|\bgold\b|copper|lithium|aluminum|chemical|steel|coal|shipping|airline|memory|micron|materials|homebuild|drilling|exploration|fertilizer|potash|矿|黄金|铜|铝|锂|油|炼化|石化|煤炭|煤业|有色|钢铁|化工|化学|能源|盐湖|稀土|多晶硅|光伏|面板|航运|海运|存储|猪|养殖/i

function routing(meta?: { name?: string; sector?: string }) {
  const name = meta?.name || '',
    sector = meta?.sector || ''
  const fin = isFinancialSector(name, sector)
  const financial_review = !fin
    ? undefined
    : /银行|bank|wells fargo/i.test(name + sector)
      ? '银行需核实核心一级资本充足率、不良率和拨备覆盖'
      : /保险|寿|太保|insurance|chubb/i.test(name + sector)
        ? '保险需核实偿付能力、承保损益和准备金'
        : '金融机构需核实净资本、资产质量和受托资产净流入'
  return {
    is_financial: meta ? fin : undefined,
    financial_review,
    classification_sector: meta?.sector,
    cyclical_industry: !fin && cyclical.test(name + ' ' + sector),
  }
}
const cnFinancialNameRe =
  /银行|证券|保险|信托|期货|东方财富|申万宏源|中金公司|中信建投|中国平安|中国人寿|中国太保|江苏金租/i
export function isFinancialSector(name: string, sector: string) {
  if (/software|data|technology|信息服务|软件/i.test(sector)) return false
  return (
    cnFinancialNameRe.test(name + ' ' + sector) ||
    /\b(financials?|bank|banking|insurance|insurer|capital markets|broker|securities|asset management|consumer finance|credit services|chubb|american express|wells fargo|lpl financial)\b/i.test(
      sector + ' ' + name,
    )
  )
}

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
  const parts = date.endsWith('12-31') ? [recent] : fy && prior ? [fy, recent, prior] : []
  const has = (key: string) =>
    !!parts.length && parts.every((r) => r[key] != null && r[key] !== '' && Number.isFinite(Number(r[key])))
  return {
    date,
    has,
    amount: (key: string) =>
      has(key) ? parts.reduce((sum, row, i) => sum + (i === 2 ? -1 : 1) * num(row, key), 0) : 0,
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
  const isFin = routing({ ...meta, sector: [meta?.sector, latest.ORG_TYPE].join(' ') }).is_financial
  const fail: string[] = []
  if ((isFin || (roic ?? -1) < c.min_5y_roic_pct) && roe < c.min_5y_roe_fin_pct)
    fail.push('ROIC 与 ROE 均未达标')
  if (posNi < c.min_positive_ni_years) fail.push('近五年盈利年数不足')
  // Prune only on the shared five-year quality series. Quote-based PE is checked on the full statements.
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
      red_flags: [] as string[],
      quick_only: true,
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
  const route = routing({ ...meta, sector: [meta?.sector, main[0].ORG_TYPE].join(' ') })
  const fin = route.is_financial
  const gaps: string[] = []
  if (!fin && (!balance.length || !income.length || !cashFlow.length)) {
    gaps.push('缺少资产负债表、利润表或现金流量表')
    if (!balance.length) balance = [{ REPORT_DATE: main[0].REPORT_DATE }]
    if (!income.length) income = [{ REPORT_DATE: main[0].REPORT_DATE }]
    if (!cashFlow.length) cashFlow = [{ REPORT_DATE: main[0].REPORT_DATE }]
  }
  const latest = main[0],
    bs = fin ? latest : balance[0]
  const b = (...keys: string[]) => keys.reduce((sum, k) => sum + num(bs, k), 0)
  const profits = ttm(fin ? main : income),
    inc = profits.amount
  const ni = inc(fin ? 'PARENTNETPROFIT' : 'PARENT_NETPROFIT'),
    rev = fin ? inc('TOTALOPERATEREVE') : inc('TOTAL_OPERATE_INCOME') || inc('OPERATE_INCOME')
  const flags = riskList(),
    bps = num(latest, 'BPS'),
    eps = num(latest, 'EPSJB')
  if (!profits.has(fin ? 'PARENTNETPROFIT' : 'PARENT_NETPROFIT')) gaps.push('缺少完整滚动归母利润')
  if (!fin && (!rev || !profits.has('OPERATE_PROFIT'))) gaps.push('缺少完整滚动营收或营业利润')
  if (!fin && b('ACCEPT_DEPOSIT_INTERBANK') > 0)
    flags.add('finance_sub', '合并报表含吸收存款，需剔除财务公司影响并复核分部现金流')
  if (fin && bps <= 0) gaps.push('金融企业缺少正普通股净资产')
  const shares =
    fin || (!balance[0].SHARE_CAPITAL && !latest.A_FREE_SHARE && !cap)
      ? cap
        ? (cap * B) / price
        : eps > 0
          ? num(latest, 'PARENTNETPROFIT') / eps
          : 0
      : sharesAtPrice(b('SHARE_CAPITAL') || num(latest, 'A_FREE_SHARE'), price, cap, 0.1, flags)
  if (shares <= 0) return null
  const mcap = price * shares,
    history = annual(main, 5)
  const series = (key: string) => history.filter((r) => r[key] != null).map((r) => num(r, key))
  const roes = series('ROEJQ'),
    roe = median(roes) ?? num(latest, 'ROEJQ'),
    last = roes[0] ?? roe
  const revHist5 = series('TOTALOPERATEREVE').filter((x) => x > 0)
  const lastYear = Number(profits.date.slice(0, 4)) - 1
  const priorDay = lastYear + profits.date.slice(4)
  const priorRows = (fin ? main : income).filter((r) => dateOf(r) <= priorDay)
  const prior = priorRows.length && dateOf(priorRows[0]) === priorDay ? ttm(priorRows) : null
  const priorRev =
    prior &&
    (fin
      ? prior.amount('TOTALOPERATEREVE')
      : prior.amount('TOTAL_OPERATE_INCOME') || prior.amount('OPERATE_INCOME'))
  const recentRevYoyCn = rev > 0 && priorRev && priorRev > 0 ? round((rev / priorRev - 1) * 100, 1) : null
  const common = {
    ...route,
    data_gaps: gaps,
    statement_currency: 'CNY',
    income_period: profits.date,
    cfo_period: fin ? undefined : dateOf(cashFlow[0]),
    income_tag: fin ? 'PARENTNETPROFIT' : 'PARENT_NETPROFIT',
    filing_date: String((fin ? latest : income[0]).NOTICE_DATE || '').slice(0, 10),
    symbol,
    market: 'CN' as const,
    currency: 'CNY',
    price,
    report_end: fin
      ? profits.date
      : [profits.date, dateOf(latest), dateOf(bs), dateOf(cashFlow[0])].sort().at(-1)!,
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
    red_flags: flags.messages,
    financial_risks: flags.risks,
  }
  if (fin) {
    if (last < roe - 1.5) flags.add('roe', 'ROE 呈下行趋势，核查净息差与利差')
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
      pb: bps > 0 ? round(price / bps) : 0,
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
  const cashTTM = ttm(cashFlow)
  if ([cashTTM.date, dateOf(bs), dateOf(latest)].some((d) => d !== profits.date))
    gaps.push('三表与主指标报告期不一致')
  if (!cashTTM.has('NETCASH_OPERATE') || !cashTTM.has('CONSTRUCT_LONG_ASSET'))
    gaps.push('滚动经营现金流或资本开支缺失')
  if (bs.TOTAL_PARENT_EQUITY == null) gaps.push('缺少归母权益')
  const cf = cashTTM.amount,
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
    prior && priorRev && priorRev > 0 && prior.has('OPERATE_PROFIT')
      ? ((prior.amount('OPERATE_PROFIT') + Math.abs(prior.amount('FE_INTEREST_EXPENSE'))) / priorRev) * 100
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
    const offset = lastYear + Number(profits.date.endsWith('12-31')) - Number(h.yr)
    if (
      offset < 0 ||
      offset >= 5 ||
      !cfr ||
      cfr.NETCASH_OPERATE == null ||
      cfr.CONSTRUCT_LONG_ASSET == null ||
      !income.some((r) => dateOf(r) === h.yr + '-12-31' && r.PARENT_NETPROFIT != null)
    )
      continue
    const cfoY = num(cfr, 'NETCASH_OPERATE')
    const capY = Math.abs(num(cfr, 'CONSTRUCT_LONG_ASSET'))
    const fcfY = cfoY - capY - h.int
    cnCumFcf += fcfY
    cnCumNi += h.ni
    cnOverlap++
    if (h.v > 0) cnCapexPcts.push((capY / h.v) * 100)
    if (offset < 3 && cfr.ASSIGN_DIVIDEND_PORFIT != null) {
      const divPaid = Math.abs(num(cfr, 'ASSIGN_DIVIDEND_PORFIT'))
      cnDivTotal += Math.max(0, divPaid - h.int - Math.abs(num(cfr, 'SUBSIDIARY_PAY_DIVIDEND')))
      cnDivFcf += fcfY
      cnDivYrs++
    }
  }
  if (cnOverlap === 5 && cnCumNi <= 0) gaps.push('近五年净利润合计非正，累计转化率无意义')
  const cnCumFcfToNi =
    cnOverlap === 5 && cfAnnual.size === 5 && cnCumNi > 0 ? round((cnCumFcf / cnCumNi) * 100, 1) : null
  const cnAvgCapexPct =
    cnCapexPcts.length >= 2 ? round(cnCapexPcts.reduce((a, x) => a + x, 0) / cnCapexPcts.length, 2) : null
  const cnPayout =
    cnDivYrs === 3 && new Set(hist.slice(0, 3).map((h) => h.yr)).size === 3 && cnDivFcf > 0
      ? round((cnDivTotal / cnDivFcf) * 100, 1)
      : null

  // Anti-overfitting v2 (CN): YoY receivables / inventory / CIP leading red flags
  const bsDate = dateOf(bs)
  const priorBsDate = bsDate ? `${Number(bsDate.slice(0, 4)) - 1}${bsDate.slice(4)}` : ''
  const priorBs =
    priorBsDate && bsDate === profits.date ? balance.find((r) => dateOf(r) === priorBsDate) : undefined
  const combinedAR = bs.NOTE_ACCOUNTS_RECE != null && priorBs?.NOTE_ACCOUNTS_RECE != null
  const arNow = combinedAR ? b('NOTE_ACCOUNTS_RECE') : b('ACCOUNTS_RECE', 'NOTE_RECE')
  const arPrev = priorBs
    ? combinedAR
      ? num(priorBs, 'NOTE_ACCOUNTS_RECE')
      : num(priorBs, 'ACCOUNTS_RECE') + num(priorBs, 'NOTE_RECE')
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
  if (nwc < 0 && cash > debt && -nwc > (cash - debt) * 0.5)
    flags.add('working_capital', '负营运资金占款，净现金不可全部认列')
  if (cd > cash * 0.35) flags.add('deposits', '存在大额存单或非流动金融资产，穿透附注')
  if (share >= 5) flags.add('minority', '少数股东损益占比 ' + share.toFixed(1) + '%，须按经济口径扣减 NCI')
  if (deduct && Math.abs((ni - deduct) / ni) > 0.2)
    flags.add('non_recurring', '归母与扣非净利劈叉超过 20%，核查汇兑套保')
  if (gwRatio != null && gwRatio > (v2Rules.max_cn_goodwill_to_equity_pct ?? 35))
    flags.add('goodwill', `商誉占净资产 ${gwRatio}% (>35%)，警惕减值风险`)
  if (ebit > 0 && net / ebit > 2.5) flags.add('ebit_debt', '净债 / EBIT 偏高')
  if (cnArSpread != null && cnArSpread > (v2Rules.max_ar_vs_rev_spread_pct ?? 20))
    flags.add('receivables', `应收增速高于营收 ${cnArSpread}pp，核查渠道放账期或年底回款`)
  if (cnInvSpread != null && cnInvSpread > (v2Rules.max_inv_vs_rev_spread_pct ?? 15))
    flags.add('inventory', `存货增速高于营收 ${cnInvSpread}pp，核查渠道压货或跌价风险`)
  if (
    cnCipToPpe != null &&
    cnCipYoy != null &&
    cnCipToPpe > (v2Rules.max_cip_to_ppe_warn_pct ?? 25) &&
    cnCipYoy > (v2Rules.max_cip_yoy_warn_pct ?? 50)
  )
    flags.add(
      'construction',
      `在建工程脉冲（占固定资产 ${cnCipToPpe}%、同比 +${cnCipYoy}%），防范重资产扩产周期陷阱`,
    )
  return {
    ...common,
    ev_b: round((mcap + net) / B),
    ebit_b: round(ebit / B),
    cfo_b: round(cfo / B),
    true_capex_b: round(capex / B),
    cas_interest_b: round(interest / B),
    cn_ytd_ebit: cnYtdEbit(symbol, income[0]),
    fcf_ex_sbc_b:
      cashTTM.has('NETCASH_OPERATE') && cashTTM.has('CONSTRUCT_LONG_ASSET') ? round(fcf / B) : null,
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
    roic_pct: round(
      median(history.filter((r) => r.ROIC != null).map((r) => num(r, 'ROIC'))) ?? num(latest, 'ROIC'),
      1,
    ),
    ...stats,
    ...antiOverfit({
      fcf_years: cnOverlap,
      payout_years: cnDivYrs,
      payout_basis: '现金分红估计，利息用费用近似，未计净缩股',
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
    fcf_to_ni_pct:
      cashTTM.has('NETCASH_OPERATE') && cashTTM.has('CONSTRUCT_LONG_ASSET') && ni > 0
        ? round((fcf / ni) * 100, 1)
        : null,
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
  const flags = riskList()
  if (fxToHkd !== 1) flags.add('hk_fx', `港股财报原币种 ${rawCurr}，按汇率 ${round(fxToHkd, 4)} 折算 HKD`)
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
  const isFin = routing(meta).is_financial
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
  const previousFY = rows.find((r) => dateOf(r) === lastYear(dateOf(annual)))
  const previousYtd = prior && ordered.find((r) => dateOf(r) === lastYear(dateOf(prior)))
  const previousTTM = (read: (r: Statement) => number | null) => {
    if (!previousFY || latest !== recent) return null
    if (
      interim &&
      (!prior ||
        !previousYtd ||
        (prior.START_DATE &&
          previousYtd.START_DATE &&
          lastYear(String(prior.START_DATE).slice(0, 10)) !== String(previousYtd.START_DATE).slice(0, 10)))
    )
      return null
    const parts = interim ? [previousFY, prior!, previousYtd!] : [previousFY]
    if (!parts.every((r) => currency(r) === rawCurr && read(r) != null)) return null
    return parts.reduce((sum, r, i) => sum + (i === 2 ? -1 : 1) * read(r)!, 0)
  }
  const prevRev = previousTTM(sales)
  const prevOp = previousTTM((r) => metric(r, 'OPERATE_PROFIT'))
  const hkRecentYoy = prevRev && prevRev > 0 && rev > 0 ? round((rev / fxToHkd / prevRev - 1) * 100, 1) : null
  const hkOpmTrend =
    prevRev && prevRev > 0 && prevOp != null && trailingOperating != null && margin != null
      ? round(margin - (prevOp / prevRev) * 100, 1)
      : null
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
    roic_pct: isFin ? null : (roic ?? roe),
    roe_pct: roe,
    rev_cagr_pct: cagr(revSeries),
    ...stats,
    ...antiOverfit({
      ...routing(meta),
      statement_currency: rawCurr,
      income_period: dateOf(latest),
      data_gaps: latest !== recent ? ['中期无法配对，暂列最近年报'] : [],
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
    red_flags: flags.messages,
    financial_risks: flags.risks,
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

export function screen(s: Snapshot, opts?: { strict?: boolean; asOf?: string }) {
  const us = s.market === 'US',
    p = policy.stage0_quality_screen,
    q = policy.stage1_forensic_rules,
    c = us ? p.us : p.cn
  const strict = opts?.strict ?? q.strict_forensic_veto ?? true
  const floor = us ? p.us.min_market_cap_usd_b : p.cn.min_market_cap_cny_b
  const isFin = 'is_financial' in s && !!s.is_financial
  const fail_reasons: string[] = []
  const checks = riskList()
  const warnings = checks.messages
  for (const [i, message] of s.red_flags.entries())
    checks.add(s.financial_risks?.[i]?.code ?? 'financial_' + i, message)
  const gaps = [...(s.data_gaps || [])]
  if (opts?.asOf && !s.quick_only) {
    const age = days(opts.asOf, s.report_end)
    if (!Number.isFinite(age) || age < 0 || age > 185) gaps.push('财报期末无效或超过 185 天')
  }
  if (!s.quick_only && !isFin) {
    if (s.fcf_to_ni_pct == null) gaps.push('TTM 现金转化不可用')
    if (s.cum_fcf_to_ni_pct == null) gaps.push('连续五年现金转化不可用，完整年度 ' + (s.fcf_years ?? 0))
    if (s.shareholder_payout_pct == null) checks.add('payout_missing', '连续三年分配资料不足，留存折价处理')
    else if (s.shareholder_payout_pct < 50)
      checks.add(
        'payout',
        s.shareholder_payout_pct < 0
          ? '股东净返还为负，核查净发行'
          : '近三年现金分配率低于 50%，需核查留存效率',
      )
    if (s.recent_rev_yoy_pct == null || s.opm_trend_pp == null)
      checks.add('comparison', '缺少可比同期滚动营收或利润率')
  }
  if (isFin && !s.quick_only) {
    if (s.equity_b <= 0 || s.roe_pct == null) gaps.push('金融普通股权益或 ROE 无效')
    if (s.financial_review) checks.add('capital', s.financial_review)
    if (s.latest_fy_roe_pct != null && s.roe_pct != null && s.latest_fy_roe_pct < s.roe_pct - 1.5)
      checks.add('roe', '最近财年 ROE 低于常态超过 1.5 个百分点')
  }
  const pushRule = (code: string, msg: string, veto: boolean) =>
    veto ? fail_reasons.push(msg) : checks.add(code, msg)

  for (const msg of new Set(gaps)) pushRule('gap_' + checks.risks.length, '资料待核 · ' + msg, strict)
  if (!s.quick_only && s.mkt_cap_b < floor) fail_reasons.push(`市值低于 ${floor}B`)
  if ((isFin || (s.roic_pct ?? -1) < c.min_5y_roic_pct) && (s.roe_pct ?? -1) < c.min_5y_roe_fin_pct)
    fail_reasons.push('ROIC 与 ROE 均未达标')
  if (s.pos_ni_years < c.min_positive_ni_years) fail_reasons.push('近五年盈利年数不足')
  if (!s.quick_only && (!s.pe || s.pe < 0)) fail_reasons.push('TTM 净利润非正')
  else if (!s.quick_only && s.pe && s.pe > c.max_pe_extreme_cap) fail_reasons.push('PE 超过极值上限')
  if (
    !isFin &&
    ((us && 'broad_nd_ebitda' in s ? s.broad_nd_ebitda : s.nd_ebitda) ?? 0) > q.max_net_debt_to_ebitda
  )
    fail_reasons.push('净债 / EBITDA 偏高')

  if (!isFin && s.fcf_to_ni_pct != null && s.fcf_to_ni_pct < q.min_5y_fcf_to_ni_pct)
    pushRule('cash', `真实 FCF / 净利偏低 (${s.fcf_to_ni_pct}% < ${q.min_5y_fcf_to_ni_pct}%)`, strict)
  const minCumFcf = q.min_cum_fcf_to_ni_pct ?? 75
  if (!isFin && s.cum_fcf_to_ni_pct != null && s.cum_fcf_to_ni_pct < minCumFcf)
    pushRule(
      'cum_cash',
      `近五年累计 FCF / 净利偏低 (${s.cum_fcf_to_ni_pct}% < ${minCumFcf}%)，防范重资产/单年粉饰`,
      strict,
    )
  if (!isFin && s.int_cov != null && s.int_cov < q.min_interest_coverage)
    pushRule('interest', `利息覆盖倍数偏低 (${s.int_cov}x < ${q.min_interest_coverage}x)`, strict)
  if (us && 'sbc_pct' in s && s.sbc_pct != null && s.sbc_pct > (q.max_sbc_to_rev_veto_pct ?? 8))
    pushRule('sbc', `SBC 占营收过高 (${s.sbc_pct}% > ${q.max_sbc_to_rev_veto_pct ?? 8}%)`, strict)
  if (
    !us &&
    !isFin &&
    s.goodwill_to_equity_pct != null &&
    s.goodwill_to_equity_pct > (q.max_cn_goodwill_to_equity_pct ?? 35)
  )
    pushRule(
      'goodwill',
      `商誉占净资产过高 (${s.goodwill_to_equity_pct}% > ${q.max_cn_goodwill_to_equity_pct ?? 35}%)`,
      strict,
    )
  if (!isFin && s.is_peak_cycle && (q.veto_peak_cycle ?? true)) {
    if (s.cyclical_industry !== false) pushRule('peak', '疑似周期高点，禁止外推峰值盈利', strict)
    else checks.add('structure', '利润率显著高于历史，需验证结构性改善是否可持续')
  }

  // Anti-overfitting v2: marginal deceleration & forward deterioration warnings
  const decel =
    s.recent_rev_yoy_pct != null &&
    s.rev_cagr_pct != null &&
    s.rev_cagr_pct >= 8 &&
    s.recent_rev_yoy_pct < s.rev_cagr_pct * 0.4
  if (decel)
    checks.add(
      'deceleration',
      `营收显著失速（TTM 同比 ${s.recent_rev_yoy_pct}% 远低于历史 CAGR ${s.rev_cagr_pct}%），防范后视镜过拟合`,
    )
  const marginSlide = s.opm_trend_pp != null && s.opm_trend_pp <= -2.5
  if (marginSlide)
    checks.add('margin', `盈利能力边际下滑（EBIT 率同比 ${s.opm_trend_pp}pp），核查经营下行情景`)
  const fwdDrop = s.forward_eps_vs_ttm_pct != null && s.forward_eps_vs_ttm_pct <= -15
  if (fwdDrop)
    checks.add(
      'eps',
      `前瞻 EPS 低于过去盈利（相对 TTM ${s.forward_eps_vs_ttm_pct}%），需核对预测期、税率与股数`,
    )

  if (us && s.forward_checked_at && s.forward_eps_vs_ttm_pct == null)
    checks.add('eps_missing', '前瞻 EPS 无法核验')
  const payoutBonus = s.shareholder_payout_pct != null && s.shareholder_payout_pct >= 60 ? 3 : 0
  const score =
    Math.min(s.roic_pct ?? s.roe_pct ?? 0, 32) * 0.45 +
    (isFin ? 0 : clamp(s.fcf_to_ni_pct ?? 0, 0, 100) * 0.05) +
    payoutBonus -
    warnings.length * 3.5 -
    (!isFin && s.is_peak_cycle ? 18 : 0) -
    (decel ? 6 : 0) -
    (marginSlide ? 5 : 0) -
    (fwdDrop ? 10 : 0)
  return {
    ...s,
    data_gaps: [...new Set(gaps)],
    screen_risks: checks.risks,
    passed: !fail_reasons.length,
    fail_reasons,
    warnings,
    triage_score: round(score, 1),
  }
}
