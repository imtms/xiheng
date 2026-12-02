import { z } from 'zod'

export const dcfScenarioIdSchema = z.enum(['bear', 'base', 'bull'])
export type DcfScenarioId = z.infer<typeof dcfScenarioIdSchema>

export const leaseAccountingModeSchema = z.enum(['cash_rent_in_ebit', 'capitalized_ifrs16'])
export type LeaseAccountingMode = z.infer<typeof leaseAccountingModeSchema>

export const minorityMethodSchema = z.enum(['economic_ev_share', 'market_value', 'book_value', 'none'])
export type MinorityMethod = z.infer<typeof minorityMethodSchema>

const dcfNamedProvisionSchema = z.object({
  label: z.string().describe('项目名称，如质保准备金、诉讼准备、担保风险准备'),
  amount: z.number().describe('按财报单位计量的扣除现值（非负数）'),
  note: z.string().describe('口径与来源依据'),
})

const dcfNonOpInvestmentSchema = z.object({
  label: z.string().describe('非经营性投资名称，如联营公司/战略股权/公募持仓'),
  grossValue: z.number().describe('税前账面或最新公允市值（财报单位，非负数）'),
  haircutPct: z.number().describe('流动性/税负折价比例，例如 0.25 表示折价 25%，范围 0–0.9'),
  note: z.string().describe('估值依据与折价理由'),
})

const dcfConvertibleBondSchema = z.object({
  label: z.string().describe('可转债简称与到期年份'),
  faceValueInUnit: z.number().describe('已计入总有息债务中的面值/账面债务额（财报单位，非负数）'),
  conversionPriceTrading: z.number().describe('转股价（交易币种/股，正数）'),
  incrementalShares: z.number().describe('若全部转股新增的股数（按 shareUnitScale 计量，非负数）'),
  note: z.string().describe('条款来源说明'),
})

const dcfStubPeriodSchema = z.object({
  label: z.string().describe('残期标签，如 2026 Q4 或 2026 H2'),
  fractionOfYear: z.number().describe('占完整财年的比例，如 0.25 或 0.5；若以完整年报为起点则填 0'),
  revenue: z.number().describe('残期营业收入（财报单位）'),
  ebit: z.number().describe('残期核心经营利润 EBIT（扣除 SBC、剔除非经营收益，财报单位）'),
  taxRate: z.number().describe('残期有效经营税率（小数，如 0.21）'),
  da: z.number().describe('残期折旧与摊销（财报单位，非负数）'),
  capex: z.number().describe('残期资本开支（财报单位，非负数）'),
  deltaNwc: z.number().describe('残期营运资本净增加（正数为现金流出，负数为现金流入，财报单位）'),
  extraReinvestment: z.number().describe('残期持续性生态/并购再投入（财报单位，非负数，无则填 0）'),
})

const dcfYearInputSchema = z.object({
  yearIndex: z.number().describe('显性预测序号 1 到 10'),
  fiscalYear: z.string().describe('对应财年标签，如 FY2027 或 2027E'),
  revenue: z.number().describe('营业收入（财报单位，正数）'),
  ebitMargin: z.number().describe('核心经营利润率 EBIT Margin（扣除 SBC、剔除非经常与投资收益，小数如 0.22）'),
  taxRate: z.number().describe('有效经营税率（小数，如 0.18）'),
  daPctRev: z.number().describe('折旧与摊销占营收比例（小数，如 0.045）'),
  capexPctRev: z.number().describe('资本开支占营收比例（小数，如 0.06）'),
  deltaNwcPctDeltaRev: z.number().describe('营运资本变动占营收增量比例 ΔNWC/ΔRev（小数，负营运资本行业可为负如 -0.05）'),
  extraReinvestmentPctRev: z.number().describe('持续性生态/并购再投入占营收比例（小数，无则填 0）'),
})

