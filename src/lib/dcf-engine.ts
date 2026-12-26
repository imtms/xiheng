import { solveBisection } from './bisection.js'
import { z } from 'zod'

export const dcfScenarioIdSchema = z.enum(['bear', 'base', 'bull'])
export type DcfScenarioId = z.infer<typeof dcfScenarioIdSchema>

export const leaseAccountingModeSchema = z.enum(['cash_rent_in_ebit', 'capitalized_ifrs16'])
export type LeaseAccountingMode = z.infer<typeof leaseAccountingModeSchema>

export const minorityMethodSchema = z.enum(['economic_ev_share', 'market_value', 'book_value', 'none'])
export type MinorityMethod = z.infer<typeof minorityMethodSchema>

const dcfNamedProvisionSchema = z.object({
  label: z.string(),
  amount: z.number(),
  note: z.string(),
})

const dcfNonOpInvestmentSchema = z.object({
  label: z.string(),
  grossValue: z.number(),
  haircutPct: z.number(),
  note: z.string(),
})

const dcfConvertibleBondSchema = z.object({
  label: z.string(),
  faceValueInUnit: z.number(),
  conversionPriceTrading: z.number(),
  incrementalShares: z.number(),
  note: z.string(),
})

// Compact, flat scenario schema (~3x smaller grammar & ~4x fewer tokens than 30 nested year objects)
const dcfScenarioInputSchema = z.object({
  id: dcfScenarioIdSchema,
  label: z.string(),
  probability: z.number(),
  note: z.string(),
  // Bottom-up WACC (decimal, e.g. 0.042 = 4.2%)
  riskFreeRate: z.number(),
  beta: z.number(),
  equityRiskPremium: z.number(),
  costOfDebtPreTax: z.number(),
  debtWeight: z.number(),
  taxShieldRate: z.number(),
  waccNote: z.string(),
  // ROIC-constrained terminal value (decimal)
  perpetualGrowth: z.number(),
  ronic: z.number(),
  terminalNote: z.string(),
  // Optional stub period (set stubFractionOfYear = 0 if starting from full-year BS)
  stubLabel: z.string(),
  stubFractionOfYear: z.number(),
  stubRevenue: z.number(),
  stubEbit: z.number(),
  stubCapex: z.number(),
  // 10-year explicit drivers (exact 10 numbers each)
  firstFiscalYear: z.number(),
  revenues10Y: z.array(z.number()),
  ebitMargins10Y: z.array(z.number()),
  capexPctRevs10Y: z.array(z.number()),
  taxRate: z.number(),
  daPctRev: z.number(),
  deltaNwcPctDeltaRev: z.number(),
  extraReinvestmentPctRev: z.number(),
})

const dcfBridgeInputSchema = z.object({
  balanceSheetDate: z.string(),
  baseYearRevenue: z.number(),
  unrestrictedCashAndStInv: z.number(),
  restrictedCashExcluded: z.number(),
  minOperatingCash: z.number(),
  cashRecognitionPct: z.number(),
  cashNote: z.string(),
  totalDebt: z.number(),
  leaseAccountingMode: leaseAccountingModeSchema,
  operatingLeaseDebt: z.number(),
  debtNote: z.string(),
  debtLikeProvisions: z.array(dcfNamedProvisionSchema),
  nonOperatingInvestments: z.array(dcfNonOpInvestmentSchema),
  minorityMethod: minorityMethodSchema,
  minorityAmount: z.number(),
  minorityProfitSharePct: z.number().nullable(),
  minorityNote: z.string(),
  declaredExDividendCash: z.number(),
  postBsBuybackCash: z.number(),
  postBsNote: z.string(),
  basicShares: z.number(),
  rsuOptionDilutionShares: z.number(),
  shareUnitScale: z.number(),
  shareUnitLabel: z.string(),
  convertibleBonds: z.array(dcfConvertibleBondSchema),
  sharesNote: z.string(),
})

export const dcfModelInputSchema = z.object({
  applicable: z.boolean(),
  notApplicableReason: z.string().nullable(),
  reportingCurrency: z.string(),
  tradingCurrency: z.string(),
  fxRateToTrading: z.number(),
  fxNote: z.string(),
  unitScale: z.number(),
  unitLabel: z.string(),
  methodologyNote: z.string(),
  bridge: dcfBridgeInputSchema.nullable(),
  scenarios: z.array(dcfScenarioInputSchema),
  sourceUrls: z.array(z.string()),
  caveats: z.array(z.string()),
})

export type DcfModelInput = z.infer<typeof dcfModelInputSchema>

export interface ComputedDcfYear {
  yearIndex: number
  fiscalYear: string
  revenue: number
  yoyPct: number | null
  ebit: number
  ebitMarginPct: number
  taxRatePct: number
  nopat: number
  da: number
  capex: number
  deltaNwc: number
  extraReinvestment: number
  fcff: number
  discountPeriod: number
  discountFactor: number
  pvFcff: number
}

