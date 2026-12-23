import { mkdirSync, rmdirSync } from 'node:fs'
import { now, ticker, type Quote, type Target, type Plan } from './model.js'
import { read, save, stateDir } from './storage.js'
import { initial, monitor, targets, stateSchema, sentinels, type State } from './portfolio.js'
import { financials, getQuotes, rates, type Scan } from './market.js'
import { buildTarget } from './analysis.js'
import { context, reportFor, fromReport } from './reports.js'
import { applyPlan } from './lab.js'
import type { Changes } from './calibration.js'
import { evaluate } from './valuation.js'

export class Conflict extends Error {}
export function load() {
  return stateSchema.parse(read('portfolio.json', initial()))
}
export function commit(state: State, expected: number) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const lock = stateDir + '/.write'
  try {
    mkdirSync(lock)
  } catch {
    throw new Conflict('工作台正在写入，请稍后刷新重试')
  }
  try {
    if (load().revision !== expected) throw new Conflict('数据已更新，请刷新后重试')
    const next = stateSchema.parse({ ...state, revision: expected + 1 })
    const report = monitor(next)
    save('portfolio.json', next)
    return report
  } finally {
    rmdirSync(lock)
  }
}
export function find(state: State, symbol: string) {
  const target = targets(state).get(ticker(symbol).symbol)
  if (!target) throw Error('未找到标的')
  return target
}
export async function detail(symbol: string) {
  const state = load(),
    target = find(state, symbol),
    quote = state.quotes[target.quote_code]
  if (!quote) throw Error('缺少价格，请先刷新行情')
  const date = quote.historical ? target.report_date : state.generated_at.slice(0, 10) || undefined
  let report = null,
    reportError = ''
  try {
    report = await context(target.symbol)
  } catch {
    reportError = '无法读取关联报告，以下仅显示已保存的研究数据。'
  }
  const ah = target.ah_pair_code
    ? monitor(state).ah_arbitrage.find((a) => a.symbol === target.symbol)
    : undefined
  return {
    target,
    quote,
    macro: state.macro,
    date,
    revision: state.revision,
    sentinels: sentinels(target),
    report,
    reportError,
    ah,
  }
}
export type Detail = Awaited<ReturnType<typeof detail>>
export function preview(symbol: string, changes: Changes, price?: number, plan?: Plan) {
  const s = load(),
    t = applyPlan(find(s, symbol), changes, plan, s.macro),
    q = s.quotes[t.quote_code]
  return evaluate(
    t,
    price ?? q?.price,
    s.macro,
    q?.historical ? t.report_date : s.generated_at.slice(0, 10) || undefined,
  )
}
export function update(
  symbol: string,
  revision: number,
  changes: Changes,
  status: Target['review_status'] | 'remove',
  plan?: Plan,
) {
  const s = load(),
    t = find(s, symbol)
  s.custom = s.custom.filter((c) => c.symbol !== t.symbol)
  if (status === 'remove') {
    if (t.source === 'preset') throw Error('预置标的不可移除')
    if (!t.overrides_preset) delete s.quotes[t.quote_code]
  } else {
    const q = s.quotes[t.quote_code]
    if (status === 'verified' && (!q || q.historical)) throw Error('请先刷新行情，再转入终审')
    const next = applyPlan(t, changes, plan, s.macro)
    s.custom.push({
      ...next,
      source: 'custom',
      review_status: status,
      verified_at: status === 'verified' ? now() : undefined,
    })
  }
  return commit(s, revision)
}
export const latestScan = () => read<Scan | null>('runs/latest_scan.json', null)
export async function prepare(raw: string, source: 'report' | 'scan' | 'live', state = load()) {
  const { symbol, quote_code } = ticker(raw)
  if (source === 'report') {
    const item = await reportFor(raw)
    if (!item) throw Error('研究库未找到此标的')
    return {
      target: fromReport(item.report),
      quote: { price: item.report.company.price, change_pct: 0, historical: true },
    }
  }
  if (source === 'scan') {
    const sheet = latestScan(),
      row = sheet?.passed.find((r) => r.symbol === symbol)
    if (!row || !sheet) throw Error('该标的不在本次通过名单，请重新获取财报')
    const target = buildTarget(row, row.name, row.sector || '', state.macro)
    target.report_date = sheet.generated_at.slice(0, 10)
    return { target, quote: { price: row.price, change_pct: 0, historical: true } }
  }
  const quote = (await getQuotes([quote_code]))[quote_code]
  if (!quote) throw Error('未获取到行情，请核对代码')
  const snapshot = await financials(symbol, quote)
  if (!snapshot) throw Error('未获取到可用财报，请核对代码或从已有报告带入')
  const sourceReport = await reportFor(symbol)
  return {
    target: buildTarget(
      snapshot,
      sourceReport?.listing.name || quote.name || symbol,
      sourceReport?.listing.sector || '',
      state.macro,
    ),
    quote,
  }
}
export function insert(state: State, target: Target, quote: Quote) {
  if (targets(state).has(target.symbol)) throw new Conflict('该标的已在工作台，请打开现有研究')
  state.custom.push({ ...target, review_status: 'draft', source: 'custom', analyzed_at: now() })
  state.quotes[target.quote_code] = quote
  return commit(state, state.revision)
}
export async function refresh() {
  const state = load()
  const codes = [
    ...new Set(
      [...targets(state).values()].flatMap((t) =>
        t.ah_pair_code ? [t.quote_code, t.ah_pair_code] : [t.quote_code],
      ),
    ),
  ]
  const [quotes, fx] = await Promise.all([getQuotes(codes), rates(state.macro)])
  const missing = codes.filter((k) => !quotes[k])
  if (missing.length) throw Error('行情不完整，保留原快照。缺失 ' + missing.join('、'))
  return commit({ ...state, quotes, ...fx, generated_at: now() }, state.revision)
}