const dcfWaccInputSchema = z.object({
  riskFreeRate: z.number().describe('与现金流币种一致的无风险利率（小数，如 0.042）'),
  beta: z.number().describe('去杠杆再加杠杆后的权益 Beta（如 1.05）'),
  equityRiskPremium: z.number().describe('对应市场股权风险溢价 ERP（小数，如 0.05）'),
  costOfDebtPreTax: z.number().describe('税前债务成本 Kd（小数，如 0.045）'),
  debtWeight: z.number().describe('目标资本结构债务权重 Wd = D/(D+E)（小数，0 到 0.8）'),
  taxShieldRate: z.number().describe('利息税盾税率（小数，如 0.21）'),
  note: z.string().describe('WACC 币种与核心参数来源说明'),
})

const dcfTerminalInputSchema = z.object({
  perpetualGrowth: z.number().describe('永续名义增长率 g（小数，通常 0.02–0.035，须低于当地长期名义 GDP）'),
  ronic: z.number().describe('永续期新增投入资本回报率 RONIC（小数，如 0.16；约束再投资率 g/RONIC）'),
  note: z.string().describe('永续增速与 RONIC 假设理由'),
})

const dcfScenarioInputSchema = z.object({
  id: dcfScenarioIdSchema,
  label: z.string().describe('情景中文名：熊市 / 基准 / 牛市'),
  probability: z.number().describe('情景概率百分比（三者合计 100）'),
  note: z.string().describe('该情景的核心业务与利润率驱动摘要（1-2 句）'),
  wacc: dcfWaccInputSchema,
  terminal: dcfTerminalInputSchema,
  stub: dcfStubPeriodSchema.nullable().describe('若最新资产负债表为年中财报则填写残期；否则为 null'),
  years: z.array(dcfYearInputSchema).describe('严格 10 年显性预测（yearIndex 1..10）'),
})

const dcfBridgeInputSchema = z.object({
  balanceSheetDate: z.string().describe('最新经核验资产负债表基准日 YYYY-MM-DD'),
  baseYearRevenue: z.number().describe('基准期（最近完整财年或 LTM）营业收入，用于计算第 1 年营收增量（财报单位）'),
  unrestrictedCashAndStInv: z.number().describe('非受限现金、现金等价物及高流动性短期理财/定期存款（已剔除受限现金，财报单位）'),
  restrictedCashExcluded: z.number().describe('已剔除的受限现金金额（仅作审计列示，不计入可用现金，财报单位）'),
  minOperatingCash: z.number().describe('需保留的最低营运现金垫（例如约 3%-5% 营收，无则填 0，财报单位）'),
  cashRecognitionPct: z.number().describe('超额现金认可比例（默认 1.0；对长期低效囤现企业可按 0.75-0.9 折算）'),
  cashNote: z.string().describe('现金、受限现金与资本配置折算说明'),
  totalDebt: z.number().describe('总有息债务（短期借款+一年内到期+长期借款+债券+融资租赁，不含经营租赁，财报单位）'),
  leaseAccountingMode: leaseAccountingModeSchema.describe('租赁口径：cash_rent_in_ebit 表示 EBIT 已扣现金租金且不再扣经营租赁负债；capitalized_ifrs16 表示资本化口径并在桥接中扣经营租赁负债'),
  operatingLeaseDebt: z.number().describe('经营租赁负债（仅当 leaseAccountingMode 为 capitalized_ifrs16 时扣除，否则必须为 0，财报单位）'),
  debtNote: z.string().describe('有息债务与租赁口径一致性说明'),
  debtLikeProvisions: z.array(dcfNamedProvisionSchema).describe('类债务准备金清单（如质保准备、诉讼准备、担保准备等）'),
  nonOperatingInvestments: z.array(dcfNonOpInvestmentSchema).describe('非经营性长期/战略股权投资清单（EBIT 已剔除其损益）'),
  minorityInterest: z.object({
    method: minorityMethodSchema,
    amount: z.number().describe('少数股东权益扣除值（财报单位，非负数）'),
    profitSharePct: z.number().nullable().describe('少数股东净利润占比（小数，如 0.067 表示 6.7%，无则为 null）'),
    note: z.string().describe('少数股东经济价值估算说明'),
  }),
  postBsAdjustments: z.object({
    declaredExDividendCash: z.number().describe('资产负债表日后已除权派发现金股利（财报单位，非负数）'),
    postBsBuybackCash: z.number().describe('资产负债表日后已完成并反映在最新股本中的回购耗现（财报单位，非负数）'),
    note: z.string().describe('表后分红与回购时间对齐说明'),
  }),
  dilutedShares: z.object({
    basicShares: z.number().describe('基本股数（按 shareUnitScale 计量）'),
    rsuOptionDilutionShares: z.number().describe('已授予未归属 RSU/期权摊薄股数（按 shareUnitScale 计量，非负数）'),
    shareUnitScale: z.number().describe('股数计量倍率，如 1000000（百万股）或 100000000（亿股）'),
    shareUnitLabel: z.string().describe('股数单位标签，如 百万股 或 亿股'),
    convertibleBonds: z.array(dcfConvertibleBondSchema).describe('未转股可转债清单，引擎按情景自动判定 ITM/OTM'),
    note: z.string().describe('股本与稀释项核验说明（明确 SBC 已费用化且股本含存量稀释）'),
  }),
})

