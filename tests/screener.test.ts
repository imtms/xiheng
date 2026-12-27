import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { calibrate } from '../src/screener/calibration.js'
import { policy, fallbackMacro, symbolKey, ticker } from '../src/screener/model.js'
import { evaluate } from '../src/screener/valuation.js'
import { audit, initial, monitor, newerReport, presets, valuationDate } from '../src/screener/portfolio.js'
import { today, entriesFor } from '../src/screener/watch.js'
import { alerts } from '../src/screener/bark.js'
import {
  cnQuickStage0,
  cnSnapshot,
  hkSnapshot,
  instant,
  flow,
  peak,
  screen,
  usSnapshot,
  type CompanyFacts,
} from '../src/screener/financials.js'
import { buildTarget, classify } from '../src/screener/analysis.js'
import {
  computeTechnicals,
  parseQuotes,
  rankPassed,
  scanFigures,
  validCnCache,
  type ScanRow,
} from '../src/screener/market.js'
import { parseExternalRatingsCsv } from '../src/screener/service.js'
const preset = (symbol: string) => presets.find((t) => t.symbol === symbol)!
for (const [symbol, base, irr, fixed] of [
  ['LII', 362.93, 22.08, 26.06],
  ['CB', 353.42, 25.2, 23.48],
  ['300750.SZ', 250.08, 21.17, 18.92],
] as const) {
  test(symbol + ' model and discount calibration', () => {
    const t = preset(symbol)
    const value = (target: typeof t) => evaluate(target, 100, undefined, '2026-12-20')
    const v = value(t)
    assert.deepEqual([v.base_val, v.strict_perp_irr_pct, v.fixed_mult_irr_pct], [base, irr, fixed])
    assert.equal(v.gate_status, 'GATE_2_ADD_CORE')
    assert.equal(value(calibrate(t, { ai_wall: 'L3' })).gate_status, 'VETO')
    assert.ok(value(calibrate(t, { base_wacc_pct: '12.15' })).base_val < v.base_val)
    assert.deepEqual(value(t), v)
  })
}
test('validates precision and rejects unrelated fields', () => {
  const t = preset('LII')
  const updated = calibrate(t, {
    base_wacc_pct: 10.18,
    capex_pct: 1,
    base_opm_pct: 28.43,
    non_op_net: -0.271,
  })
  assert.ok(updated.model_type === 'fcff_dcf')
  assert.equal(updated.bridge.non_op_net, -0.271)
  assert.equal(updated.scenarios.base.wacc, 0.1018)
  for (const change of [
    { base_wacc_pct: '' },
    { base_wacc_pct: 10.111 },
    { oe0_b: 1 },
    { price: 10 },
    { ai_wall: 'bad' },
  ])
    assert.throws(() => calibrate(t, change))
})
function confirmP0(s: ReturnType<typeof initial>, t: ReturnType<typeof preset>) {
  const entries = entriesFor(t)
  for (const e of entries) {
    e.history[0] = { ...e.history[0], checked: today(), date: today(), hit: false, source: 'AI' }
  }
  s.watches ??= {}
  s.watches[t.symbol] = { entries, ideas: [] }
  if (t.model_type === 'fcff_dcf') s.custom.push({ ...t, bridge: { ...t.bridge, bs_date: today() } })
}
test('draft overrides are excluded from exposure, sentinels, and deduplicated Bark alerts', () => {
  const s = initial(),
    t = preset('LII')
  s.quotes[t.quote_code] = { price: 100, change_pct: 0 }
  assert.equal(monitor(s).ranked[0].decision.actionable, false)
  confirmP0(s, t)
  const previous = { gates: {}, sentinels: {}, ah_winners: {} }
  const report = monitor(s)
  const first = alerts(report, false, previous)
  assert.ok(first.alerts.length)
  assert.equal(alerts(report, false, first.next).alerts.length, 0)
  s.custom = [{ ...t, review_status: 'draft' }]
  const draft = monitor(s)
  assert.equal(draft.draft_ranked.length, 1)
  assert.equal(draft.factor_audit.actionable_count, 0)
  assert.ok(!draft.sentinels.some((x) => x.symbol === 'LII'))
  assert.ok(!JSON.stringify(alerts(draft, true, previous).alerts).includes('LII'))
})
test('quotes, identifiers and SEC alternate-tag recency', () => {
  assert.equal(symbolKey('600519.SS'), symbolKey('600519.SH'))
  assert.equal(symbolKey('00700.HK'), symbolKey('0700.HK'))
  assert.equal(symbolKey('BRK.B'), symbolKey('BRK-B'))
  assert.notEqual(symbolKey('000333.SZ'), symbolKey('0300.HK'))
  assert.equal(ticker('600000').symbol, '600000.SH')
  assert.equal(ticker('BRK-B').quote_code, 'usBRK.B')
  assert.throws(() => ticker('../bad'))
  assert.equal(parseQuotes('v_usAAPL="1~Apple~AAPL~120~100"').usAAPL.change_pct, 20)
  assert.ok(peak(25, 10))
  const fact = (end: string, val: number) => ({ units: { USD: [{ end, val, form: '10-Q', filed: end }] } })
  assert.equal(
    instant({ old: fact('2025-10-01', 2), fresh: fact('2026-02-01', 4) }, ['old', 'fresh']).amount,
    4,
  )
})

test('report versions and valuation dates are independent of the batch refresh timestamp', () => {
  const t = {
    ...preset('LII'),
    report_symbol: 'LII',
    report_date: '2026-12-01',
    report_generated_at: '2026-12-01T01:00:00Z',
  }
  const q = { price: 100, change_pct: 0, as_of: '2026-12-03 09:00:00' }
  assert.equal(valuationDate(t, q, '2026-12-05'), '2026-12-03')
  assert.equal(valuationDate(t, { ...q, historical: true, via: 'scan' }, '2026-12-05'), '2026-12-03')
  assert.equal(valuationDate(t, { ...q, historical: true, via: 'report' }, '2026-12-05'), '2026-12-01')
  assert.equal(newerReport(t, t.report_generated_at), false)
  assert.equal(newerReport(t, '2026-12-01T02:00:00Z'), true)
  assert.equal(newerReport({ ...t, report_symbol: undefined }, '2026-12-04'), false)
})

