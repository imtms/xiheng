import assert from 'node:assert/strict'
import { afterAll, afterEach, describe, mock, spyOn, test } from 'bun:test'
import { analyzeRiskModule, analyzeSymbol, runWatchAnalysis } from '../src/services/analyzer.js'
import { checkSchema } from '../src/screener/watch-service.js'

const sourceUrl = 'https://www.siemens-energy.com/global/en/home/investor-relations.html'
const research = (id: string) => ({
  id, title: id, conclusion: '待验证', evidence: '以公开披露为准',
  risk: '收入低于阈值时复核', rating: 'uncertain', sourceUrls: [sourceUrl],
})
const makeRevs = (baseRev: number, growth: number) =>
  Array.from({ length: 10 }, (_, idx) => Math.round(baseRev * Math.pow(1 + growth, idx + 1) * 10) / 10)

const parts: Record<string, object> = {
  stock_foundation: {
    company: { name: 'Siemens Energy AG', symbol: 'ENR.DE', market: 'XETRA', sector: 'energy', currency: 'EUR', price: 100, priceAsOf: '2026-11-11' },
    thesis: { oneLine: '研究初稿', whyIt: '业务', whyNow: '披露', fear: '风险', edge: '证据' },
    research: ['business', 'industry'].map(research), caveats: [],
  },
  stock_moat_governance: { research: ['moat', 'management'].map(research), caveats: [] },
  stock_finance_risk: { research: ['financials', 'risk'].map(research), caveats: [] },
  stock_risk_countercase: { research: [research('risk')], caveats: [] },
  stock_value_monitor: {
    valuation: { holdingYears: 3, scenarios: ['bear', 'base', 'bull'].map((id, i) => ({ id, label: id, value: 80 + i * 40, probability: i === 1 ? 50 : 25, note: '假设' })) },
    kpis: [], catalysts: [], review: { nextReviewDate: '2027-01-10', reason: '季度披露复核' }, caveats: [],
  },
  stock_strict_dcf: {
    applicable: true,
    notApplicableReason: null,
    reportingCurrency: 'EUR',
    tradingCurrency: 'EUR',
    fxRateToTrading: 1,
    fxNote: '同币种无需换算',
    unitScale: 1_000_000,
    unitLabel: '百万欧元',
    methodologyNote: 'SBC 已在 EBIT 内费用化；采用现金租金口径。',
    bridge: {
      balanceSheetDate: '2026-09-30',
      baseYearRevenue: 40000,
      unrestrictedCashAndStInv: 8000,
      restrictedCashExcluded: 500,
      minOperatingCash: 2000,
      cashRecognitionPct: 1,
      cashNote: '剔除 5 亿欧元受限现金',
      totalDebt: 3500,
      leaseAccountingMode: 'cash_rent_in_ebit',
      operatingLeaseDebt: 0,
      debtNote: '现金租金口径',
      debtLikeProvisions: [{ label: '质保与尾部风险准备', amount: 1500, note: 'Gamesa 质保准备金' }],
      nonOperatingInvestments: [],
      minorityMethod: 'economic_ev_share',
      minorityAmount: 3000,
      minorityProfitSharePct: 0.08,
      minorityNote: 'SEIL 少数股东经济价值',
      declaredExDividendCash: 0,
      postBsBuybackCash: 0,
      postBsNote: '无表后除权分红',
      basicShares: 800,
      rsuOptionDilutionShares: 15,
      shareUnitScale: 1_000_000,
      shareUnitLabel: '百万股',
      convertibleBonds: [],
      sharesNote: '含存量 RSU 摊薄',
    },
    scenarios: [
      {
        id: 'bear',
        label: '熊市',
        probability: 25,
        note: '风电修复偏慢',
        riskFreeRate: 0.028,
        beta: 1.25,
        equityRiskPremium: 0.055,
        costOfDebtPreTax: 0.04,
        debtWeight: 0.1,
        taxShieldRate: 0.25,
        waccNote: 'EUR WACC',
        perpetualGrowth: 0.02,
        ronic: 0.12,
        terminalNote: '保守终值',
        stubLabel: '',
        stubFractionOfYear: 0,
        stubRevenue: 0,
        stubEbit: 0,
        stubCapex: 0,
        firstFiscalYear: 2027,
        revenues10Y: makeRevs(40000, 0.05),
        ebitMargins10Y: Array(10).fill(0.08),
        capexPctRevs10Y: Array(10).fill(0.045),
        taxRate: 0.25,
        daPctRev: 0.04,
        deltaNwcPctDeltaRev: 0.02,
        extraReinvestmentPctRev: 0,
      },
      {
        id: 'base',
        label: '基准',
        probability: 50,
        note: '电网与燃气轮机稳健增长',
        riskFreeRate: 0.028,
        beta: 1.15,
        equityRiskPremium: 0.052,
        costOfDebtPreTax: 0.04,
        debtWeight: 0.1,
        taxShieldRate: 0.25,
        waccNote: 'EUR WACC',
        perpetualGrowth: 0.025,
        ronic: 0.16,
        terminalNote: '稳态终值',
        stubLabel: '',
        stubFractionOfYear: 0,
        stubRevenue: 0,
        stubEbit: 0,
        stubCapex: 0,
        firstFiscalYear: 2027,
        revenues10Y: makeRevs(40000, 0.08),
        ebitMargins10Y: Array(10).fill(0.12),
        capexPctRevs10Y: Array(10).fill(0.045),
        taxRate: 0.25,
        daPctRev: 0.04,
        deltaNwcPctDeltaRev: 0.02,
        extraReinvestmentPctRev: 0,
      },
      {
        id: 'bull',
        label: '牛市',
        probability: 25,
        note: '超周期利润率释放',
        riskFreeRate: 0.028,
        beta: 1.05,
        equityRiskPremium: 0.05,
        costOfDebtPreTax: 0.04,
        debtWeight: 0.1,
        taxShieldRate: 0.25,
        waccNote: 'EUR WACC',
        perpetualGrowth: 0.03,
        ronic: 0.2,
        terminalNote: '景气终值',
        stubLabel: '',
        stubFractionOfYear: 0,
        stubRevenue: 0,
        stubEbit: 0,
        stubCapex: 0,
        firstFiscalYear: 2027,
        revenues10Y: makeRevs(40000, 0.11),
        ebitMargins10Y: Array(10).fill(0.15),
        capexPctRevs10Y: Array(10).fill(0.045),
        taxRate: 0.25,
        daPctRev: 0.04,
        deltaNwcPctDeltaRev: 0.02,
        extraReinvestmentPctRev: 0,
      },
    ],
    sourceUrls: [sourceUrl],
    caveats: [],
  },
}

