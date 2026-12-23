import { now, policy, round, fallbackMacro, ticker, type Quote } from './model.js'
import { cnSnapshot, usSnapshot, screen, type CompanyFacts, type Statement } from './financials.js'
import { read, save } from './storage.js'

const secAgent = process.env.SEC_USER_AGENT || 'BuffettScreener/1.0 (contact@localhost.dev)'
async function request(url: string, agent = 'Mozilla/5.0') {
  const r = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw Error(new URL(url).hostname + ' 返回 ' + r.status)
  return r
}
async function json<T>(url: string, agent?: string): Promise<T> {
  return (await request(url, agent)).json() as Promise<T>
}
export function parseQuotes(text: string) {
  const quotes: Record<string, Quote> = {}
  for (const line of text.split('\n')) {
    const match = /^v_([\w.]+)="([^"]+)"/.exec(line.trim())
    if (!match) continue
    const f = match[2].split('~'),
      price = Number(f[3]),
      prior = Number(f[4]),
      cap = Number(f[45])
    if (!Number.isFinite(price) || price <= 0) continue
    quotes[match[1]] = {
      price,
      name: f[1],
      change_pct: prior > 0 ? round((price / prior - 1) * 100) : 0,
      total_mcap_b: cap > 0 ? round(cap * 0.1, 3) : null,
    }
  }
  return quotes
}
export async function getQuotes(codes: string[]) {
  const unique = [...new Set(codes)],
    quotes: Record<string, Quote> = {}
  for (let i = 0; i < unique.length; i += 60) {
    const r = await request('https://qt.gtimg.cn/q=' + unique.slice(i, i + 60).join(','))
    Object.assign(quotes, parseQuotes(new TextDecoder('gbk').decode(await r.arrayBuffer())))
  }
  return quotes
}
async function yahoo(symbol: string) {
  try {
    const result = await json<{ chart: { result: { meta: { regularMarketPrice: number } }[] } }>(
      'https://query1.finance.yahoo.com/v8/finance/chart/' +
        encodeURIComponent(symbol) +
        '?interval=1d&range=5d',
    )
    const price = result.chart.result[0].meta.regularMarketPrice
    return price > 0 ? price : null
  } catch {
    return null
  }
}
export async function rates(previous = fallbackMacro) {
  const [us, hkd, usd] = await Promise.all([
    process.env.US_RF_OVERRIDE ? null : yahoo('^TNX'),
    yahoo('HKDCNY=X'),
    yahoo('CNY=X'),
  ])
  const missing = [
    !us && !process.env.US_RF_OVERRIDE ? '美债' : null,
    !hkd ? 'HKD/CNY' : null,
    !usd ? 'USD/CNY' : null,
  ].filter(Boolean)
  return {
    macro: {
      us_10y_rf:
        Number(process.env.US_RF_OVERRIDE) ||
        (us && us > 0.5 && us < 15 ? round(us / 100, 5) : previous.us_10y_rf),
      cn_10y_rf: Number(process.env.CN_RF_OVERRIDE) || previous.cn_10y_rf,
      hkd_cny: hkd ? round(hkd, 4) : previous.hkd_cny,
      usd_cny: usd ? round(usd, 4) : previous.usd_cny,
    },
    warning: missing.length ? missing.join('、') + ' 沿用上次值或默认值' : '',
  }
}
type Security = ReturnType<typeof ticker> & { name: string; sector?: string }
export type Constituent = Security & { indices: string[] }
export type Market = 'CN' | 'US'
async function constituents(index: string, refresh: boolean) {
  const cn = /^\d+$/.test(index),
    file = 'cache/' + (cn ? 'cn' : 'us') + '_index_' + index + '.json'
  const cached = read<Security[]>(file, [], 72)
  if (cached.length && !refresh) return cached
  const rows: Security[] = []
  if (cn) {
    for (let page = 1; ; page++) {
      const data = await json<{
        result: {
          data: { SECUCODE: string; SECURITY_CODE: string; SECURITY_NAME_ABBR: string }[]
          pages: number
        }
      }>(
        `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_INDEX_CONSTITUENT&columns=SECUCODE,SECURITY_CODE,SECURITY_NAME_ABBR&filter=(INDEX_CODE=%22${index}%22)&pageSize=500&pageNumber=${page}`,
      )
      for (const row of data.result.data)
        rows.push({ ...ticker(row.SECUCODE || row.SECURITY_CODE), name: row.SECURITY_NAME_ABBR })
      if (page >= data.result.pages || !data.result.data.length) break
    }
  } else if (index === 'SP500') {
    const csv = await (
      await request(
        'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv',
        secAgent,
      )
    ).text()
    for (const line of csv.trim().split(/\r?\n/).slice(1)) {
      const [symbol, name, sector] = line
        .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
        .map((v) => v.replace(/^"|"$/g, '').replaceAll('""', '"'))
      rows.push({ ...ticker(symbol), name, sector })
    }
  } else {
    const html = await (
      await request(
        'https://www.slickcharts.com/nasdaq100',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      )
    ).text()
    for (const tr of html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs)) {
      const cells = [...tr[1].matchAll(/<td\b[^>]*>(.*?)<\/td>/gs)].map((m) =>
        m[1].replace(/<[^>]+>/g, '').trim(),
      )
      if (/^\d+$/.test(cells[0]) && /^[A-Z]{1,5}(\.[A-Z])?$/.test(cells[2]))
        rows.push({ ...ticker(cells[2]), name: cells[1] })
    }
  }
  if (!rows.length) throw Error(index + ' 成分股获取失败')
  save(file, rows)
  return rows
}
export async function universe(market: Market, refresh = false) {
  const indices = market === 'CN' ? policy.universe.cn_indices : policy.universe.us_indices
  const map = new Map<string, Constituent>()
  for (const { code } of indices)
    for (const row of await constituents(code, refresh)) {
      const previous = map.get(row.symbol)
      if (!previous) map.set(row.symbol, { ...row, market, indices: [code] })
      else if (!previous.indices.includes(code)) previous.indices.push(code)
    }
  return [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
}
export async function cikMap(refresh = false) {
  const file = 'cache/sec_cik_map.json',
    cached = read<Record<string, string> | null>(file, null, 168)
  if (cached && !refresh) return cached
  const data = await json<Record<string, { ticker: string; cik_str: number }>>(
    'https://www.sec.gov/files/company_tickers.json',
    secAgent,
  )
  const map = Object.fromEntries(
    Object.values(data).map((r) => [r.ticker.toUpperCase(), String(r.cik_str).padStart(10, '0')]),
  )
  save(file, map)
  return map
}
// Rate limit each provider across manual additions and scheduled scan workers.
const next = { US: 0, CN: 0 }
async function wait(market: Market) {
  const start = Math.max(next[market], Date.now())
  next[market] = start + (market === 'US' ? 185 : 125)
  if (start > Date.now()) await Bun.sleep(start - Date.now())
}
export async function financials(symbol: string, quote: Quote, map?: Record<string, string>) {
  const { market } = ticker(symbol)
  if (market === 'HK') throw Error('港股新标的请先在析衡分析，支持从研究库查看报告')
  if (market === 'US') {
    const ciks = map || (await cikMap())
    const cik = ciks[symbol] || ciks[symbol.replace('-', '')]
    if (!cik) return null
    await wait('US')
    const facts = await json<CompanyFacts>(
      `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`,
      secAgent,
    )
    return usSnapshot(symbol, quote.price, facts, quote.total_mcap_b)
  }
  const report = async (type: string, size: number) => {
    await wait('CN')
    const data = await json<{ result?: { data: Statement[] } }>(
      `https://datacenter.eastmoney.com/securities/api/data/get?type=RPT_F10_FINANCE_${type}&sty=ALL&filter=(SECUCODE=%22${symbol}%22)&p=1&ps=${size}&sr=-1&st=REPORT_DATE`,
    )
    return data.result?.data || []
  }
  const statements = await Promise.all([
    report('MAINFINADATA', 24),
    report('GBALANCE', 4),
    report('GINCOME', 24),
    report('GCASHFLOW', 8),
  ])
  return cnSnapshot(symbol, quote.price, ...statements, quote.total_mcap_b)
}
export type ScanRow = ReturnType<typeof screen> & { name: string; indices: string[]; sector?: string }
export async function scan(
  markets: Market[],
  limit: number,
  workers = 6,
  refresh = false,
  onProgress?: (done: number, total: number) => void,
) {
  const counts: Partial<Record<Market, number>> = {},
    queue: Constituent[] = []
  for (const m of markets) {
    const list = await universe(m, refresh)
    counts[m] = list.length
    queue.push(...list.slice(0, limit || list.length))
  }
  const quotes = await getQuotes(queue.map((item) => item.quote_code)),
    map = markets.includes('US') ? await cikMap(refresh) : {}
  let done = 0
  const results: ScanRow[] = []
  const iter = queue.values()
  async function processNext() {
    for (const item of iter) {
      try {
        const q = quotes[item.quote_code]
        if (!q) continue
        const snap = await financials(item.symbol, q, map)
        if (snap)
          results.push({
            ...screen(snap),
            name: item.name || q.name || item.symbol,
            indices: item.indices,
            sector: item.sector,
          })
      } catch {
        /* Individual missing reports count toward the disclosed coverage shortfall. */
      } finally {
        onProgress?.(++done, queue.length)
      }
    }
  }
  await Promise.all(Array.from({ length: clampWorkers(workers) }, processNext))
  if (!results.length) throw Error('未获取到财报，保留上次结果')
  const passed = results
    .filter((r) => r.passed)
    .sort(
      (a, b) =>
        b.triage_score - a.triage_score || (b.fcf_ex_sbc_yield_pct ?? -99) - (a.fcf_ex_sbc_yield_pct ?? -99),
    )
  const rejected = results.filter((r) => !r.passed)
  return {
    generated_at: now(),
    passed,
    rejected,
    stats: {
      markets,
      universe_counts: counts,
      scanned_target_count: queue.length,
      fetched_financials_count: results.length,
      passed_count: passed.length,
      rejected_count: rejected.length,
    },
  }
}
const clampWorkers = (n: number) => Math.max(1, Math.min(8, n))
export type Scan = Awaited<ReturnType<typeof scan>>