const fySeries = (vals: number[], unit = 'USD', form = '10-K') => ({
  units: {
    [unit]: vals.map((val, i) => ({
      form,
      start: `${2021 + i}-01-01`,
      end: `${2021 + i}-12-31`,
      filed: `${2022 + i}-02-15`,
      val,
    })),
  },
})
const balFact = (val: number, unit = 'USD', form = '10-K') => ({
  units: { [unit]: [{ form, end: '2025-12-31', filed: '2026-02-15', val }] },
})

test('P0: low-margin distributor OPM is not floored to 4% and calibrates below 2%', () => {
  const cf: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([200e9, 215e9, 230e9, 245e9, 260e9]),
        OperatingIncomeLoss: fySeries([2.8e9, 3.0e9, 3.2e9, 3.4e9, 3.6e9]),
        NetIncomeLoss: fySeries([2.0e9, 2.2e9, 2.3e9, 2.5e9, 2.6e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([3.1e9, 3.3e9, 3.5e9, 3.7e9, 3.9e9]),
        PaymentsToAcquirePropertyPlantAndEquipment: fySeries([0.4e9, 0.4e9, 0.45e9, 0.5e9, 0.5e9]),
        DepreciationAndAmortization: fySeries([0.35e9, 0.35e9, 0.4e9, 0.4e9, 0.45e9]),
        InterestExpense: fySeries([0.2e9, 0.2e9, 0.2e9, 0.2e9, 0.2e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(3e9),
        LongTermDebt: balFact(4e9),
        StockholdersEquity: balFact(5e9),
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.2e9, 0.2e9, 0.2e9, 0.2e9, 0.2e9],
          'shares',
        ),
      },
    },
  }
  const snap = usSnapshot('COR', 250, cf)!
  assert.ok(snap.ebit_margin_pct! < 2)
  const target = buildTarget(snap, 'Cencora', 'Health Care', fallbackMacro)
  assert.equal(target.model_type, 'fcff_dcf')
  assert.ok(target.scenarios.base.ebit_margins[0] < 0.02, 'OPM should stay near 1.4%, not 4%')
  assert.ok(target.scenarios.bear.ebit_margins[0] < target.scenarios.base.ebit_margins[0])
  const recal = calibrate(target, { base_opm_pct: 1.2 })
  assert.equal(recal.model_type, 'fcff_dcf')
  assert.equal(recal.scenarios.base.ebit_margins[0], 0.012)
})

test('P0: SEC XBRL captures oil & gas drilling CapEx and homebuilder SeniorNotes debt', () => {
  const cf: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([3e9, 3.5e9, 4e9, 4.2e9, 4.5e9]),
        OperatingIncomeLoss: fySeries([0.8e9, 1.0e9, 1.1e9, 1.0e9, 1.1e9]),
        NetIncomeLoss: fySeries([0.6e9, 0.7e9, 0.8e9, 0.75e9, 0.8e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([1.5e9, 1.7e9, 1.9e9, 1.8e9, 2.0e9]),
        PaymentsToExploreAndDevelopOilAndGasProperties: fySeries([0.8e9, 0.9e9, 1.0e9, 1.05e9, 1.1e9]),
        DepreciationDepletionAndAmortization: fySeries([0.6e9, 0.65e9, 0.7e9, 0.72e9, 0.75e9]),
        InterestExpense: fySeries([0.08e9, 0.08e9, 0.08e9, 0.08e9, 0.08e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(0.5e9),
        SeniorNotes: balFact(2.71e9),
        StockholdersEquity: balFact(7e9),
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.06e9, 0.06e9, 0.06e9, 0.06e9, 0.06e9],
          'shares',
        ),
      },
    },
  }
  const snap = usSnapshot('CHRD', 110, cf)!
  assert.equal(snap.true_capex_b, 1.1)
  assert.equal(snap.debt_b, 2.71)
  const target = buildTarget(snap, 'Chord Energy', 'Energy', fallbackMacro)
  assert.equal(target.model_type, 'fcff_dcf')
  assert.equal(target.business_type, 'cyclical_leader')
  assert.ok(target.scenarios.bear.capex_pcts[0] <= target.scenarios.base.capex_pcts[0])
  const ev = evaluate(target, 110, fallbackMacro, '2026-12-26')
  assert.ok(ev.bear_val >= 0)
})

test('P0: financial model routing avoids misrouting non-financials and catches CN brokers & US financials', () => {
  const nonFinNoEbit: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([100e9, 110e9, 120e9, 115e9, 125e9]),
        NetIncomeLoss: fySeries([3e9, 4e9, 5e9, 4.5e9, 5e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([5e9, 6e9, 7e9, 6.5e9, 7e9]),
        PaymentsToAcquirePropertyPlantAndEquipment: fySeries([2e9, 2e9, 2e9, 2e9, 2e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(2e9),
        LongTermDebt: balFact(15e9),
        StockholdersEquity: balFact(28e9),
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.4e9, 0.4e9, 0.4e9, 0.4e9, 0.4e9],
          'shares',
        ),
      },
    },
  }
  const psxSnap = usSnapshot('PSX', 120, nonFinNoEbit)!
  const psxTarget = buildTarget(psxSnap, 'Phillips 66', 'Energy', fallbackMacro)
  assert.equal(psxTarget.model_type, 'fcff_dcf')
  assert.ok(psxTarget.analysis_notes.some((n) => n.includes('缺少独立 EBIT')))

  const finWithEbit: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([40e9, 45e9, 50e9, 55e9, 60e9]),
        OperatingIncomeLoss: fySeries([8e9, 9e9, 10e9, 11e9, 12e9]),
        NetIncomeLoss: fySeries([6e9, 7e9, 7.5e9, 8e9, 8.5e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([8e9, 9e9, 10e9, 11e9, 12e9]),
        StockholdersEquity: balFact(45e9),
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.7e9, 0.7e9, 0.7e9, 0.7e9, 0.7e9],
          'shares',
        ),
      },
    },
  }
  const axpSnap = usSnapshot('AXP', 280, finWithEbit)!
  const axpTarget = buildTarget(axpSnap, 'American Express', 'Financials', fallbackMacro)
  assert.equal(axpTarget.model_type, 'insurer_excess_return')

  const brokerMain = [
    {
      REPORT_DATE: '2025-12-31',
      PARENTNETPROFIT: 9e9,
      TOTALOPERATEREVE: 12e9,
      BPS: 5.0,
      EPSJB: 0.6,
      ROEJQ: 13.5,
    },
    {
      REPORT_DATE: '2024-12-31',
      PARENTNETPROFIT: 8e9,
      TOTALOPERATEREVE: 11e9,
      BPS: 4.5,
      EPSJB: 0.53,
      ROEJQ: 13.0,
    },
  ]
  const brokerBal = [{ REPORT_DATE: '2025-12-31', AGENT_TRADE_SECURITY: 50e9, TOTAL_PARENT_EQUITY: 75e9 }]
  const brokerInc = [
    { REPORT_DATE: '2025-12-31', PARENT_NETPROFIT: 9e9, TOTAL_OPERATE_INCOME: 12e9, OPERATE_PROFIT: 10e9 },
  ]
  const brokerCf = [{ REPORT_DATE: '2025-12-31', NETCASH_OPERATE: 10e9, CONSTRUCT_LONG_ASSET: 0.5e9 }]
  const cnBroker = cnSnapshot('300059.SZ', 22, brokerMain, brokerBal, brokerInc, brokerCf, 330, {
    name: '东方财富',
  })!
  assert.ok('is_financial' in cnBroker && cnBroker.is_financial)
  assert.equal(
    buildTarget(cnBroker, '东方财富', 'Financials', fallbackMacro).model_type,
    'insurer_excess_return',
  )
})

