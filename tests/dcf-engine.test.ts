import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'
import { computeStrictDcf, type DcfModelInput } from '../src/lib/dcf-engine.js'

const makeYears = (baseRev: number, growth: number, ebitMargin: number) =>
  Array.from({ length: 10 }, (_, idx) => {
    const rev = baseRev * Math.pow(1 + growth, idx + 1)
    return {
      yearIndex: idx + 1,
      fiscalYear: `FY${2027 + idx}`,
      revenue: Math.round(rev * 10) / 10,
      ebitMargin,
      taxRate: 0.2,
      daPctRev: 0.04,
      capexPctRev: 0.05,
      deltaNwcPctDeltaRev: 0.05,
      extraReinvestmentPctRev: 0,
    }
  })

const sampleInput = (): DcfModelInput => ({
  applicable: true,
  notApplicableReason: null,
  reportingCurrency: 'CNY',
  tradingCurrency: 'HKD',
  fxRateToTrading: 1.1,
  fxNote: 'CNY/HKD = 1.10',
  unitScale: 100_000_000,
  unitLabel: '亿元人民币',
  methodologyNote: 'SBC 已在 EBIT 内费用化；采用现金租金口径，不重复扣经营租赁负债。',
  bridge: {
    balanceSheetDate: '2026-06-30',
    baseYearRevenue: 100,
    unrestrictedCashAndStInv: 50,
    restrictedCashExcluded: 5,
    minOperatingCash: 5,
    cashRecognitionPct: 1,
    cashNote: '扣除 5 亿元受限现金及 5 亿元最低营运现金',
    totalDebt: 20,
    leaseAccountingMode: 'cash_rent_in_ebit',
    operatingLeaseDebt: 8, // deliberately non-zero to verify anti-double-count guardrail!
    debtNote: '现金租金口径，经营租赁负债不应重复扣除',
    debtLikeProvisions: [{ label: '质保准备金', amount: 3, note: '售后质保现值' }],
    nonOperatingInvestments: [{ label: '联营股权', grossValue: 10, haircutPct: 0.2, note: '20% 流动性折价' }],
    minorityInterest: { method: 'economic_ev_share', amount: 12, profitSharePct: 0.08, note: '按利润占比估算' },
    postBsAdjustments: { declaredExDividendCash: 2, postBsBuybackCash: 1, note: '表后派息与回购' },
    dilutedShares: {
      basicShares: 10,
      rsuOptionDilutionShares: 0.2,
      shareUnitScale: 100_000_000,
      shareUnitLabel: '亿股',
      convertibleBonds: [
        {
          label: '2029 可转债',
          faceValueInUnit: 10,
          conversionPriceTrading: 20,
          incrementalShares: 0.5,
          note: '若估值高于 20 HKD 触发转股',
        },
      ],
      note: '含存量 RSU 摊薄与可转债判定',
    },
  },
  scenarios: [
    {
      id: 'bear',
      label: '熊市',
      probability: 25,
      note: '增速放缓且利润率下行',
      wacc: { riskFreeRate: 0.025, beta: 1.1, equityRiskPremium: 0.065, costOfDebtPreTax: 0.035, debtWeight: 0.1, taxShieldRate: 0.2, note: 'CNY WACC' },
      terminal: { perpetualGrowth: 0.02, ronic: 0.12, note: '保守永续假设' },
      stub: { label: '2026 H2', fractionOfYear: 0.5, revenue: 50, ebit: 9, taxRate: 0.2, da: 2, capex: 2.5, deltaNwc: 0.5, extraReinvestment: 0 },
      years: makeYears(100, 0.04, 0.16),
    },
    {
      id: 'base',
      label: '基准',
      probability: 50,
      note: '稳健复合增长',
      wacc: { riskFreeRate: 0.025, beta: 1.0, equityRiskPremium: 0.06, costOfDebtPreTax: 0.035, debtWeight: 0.1, taxShieldRate: 0.2, note: 'CNY WACC' },
      terminal: { perpetualGrowth: 0.025, ronic: 0.15, note: '中性永续假设' },
      stub: { label: '2026 H2', fractionOfYear: 0.5, revenue: 52, ebit: 10.4, taxRate: 0.2, da: 2.1, capex: 2.6, deltaNwc: 0.5, extraReinvestment: 0 },
      years: makeYears(100, 0.08, 0.2),
    },
    {
      id: 'bull',
      label: '牛市',
      probability: 25,
      note: '份额提升与经营杠杆释放',
      wacc: { riskFreeRate: 0.025, beta: 0.95, equityRiskPremium: 0.055, costOfDebtPreTax: 0.035, debtWeight: 0.1, taxShieldRate: 0.2, note: 'CNY WACC' },
      terminal: { perpetualGrowth: 0.03, ronic: 0.18, note: '乐观永续假设' },
      stub: { label: '2026 H2', fractionOfYear: 0.5, revenue: 55, ebit: 12, taxRate: 0.2, da: 2.2, capex: 2.7, deltaNwc: 0.6, extraReinvestment: 0 },
      years: makeYears(100, 0.12, 0.24),
    },
  ],
  sourceUrls: ['https://example.com/annual-report.pdf'],
  caveats: [],
})