export interface ComputedDcfStub {
  label: string
  fractionOfYear: number
  revenue: number
  ebit: number
  nopat: number
  da: number
  capex: number
  deltaNwc: number
  extraReinvestment: number
  fcff: number
  discountPeriod: number
  pvFcff: number
}

export interface ComputedConvertibleStatus {
  label: string
  faceValueInUnit: number
  conversionPriceTrading: number
  incrementalShares: number
  status: 'converted' | 'debt'
  note: string
}

export interface ComputedBridgeBreakdown {
  enterpriseValueBs: number
  unrestrictedCash: number
  restrictedCashExcluded: number
  cashRecognitionPct: number
  recognizedCash: number
  minOperatingCash: number
  totalDebt: number
  convertedDebtRemoved: number
  leaseAccountingMode: LeaseAccountingMode
  operatingLeaseDebt: number
  provisionsTotal: number
  debtLikeProvisions: Array<{ label: string; amount: number; note: string }>
  nonOpInvestmentsNet: number
  nonOperatingInvestments: Array<{
    label: string
    grossValue: number
    haircutPct: number
    netValue: number
    note: string
  }>
  minorityInterestAmount: number
  minorityInterestMethod: MinorityMethod
  minorityProfitSharePct: number | null
  minorityInterestNote: string
  postBsDividends: number
  postBsBuybacks: number
  postBsNote: string
  equityValueBs: number
  rollForwardYears: number
  rollForwardRatePct: number
  equityValueValuationDate: number
  baseDilutedShares: number
  convertibleIncrementalShares: number
  effectiveDilutedShares: number
  shareUnitScale: number
  shareUnitLabel: string
  convertibles: ComputedConvertibleStatus[]
  intrinsicValuePerShareReporting: number
  intrinsicValuePerShareTrading: number
}

export interface ComputedDcfScenario {
  id: DcfScenarioId
  label: string
  probability: number
  note: string
  wacc: {
    riskFreeRatePct: number
    beta: number
    erpPct: number
    costOfEquityPct: number
    costOfDebtPreTaxPct: number
    costOfDebtAfterTaxPct: number
    debtWeightPct: number
    equityWeightPct: number
    taxShieldRatePct: number
    waccPct: number
    note: string
  }
  terminal: {
    perpetualGrowthPct: number
    ronicPct: number
    reinvestmentRatePct: number
    nopatYear11: number
    tvRoic: number
    pvTvRoic: number
    tvGordon: number
    gordonDiffPct: number | null
    tvShareOfEvPct: number | null
    impliedExitEvEbit: number | null
    impliedExitEvEbitda: number | null
    note: string
  }
  stub: ComputedDcfStub | null
  years: ComputedDcfYear[]
  pvExplicitFcff: number
  enterpriseValueBs: number
  bridge: ComputedBridgeBreakdown
  intrinsicValuePerShare: number
  upsidePct: number | null
}

export interface DcfSensitivityCell {
  waccPct: number
  growthPct: number
  valuePerShare: number | null
  upsidePct: number | null
  isBase: boolean
}

export interface StrictDcfResult {
  applicable: boolean
  notApplicableReason: string | null
  valuationDate: string
  balanceSheetDate: string | null
  rollForwardYears: number
  reportingCurrency: string
  tradingCurrency: string
  fxRateToTrading: number
  fxNote: string
  unitScale: number
  unitLabel: string
  methodologyNote: string
  expectedValue: number | null
  upsidePct: number | null
  marginOfSafetyPct: number | null
  scenarios: ComputedDcfScenario[]
  reverseDcf: {
    marketPrice: number | null
    impliedIrrPct: number | null
    impliedTerminalGrowthPct: number | null
    implied10yRevCagrPct: number | null
    summary: string
  } | null
  sensitivity: {
    waccStepsPct: number[]
    growthStepsPct: number[]
    rows: DcfSensitivityCell[][]
  } | null
  auditWarnings: string[]
  sourceUrls: string[]
}