test('P0: negative book equity guards ROIC and avoids auto-compounder classification', () => {
  const cf: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([3.4e9, 3.5e9, 3.5e9, 3.6e9, 3.7e9]),
        OperatingIncomeLoss: fySeries([0.7e9, 0.72e9, 0.73e9, 0.74e9, 0.75e9]),
        NetIncomeLoss: fySeries([0.5e9, 0.52e9, 0.53e9, 0.54e9, 0.55e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([0.65e9, 0.68e9, 0.7e9, 0.7e9, 0.72e9]),
        PaymentsToAcquirePropertyPlantAndEquipment: fySeries([0.08e9, 0.08e9, 0.08e9, 0.08e9, 0.08e9]),
        InterestExpense: fySeries([0.07e9, 0.07e9, 0.07e9, 0.07e9, 0.07e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(0.8e9),
        LongTermDebt: balFact(1.5e9),
        StockholdersEquity: balFact(-1.3e9),
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.14e9, 0.14e9, 0.14e9, 0.14e9, 0.14e9],
          'shares',
        ),
      },
    },
  }
  const snap = usSnapshot('HRB', 50, cf)!
  assert.equal(snap.negative_equity, true)
  // Without guard, ic = 1.5 - 1.3 = 0.2B -> ROIC > 290%! With guard, ic = 1.5B -> ROIC ~39.5%.
  assert.ok(snap.roic_pct! < 50)
  const target = buildTarget(snap, 'H&R Block', 'Consumer', fallbackMacro)
  assert.equal(target.ai_wall, 'L2')
  assert.notEqual(target.business_type, 'compounder')
})

test('P0 & P1: dual-track peak detection, expanded taxonomy, strict forensic veto and L2 gates', () => {
  assert.equal(peak(8.1, 3.5, 8.37), true)
  assert.equal(classify('卫星化学', '').cyclical, true)
  assert.equal(classify('盐湖股份', '').cyclical, true)
  assert.equal(classify('Synopsys', 'Technology').ai_wall, 'L2')
  assert.equal(classify('某软件外包', '').ai_wall, 'L2')

  const baseSnap = {
    symbol: 'TEST',
    market: 'US' as const,
    currency: 'USD',
    accounting_standard: 'US-GAAP' as const,
    price: 100,
    report_end: '2025-12-31',
    bs_date: '2025-12-31',
    mkt_cap_b: 10,
    ev_b: 10,
    rev_b: 5,
    ebit_b: 1,
    ni_b: 0.8,
    cfo_b: 0.6,
    da_b: 0.2,
    true_capex_b: 0.2,
    soft_capex_b: 0,
    sbc_b: 0.5,
    fcf_ex_sbc_b: 0.4,
    cash_b: 1,
    debt_b: 1,
    op_lease_b: 0,
    equity_b: 4,
    negative_equity: false,
    goodwill_b: 0.5,
    goodwill_to_equity_pct: 12.5,
    nci_b: 0,
    diluted_shares_b: 0.1,
    net_debt_b: 0,
    broad_net_debt_b: 0,
    roic_pct: 18,
    rotic_pct: 20,
    roe_pct: 20,
    rev_cagr_pct: 8,
    ebit_margin_pct: 20,
    med_5y_opm_pct: 18,
    min_5y_opm_pct: 16,
    max_5y_opm_pct: 20,
    med_5y_rev_b: 4.5,
    ttm_vs_5y_rev_ratio: 1.1,
    is_peak_cycle: false,
    sbc_pct: 10,
    capex_pct: 4,
    da_pct: 4,
    eff_tax_pct: 20,
    pe: 12.5,
    ev_ebit: 10,
    fcf_ex_sbc_yield_pct: 4,
    nd_ebitda: 0,
    broad_nd_ebitda: 0,
    int_cov: 5.5,
    fcf_to_ni_pct: 50,
    pos_ni_years: 5,
    pos_cfo_years: 5,
    red_flags: [],
  }
  const strictRes = screen(baseSnap, { strict: true })
  assert.equal(strictRes.passed, false)
  assert.ok(strictRes.fail_reasons.some((r) => r.includes('FCF')))
  assert.ok(strictRes.fail_reasons.some((r) => r.includes('利息覆盖')))
  assert.ok(strictRes.fail_reasons.some((r) => r.includes('SBC')))
  const looseRes = screen(baseSnap, { strict: false })
  assert.equal(looseRes.passed, true)
  assert.ok(looseRes.warnings.length >= 3)

  // L2 policy: Gate 1 banned, Gate 2 requires >= 25% MoS even for compounder.
  const liiL2 = calibrate(preset('LII'), { ai_wall: 'L2' })
  const at18Mos = evaluate(liiL2, 297, fallbackMacro, '2026-12-20')
  assert.equal(at18Mos.gate1_price, null)
  assert.equal(at18Mos.gate_status, 'WATCHLIST')
  const atDeepMos = evaluate(liiL2, 200, fallbackMacro, '2026-12-20')
  assert.equal(atDeepMos.gate_status, 'GATE_2_ADD_CORE')
})

