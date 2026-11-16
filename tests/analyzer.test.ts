import assert from 'node:assert/strict'
import { afterAll, afterEach, describe, mock, spyOn, test } from 'bun:test'
import { analyzeRiskModule, analyzeSymbol } from '../src/services/analyzer.js'

const sourceUrl = 'https://www.siemens-energy.com/global/en/home/investor-relations.html'
const research = (id: string) => ({
  id, title: id, conclusion: '待验证', evidence: '以公开披露为准',
  risk: '收入低于阈值时复核', rating: 'uncertain', sourceUrls: [sourceUrl],
})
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
}

interface RequestBody {
  text: { format: { name: string } }
  max_output_tokens: number
  model: string
  reasoning: { effort: string }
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
    const calls = new Map<string, RequestBody[]>()
    spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(init?.body as string) as RequestBody
      const name = body.text.format.name
      const history = calls.get(name) ?? []
      history.push(body)
      calls.set(name, history)
      const result = respond(body, history.length)
      return result instanceof Response ? result
        : new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    return calls
  }

  test('completes four modules without changing model, research or sources', async () => {
    const calls = setup((body) => complete(body.text.format.name))
    const result = await analyzeSymbol('ENR.DE')
    assert.equal(result.analysis.company.symbol, 'ENR.DE')
    assert.equal(result.analysis.company.currency, 'EUR')
    assert.equal(result.analysis.research.length, 6)
    assert.equal(result.sourceCount, 1)
    assert.ok(result.analysis.research.every(module => module.sourceUrls[0] === sourceUrl))
    assert.equal(calls.size, 4)
    for (const [request] of calls.values()) {
      assert.equal(request.model, 'gpt-6-sol')
      assert.equal(request.reasoning.effort, 'xhigh')
      assert.equal(request.max_output_tokens, 25000)
    }
  })

  test('only retries the truncated module with a larger budget', async () => {
    const calls = setup((body, attempt) => body.text.format.name === 'stock_foundation' && attempt === 1
      ? incomplete() : complete(body.text.format.name))
    await analyzeSymbol('ENR.DE')
    assert.deepEqual(calls.get('stock_foundation')?.map(call => call.max_output_tokens), [25000, 50000])
    for (const [name, requests] of calls) if (name !== 'stock_foundation') assert.equal(requests.length, 1)
  })

  test('keeps API backoff separate from the output-budget retry', async () => {
    const originalTimeout = globalThis.setTimeout
    spyOn(globalThis, 'setTimeout').mockImplementation(((callback, milliseconds, ...args) =>
      originalTimeout(callback, milliseconds === 5000 ? 1 : milliseconds, ...args)) as typeof setTimeout)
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

  test('applies the same budget and bounded retry to risk-only analysis', async () => {
    const calls = setup((body, attempt) => attempt === 1 ? incomplete() : complete(body.text.format.name))
    const result = await analyzeRiskModule('ENR.DE')
    assert.equal(result.module.id, 'risk')
    assert.deepEqual(calls.get('stock_risk_countercase')?.map(call => call.max_output_tokens), [25000, 50000])
    assert.equal(calls.size, 1)
  })
})
