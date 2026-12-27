import assert from 'node:assert/strict'
import { calibrate } from '../src/screener/calibration.js'
import { fromReport } from '../src/screener/reports.js'
import { evaluate } from '../src/screener/valuation.js'
import { describe, test } from 'bun:test'
import { computeStrictDcf, type DcfModelInput } from '../src/lib/dcf-engine.js'

const makeRevs = (baseRev: number, growth: number) =>
  Array.from({ length: 10 }, (_, idx) => Math.round(baseRev * Math.pow(1 + growth, idx + 1) * 10) / 10)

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
    operatingLeaseDebt: 8,
    debtNote: '现金租金口径，经营租赁负债不应重复扣除',
    debtLikeProvisions: [{ label: '质保准备金', amount: 3, note: '售后质保现值' }],
    nonOperatingInvestments: [{ label: '联营股权', grossValue: 10, haircutPct: 0.2, note: '20% 流动性折价' }],
    minorityMethod: 'economic_ev_share',
    minorityAmount: 12,
    minorityProfitSharePct: 0.08,
    minorityNote: '按利润占比估算',
    declaredExDividendCash: 2,
    postBsBuybackCash: 1,
    postBsNote: '表后派息与回购',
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
    sharesNote: '含存量 RSU 摊薄与可转债判定',
  },
  scenarios: [
    {
      id: 'bear',
      label: '熊市',
      probability: 25,
      note: '增速放缓且利润率下行',
      riskFreeRate: 0.025,
      beta: 1.1,
      equityRiskPremium: 0.065,
      costOfDebtPreTax: 0.035,
      debtWeight: 0.1,
      taxShieldRate: 0.2,
      waccNote: 'CNY WACC',
      perpetualGrowth: 0.02,
      ronic: 0.12,
      terminalNote: '保守永续假设',
      stubLabel: '2026 H2',
      stubFractionOfYear: 0.5,
      stubRevenue: 50,
      stubEbit: 9,
      stubCapex: 2.5,
      firstFiscalYear: 2027,
      revenues10Y: makeRevs(100, 0.04),
      ebitMargins10Y: Array(10).fill(0.16),
      capexPctRevs10Y: Array(10).fill(0.05),
      taxRate: 0.2,
      daPctRev: 0.04,
      deltaNwcPctDeltaRev: 0.05,
      extraReinvestmentPctRev: 0,
    },
    {
      id: 'base',
      label: '基准',
      probability: 50,
      note: '稳健复合增长',
      riskFreeRate: 0.025,
      beta: 1.0,
      equityRiskPremium: 0.06,
      costOfDebtPreTax: 0.035,
      debtWeight: 0.1,
      taxShieldRate: 0.2,
      waccNote: 'CNY WACC',
      perpetualGrowth: 0.025,
      ronic: 0.15,
      terminalNote: '中性永续假设',
      stubLabel: '2026 H2',
      stubFractionOfYear: 0.5,
      stubRevenue: 52,
      stubEbit: 10.4,
      stubCapex: 2.6,
      firstFiscalYear: 2027,
      revenues10Y: makeRevs(100, 0.08),
      ebitMargins10Y: Array(10).fill(0.2),
      capexPctRevs10Y: Array(10).fill(0.05),
      taxRate: 0.2,
      daPctRev: 0.04,
      deltaNwcPctDeltaRev: 0.05,
      extraReinvestmentPctRev: 0,
    },
    {
      id: 'bull',
      label: '牛市',
      probability: 25,
      note: '份额提升与经营杠杆释放',
      riskFreeRate: 0.025,
      beta: 0.95,
      equityRiskPremium: 0.055,
      costOfDebtPreTax: 0.035,
      debtWeight: 0.1,
      taxShieldRate: 0.2,
      waccNote: 'CNY WACC',
      perpetualGrowth: 0.03,
      ronic: 0.18,
      terminalNote: '乐观永续假设',
      stubLabel: '2026 H2',
      stubFractionOfYear: 0.5,
      stubRevenue: 55,
      stubEbit: 12,
      stubCapex: 2.7,
      firstFiscalYear: 2027,
      revenues10Y: makeRevs(100, 0.12),
      ebitMargins10Y: Array(10).fill(0.24),
      capexPctRevs10Y: Array(10).fill(0.05),
      taxRate: 0.2,
      daPctRev: 0.04,
      deltaNwcPctDeltaRev: 0.05,
      extraReinvestmentPctRev: 0,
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

    assert.equal(base.bridge.operatingLeaseDebt, 0)
    assert.ok(result.auditWarnings.some((w) => w.includes('IFRS 16')))

    assert.equal(base.wacc.costOfEquityPct, 8.5)
    assert.equal(base.wacc.costOfDebtAfterTaxPct, 2.8)
    assert.equal(base.wacc.waccPct, 7.93)

    assert.equal(base.bridge.convertibles[0].status, 'converted')
    assert.equal(base.bridge.convertedDebtRemoved, 10)
    assert.equal(base.bridge.convertibleIncrementalShares, 0.5)

    const expectedManual = Math.round(
      (bear.intrinsicValuePerShare * 0.25 + base.intrinsicValuePerShare * 0.5 + bull.intrinsicValuePerShare * 0.25) * 100,
    ) / 100
    assert.ok(Math.abs((result.expectedValue ?? 0) - expectedManual) <= 0.02)

    assert.ok(result.reverseDcf !== null)
    assert.ok(result.reverseDcf.impliedIrrPct !== null && result.reverseDcf.impliedIrrPct > 4)
    assert.ok(result.reverseDcf.implied10yRevCagrPct !== null && Number.isFinite(result.reverseDcf.implied10yRevCagrPct))
    assert.ok(result.reverseDcf.summary.includes('十年营收复合增速'))

    assert.ok(result.sensitivity !== null)
    assert.equal(result.sensitivity.rows.length, 5)
    assert.equal(result.sensitivity.rows[2][2].isBase, true)
    assert.equal(result.sensitivity.rows[2][2].valuePerShare, base.intrinsicValuePerShare)
    assert.ok((result.sensitivity.rows[0][2].valuePerShare ?? 0) > (result.sensitivity.rows[4][2].valuePerShare ?? 0))
  })

  test('imports the three scenarios with FX, stub, dilution and a draft-only status', () => {
    const strictDcf = computeStrictDcf(sampleInput(), 50, '2026-12-02')
    const imported = fromReport({
      company: {symbol: '0700.HK', name: 'Test', currency: 'HKD', price: 50},
      valuation: {strictDcf},
    })
    assert.equal(imported.symbol, '00700.HK')
    assert.equal(imported.review_status, 'draft')
    const v = evaluate(imported, 50, undefined, imported.report_date)
    assert.equal(v.from_published, true)
    assert.equal(v.pw_val, strictDcf.expectedValue)
    assert.equal(v.strict_perp_irr_pct, strictDcf.reverseDcf?.impliedIrrPct)
    const repriced = evaluate(imported, 40, undefined, imported.report_date)
    assert.equal(repriced.base_val, v.base_val)
    assert.notEqual(repriced.strict_perp_irr_pct, v.strict_perp_irr_pct)
    assert.equal(evaluate(imported, 50, undefined, '2026-12-03').from_published, false)
    const edited = evaluate(calibrate(imported, { base_opm_pct: 31 }), 50, undefined, imported.report_date)
    assert.equal(edited.from_published, false)
    assert.notEqual(edited.base_val, v.base_val)
    for (const scenario of strictDcf.scenarios) {
      const value = { bear: v.bear_val, base: v.base_val, bull: v.bull_val }[scenario.id]
      assert.equal(value, scenario.intrinsicValuePerShare)
    }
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