export const dcfModelInputSchema = z.object({
  applicable: z.boolean().describe('是否适用严格 Unlevered FCFF DCF（银行/保险/REITs/临床前未盈利医药等应填 false）'),
  notApplicableReason: z.string().nullable().describe('若 applicable 为 false，简述不适用原因；适用则填 null'),
  reportingCurrency: z.string().describe('财报与现金流计量币种，如 USD / CNY / EUR / HKD'),
  tradingCurrency: z.string().describe('股票交易与现价币种，如 USD / HKD / CNY / EUR'),
  fxRateToTrading: z.number().describe('1 单位财报币种折合交易币种汇率（同币种填 1.0）'),
  fxNote: z.string().describe('汇率基准日与来源说明（同币种填“同币种无需换算”）'),
  unitScale: z.number().describe('财报金额计量倍率，如 1000000（百万）或 100000000（亿）'),
  unitLabel: z.string().describe('财报金额单位标签，如 百万美元、亿元人民币、百万欧元'),
  methodologyNote: z.string().describe('本次 DCF 建模的关键会计口径说明（SBC 费用化、周期归一化/特殊资产处理等）'),
  bridge: dcfBridgeInputSchema.nullable().describe('applicable 为 true 时必填；为 false 时填 null'),
  scenarios: z.array(dcfScenarioInputSchema).describe('applicable 为 true 时严格返回 bear、base、bull 三个情景；为 false 时返回空数组'),
  sourceUrls: z.array(z.string()).describe('本次 web search 实际打开的财报/IR/行情 URL'),
  caveats: z.array(z.string()).describe('DCF 模型待核验事项或数据局限'),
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
  const stubFraction = scenario.stub && scenario.stub.fractionOfYear > 0 && scenario.stub.fractionOfYear < 1
    ? scenario.stub.fractionOfYear
    : 0

  let computedStub: ComputedDcfStub | null = null
  let pvStub = 0
  if (scenario.stub && stubFraction > 0) {
    const tax = clamp(scenario.stub.taxRate, 0, 0.6)
    const nopat = scenario.stub.ebit * (1 - tax)
    const da = Math.max(0, scenario.stub.da)
    const capex = Math.max(0, scenario.stub.capex)
    const extra = Math.max(0, scenario.stub.extraReinvestment)
    const fcff = nopat + da - capex - scenario.stub.deltaNwc - extra
    const discountPeriod = stubFraction / 2
    const pvFcff = fcff / Math.pow(1 + wacc, discountPeriod)
    pvStub = pvFcff
    computedStub = {
      label: scenario.stub.label,
      fractionOfYear: round(stubFraction, 3),
      revenue: round(scenario.stub.revenue, 2),
      ebit: round(scenario.stub.ebit, 2),
      nopat: round(nopat, 2),
      da: round(da, 2),
      capex: round(capex, 2),
      deltaNwc: round(scenario.stub.deltaNwc, 2),
      extraReinvestment: round(extra, 2),
      fcff: round(fcff, 2),
      discountPeriod: round(discountPeriod, 3),
      pvFcff: round(pvFcff, 2),
    }
  }

  const orderedYears = [...scenario.years].sort((a, b) => a.yearIndex - b.yearIndex).slice(0, 10)
  let previousRevenue = Math.max(0, bridge.baseYearRevenue)
  let pvExplicitSum = pvStub
  const computedYears: ComputedDcfYear[] = []
  let year10Nopat = 0
  let year10Fcff = 0
  let year10Ebit = 0
  let year10Da = 0

  orderedYears.forEach((year, idx) => {
    const yearNum = idx + 1
    const revenue = Math.max(0, year.revenue)
    const yoyPct = previousRevenue > 0 ? ((revenue / previousRevenue) - 1) * 100 : null
    const ebitMargin = clamp(year.ebitMargin, -1, 0.95)
    const taxRate = clamp(year.taxRate, 0, 0.6)
    const daPct = Math.max(0, year.daPctRev)
    const capexPct = Math.max(0, year.capexPctRev)
    const extraPct = Math.max(0, year.extraReinvestmentPctRev)

    const ebit = revenue * ebitMargin
    const nopat = ebit >= 0 ? ebit * (1 - taxRate) : ebit
    const da = revenue * daPct
    const capex = revenue * capexPct
    const deltaNwc = (revenue - previousRevenue) * year.deltaNwcPctDeltaRev
    const extraReinvestment = revenue * extraPct
    const fcff = nopat + da - capex - deltaNwc - extraReinvestment

    const discountPeriod = stubFraction + yearNum - 0.5
    const discountFactor = 1 / Math.pow(1 + wacc, discountPeriod)
    const pvFcff = fcff * discountFactor
    pvExplicitSum += pvFcff

    computedYears.push({
      yearIndex: yearNum,
      fiscalYear: year.fiscalYear,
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
    if (yearNum === orderedYears.length) {
      year10Nopat = nopat
      year10Fcff = fcff
      year10Ebit = ebit
      year10Da = da
    }
  })

  const endExponent = stubFraction + orderedYears.length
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
  const minorityInterestAmount = bridge.minorityInterest.method === 'none'
    ? 0
    : Math.max(0, bridge.minorityInterest.amount)
  const postBsDividends = Math.max(0, bridge.postBsAdjustments.declaredExDividendCash)
  const postBsBuybacks = Math.max(0, bridge.postBsAdjustments.postBsBuybackCash)

  const baseDilutedShares = Math.max(
    1e-9,
    Math.max(0, bridge.dilutedShares.basicShares) + Math.max(0, bridge.dilutedShares.rsuOptionDilutionShares),
  )
  const shareUnitScale = Math.max(1, bridge.dilutedShares.shareUnitScale)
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

  // Pass 1: evaluate convertible bond ITM/OTM against preliminary per-share value
  const prelimEquityValDate = computeEquityWithDebtRemoved(0) * rollFactor
  const prelimPerShareTrading = (prelimEquityValDate * unitScale * fxRateToTrading) / (baseDilutedShares * shareUnitScale)

  let convertedDebtRemoved = 0
  let convertibleIncrementalShares = 0
  const convertibles: ComputedConvertibleStatus[] = bridge.dilutedShares.convertibleBonds.map((cb) => {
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
      minorityInterestMethod: bridge.minorityInterest.method,
      minorityProfitSharePct: bridge.minorityInterest.profitSharePct === null
        ? null
        : round(bridge.minorityInterest.profitSharePct * 100, 1),
      minorityInterestNote: bridge.minorityInterest.note,
      postBsDividends: round(postBsDividends, 2),
      postBsBuybacks: round(postBsBuybacks, 2),
      postBsNote: bridge.postBsAdjustments.note,
      equityValueBs: round(equityValueBs, 2),
      rollForwardYears: round(rollForwardYears, 3),
      rollForwardRatePct: round(ke * 100, 2),
      equityValueValuationDate: round(equityValueValuationDate, 2),
      baseDilutedShares: round(baseDilutedShares, 4),
      convertibleIncrementalShares: round(convertibleIncrementalShares, 4),
      effectiveDilutedShares: round(effectiveDilutedShares, 4),
      shareUnitScale,
      shareUnitLabel: bridge.dilutedShares.shareUnitLabel,
      convertibles,
      intrinsicValuePerShareReporting: round(intrinsicValuePerShareReporting, 2),
      intrinsicValuePerShareTrading: round(intrinsicValuePerShareTrading, 2),
    },
    intrinsicValuePerShare: round(intrinsicValuePerShareTrading, 2),
  }
}

const solveBisection = (
  fn: (x: number) => number,
  target: number,
  low: number,
  high: number,
  increasing: boolean,
  iterations = 48,
): number | null => {
  const fLow = fn(low)
  const fHigh = fn(high)
  if (!Number.isFinite(fLow) || !Number.isFinite(fHigh)) return null
  if (increasing) {
    if (target < fLow || target > fHigh) return null
  } else {
    if (target > fLow || target < fHigh) return null
  }
  let lo = low
  let hi = high
  for (let i = 0; i < iterations; i += 1) {
    const mid = (lo + hi) / 2
    const val = fn(mid)
    if (!Number.isFinite(val)) return null
    if (Math.abs(val - target) <= Math.max(1e-6, target * 1e-5)) return mid
    if (increasing ? val < target : val > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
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

  // Order bear / base / bull and normalize probabilities to sum to 100
  const order: DcfScenarioId[] = ['bear', 'base', 'bull']
  const byId = new Map(input.scenarios.map((s) => [s.id, s]))
  const orderedInputs = order
    .map((id) => byId.get(id))
    .filter((item): item is z.infer<typeof dcfScenarioInputSchema> => Boolean(item))

  if (orderedInputs.length !== 3 || orderedInputs.some((s) => s.years.length < 10)) {
    throw new Error('严格 FCFF DCF 缺少完整的熊/基/牛三情景 10 年显性预测数据。')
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
    const rf = clamp(scenario.wacc.riskFreeRate, 0, 0.15)
    const beta = clamp(scenario.wacc.beta, 0.2, 3.0)
    const erp = clamp(scenario.wacc.equityRiskPremium, 0.02, 0.12)
    const kdPre = clamp(scenario.wacc.costOfDebtPreTax, 0, 0.2)
    const wd = clamp(scenario.wacc.debtWeight, 0, 0.8)
    const taxShield = clamp(scenario.wacc.taxShieldRate, 0, 0.5)
    const we = 1 - wd
    const ke = rf + beta * erp
    const kdAfter = kdPre * (1 - taxShield)
    const wacc = we * ke + wd * kdAfter

    let g = clamp(scenario.terminal.perpetualGrowth, -0.02, 0.045)
    if (g > wacc - 0.015) {
      g = Math.max(-0.02, wacc - 0.015)
      if (scenario.id === 'base') {
        auditWarnings.push(`基准情景永续增长率过高，引擎已收敛至 ${round(g * 100, 2)}% 以维持 WACC - g ≥ 1.5%。`)
      }
    }
    let ronic = clamp(scenario.terminal.ronic, 0.03, 0.6)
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
        note: scenario.wacc.note,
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
        note: scenario.terminal.note,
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

  // Reverse DCF & 5x5 Sensitivity Matrix on Base Case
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

      const irrText = impliedIrr !== null ? `${round(impliedIrr * 100, 2)}%` : '超出常规求解区间'
      const gText = impliedG !== null ? `${round(impliedG * 100, 2)}%` : '基准 WACC 下无法仅靠永续增速解释'
      reverseDcf = {
        marketPrice: round(marketPrice, 2),
        impliedIrrPct: impliedIrr !== null ? round(impliedIrr * 100, 2) : null,
        impliedTerminalGrowthPct: impliedG !== null ? round(impliedG * 100, 2) : null,
        summary: `按基准现金流路径反推，当前市价隐含年化折现回报率（IRR）约 ${irrText}；在基准 WACC（${round(bp.wacc * 100, 2)}%）下隐含永续增速为 ${gText}。`,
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