describe('strict FCFF DCF deterministic engine', () => {
  test('computes bear < base < bull, guards IFRS 16 lease double-count, converts ITM CBs, solves Reverse DCF & sensitivity', () => {
    const result = computeStrictDcf(sampleInput(), 25, '2026-12-02')
    assert.equal(result.applicable, true)
    assert.equal(result.scenarios.length, 3)

    const [bear, base, bull] = result.scenarios
    assert.ok(bear.intrinsicValuePerShare < base.intrinsicValuePerShare)
    assert.ok(base.intrinsicValuePerShare < bull.intrinsicValuePerShare)
    assert.equal(base.years.length, 10)
    assert.ok(base.stub !== null)

    // Verify IFRS 16 lease double-count was automatically caught and zeroed
    assert.equal(base.bridge.operatingLeaseDebt, 0)
    assert.ok(result.auditWarnings.some((w) => w.includes('IFRS 16')))

    // Verify bottom-up WACC calculation: Ke = 2.5% + 1.0 * 6.0% = 8.5%; Kd_after = 3.5% * 0.8 = 2.8%; WACC = 0.9*8.5 + 0.1*2.8 = 7.93%
    assert.equal(base.wacc.costOfEquityPct, 8.5)
    assert.equal(base.wacc.costOfDebtAfterTaxPct, 2.8)
    assert.equal(base.wacc.waccPct, 7.93)

    // Verify ITM convertible bond converted (Base per-share > 20 HKD)
    assert.equal(base.bridge.convertibles[0].status, 'converted')
    assert.equal(base.bridge.convertedDebtRemoved, 10)
    assert.equal(base.bridge.convertibleIncrementalShares, 0.5)

    // Verify probability-weighted expectedValue matches sum
    const expectedManual = Math.round(
      (bear.intrinsicValuePerShare * 0.25 + base.intrinsicValuePerShare * 0.5 + bull.intrinsicValuePerShare * 0.25) * 100,
    ) / 100
    assert.ok(Math.abs((result.expectedValue ?? 0) - expectedManual) <= 0.02)

    // Verify Reverse DCF solved cleanly
    assert.ok(result.reverseDcf !== null)
    assert.ok(result.reverseDcf.impliedIrrPct !== null && result.reverseDcf.impliedIrrPct > 4)

    // Verify 5x5 sensitivity matrix center equals Base intrinsic value
    assert.ok(result.sensitivity !== null)
    assert.equal(result.sensitivity.rows.length, 5)
    assert.equal(result.sensitivity.rows[2][2].isBase, true)
    assert.equal(result.sensitivity.rows[2][2].valuePerShare, base.intrinsicValuePerShare)
    // Lower WACC (row 0) should yield higher value than higher WACC (row 4)
    assert.ok((result.sensitivity.rows[0][2].valuePerShare ?? 0) > (result.sensitivity.rows[4][2].valuePerShare ?? 0))
  })

  test('handles non-FCFF industries gracefully with applicable=false', () => {
    const input = sampleInput()
    input.applicable = false
    input.notApplicableReason = '商业银行的负债即生产资料，不适用 Unlevered FCFF DCF。'
    input.bridge = null
    input.scenarios = []

    const result = computeStrictDcf(input, 50, '2026-12-02')
    assert.equal(result.applicable, false)
    assert.equal(result.expectedValue, null)
    assert.equal(result.scenarios.length, 0)
    assert.equal(result.sensitivity, null)
    assert.ok(result.notApplicableReason?.includes('商业银行'))
  })
})