test('P1: IFRS 20-F ADR, HKEX snapshot, and CN Stage 0 fast pruning', () => {
  const ifrsCf: CompanyFacts = {
    facts: {
      'ifrs-full': {
        Revenue: fySeries([1500e9, 1800e9, 2100e9, 2300e9, 2800e9], 'TWD', '20-F'),
        ProfitLossFromOperatingActivities: fySeries([600e9, 750e9, 900e9, 980e9, 1250e9], 'TWD', '20-F'),
        ProfitLossAttributableToOwnersOfParent: fySeries([550e9, 680e9, 820e9, 880e9, 1100e9], 'TWD', '20-F'),
        CashFlowsFromUsedInOperatingActivities: fySeries(
          [900e9, 1100e9, 1300e9, 1400e9, 1750e9],
          'TWD',
          '20-F',
        ),
        PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities: fySeries(
          [700e9, 800e9, 900e9, 920e9, 950e9],
          'TWD',
          '20-F',
        ),
        CashAndCashEquivalents: balFact(1800e9, 'TWD', '20-F'),
        Borrowings: balFact(900e9, 'TWD', '20-F'),
        EquityAttributableToOwnersOfParent: balFact(3800e9, 'TWD', '20-F'),
      },
    },
  }
  const tsm = usSnapshot('TSM', 180, ifrsCf, 930, { TWD: 0.031 })!
  assert.equal(tsm.accounting_standard, 'IFRS')
  assert.ok(tsm.rev_b! > 80 && tsm.rev_b! < 95)
  assert.equal(buildTarget(tsm, 'TSMC', 'Information Technology', fallbackMacro).financial_source, 'SEC-IFRS')

  const hk = hkSnapshot(
    '02020.HK',
    85,
    [
      {
        REPORT_DATE: '2025-12-31',
        DATE_TYPE_CODE: '001',
        CURRENCY: 'CNY',
        OPERATE_INCOME: 70e9,
        HOLDER_PROFIT: 12e9,
        BPS: 20,
        BASIC_EPS: 4.3,
        ROE_AVG: 22,
        ROIC_YEARLY: 18,
        PER_NETCASH_OPERATE: 5.5,
      },
      {
        REPORT_DATE: '2024-12-31',
        DATE_TYPE_CODE: '001',
        CURRENCY: 'CNY',
        OPERATE_INCOME: 62e9,
        HOLDER_PROFIT: 10e9,
        BPS: 18,
        BASIC_EPS: 3.6,
        ROE_AVG: 21,
        ROIC_YEARLY: 17,
        PER_NETCASH_OPERATE: 5.0,
      },
    ],
    fallbackMacro,
    240,
  )!
  assert.equal(hk.currency, 'HKD')
  assert.ok(hk.rev_b! > 75)

  const weakCn = cnQuickStage0(
    '600001.SH',
    10,
    [
      {
        REPORT_DATE: '2025-12-31',
        PARENTNETPROFIT: 1e9,
        TOTALOPERATEREVE: 30e9,
        BPS: 10,
        EPSJB: 0.2,
        ROEJQ: 4,
        ROIC: 3,
      },
      {
        REPORT_DATE: '2024-12-31',
        PARENTNETPROFIT: 1e9,
        TOTALOPERATEREVE: 30e9,
        BPS: 10,
        EPSJB: 0.2,
        ROEJQ: 4,
        ROIC: 3,
      },
    ],
    50,
  )
  assert.equal(weakCn.pass, false)
  assert.ok(weakCn.snapshot !== null)
})

test('P2 & P3: Reverse-DCF implied 10Y growth, OE anchor consistency, Morningstar CSV, technicals & Bark guardrails', () => {
  const cheap = evaluate(preset('LII'), 100, fallbackMacro, '2026-12-20')
  const pricey = evaluate(preset('LII'), 500, fallbackMacro, '2026-12-20')
  assert.ok(cheap.implied_10y_rev_cagr_pct !== null && cheap.implied_10y_rev_cagr_pct < 0)
  assert.ok(pricey.implied_10y_rev_cagr_pct !== null && pricey.implied_10y_rev_cagr_pct > 5)

  // oe_anchor growth tweak keeps and scales workspace_base_anchor smoothly instead of deleting it.
  const catl = preset('300750.SZ')
  const catlUp = calibrate(catl, { y1_growth_pct: 8.5 })
  assert.equal(catlUp.model_type, 'oe_anchor')
  assert.ok(catlUp.oe_params.workspace_base_anchor! > catl.oe_params.workspace_base_anchor!)

  // Morningstar CSV parser
  const parsed = parseExternalRatingsCsv(
    'Ticker,Morningstar Rating,Economic Moat,Fair Value\nDECK,5 Stars,Wide,$145.00\nZTS,4,Wide,190\n',
  )
  assert.equal(parsed.DECK.star_rating, 5)
  assert.equal(parsed.DECK.moat, 'Wide')
  assert.equal(parsed.DECK.fair_value, 145)
  assert.equal(parsed.ZTS.star_rating, 4)

  // Technical check detects falling knife + distribution + options skew
  const closes = Array.from({ length: 220 }, (_, i) => (i < 160 ? 150 : 150 - (i - 159) * 1.1))
  const vols = Array.from({ length: 220 }, (_, i) => (i >= 200 ? 3_000_000 : 1_000_000))
  const tech = computeTechnicals('FIVE', closes, vols, { putCallVol: 4.91, putCallOi: 2.1 })
  assert.equal(tech.trend_regime, 'FALLING_KNIFE')
  assert.equal(tech.flow_signal, 'DISTRIBUTION')
  assert.ok(tech.timing_note.includes('期权'))

  // Audit single-stock & top-3 guardrails + Bark new-scan & due-review alerts
  const s = initial()
  for (const sym of ['LII', 'AOS', 'POOL', 'SSD']) {
    const p = preset(sym)
    s.quotes[p.quote_code] = { price: 50, change_pct: 0 }
    confirmP0(s, p)
  }
  const rep = monitor(s)
  const aud = audit(rep.ranked)
  assert.ok(aud.warnings.some((w) => w.includes('超过')))
  assert.ok(aud.top3_share_pct > 55)
  const extra = {
    scan: {
      generated_at: '2026-12-26 12:00:00',
      version: policy.version,
      strict: true,
      passed: [
        {
          symbol: 'DECK',
          name: 'Deckers',
          triage_score: 25,
          fcf_ex_sbc_yield_pct: 7.2,
          mos_pct: 31.2,
          strict_perp_irr_pct: 14.5,
        } as never,
      ],
      rejected: [],
      stats: {
        markets: ['US' as const],
        universe_counts: { US: 1 },
        scanned_target_count: 1,
        skipped_by_cap_count: 0,
        fetched_financials_count: 1,
        passed_count: 1,
        rejected_count: 0,
      },
    },
    dueReviews: [{ symbol: 'AAPL', name: 'Apple', nextReviewAt: '2026-12-01' }],
  }
  const firstAlerts = alerts(rep, false, { gates: {}, sentinels: {}, ah_winners: {} }, extra)
  assert.ok(firstAlerts.alerts.some((a) => a.title.includes('集中度')))
  assert.ok(firstAlerts.alerts.some((a) => a.title.includes('新扫描')))
  assert.ok(firstAlerts.alerts.some((a) => a.title.includes('复核到期')))
  assert.equal(alerts(rep, false, firstAlerts.next, extra).alerts.length, 0)
})