const round = (value: number, digits = 2) => {
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const normalizeSeries10 = (values: number[], fallback: number): number[] => {
  const cleaned = values.filter((v) => Number.isFinite(v))
  if (cleaned.length === 0) return Array.from({ length: 10 }, () => fallback)
  const out = cleaned.slice(0, 10)
  while (out.length < 10) out.push(out[out.length - 1])
  return out
}

const computeRollForwardYears = (balanceSheetDate: string, valuationDate: string) => {
  const bsTime = Date.parse(balanceSheetDate)
  const valTime = Date.parse(valuationDate)
  if (!Number.isFinite(bsTime) || !Number.isFinite(valTime)) return 0
  const years = (valTime - bsTime) / (365.25 * 86_400_000)
  return round(clamp(years, 0, 1), 4)
}

interface ScenarioCoreMetrics {
  stub: ComputedDcfStub | null
  years: ComputedDcfYear[]
  pvExplicitFcff: number
  nopatYear11: number
  reinvestmentRate: number
  tvRoic: number
  pvTvRoic: number
  tvGordon: number
  gordonDiffPct: number | null
  enterpriseValueBs: number
  tvShareOfEvPct: number | null
  impliedExitEvEbit: number | null
  impliedExitEvEbitda: number | null
  bridge: ComputedBridgeBreakdown
  intrinsicValuePerShare: number
}

const evaluateScenarioAtRates = (
  scenario: z.infer<typeof dcfScenarioInputSchema>,
  bridge: z.infer<typeof dcfBridgeInputSchema>,
  wacc: number,
  ke: number,
  g: number,
  ronic: number,
  rollForwardYears: number,
  unitScale: number,
  fxRateToTrading: number,
): ScenarioCoreMetrics => {
  const taxRate = clamp(scenario.taxRate, 0, 0.6)
  const daPct = Math.max(0, scenario.daPctRev)
  const extraPct = Math.max(0, scenario.extraReinvestmentPctRev)
  const stubFraction = scenario.stubFractionOfYear > 0 && scenario.stubFractionOfYear < 1
    ? scenario.stubFractionOfYear
    : 0

  let computedStub: ComputedDcfStub | null = null
  let pvStub = 0
  if (stubFraction > 0 && scenario.stubRevenue > 0) {
    const rev = Math.max(0, scenario.stubRevenue)
    const ebit = scenario.stubEbit
    const nopat = ebit >= 0 ? ebit * (1 - taxRate) : ebit
    const da = rev * daPct
    const capex = Math.max(0, scenario.stubCapex)
    const deltaNwc = 0
    const extra = rev * extraPct
    const fcff = nopat + da - capex - deltaNwc - extra
    const discountPeriod = stubFraction / 2
    const pvFcff = fcff / Math.pow(1 + wacc, discountPeriod)
    pvStub = pvFcff
    computedStub = {
      label: scenario.stubLabel || '残期',
      fractionOfYear: round(stubFraction, 3),
      revenue: round(rev, 2),
      ebit: round(ebit, 2),
      nopat: round(nopat, 2),
      da: round(da, 2),
      capex: round(capex, 2),
      deltaNwc: 0,
      extraReinvestment: round(extra, 2),
      fcff: round(fcff, 2),
      discountPeriod: round(discountPeriod, 3),
      pvFcff: round(pvFcff, 2),
    }
  }

  const revs = normalizeSeries10(scenario.revenues10Y, Math.max(1, bridge.baseYearRevenue))
  const margins = normalizeSeries10(scenario.ebitMargins10Y, 0.15)
  const capexPcts = normalizeSeries10(scenario.capexPctRevs10Y, daPct)
  const startYear = Number.isFinite(scenario.firstFiscalYear) && scenario.firstFiscalYear >= 2020
    ? Math.round(scenario.firstFiscalYear)
    : new Date().getFullYear() + 1

  let previousRevenue = Math.max(0, bridge.baseYearRevenue)
  let pvExplicitSum = pvStub
  const computedYears: ComputedDcfYear[] = []
  let year10Nopat = 0
  let year10Fcff = 0
  let year10Ebit = 0
  let year10Da = 0

  for (let idx = 0; idx < 10; idx += 1) {
    const yearNum = idx + 1
    const revenue = Math.max(0, revs[idx])
    const yoyPct = previousRevenue > 0 ? ((revenue / previousRevenue) - 1) * 100 : null
    const ebitMargin = clamp(margins[idx], -1, 0.95)
    const capexPct = Math.max(0, capexPcts[idx])

    const ebit = revenue * ebitMargin
    const nopat = ebit >= 0 ? ebit * (1 - taxRate) : ebit
    const da = revenue * daPct
    const capex = revenue * capexPct
    const deltaNwc = (revenue - previousRevenue) * scenario.deltaNwcPctDeltaRev
    const extraReinvestment = revenue * extraPct
    const fcff = nopat + da - capex - deltaNwc - extraReinvestment

    const discountPeriod = stubFraction + yearNum - 0.5
    const discountFactor = 1 / Math.pow(1 + wacc, discountPeriod)
    const pvFcff = fcff * discountFactor
    pvExplicitSum += pvFcff

    computedYears.push({
      yearIndex: yearNum,
      fiscalYear: `FY${startYear + idx}`,
      revenue: round(revenue, 2),
      yoyPct: yoyPct === null ? null : round(yoyPct, 2),
      ebit: round(ebit, 2),
      ebitMarginPct: round(ebitMargin * 100, 2),
      taxRatePct: round(taxRate * 100, 2),
      nopat: round(nopat, 2),
      da: round(da, 2),
      capex: round(capex, 2),
      deltaNwc: round(deltaNwc, 2),
      extraReinvestment: round(extraReinvestment, 2),
      fcff: round(fcff, 2),
      discountPeriod: round(discountPeriod, 3),
      discountFactor: round(discountFactor, 4),
      pvFcff: round(pvFcff, 2),
    })

    previousRevenue = revenue
    if (yearNum === 10) {
      year10Nopat = nopat
      year10Fcff = fcff
      year10Ebit = ebit
      year10Da = da
    }
  }

  const endExponent = stubFraction + 10
  const spread = Math.max(0.005, wacc - g)
  const reinvestmentRate = g > 0 ? clamp(g / Math.max(ronic, 0.01), 0, 0.95) : 0
  const nopatYear11 = year10Nopat * (1 + g)
  const tvRoic = Math.max(0, (nopatYear11 * (1 - reinvestmentRate)) / spread)
  const pvTvRoic = tvRoic / Math.pow(1 + wacc, endExponent)
  const tvGordon = Math.max(0, (year10Fcff * (1 + g)) / spread)
  const gordonDiffPct = tvRoic > 0 ? ((tvGordon - tvRoic) / tvRoic) * 100 : null

  const enterpriseValueBs = pvExplicitSum + pvTvRoic
  const tvShareOfEvPct = enterpriseValueBs > 0 ? (pvTvRoic / enterpriseValueBs) * 100 : null
  const impliedExitEvEbit = year10Ebit > 0 ? tvRoic / year10Ebit : null
  const impliedExitEvEbitda = (year10Ebit + year10Da) > 0 ? tvRoic / (year10Ebit + year10Da) : null

  // EV-to-Equity Bridge
  const unrestrictedCash = Math.max(0, bridge.unrestrictedCashAndStInv)
  const restrictedCashExcluded = Math.max(0, bridge.restrictedCashExcluded)
  const cashRecognitionPct = clamp(bridge.cashRecognitionPct, 0.2, 1.0)
  const recognizedCash = unrestrictedCash * cashRecognitionPct
  const minOperatingCash = Math.max(0, bridge.minOperatingCash)
  const totalDebt = Math.max(0, bridge.totalDebt)
  const operatingLeaseDebt = bridge.leaseAccountingMode === 'capitalized_ifrs16'
    ? Math.max(0, bridge.operatingLeaseDebt)
    : 0
  const debtLikeProvisions = bridge.debtLikeProvisions.map((item) => ({
    label: item.label,
    amount: Math.max(0, item.amount),
    note: item.note,
  }))
  const provisionsTotal = debtLikeProvisions.reduce((sum, item) => sum + item.amount, 0)
  const nonOperatingInvestments = bridge.nonOperatingInvestments.map((item) => {
    const gross = Math.max(0, item.grossValue)
    const haircut = clamp(item.haircutPct, 0, 0.95)
    return {
      label: item.label,
      grossValue: round(gross, 2),
      haircutPct: round(haircut * 100, 1),
      netValue: round(gross * (1 - haircut), 2),
      note: item.note,
    }
  })
  const nonOpInvestmentsNet = nonOperatingInvestments.reduce((sum, item) => sum + item.netValue, 0)
  const minorityInterestAmount = bridge.minorityMethod === 'none'
    ? 0
    : Math.max(0, bridge.minorityAmount)
  const postBsDividends = Math.max(0, bridge.declaredExDividendCash)
  const postBsBuybacks = Math.max(0, bridge.postBsBuybackCash)

  const baseDilutedShares = Math.max(
    1e-9,
    Math.max(0, bridge.basicShares) + Math.max(0, bridge.rsuOptionDilutionShares),
  )
  const shareUnitScale = Math.max(1, bridge.shareUnitScale)
  const rollFactor = Math.pow(1 + Math.max(0, ke), rollForwardYears)

  const computeEquityWithDebtRemoved = (debtRemoved: number) =>
    enterpriseValueBs
    + recognizedCash
    - minOperatingCash
    - Math.max(0, totalDebt - debtRemoved)
    - operatingLeaseDebt
    - provisionsTotal
    + nonOpInvestmentsNet
    - minorityInterestAmount
    - postBsDividends
    - postBsBuybacks

  const prelimEquityValDate = computeEquityWithDebtRemoved(0) * rollFactor
  const prelimPerShareTrading = (prelimEquityValDate * unitScale * fxRateToTrading) / (baseDilutedShares * shareUnitScale)

  let convertedDebtRemoved = 0
  let convertibleIncrementalShares = 0
  const convertibles: ComputedConvertibleStatus[] = bridge.convertibleBonds.map((cb) => {
    const face = Math.max(0, cb.faceValueInUnit)
    const strike = Math.max(0, cb.conversionPriceTrading)
    const incShares = Math.max(0, cb.incrementalShares)
    const isItm = strike > 0 && prelimPerShareTrading > strike
    if (isItm) {
      convertedDebtRemoved += face
      convertibleIncrementalShares += incShares
    }
    return {
      label: cb.label,
      faceValueInUnit: round(face, 2),
      conversionPriceTrading: round(strike, 2),
      incrementalShares: round(incShares, 4),
      status: isItm ? 'converted' : 'debt',
      note: cb.note,
    }
  })

  const equityValueBs = computeEquityWithDebtRemoved(convertedDebtRemoved)
  const equityValueValuationDate = equityValueBs * rollFactor
  const effectiveDilutedShares = baseDilutedShares + convertibleIncrementalShares
  const intrinsicValuePerShareReporting = Math.max(
    0,
    (equityValueValuationDate * unitScale) / (effectiveDilutedShares * shareUnitScale),
  )
  const intrinsicValuePerShareTrading = Math.max(0, intrinsicValuePerShareReporting * fxRateToTrading)

  return {
    stub: computedStub,
    years: computedYears,
    pvExplicitFcff: round(pvExplicitSum, 2),
    nopatYear11: round(nopatYear11, 2),
    reinvestmentRate,
    tvRoic: round(tvRoic, 2),
    pvTvRoic: round(pvTvRoic, 2),
    tvGordon: round(tvGordon, 2),
    gordonDiffPct: gordonDiffPct === null ? null : round(gordonDiffPct, 1),
    enterpriseValueBs: round(enterpriseValueBs, 2),
    tvShareOfEvPct: tvShareOfEvPct === null ? null : round(tvShareOfEvPct, 1),
    impliedExitEvEbit: impliedExitEvEbit === null ? null : round(impliedExitEvEbit, 1),
    impliedExitEvEbitda: impliedExitEvEbitda === null ? null : round(impliedExitEvEbitda, 1),
    bridge: {
      enterpriseValueBs: round(enterpriseValueBs, 2),
      unrestrictedCash: round(unrestrictedCash, 2),
      restrictedCashExcluded: round(restrictedCashExcluded, 2),
      cashRecognitionPct: round(cashRecognitionPct * 100, 1),
      recognizedCash: round(recognizedCash, 2),
      minOperatingCash: round(minOperatingCash, 2),
      totalDebt: round(totalDebt, 2),
      convertedDebtRemoved: round(convertedDebtRemoved, 2),
      leaseAccountingMode: bridge.leaseAccountingMode,
      operatingLeaseDebt: round(operatingLeaseDebt, 2),
      provisionsTotal: round(provisionsTotal, 2),
      debtLikeProvisions: debtLikeProvisions.map((p) => ({ ...p, amount: round(p.amount, 2) })),
      nonOpInvestmentsNet: round(nonOpInvestmentsNet, 2),
      nonOperatingInvestments,
      minorityInterestAmount: round(minorityInterestAmount, 2),
      minorityInterestMethod: bridge.minorityMethod,
      minorityProfitSharePct: bridge.minorityProfitSharePct === null
        ? null
        : round(bridge.minorityProfitSharePct * 100, 1),
      minorityInterestNote: bridge.minorityNote,
      postBsDividends: round(postBsDividends, 2),
      postBsBuybacks: round(postBsBuybacks, 2),
      postBsNote: bridge.postBsNote,
      equityValueBs: round(equityValueBs, 2),
      rollForwardYears: round(rollForwardYears, 3),
      rollForwardRatePct: round(ke * 100, 2),
      equityValueValuationDate: round(equityValueValuationDate, 2),
      baseDilutedShares: round(baseDilutedShares, 4),
      convertibleIncrementalShares: round(convertibleIncrementalShares, 4),
      effectiveDilutedShares: round(effectiveDilutedShares, 4),
      shareUnitScale,
      shareUnitLabel: bridge.shareUnitLabel,
      convertibles,
      intrinsicValuePerShareReporting: round(intrinsicValuePerShareReporting, 2),
      intrinsicValuePerShareTrading: round(intrinsicValuePerShareTrading, 2),
    },
    intrinsicValuePerShare: round(intrinsicValuePerShareTrading, 2),
  }
}

export const computeStrictDcf = (
  input: DcfModelInput,
  marketPrice: number,
  valuationDate: string,
  allowedSourceUrls?: Set<string>,
): StrictDcfResult => {
  const canonical = (value: string) => {
    try {
      const parsed = new URL(value)
      parsed.hash = ''
      return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '')
    } catch {
      return ''
    }
  }
  const sourceUrls = allowedSourceUrls
    ? (() => {
        const byCanonical = new Map<string, string>()
        for (const url of allowedSourceUrls) {
          const key = canonical(url)
          if (key) byCanonical.set(key, url)
        }
        return [...new Set(input.sourceUrls
          .map((url) => byCanonical.get(canonical(url)))
          .filter((url): url is string => Boolean(url)))]
      })()
    : [...new Set(input.sourceUrls)]

  const reportingCurrency = input.reportingCurrency.trim().toUpperCase() || 'USD'
  const tradingCurrency = input.tradingCurrency.trim().toUpperCase() || reportingCurrency
  const fxRateToTrading = reportingCurrency === tradingCurrency
    ? 1
    : input.fxRateToTrading > 0 && Number.isFinite(input.fxRateToTrading)
      ? input.fxRateToTrading
      : 1
  const unitScale = input.unitScale > 0 && Number.isFinite(input.unitScale) ? input.unitScale : 1_000_000

  if (!input.applicable || !input.bridge || input.scenarios.length === 0) {
    return {
      applicable: false,
      notApplicableReason: input.notApplicableReason || '该行业或标的现金流结构不适用标准 Unlevered FCFF DCF，已采用情景估值作为主要参考。',
      valuationDate,
      balanceSheetDate: input.bridge?.balanceSheetDate ?? null,
      rollForwardYears: 0,
      reportingCurrency,
      tradingCurrency,
      fxRateToTrading,
      fxNote: input.fxNote,
      unitScale,
      unitLabel: input.unitLabel,
      methodologyNote: input.methodologyNote,
      expectedValue: null,
      upsidePct: null,
      marginOfSafetyPct: null,
      scenarios: [],
      reverseDcf: null,
      sensitivity: null,
      auditWarnings: [],
      sourceUrls,
    }
  }

  const bridge = input.bridge
  const auditWarnings: string[] = []
  const rollForwardYears = computeRollForwardYears(bridge.balanceSheetDate, valuationDate)

  if (bridge.leaseAccountingMode === 'cash_rent_in_ebit' && bridge.operatingLeaseDebt > 0) {
    auditWarnings.push('检测到现金租金口径下传入了非零经营租赁负债，引擎已自动将其置零以防止 IFRS 16 双重扣除。')
  }
  if (bridge.cashRecognitionPct < 0.999) {
    auditWarnings.push(`现金桥接已应用 ${round(bridge.cashRecognitionPct * 100, 1)}% 的资本配置折算系数（${bridge.cashNote}）。`)
  }
  if (bridge.restrictedCashExcluded > 0) {
    auditWarnings.push(`已剔除受限现金 ${round(bridge.restrictedCashExcluded, 2)} ${input.unitLabel}，未计入可用现金。`)
  }

  const order: DcfScenarioId[] = ['bear', 'base', 'bull']
  const byId = new Map(input.scenarios.map((s) => [s.id, s]))
  const orderedInputs = order
    .map((id) => byId.get(id))
    .filter((item): item is z.infer<typeof dcfScenarioInputSchema> => Boolean(item))

  if (orderedInputs.length !== 3 || orderedInputs.some((s) => s.revenues10Y.length < 5)) {
    throw new Error('严格 FCFF DCF 缺少完整的熊/基/牛三情景预测数据。')
  }

  const rawProbTotal = orderedInputs.reduce((sum, s) => sum + Math.max(0, s.probability), 0)
  const probabilities = orderedInputs.map((s) => Math.max(0, Math.round(s.probability)))
  if (rawProbTotal <= 0) {
    probabilities[0] = 25
    probabilities[1] = 50
    probabilities[2] = 25
  } else {
    const sumRounded = probabilities.reduce((sum, p) => sum + p, 0)
    if (sumRounded !== 100) probabilities[1] = Math.max(0, probabilities[1] + (100 - sumRounded))
  }

  const hasPrice = Number.isFinite(marketPrice) && marketPrice > 0
  let baseParams: {
    input: z.infer<typeof dcfScenarioInputSchema>
    wacc: number
    ke: number
    g: number
    ronic: number
  } | null = null

  const computedScenarios: ComputedDcfScenario[] = orderedInputs.map((scenario, index) => {
    const rf = clamp(scenario.riskFreeRate, 0, 0.15)
    const beta = clamp(scenario.beta, 0.2, 3.0)
    const erp = clamp(scenario.equityRiskPremium, 0.02, 0.12)
    const kdPre = clamp(scenario.costOfDebtPreTax, 0, 0.2)
    const wd = clamp(scenario.debtWeight, 0, 0.8)
    const taxShield = clamp(scenario.taxShieldRate, 0, 0.5)
    const we = 1 - wd
    const ke = rf + beta * erp
    const kdAfter = kdPre * (1 - taxShield)
    const wacc = we * ke + wd * kdAfter

    let g = clamp(scenario.perpetualGrowth, -0.02, 0.045)
    if (g > wacc - 0.015) {
      g = Math.max(-0.02, wacc - 0.015)
      if (scenario.id === 'base') {
        auditWarnings.push(`基准情景永续增长率过高，引擎已收敛至 ${round(g * 100, 2)}% 以维持 WACC - g ≥ 1.5%。`)
      }
    }
    let ronic = clamp(scenario.ronic, 0.03, 0.6)
    if (g > 0 && ronic <= g) {
      ronic = Math.min(0.6, g + 0.03)
      if (scenario.id === 'base') {
        auditWarnings.push(`基准情景 RONIC 不高于永续增速 g，引擎已校正至 ${round(ronic * 100, 2)}%。`)
      }
    }

    const core = evaluateScenarioAtRates(
      scenario,
      bridge,
      wacc,
      ke,
      g,
      ronic,
      rollForwardYears,
      unitScale,
      fxRateToTrading,
    )

    if (scenario.id === 'base') {
      baseParams = { input: scenario, wacc, ke, g, ronic }
      if (core.gordonDiffPct !== null && Math.abs(core.gordonDiffPct) > 20) {
        auditWarnings.push(
          `终值收敛提示：基准情景 Direct Gordon 终值与 ROIC 约束终值相差 ${core.gordonDiffPct > 0 ? '+' : ''}${core.gordonDiffPct}%，第 10 年再投资率与永续再投资率（${round(core.reinvestmentRate * 100, 1)}%）存在偏离。`,
        )
      }
      if (core.tvShareOfEvPct !== null && core.tvShareOfEvPct > 80) {
        auditWarnings.push(`终值权重提示：基准情景终值现值占企业价值 ${core.tvShareOfEvPct}%，估值对 WACC 与永续增速较敏感。`)
      }
      if (core.impliedExitEvEbit !== null && core.impliedExitEvEbit > 30) {
        auditWarnings.push(`退出倍数提示：基准情景第 10 年隐含退出 EV/EBIT 为 ${core.impliedExitEvEbit}x，偏高需结合竞争格局复核。`)
      }
    }

    const upsidePct = hasPrice
      ? round(((core.intrinsicValuePerShare / marketPrice) - 1) * 100, 1)
      : null

    return {
      id: scenario.id,
      label: scenario.label || (scenario.id === 'bear' ? '熊市' : scenario.id === 'base' ? '基准' : '牛市'),
      probability: probabilities[index],
      note: scenario.note,
      wacc: {
        riskFreeRatePct: round(rf * 100, 2),
        beta: round(beta, 2),
        erpPct: round(erp * 100, 2),
        costOfEquityPct: round(ke * 100, 2),
        costOfDebtPreTaxPct: round(kdPre * 100, 2),
        costOfDebtAfterTaxPct: round(kdAfter * 100, 2),
        debtWeightPct: round(wd * 100, 1),
        equityWeightPct: round(we * 100, 1),
        taxShieldRatePct: round(taxShield * 100, 1),
        waccPct: round(wacc * 100, 2),
        note: scenario.waccNote,
      },
      terminal: {
        perpetualGrowthPct: round(g * 100, 2),
        ronicPct: round(ronic * 100, 1),
        reinvestmentRatePct: round(core.reinvestmentRate * 100, 1),
        nopatYear11: core.nopatYear11,
        tvRoic: core.tvRoic,
        pvTvRoic: core.pvTvRoic,
        tvGordon: core.tvGordon,
        gordonDiffPct: core.gordonDiffPct,
        tvShareOfEvPct: core.tvShareOfEvPct,
        impliedExitEvEbit: core.impliedExitEvEbit,
        impliedExitEvEbitda: core.impliedExitEvEbitda,
        note: scenario.terminalNote,
      },
      stub: core.stub,
      years: core.years,
      pvExplicitFcff: core.pvExplicitFcff,
      enterpriseValueBs: core.enterpriseValueBs,
      bridge: core.bridge,
      intrinsicValuePerShare: core.intrinsicValuePerShare,
      upsidePct,
    }
  })

  const expectedValue = round(
    computedScenarios.reduce((sum, s) => sum + s.intrinsicValuePerShare * (s.probability / 100), 0),
    2,
  )
  const upsidePct = hasPrice ? round(((expectedValue / marketPrice) - 1) * 100, 1) : null
  const marginOfSafetyPct = hasPrice && expectedValue > 0
    ? round(((expectedValue - marketPrice) / expectedValue) * 100, 1)
    : null

  let reverseDcf: StrictDcfResult['reverseDcf'] = null
  let sensitivity: StrictDcfResult['sensitivity'] = null

  if (baseParams) {
    const bp = baseParams as {
      input: z.infer<typeof dcfScenarioInputSchema>
      wacc: number
      ke: number
      g: number
      ronic: number
    }
    if (hasPrice) {
      const irrMin = Math.max(bp.g + 0.005, 0.01)
      const irrMax = 0.45
      const impliedIrr = solveBisection(
        (r) => evaluateScenarioAtRates(bp.input, bridge, r, r, bp.g, bp.ronic, rollForwardYears, unitScale, fxRateToTrading).intrinsicValuePerShare,
        marketPrice,
        irrMin,
        irrMax,
        false,
      )
      const gMin = -0.03
      const gMax = Math.max(-0.02, bp.wacc - 0.008)
      const impliedG = gMax > gMin
        ? solveBisection(
            (gTrial) => evaluateScenarioAtRates(bp.input, bridge, bp.wacc, bp.ke, gTrial, Math.max(bp.ronic, gTrial + 0.02), rollForwardYears, unitScale, fxRateToTrading).intrinsicValuePerShare,
            marketPrice,
            gMin,
            gMax,
            true,
          )
        : null

      const revGMin = -0.2
      const revGMax = 0.45
      const evalRevCagr = (gRev: number) =>
        evaluateScenarioAtRates(
          {
            ...bp.input,
            revenues10Y: Array.from(
              { length: 10 },
              (_, idx) => Math.max(1e-6, bridge.baseYearRevenue) * Math.pow(1 + gRev, idx + 1),
            ),
          },
          bridge,
          bp.wacc,
          bp.ke,
          bp.g,
          bp.ronic,
          rollForwardYears,
          unitScale,
          fxRateToTrading,
        ).intrinsicValuePerShare
      const impliedRevCagr =
        bridge.baseYearRevenue > 0 && evalRevCagr(revGMax) > evalRevCagr(revGMin)
          ? solveBisection(evalRevCagr, marketPrice, revGMin, revGMax, true)
          : null

      const irrText = impliedIrr !== null ? `${round(impliedIrr * 100, 2)}%` : '超出常规求解区间'
      const gText = impliedG !== null ? `${round(impliedG * 100, 2)}%` : '基准 WACC 下无法仅靠永续增速解释'
      const revText = impliedRevCagr !== null ? `${round(impliedRevCagr * 100, 1)}%` : '超出常规求解区间'
      reverseDcf = {
        marketPrice: round(marketPrice, 2),
        impliedIrrPct: impliedIrr !== null ? round(impliedIrr * 100, 2) : null,
        impliedTerminalGrowthPct: impliedG !== null ? round(impliedG * 100, 2) : null,
        implied10yRevCagrPct: impliedRevCagr !== null ? round(impliedRevCagr * 100, 1) : null,
        summary: `按基准现金流路径反推，当前市价隐含年化折现回报率（IRR）约 ${irrText}；在基准 WACC（${round(bp.wacc * 100, 2)}%）下隐含十年营收复合增速约 ${revText}，隐含永续增速为 ${gText}。`,
      }
    }

    const waccOffsets = [-0.01, -0.005, 0, 0.005, 0.01]
    const gOffsets = [-0.01, -0.005, 0, 0.005, 0.01]
    const waccSteps = waccOffsets.map((d) => bp.wacc + d)
    const growthSteps = gOffsets.map((d) => bp.g + d)

    const rows: DcfSensitivityCell[][] = waccSteps.map((wTrial, wi) =>
      growthSteps.map((gTrial, gi) => {
        const isBase = wi === 2 && gi === 2
        if (wTrial <= gTrial + 0.01 || wTrial <= 0.02) {
          return {
            waccPct: round(wTrial * 100, 2),
            growthPct: round(gTrial * 100, 2),
            valuePerShare: null,
            upsidePct: null,
            isBase,
          }
        }
        const keTrial = Math.max(0.02, bp.ke + (wTrial - bp.wacc))
        const ronicTrial = gTrial > 0 ? Math.max(bp.ronic, gTrial + 0.02) : bp.ronic
        const res = evaluateScenarioAtRates(
          bp.input,
          bridge,
          wTrial,
          keTrial,
          gTrial,
          ronicTrial,
          rollForwardYears,
          unitScale,
          fxRateToTrading,
        )
        return {
          waccPct: round(wTrial * 100, 2),
          growthPct: round(gTrial * 100, 2),
          valuePerShare: res.intrinsicValuePerShare,
          upsidePct: hasPrice ? round(((res.intrinsicValuePerShare / marketPrice) - 1) * 100, 1) : null,
          isBase,
        }
      }),
    )

    sensitivity = {
      waccStepsPct: waccSteps.map((w) => round(w * 100, 2)),
      growthStepsPct: growthSteps.map((gVal) => round(gVal * 100, 2)),
      rows,
    }
  }

  return {
    applicable: true,
    notApplicableReason: null,
    valuationDate,
    balanceSheetDate: bridge.balanceSheetDate,
    rollForwardYears: round(rollForwardYears, 3),
    reportingCurrency,
    tradingCurrency,
    fxRateToTrading: round(fxRateToTrading, 4),
    fxNote: input.fxNote,
    unitScale,
    unitLabel: input.unitLabel,
    methodologyNote: input.methodologyNote,
    expectedValue,
    upsidePct,
    marginOfSafetyPct,
    scenarios: computedScenarios,
    reverseDcf,
    sensitivity,
    auditWarnings,
    sourceUrls,
  }
}