interface RequestBody {
  text: { format: { name: string } }
  max_output_tokens: number
  model: string
  reasoning: { effort: string }
  tool_choice?: string
  stream?: boolean
  input?: string
}

const complete = (name: string) => ({
  object: 'response', id: 'resp_test', status: 'completed', incomplete_details: null, error: null,
  output: [
    { type: 'web_search_call', id: 'ws_test', status: 'completed', action: { type: 'search', sources: [{ type: 'url', url: sourceUrl }] } },
    { type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(parts[name]), annotations: [] }] },
  ],
})
const incomplete = (reason = 'max_output_tokens') => ({
  object: 'response', id: 'resp_test', status: 'incomplete', incomplete_details: { reason }, error: null,
  output: [{ type: 'reasoning', id: 'rs_test', summary: [] }],
  usage: { output_tokens: 25000, output_tokens_details: { reasoning_tokens: 25000 } },
})

const toSseResponse = (payload: Record<string, unknown>) => {
  const terminalEvent = payload.status === 'incomplete' ? 'response.incomplete' : 'response.completed'
  const body = [
    'event: response.created',
    `data: ${JSON.stringify({ type: 'response.created', sequence_number: 0, response: { ...payload, status: 'in_progress', output: [] } })}`,
    '',
    `event: ${terminalEvent}`,
    `data: ${JSON.stringify({ type: terminalEvent, sequence_number: 1, response: payload })}`,
    '',
    '',
  ].join('\n')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('structured analysis responses', () => {
  const oldKey = process.env.OPENAI_API_KEY
  const oldUrl = process.env.OPENAI_BASE_URL
  process.env.OPENAI_API_KEY = 'test-only-no-network'
  process.env.OPENAI_BASE_URL = 'https://analysis.invalid/v1'
  afterAll(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = oldKey
    if (oldUrl === undefined) delete process.env.OPENAI_BASE_URL
    else process.env.OPENAI_BASE_URL = oldUrl
  })
  afterEach(() => mock.restore())

  const setup = (respond: (body: RequestBody, attempt: number) => object) => {
    const originalTimeout = globalThis.setTimeout
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback, ms, ...args) =>
      originalTimeout(callback, typeof ms === 'number' && ms <= 125_000 ? 1 : ms, ...args)) as typeof setTimeout)

    const calls = new Map<string, RequestBody[]>()
    spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(init?.body as string) as RequestBody
      const name = body.text.format.name
      const history = calls.get(name) ?? []
      history.push(body)
      calls.set(name, history)
      const result = respond(body, history.length)
      return result instanceof Response ? result : toSseResponse(result as Record<string, unknown>)
    })
    return calls
  }

  test('completes five streaming modules (parallel scenario valuation + strict DCF) with gpt-6.3-astra', async () => {
    const calls = setup((body) => complete(body.text.format.name))
    const result = await analyzeSymbol('ENR.DE')
    assert.equal(result.analysis.company.symbol, 'ENR.DE')
    assert.equal(result.analysis.company.currency, 'EUR')
    assert.equal(result.analysis.research.length, 6)
    assert.equal(result.sourceCount, 1)
    assert.ok(result.analysis.research.every(module => module.sourceUrls[0] === sourceUrl))

    assert.deepEqual(result.analysis.valuation.scenarios.map((s) => s.value), [80, 120, 160])

    const dcf = result.analysis.valuation.strictDcf
    assert.ok(dcf)
    assert.equal(dcf.applicable, true)
    assert.equal(dcf.scenarios.length, 3)
    assert.ok(typeof dcf.expectedValue === 'number' && dcf.expectedValue > 0)
    assert.ok(dcf.sensitivity?.rows.length === 5)

    assert.equal(calls.size, 5)
    for (const [request] of calls.values()) {
      assert.equal(request.model, 'gpt-6.3-astra')
      assert.equal(request.reasoning.effort, 'xhigh')
      assert.equal(request.max_output_tokens, 25000)
      assert.equal(request.stream, true)
    }
  })

  test('watch reviews request the configured model, required web search and evidence type', async () => {
    parts.watch_review = { results: [{ id: '1', evidence: 'not_due', verdict: 'unknown', nextCheck: '',
      value: null, note: '观察期未到', unit: '', url: '', date: '', published: '' }] }
    const calls = setup(body => complete(body.text.format.name))
    const response = await runWatchAnalysis(checkSchema, 'watch_review', 'sample')
    const request = calls.get('watch_review')![0]
    assert.equal(request.model, 'gpt-6.3-astra')
    assert.equal(request.tool_choice, 'required')
    assert.equal(response.data.results[0].evidence, 'not_due')
    assert.ok(response.urls.has(sourceUrl))
  })

  test('only retries the truncated module with a larger budget', async () => {
    const calls = setup((body, attempt) => body.text.format.name === 'stock_strict_dcf' && attempt === 1
      ? incomplete() : complete(body.text.format.name))
    await analyzeSymbol('ENR.DE')
    assert.deepEqual(calls.get('stock_strict_dcf')?.map(call => call.max_output_tokens), [25000, 50000])
    for (const [name, requests] of calls) if (name !== 'stock_strict_dcf') assert.equal(requests.length, 1)
  })

  test('keeps API backoff separate from the output-budget retry', async () => {
    const calls = setup((body, attempt) => {
      if (body.text.format.name !== 'stock_foundation') return complete(body.text.format.name)
      if (attempt === 1) return new Response(JSON.stringify({ error: { message: 'Rate limited', type: 'rate_limit_error' } }), { status: 429 })
      return attempt === 2 ? incomplete() : complete('stock_foundation')
    })
    await analyzeSymbol('ENR.DE')
    assert.deepEqual(calls.get('stock_foundation')?.map(call => call.max_output_tokens), [25000, 25000, 50000])
  })

  test('does not retry a permanent authentication error', async () => {
    const calls = setup((body) => body.text.format.name === 'stock_foundation'
      ? new Response(JSON.stringify({ error: { message: 'Invalid API key', type: 'authentication_error' } }), { status: 401 })
      : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /401/)
    assert.equal(calls.get('stock_foundation')?.length, 1)
  })

  test('stops at the maximum budget instead of retrying forever', async () => {
    const calls = setup((body) => body.text.format.name === 'stock_foundation' ? incomplete() : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /基础研究已达到 50000 token 上限/)
    assert.equal(calls.get('stock_foundation')?.length, 2)
  })

  test('does not accept JSON from an incomplete response', async () => {
    setup((body) => body.text.format.name === 'stock_foundation'
      ? { ...complete('stock_foundation'), ...incomplete(), output: complete('stock_foundation').output }
      : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /仍未完成/)
  })

  test('does not retry a refusal or expose its raw contents', async () => {
    const calls = setup((body) => body.text.format.name === 'stock_foundation'
      ? { ...complete('stock_foundation'), output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'test refusal' }] }] }
      : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /基础研究被模型拒绝或内容过滤/)
    assert.equal(calls.get('stock_foundation')?.length, 1)
  })

  test('does not retry content filtering', async () => {
    const calls = setup((body) => body.text.format.name === 'stock_foundation' ? incomplete('content_filter') : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /内容过滤/)
    assert.equal(calls.get('stock_foundation')?.length, 1)
  })

  for (const [description, text] of [['malformed JSON', '{'], ['schema mismatch', '{}']]) {
    test(`reports ${description} without accepting invalid data`, async () => {
      const calls = setup((body) => body.text.format.name === 'stock_foundation'
        ? { ...complete('stock_foundation'), output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }] }
        : complete(body.text.format.name))
      await assert.rejects(analyzeSymbol('ENR.DE'), /基础研究返回的内容未通过结构校验/)
      assert.equal(calls.get('stock_foundation')?.length, 1)
    })
  }

  test('reports an empty completed response explicitly', async () => {
    setup((body) => body.text.format.name === 'stock_foundation' ? { ...complete('stock_foundation'), output: [] } : complete(body.text.format.name))
    await assert.rejects(analyzeSymbol('ENR.DE'), /基础研究未生成完整结构化结果/)
  })

  test('injects optional screener forensic brief into finance/risk and strict DCF prompts', async () => {
    const calls = setup((body) => complete(body.text.format.name))
    await analyzeSymbol('ENR.DE', '法证预警：SBC 占营收 9.5%，AI 防御 L2')
    assert.ok(calls.get('stock_finance_risk')?.[0]?.input?.includes('SBC 占营收 9.5%'))
    assert.ok(calls.get('stock_strict_dcf')?.[0]?.input?.includes('AI 防御 L2'))
  })

  test('applies the same budget and bounded retry to risk-only analysis', async () => {
    const calls = setup((body, attempt) => attempt === 1 ? incomplete() : complete(body.text.format.name))
    const result = await analyzeRiskModule('ENR.DE')
    assert.equal(result.module.id, 'risk')
    assert.deepEqual(calls.get('stock_risk_countercase')?.map(call => call.max_output_tokens), [25000, 50000])
    assert.equal(calls.size, 1)
  })
})