test('Anti-overfitting v2: photovoltaic multi-year CapEx trap veto, CIP pulse & no CapEx truncation', () => {
  const solarCf: CompanyFacts = {
    facts: {
      'us-gaap': {
        Revenues: fySeries([10e9, 14e9, 20e9, 24e9, 25e9]),
        OperatingIncomeLoss: fySeries([1.5e9, 2.2e9, 3.6e9, 4.2e9, 4.5e9]),
        NetIncomeLoss: fySeries([1.2e9, 1.8e9, 3.0e9, 3.5e9, 3.6e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([1.4e9, 2.1e9, 3.5e9, 3.9e9, 5.2e9]),
        ShareBasedCompensation: fySeries([0, 0, 0, 0, 0]),
        // Heavy multi-year CapEx burning cash in Y1-Y4, brief harvest in Y5 so TTM FCF/NI looks >= 75%
        PaymentsToAcquirePropertyPlantAndEquipment: fySeries([2.2e9, 2.6e9, 3.3e9, 3.1e9, 2.2e9]),
        DepreciationAndAmortization: fySeries([0.5e9, 0.7e9, 0.9e9, 1.1e9, 1.2e9]),
        InterestExpense: fySeries([0.1e9, 0.12e9, 0.15e9, 0.18e9, 0.2e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(3e9),
        LongTermDebt: balFact(4e9),
        StockholdersEquity: balFact(15e9),
        PropertyPlantAndEquipmentNet: balFact(10e9),
        ConstructionInProgressGross: {
          units: {
            USD: [
              { form: '10-K', end: '2024-12-31', filed: '2025-02-15', val: 1.5e9 },
              { form: '10-K', end: '2025-12-31', filed: '2026-02-15', val: 3.6e9 },
            ],
          },
        },
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.5e9, 0.5e9, 0.5e9, 0.5e9, 0.5e9],
          'shares',
        ),
      },
    },
  }
  const snap = usSnapshot('SOLAR', 60, solarCf)!
  assert.ok(snap.fcf_to_ni_pct! >= 75, 'single-year TTM FCF/NI looks artificially clean')
  assert.ok(snap.cum_fcf_to_ni_pct! < 45, '5-year cumulative FCF/NI exposes heavy CapEx cash drain')
  assert.ok(snap.cip_to_ppe_pct! > 25 && snap.cip_yoy_pct! > 100)
  assert.ok(snap.red_flags.some((f) => f.includes('在建工程脉冲')))

  const screened = screen(snap, { strict: true })
  assert.equal(screened.passed, false)
  assert.ok(screened.fail_reasons.some((r) => r.includes('近五年累计 FCF')))

  const target = buildTarget(snap, 'Solar Trap Corp', 'Industrials', fallbackMacro)
  assert.equal(target.model_type, 'fcff_dcf')
  assert.ok(target.scenarios.base.capex_pcts[0] > 0.14)
  assert.equal(target.scenarios.base.capex_pcts[0], target.scenarios.base.capex_pcts[5])
  const stress = evaluate(target, 60).stress!
  assert.ok(stress.investment.delta < 0)
  assert.ok(stress.combined.value <= stress.investment.value)
})

test('Anti-overfitting v2: deceleration negative Year-1 growth, margin slide, two-cycle digestion & inventory spread', () => {
  const decelCf: CompanyFacts = {
    facts: {
      'us-gaap': {
        // 5Y strong CAGR (+16%/yr) followed by sharp latest-year contraction (-4%) & OPM slide (-4pp)
        Revenues: fySeries([2.0e9, 2.8e9, 3.6e9, 4.2e9, 4.03e9]),
        OperatingIncomeLoss: fySeries([0.36e9, 0.56e9, 0.83e9, 1.01e9, 0.806e9]),
        NetIncomeLoss: fySeries([0.28e9, 0.44e9, 0.65e9, 0.79e9, 0.62e9]),
        NetCashProvidedByUsedInOperatingActivities: fySeries([0.32e9, 0.48e9, 0.7e9, 0.85e9, 0.68e9]),
        PaymentsToAcquirePropertyPlantAndEquipment: fySeries([0.05e9, 0.06e9, 0.07e9, 0.08e9, 0.08e9]),
        DepreciationAndAmortization: fySeries([0.04e9, 0.05e9, 0.06e9, 0.07e9, 0.07e9]),
        InterestExpense: fySeries([0.01e9, 0.01e9, 0.01e9, 0.01e9, 0.01e9]),
        CashAndCashEquivalentsAtCarryingValue: balFact(1.0e9),
        LongTermDebt: balFact(0),
        StockholdersEquity: balFact(2.5e9),
        InventoryNet: {
          units: {
            USD: [
              { form: '10-K', end: '2024-12-31', filed: '2025-02-15', val: 0.4e9 },
              { form: '10-K', end: '2025-12-31', filed: '2026-02-15', val: 0.56e9 },
            ],
          },
        },
        WeightedAverageNumberOfDilutedSharesOutstanding: fySeries(
          [0.1e9, 0.1e9, 0.1e9, 0.1e9, 0.1e9],
          'shares',
        ),
      },
    },
  }
  const snap = usSnapshot('FADE', 40, decelCf)!
  assert.ok(snap.rev_cagr_pct! > 15)
  assert.ok(snap.recent_rev_yoy_pct! < -3)
  assert.ok(snap.opm_trend_pp! <= -3.5)
  assert.ok(snap.inv_vs_rev_spread_pct! > 30)
  assert.ok(snap.red_flags.some((f) => f.includes('存货增速高于营收')))

  const screened = screen(snap, { strict: true })
  assert.ok(screened.warnings.some((w) => w.includes('营收显著失速')))
  assert.ok(screened.warnings.some((w) => w.includes('盈利能力边际下滑')))

  const target = buildTarget(snap, 'Fading Brand Co', 'Consumer Discretionary', fallbackMacro)
  assert.equal(target.model_type, 'fcff_dcf')
  // Year-1 growth must be negative instead of floored at +2.5%
  assert.ok(target.scenarios.base.rev_growths[0] < 0)
  // The two troughs belong to the operating sensitivity, not the base case.
  const margins = target.scenarios.base.ebit_margins
  for (const i of [2, 6]) assert.ok(Math.abs(margins[i] - (margins[i - 1] + margins[i + 1]) / 2) < 0.00015)
  assert.ok(evaluate(target, 40).stress!.operating.delta < 0)
  // No automatic 1.01x margin expansion
  assert.ok(target.scenarios.base.ebit_margins[9] <= target.scenarios.base.ebit_margins[0])

  const ev = evaluate(target, 40, fallbackMacro, '2026-12-26')
  assert.ok(ev.zero_growth_val !== null && ev.zero_growth_val > 0)
  assert.ok(ev.overfit_warnings.length > 0)
  assert.equal(ev.draft_verdict, '折价待排雷', 'decelerating/high-MoS draft must be routed to 折价待排雷')
})

test('Anti-overfitting v2: CN receivables spread, CIP pulse, payout haircut, forward EPS cliff & rankPassed cap', () => {
  const cnMain = [2025, 2024, 2023, 2022, 2021].map((yr, i) => ({
    REPORT_DATE: `${yr}-12-31`,
    PARENTNETPROFIT: 2e9,
    TOTALOPERATEREVE: (20 - i * 0.4) * 1e9,
    BPS: 15,
    EPSJB: 2,
    ROEJQ: 14,
    ROIC: 13,
  }))
  const cnBal = [
    {
      REPORT_DATE: '2025-12-31',
      SHARE_CAPITAL: 1e9,
      MONETARYFUNDS: 4e9,
      TOTAL_PARENT_EQUITY: 15e9,
      ACCOUNTS_RECE: 4.5e9,
      INVENTORY: 2e9,
      CIP: 2.0e9,
      FIXED_ASSET: 6.0e9,
    },
    {
      REPORT_DATE: '2024-12-31',
      SHARE_CAPITAL: 1e9,
      MONETARYFUNDS: 4e9,
      TOTAL_PARENT_EQUITY: 14e9,
      ACCOUNTS_RECE: 3.0e9,
      INVENTORY: 1.9e9,
      CIP: 1.0e9,
      FIXED_ASSET: 5.8e9,
    },
  ]
  const cnInc = [2025, 2024, 2023, 2022, 2021].map((yr, i) => ({
    REPORT_DATE: `${yr}-12-31`,
    TOTAL_OPERATE_INCOME: (20 - i * 0.4) * 1e9,
    OPERATE_PROFIT: 2.5e9,
    FE_INTEREST_EXPENSE: 0.1e9,
    TOTAL_PROFIT: 2.5e9,
    INCOME_TAX: 0.4e9,
    PARENT_NETPROFIT: 2.0e9,
  }))
  const cnCf = [2025, 2024, 2023, 2022, 2021].map((yr) => ({
    REPORT_DATE: `${yr}-12-31`,
    NETCASH_OPERATE: 2.5e9,
    CONSTRUCT_LONG_ASSET: 0.5e9,
    ASSIGN_DIVIDEND_PORFIT: 0.4e9,
  }))
  const cnSnap = cnSnapshot('600888.SH', 22, cnMain, cnBal, cnInc, cnCf, 22)!
  assert.ok(cnSnap.ar_vs_rev_spread_pct! > 40)
  assert.ok(cnSnap.cip_to_ppe_pct! > 30 && cnSnap.cip_yoy_pct! >= 100)
  assert.ok(cnSnap.cum_fcf_to_ni_pct! >= 90)
  assert.ok(cnSnap.red_flags.some((f) => f.includes('应收增速高于营收')))
  assert.ok(cnSnap.red_flags.some((f) => f.includes('在建工程脉冲')))

  // Retained FCF payout haircut & forward EPS cliff
  const lowPay = buildTarget(
    { ...cnSnap, shareholder_payout_pct: 15 },
    'LowPayout',
    'Industrials',
    fallbackMacro,
  )
  const highPay = buildTarget(
    { ...cnSnap, shareholder_payout_pct: 95 },
    'HighPayout',
    'Industrials',
    fallbackMacro,
  )
  assert.ok(lowPay.model_type === 'fcff_dcf' && highPay.model_type === 'fcff_dcf')
  assert.ok(lowPay.dist_oe0 < highPay.dist_oe0)

  const fwdCliff = buildTarget(
    { ...cnSnap, forward_eps_vs_ttm_pct: -25 },
    'FwdCliff',
    'Industrials',
    fallbackMacro,
  )
  assert.ok(fwdCliff.model_type === 'fcff_dcf')
  assert.deepEqual(fwdCliff.scenarios.base.ebit_margins, highPay.scenarios.base.ebit_margins)
  assert.ok(evaluate(fwdCliff, 22).stress!.forward.delta < 0)
  assert.equal(evaluate(lowPay, 22).base_val, evaluate(highPay, 22).base_val)
  assert.ok(evaluate(lowPay, 22).holder_irr_pct! < evaluate(highPay, 22).holder_irr_pct!)
  const zero = cnSnapshot(
    '600888.SH',
    22,
    cnMain,
    cnBal,
    cnInc,
    cnCf.map((r, i) => ({ ...r, ASSIGN_DIVIDEND_PORFIT: i < 3 ? 0 : 1.9e9 })),
    22,
  )!
  assert.equal(zero.shareholder_payout_pct, 0)
  const missing = cnSnapshot('600888.SH', 22, cnMain, cnBal, cnInc, cnCf.slice(0, 2), 22)!
  assert.equal(missing.shareholder_payout_pct, null)
  assert.equal(missing.cum_fcf_to_ni_pct, null)
  assert.ok(screen(missing).fail_reasons.some((x) => x.includes('资料待核')))
  const noBS = cnSnapshot('600888.SH', 22, cnMain, [], cnInc, cnCf, 22, { name: '制造' })!
  assert.equal(noBS.is_financial, false)
  assert.ok(screen(noBS).fail_reasons.some((x) => x.includes('资料待核')))
  const withBank = cnSnapshot(
    '600888.SH',
    22,
    cnMain,
    cnBal.map((r) => ({ ...r, ACCEPT_DEPOSIT_INTERBANK: 1e9 })),
    cnInc,
    cnCf,
    22,
    { name: '制造' },
  )!
  assert.equal(withBank.is_financial, false)
  assert.ok(withBank.red_flags.some((s) => s.includes('财务公司')))
  const series = [9, 9, 9, 13, 13, 13, 13, 13].map((ROIC, i) => ({
    ...cnMain[0],
    REPORT_DATE: 2025 - i + '-12-31',
    ROEJQ: 10,
    ROIC,
  }))
  const full = cnSnapshot('600888.SH', 22, series, cnBal, cnInc, cnCf, 22)!
  assert.equal(full.roic_pct, 9)
  assert.equal(cnQuickStage0('600888.SH', 22, series, 22).pass, false)
  assert.ok(screen(full).fail_reasons.includes('ROIC 与 ROE 均未达标'))

  // rankPassed puts clean compounder ahead of extreme-MoS 折价待排雷, and caps MoS at 30%
  const rows = [
    {
      symbol: 'TRAP',
      draft_verdict: '折价待排雷',
      mos_pct: 62,
      zero_growth_mos_pct: -10,
      triage_score: 12,
      fcf_ex_sbc_yield_pct: 8,
    },
    {
      symbol: 'CLEAN',
      draft_verdict: '初估值得精算',
      mos_pct: 22,
      zero_growth_mos_pct: 12,
      triage_score: 25,
      fcf_ex_sbc_yield_pct: 7,
    },
    {
      symbol: 'FLOOR',
      draft_verdict: '初估值得精算',
      mos_pct: 32,
      zero_growth_mos_pct: 18,
      triage_score: 24,
      fcf_ex_sbc_yield_pct: 7,
    },
    {
      symbol: 'NOFLOOR',
      draft_verdict: '初估值得精算',
      mos_pct: 48,
      zero_growth_mos_pct: -5,
      triage_score: 24,
      fcf_ex_sbc_yield_pct: 7,
    },
  ] as ScanRow[]
  rankPassed(rows)
  assert.deepEqual(
    rows.map((r) => r.symbol),
    ['CLEAN', 'FLOOR', 'NOFLOOR', 'TRAP'],
  )
  assert.equal(rows[3].symbol, 'TRAP', 'overfit 折价待排雷 never jumps ahead of clean 初估值得精算')
})

test('rolling 52/53 week comparable period, adjacent FY and annual tag transition', () => {
  const row = (start: string, end: string, val: number, form = '10-Q') => ({
    start,
    end,
    val,
    filed: end,
    form,
  })
  const old = {
    units: {
      USD: [
        row('2022-04-03', '2023-04-01', 80, '10-K'),
        row('2023-04-02', '2024-03-30', 100, '10-K'),
        row('2023-04-02', '2023-09-30', 40),
      ],
    },
  }
  const recent = {
    units: {
      USD: [
        row('2024-03-31', '2025-04-05', 120, '10-K'),
        row('2024-03-31', '2024-09-28', 60),
        row('2025-04-06', '2025-10-04', 70),
      ],
    },
  }
  const t = flow({ old, recent }, 'recent', 'old')
  assert.equal(t.date, '2025-10-04')
  assert.equal(t.amount, 130)
  assert.equal(t.prior, 120)
  assert.equal(t.annual.size, 3)
  const broken = { units: { USD: recent.units.USD.slice(1) } }
  assert.notEqual(flow({ old, broken }, 'broken', 'old').date, '2025-10-04')
})

const stableCompany = () => {
  const fy = (n: number, unit = 'USD') => fySeries(Array(5).fill(n), unit)
  return {
    Revenues: fy(10e9),
    OperatingIncomeLoss: fy(2e9),
    NetIncomeLoss: fy(1.5e9),
    NetCashProvidedByUsedInOperatingActivities: fy(2e9),
    PaymentsToAcquirePropertyPlantAndEquipment: fy(0.3e9),
    DepreciationAndAmortization: fy(0.3e9),
    ShareBasedCompensation: fy(0.1e9),
    PaymentsOfDividends: fy(1e9),
    WeightedAverageNumberOfDilutedSharesOutstanding: fy(1e9, 'shares'),
    StockholdersEquity: balFact(5e9),
    CashAndCashEquivalentsAtCarryingValue: balFact(1e9),
  }
}
test('stale equity, redeemable interests and consolidated profit never mix different periods', () => {
  const facts = stableCompany()
  const old = balFact(8e9)
  old.units.USD[0].end = '2016-12-31'
  const snap = usSnapshot('XYZ', 15, {
    facts: {
      'us-gaap': {
        ...facts,
        StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: old,
        RedeemableNoncontrollingInterestEquityCarryingAmount: balFact(15419000),
        NetIncomeLoss: fySeries([1e9]),
        ProfitLoss: fySeries(Array(5).fill(1.6e9)),
        NetIncomeLossAttributableToNoncontrollingInterest: fySeries(Array(5).fill(0.1e9)),
      },
    },
  })!
  assert.equal(snap.nci_b, 0.015419)
  assert.equal(snap.ni_b, 1.5)
  assert.equal(snap.income_tag, 'ProfitLoss')
  assert.ok(snap.data_notes?.length)
  const broken = usSnapshot('XYZ', 15, {
    facts: { 'us-gaap': { ...facts, NetIncomeLoss: fySeries([1e9]) } },
  })!
  assert.ok(screen(broken).fail_reasons.some((x) => x.includes('资料待核')))
  const { ShareBasedCompensation, ...rest } = facts
  const unknown = usSnapshot('XYZ', 15, { facts: { 'us-gaap': rest } })!
  assert.equal(unknown.cum_fcf_to_ni_pct, null)
  assert.equal(unknown.fcf_to_ni_pct, null)
  assert.ok(screen(unknown).fail_reasons.some((x) => x.includes('股权激励')))
  const negative = usSnapshot('XYZ', 15, {
    facts: { 'us-gaap': { ...facts, ProceedsFromIssuanceOfCommonStock: fySeries(Array(5).fill(1.2e9)) } },
  })!
  assert.ok(negative.shareholder_payout_pct! < 0)
})
test('end-to-end FCFF verdict ignores prose and applies structured EPS and extreme-discount reviews', () => {
  const snap = usSnapshot('XYZ', 15, { facts: { 'us-gaap': stableCompany() } })!
  const model = buildTarget(snap, 'Stable Brand', 'Consumer Staples', fallbackMacro)
  assert.equal(model.model_type, 'fcff_dcf')
  assert.equal(model.scenarios.base.ebit_margins[0], 0.2)
  const day = '2026-02-18'
  const price = evaluate(model, 15, fallbackMacro, day).base_val * 0.82
  const row = { ...screen({ ...snap, price }), name: 'Stable Brand', indices: [], sector: 'Consumer Staples' }
  assert.equal(row.passed, true)
  const auto = scanFigures(row, fallbackMacro, day)
  assert.equal(auto.draft_verdict, '初估值得精算')
  const before = evaluate(model, price, fallbackMacro, day)
  assert.equal(before.flag_count, 0)
  assert.deepEqual(
    evaluate({ ...model, analysis_notes: ['周期、反过拟合、预警、L2'] }, price, fallbackMacro, day),
    before,
  )
  assert.equal(
    scanFigures({ ...row, forward_eps_vs_ttm_pct: -20 }, fallbackMacro, day).draft_verdict,
    '折价待排雷',
  )
  assert.equal(evaluate(model, price * 0.5, fallbackMacro, day).extreme_discount, true)
})
test('US financials use actual fiscal ROE versus normal and skip industrial cash tests', () => {
  const capital = [5, 5, 5, 5, 8].map((n, i) => ({
    ...balFact(n * 1e9).units.USD[0],
    end: 2021 + i + '-12-31',
  }))
  const snap = usSnapshot(
    'XYZ',
    15,
    {
      facts: {
        'us-gaap': {
          ...stableCompany(),
          StockholdersEquity: { units: { USD: capital } },
          NetCashProvidedByUsedInOperatingActivities: fySeries(Array(5).fill(0)),
        },
      },
    },
    undefined,
    undefined,
    { sector: 'Financials', name: 'Example Bank' },
  )!
  assert.ok(snap.is_financial)
  assert.ok(snap.latest_fy_roe_pct! < snap.roe_pct!)
  assert.ok(screen(snap).passed)
  assert.ok(screen(snap).warnings.some((x) => x.includes('ROE')))
})
test('HK non-December financial year compares two rolling periods and never substitutes last FY', () => {
  const rows = [
    ['2025-09-30', 30],
    ['2025-03-31', 100],
    ['2024-09-30', 20],
    ['2024-03-31', 80],
    ['2023-09-30', 10],
  ].map(([d, n]) => ({
    REPORT_DATE: String(d),
    DATE_TYPE_CODE: String(d).endsWith('03-31') ? '001' : '002',
    OPERATE_INCOME: Number(n) * 1e9,
    OPERATE_PROFIT: Number(n) * 2e8,
    HOLDER_PROFIT: Number(n) * 1e8,
    BPS: 5,
  }))
  assert.equal(hkSnapshot('0700.HK', 100, rows, fallbackMacro, 200)!.recent_rev_yoy_pct, 22.2)
  assert.equal(hkSnapshot('0700.HK', 100, rows.slice(0, -1), fallbackMacro, 200)!.recent_rev_yoy_pct, null)
  assert.equal(validCnCache([rows, rows, rows, rows]), false)
})

test('foreign SEC filings use statement currency for US GAAP and accept Canadian 40-F', () => {
  const values = Array(5).fill(1e9)
  const eur = usSnapshot(
    'XYZ',
    15,
    {
      facts: {
        'us-gaap': {
          NetIncomeLoss: fySeries(values, 'EUR', '20-F'),
          StockholdersEquity: balFact(5e9, 'EUR', '20-F'),
          Revenues: fySeries(
            values.map((n) => n * 8),
            'EUR',
            '20-F',
          ),
        },
      },
    },
    25,
    { EUR: 1.1 },
  )!
  assert.ok(screen(eur, { asOf: '2026-12-28' }).data_gaps.some(msg => msg.includes('185')))
  assert.equal(eur.statement_currency, 'EUR')
  assert.equal(eur.ni_b, 1.1)
  assert.equal(eur.rev_b, 8.8)
  assert.equal(eur.equity_b, 5.5)
  const cad = usSnapshot(
    'XYZ',
    15,
    {
      facts: {
        'ifrs-full': {
          ProfitLossAttributableToOwnersOfParent: fySeries(values, 'USD', '40-F'),
          EquityAttributableToOwnersOfParent: balFact(5e9, 'USD', '40-F'),
        },
      },
    },
    25,
  )!
  assert.equal(cad.ni_b, 1)
  assert.equal(cad.report_end, '2025-12-31')
})
