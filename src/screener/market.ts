import YahooFinance from 'yahoo-finance2'
import {
  marketCurrency,
  targetSchema,
  now,
  policy,
  round,
  fallbackMacro,
  ticker,
  type ExternalRating,
  type Macro,
  type Quote,
} from './model.js'
import {
  cnQuickStage0,
  cnSnapshot,
  hkSnapshot,
  usSnapshot,
  screen,
  type CompanyFacts,
  type Statement,
} from './financials.js'
import { buildTarget } from './analysis.js'
import { evaluate } from './valuation.js'
import { read, save } from './storage.js'

const secAgent = process.env.SEC_USER_AGENT || 'BuffettScreener/1.0 (contact@localhost.dev)'
const yahooClient = new YahooFinance({ suppressNotices: ['yahooSurvey'] })

// Curated baseline A/H pairs merged with live Eastmoney A/H mapping so common twins work even offline.
const builtinAhPairs: Record<string, string> = {
  '300750.SZ': 'hk03750',
  '000333.SZ': 'hk00300',
  '000921.SZ': 'hk00921',
  '600938.SH': 'hk00883',
  '601601.SH': 'hk02601',
  '600036.SH': 'hk03968',
  '601318.SH': 'hk02318',
  '601088.SH': 'hk01088',
  '601899.SH': 'hk02899',
  '002594.SZ': 'hk01211',
  '600585.SH': 'hk00914',
  '600660.SH': 'hk03606',
  '600690.SH': 'hk06690',
  '601888.SH': 'hk01880',
  '600030.SH': 'hk06030',
  '601398.SH': 'hk01398',
  '601939.SH': 'hk00939',
  '601288.SH': 'hk01288',
  '601988.SH': 'hk03988',
  '600028.SH': 'hk00386',
  '601857.SH': 'hk00857',
  '601628.SH': 'hk02628',
  '600196.SH': 'hk02196',
  '603259.SH': 'hk02359',
  '600276.SH': 'hk01276',
  '600031.SH': 'hk06031',
  '000157.SZ': 'hk01157',
  '000338.SZ': 'hk02338',
  '000768.SZ': 'hk02357',
  '600600.SH': 'hk00168',
  '600875.SH': 'hk01072',
  '601919.SH': 'hk01919',
  '600019.SH': 'hk00347',
  '601658.SH': 'hk01658',
  '601328.SH': 'hk03328',
  '600900.SH': 'hk00900',
  '603993.SH': 'hk03993',
  '601818.SH': 'hk06818',
  '601166.SH': 'hk01166',
  '002202.SZ': 'hk02208',
  '002460.SZ': 'hk01772',
  '002466.SZ': 'hk09696',
  '600377.SH': 'hk00177',
}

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
      as_of: now(),
      via: 'market',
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

export async function ahPairs(refresh = false): Promise<Record<string, string>> {
  const file = 'cache/ah_pairs.json'
  const cached = read<Record<string, string> | null>(file, null, 168)
  if (cached && !refresh) return { ...builtinAhPairs, ...cached }
  try {
    const data = await json<{
      result?: { data: { A_SECURITY_CODE: string; A_SECUCODE?: string; H_SECURITY_CODE: string }[] }
    }>(
      'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_AH_COMPARE&columns=A_SECURITY_CODE,A_SECUCODE,H_SECURITY_CODE&pageSize=300&pageNumber=1',
    )
    const pairs: Record<string, string> = { ...builtinAhPairs }
    for (const row of data.result?.data || []) {
      if (!row.A_SECURITY_CODE || !row.H_SECURITY_CODE) continue
      try {
        const aSym = ticker(row.A_SECUCODE || row.A_SECURITY_CODE).symbol
        const hCode = 'hk' + String(row.H_SECURITY_CODE).replace(/\D/g, '').padStart(5, '0')
        if (hCode.length === 7) pairs[aSym] = hCode
      } catch {
        /* ignore malformed entry */
      }
    }
    save(file, pairs)
    return pairs
  } catch {
    const stale = read<Record<string, string> | null>(file, null)
    return { ...builtinAhPairs, ...(stale || {}) }
  }
}

export function lookupAhPair(symbol: string, pairs?: Record<string, string>) {
  const map = pairs || read<Record<string, string>>('cache/ah_pairs.json', builtinAhPairs)
  return map[symbol] || builtinAhPairs[symbol]
}

type Security = ReturnType<typeof ticker> & { name: string; sector?: string }
export type Constituent = Security & { indices: string[] }
export type Market = 'CN' | 'US'

function parseWikiTable(html: string, symbolCol: number, nameCol: number, sectorCol: number) {
  const rows: Security[] = []
  const table = html.match(/<table[^>]*id="constituents"[^>]*>([\s\S]*?)<\/table>/i)?.[1] || html
  for (const tr of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      m[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .trim(),
    )
    const sym = cells[symbolCol]
    if (sym && /^[A-Z]{1,5}([.-][A-Z])?$/.test(sym)) {
      try {
        rows.push({ ...ticker(sym), name: cells[nameCol] || sym, sector: cells[sectorCol] || undefined })
      } catch {
        /* skip non-US ticker */
      }
    }
  }
  return rows
}

async function constituents(index: string, refresh: boolean) {
  const cn = /^\d+$/.test(index),
    file = 'cache/' + (cn ? 'cn' : 'us') + '_index_' + index + '.json'
  const cached = read<Security[]>(file, [], 72)
  if (cached.length && !refresh) return cached
  const rows: Security[] = []
  try {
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
    } else if (index === 'SP400') {
      const html = await (
        await request('https://en.wikipedia.org/wiki/List_of_S%26P_400_companies', secAgent)
      ).text()
      rows.push(...parseWikiTable(html, 0, 1, 2))
    } else {
      // NDX100: try Slickcharts first, fall back to Wikipedia Nasdaq-100 table.
      try {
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
      } catch {
        const html = await (await request('https://en.wikipedia.org/wiki/Nasdaq-100', secAgent)).text()
        rows.push(...parseWikiTable(html, 0, 1, 2))
      }
    }
    if (!rows.length) throw Error(index + ' 成分股获取失败')
    save(file, rows)
    return rows
  } catch (err) {
    // Graceful stale-cache fallback so a single upstream scraper failure never blocks the whole market scan.
    const stale = read<Security[]>(file, [])
    if (stale.length) return stale
    throw err
  }
}

export async function universe(market: Market, refresh = false) {
  const indices = market === 'CN' ? policy.universe.cn_indices : policy.universe.us_indices
  const map = new Map<string, Constituent>()
  let ok = 0
  let lastError: unknown
  for (const { code } of indices) {
    try {
      const list = await constituents(code, refresh)
      ok++
      for (const row of list) {
        const previous = map.get(row.symbol)
        if (!previous) map.set(row.symbol, { ...row, market, indices: [code] })
        else {
          if (!previous.indices.includes(code)) previous.indices.push(code)
          if (!previous.sector && row.sector) previous.sector = row.sector
        }
      }
    } catch (e) {
      lastError = e
    }
  }
  if (!ok) throw lastError instanceof Error ? lastError : Error(market + ' 指数池获取失败')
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
const next = { US: 0, CN: 0, HK: 0 }
async function wait(market: 'US' | 'CN' | 'HK') {
  const start = Math.max(next[market], Date.now())
  next[market] = start + (market === 'US' ? 185 : 125)
  if (start > Date.now()) await Bun.sleep(start - Date.now())
}

export type FinancialOptions = {
  cikMap?: Record<string, string>
  macro?: Macro
  refresh?: boolean
  quickCn?: boolean
  scanStrict?: boolean
  meta?: { name?: string; sector?: string }
  fxToUsd?: Record<string, number>
}

export async function financials(
  symbol: string,
  quote: Quote,
  mapOrOpts?: Record<string, string> | FinancialOptions,
) {
  const opts: FinancialOptions =
    mapOrOpts &&
    ('cikMap' in mapOrOpts ||
      'macro' in mapOrOpts ||
      'refresh' in mapOrOpts ||
      'quickCn' in mapOrOpts ||
      'meta' in mapOrOpts ||
      'fxToUsd' in mapOrOpts)
      ? (mapOrOpts as FinancialOptions)
      : { cikMap: mapOrOpts as Record<string, string> | undefined }
  const { market } = ticker(symbol)
  const macro = opts.macro || fallbackMacro

  if (market === 'HK') {
    const cacheFile = `cache/fin_hk_${symbol}.json`
    let main = opts.refresh ? null : read<Statement[] | null>(cacheFile, null, 24)
    if (!main) {
      await wait('HK')
      const data = await json<{ result?: { data: Statement[] } }>(
        `https://datacenter.eastmoney.com/securities/api/data/get?type=RPT_HKF10_FN_MAININDICATOR&sty=ALL&filter=(SECUCODE=%22${symbol}%22)&p=1&ps=16&sr=-1&st=REPORT_DATE`,
      )
      main = data.result?.data || []
      if (main.length) save(cacheFile, main)
    }
    return hkSnapshot(symbol, quote.price, main, macro, quote.total_mcap_b, opts.meta)
  }

  if (market === 'US') {
    const cacheFile = `cache/fin_us_${symbol}.json`
    let facts = opts.refresh ? null : read<CompanyFacts | null>(cacheFile, null, 24)
    if (!facts) {
      const ciks = opts.cikMap || (await cikMap())
      const cik = ciks[symbol] || ciks[symbol.replace('-', '')]
      if (!cik) return null
      await wait('US')
      facts = await json<CompanyFacts>(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, secAgent)
      save(cacheFile, facts)
    }
    const fxToUsd = { CNY: 1 / macro.usd_cny, HKD: macro.hkd_cny / macro.usd_cny, ...(opts.fxToUsd || {}) }
    const sector =
      opts.meta?.sector ||
      (opts.scanStrict == null
        ? policy.universe.us_indices
            .map(
              ({ code }) =>
                read<Security[]>('cache/us_index_' + code + '.json', [], 72).find(
                  (row) => row.symbol === symbol,
                )?.sector,
            )
            .find(Boolean)
        : undefined)
    const snap = usSnapshot(symbol, quote.price, facts, quote.total_mcap_b, fxToUsd, {
      name: opts.meta?.name || quote.name,
      sector,
    })
    if (!snap || (opts.scanStrict != null && !screen(snap, { strict: opts.scanStrict }).passed)) return snap
    const eps = await forwardEpsCheck(symbol, opts.refresh)
    return {
      ...snap,
      ...eps,
      data_notes: [
        ...(snap.data_notes || []),
        eps.forward_status + ' · ' + eps.forward_period + ' · ' + eps.forward_checked_at,
      ],
    }
  }

  const report = async (type: string, size: number) => {
    await wait('CN')
    const data = await json<{ result?: { data: Statement[] } }>(
      `https://datacenter.eastmoney.com/securities/api/data/get?type=RPT_F10_FINANCE_${type}&sty=ALL&filter=(SECUCODE=%22${symbol}%22)&p=1&ps=${size}&sr=-1&st=REPORT_DATE`,
    )
    return data.result?.data || []
  }

  const cacheFile = `cache/fin_cn_${symbol}.json`
  const cached = opts.refresh ? null : read<Statement[][] | null>(cacheFile, null, 24)
  if (validCnCache(cached)) {
    return cnSnapshot(
      symbol,
      quote.price,
      cached[0],
      cached[1],
      cached[2],
      cached[3],
      quote.total_mcap_b,
      opts.meta,
    )
  }

  // Two-stage CN fetch: pull MAINFINADATA first; during scan(), skip 3 statements if Stage 0 already rejects.
  const main = await report('MAINFINADATA', 32)
  if (!main.length) return null
  if (opts.quickCn) {
    const quick = cnQuickStage0(symbol, quote.price, main, quote.total_mcap_b, opts.meta)
    if (!quick.pass && quick.snapshot) return quick.snapshot
  }
  const [balance, income, cashFlow] = await Promise.all([
    report('GBALANCE', 12),
    report('GINCOME', 32),
    report('GCASHFLOW', 32),
  ])
  save(cacheFile, [main, balance, income, cashFlow])
  return cnSnapshot(symbol, quote.price, main, balance, income, cashFlow, quote.total_mcap_b, opts.meta)
}

// Raw statements are versioned by their fetch contract. Previously cached 24/4/24/8 windows are insufficient.
export function validCnCache(cached: Statement[][] | null): cached is Statement[][] {
  return (
    !!cached &&
    cached.length === 4 &&
    [32, 12, 32, 32].every((n, i) => {
      const rows = cached[i]
      return (
        Array.isArray(rows) &&
        rows.length >= n &&
        rows[0].REPORT_DATE === cached[0]?.[0]?.REPORT_DATE &&
        rows.slice(0, n).every((r, j) => {
          const end = String(r.REPORT_DATE).slice(0, 10)
          if (!/^\d{4}-(03-31|06-30|09-30|12-31)$/.test(end)) return false
          const distance = j
            ? (Date.parse(String(rows[j - 1].REPORT_DATE).slice(0, 10)) - Date.parse(end)) / 86400000
            : 0
          return !j || (distance >= 89 && distance <= 93)
        })
      )
    })
  )
}

async function forwardEpsCheck(symbol: string, refresh = false) {
  const id = ticker(symbol)
  const cacheFile = `cache/fwd_v3_${id.symbol}.json`
  const cached = refresh
    ? null
    : read<{
        forward_eps_vs_ttm_pct: number | null
        forward_period: string
        forward_status: string
        forward_checked_at: string
      } | null>(cacheFile, null, 24)
  if (cached) return cached
  const info = { forward_checked_at: now(), forward_period: 'Yahoo 未标示具体预测期' }
  try {
    const ySym = toYahooTicker(id.symbol)
    const summary = await yahooClient.quoteSummary(ySym, { modules: ['defaultKeyStatistics'] })
    const ks = summary.defaultKeyStatistics
    const trailing = ks?.trailingEps
    const forward = ks?.forwardEps
    const diff_pct =
      typeof trailing === 'number' &&
      typeof forward === 'number' &&
      Number.isFinite(trailing) &&
      Number.isFinite(forward) &&
      trailing > 0
        ? round(((forward - trailing) / trailing) * 100, 1)
        : null
    const result = {
      ...info,
      forward_eps_vs_ttm_pct: diff_pct,
      forward_status: diff_pct == null ? '前瞻或过去 EPS 不可比' : '前瞻 EPS 相对 TTM ' + diff_pct + '%',
    }
    save(cacheFile, result)
    return result
  } catch {
    return { ...info, forward_eps_vs_ttm_pct: null, forward_status: '前瞻 EPS 抓取失败' }
  }
}

type AutoValuation = {
  model_type?: ReturnType<typeof buildTarget>['model_type']
  pw_val?: number | null
  irr_bound?: string
  implied_rev_bound?: string
  valuation_date?: string
  valuation_error?: string
  rebuilt?: boolean
  prior?: {
    base_val?: number | null
    pw_val?: number | null
    mos_pct?: number | null
    strict_perp_irr_pct?: number | null
  }
  base_val?: number | null
  stress?: ReturnType<typeof evaluate>['stress']
  unanchored_oe_val?: number | null
  holder_irr_pct?: number | null
  risk_codes?: string[]
  extreme_discount?: boolean
  zero_growth_val?: number | null
  zero_growth_mos_pct?: number | null
  overfit_warnings?: string[]
  mos_pct?: number | null
  strict_perp_irr_pct?: number | null
  fixed_mult_irr_pct?: number | null
  implied_10y_rev_cagr_pct?: number | null
  draft_verdict?: string
  business_type?: string
  ai_wall?: string
}
export type ScanRow = ReturnType<typeof screen> &
  AutoValuation & {
    name: string
    indices: string[]
    sector?: string
    ah_pair_code?: string
    external_rating?: ExternalRating
  }

export function scanTarget(row: ScanRow, macro: Macro, at: string) {
  const identity = ticker(row.symbol)
  if (identity.market !== row.market || row.currency !== marketCurrency[identity.market])
    throw Error('扫描市场或币种不匹配')
  const target = buildTarget({ ...row, symbol: identity.symbol }, row.name, row.sector || '', macro)
  target.scan_at = at
  if (row.ah_pair_code) target.ah_pair_code = row.ah_pair_code
  // Older scans predate some optional ratios. Persist unknowns as null, never as zero.
  if (target.forensic_summary)
    for (const [k, v] of Object.entries(target.forensic_summary)) {
      if (v === undefined) target.forensic_summary[k] = null
    }
  return targetSchema.parse(target)
}
export function scanFigures(row: ScanRow, macro: Macro, at: string): AutoValuation {
  try {
    const ev = evaluate(scanTarget(row, macro, at), row.price, macro, at.slice(0, 10))
    return {
      model_type: ev.model_type,
      valuation_date: ev.valuation_date,
      base_val: ev.base_val,
      zero_growth_val: ev.zero_growth_val,
      stress: ev.stress,
      unanchored_oe_val: ev.unanchored_oe_val,
      holder_irr_pct: ev.holder_irr_pct,
      risk_codes: ev.risk_codes,
      extreme_discount: ev.extreme_discount,
      zero_growth_mos_pct: ev.zero_growth_mos_pct,
      overfit_warnings: ev.overfit_warnings,
      pw_val: ev.pw_val,
      mos_pct: ev.mos_pct,
      strict_perp_irr_pct: ev.strict_perp_irr_pct,
      fixed_mult_irr_pct: ev.fixed_mult_irr_pct,
      irr_bound: ev.irr_bound,
      implied_10y_rev_cagr_pct: ev.implied_10y_rev_cagr_pct,
      implied_rev_bound: ev.implied_rev_bound,
      draft_verdict: ev.draft_verdict,
      business_type: ev.business_type,
      ai_wall: ev.ai_wall,
    }
  } catch {
    return {
      valuation_error: '财报字段或币种不完整，请重新扫描',
      base_val: null,
      pw_val: null,
      mos_pct: null,
      strict_perp_irr_pct: null,
      implied_10y_rev_cagr_pct: null,
      draft_verdict: undefined,
    }
  }
}

export async function scan(
  markets: Market[],
  limit: number,
  workers = 6,
  refresh = false,
  onProgress?: (done: number, total: number) => void,
  strict = policy.stage1_forensic_rules.strict_forensic_veto ?? true,
  macro: Macro = fallbackMacro,
) {
  const counts: Partial<Record<Market, number>> = {},
    queue: Constituent[] = []
  for (const m of markets) {
    const list = await universe(m, refresh)
    counts[m] = list.length
    queue.push(...list.slice(0, limit || list.length))
  }
  const [quotes, map, pairs] = await Promise.all([
    getQuotes(queue.map((item) => item.quote_code)),
    markets.includes('US') ? cikMap(refresh) : Promise.resolve({} as Record<string, string>),
    markets.includes('CN') ? ahPairs(refresh) : Promise.resolve({} as Record<string, string>),
  ])
  const ratings = read<Record<string, ExternalRating>>('external_ratings.json', {})
  const generated_at = now()
  let done = 0
  let skippedByCap = 0
  const results: ScanRow[] = []
  const missing: { symbol: string; reason: string }[] = []
  const iter = queue.values()
  async function processNext() {
    for (const item of iter) {
      // Cached statements otherwise form a chain of synchronous JSON parses and
      // microtasks that can block health, progress and workbench HTTP requests.
      await Bun.sleep(1)
      try {
        const q = quotes[item.quote_code]
        if (!q) {
          missing.push({ symbol: item.symbol, reason: '缺少行情' })
          continue
        }
        // Fast quote-level market cap pre-filter (with 15% buffer) avoids unnecessary SEC/Eastmoney calls.
        const capFloor =
          item.market === 'US'
            ? policy.stage0_quality_screen.us.min_market_cap_usd_b
            : policy.stage0_quality_screen.cn.min_market_cap_cny_b
        if (q.total_mcap_b && q.total_mcap_b < capFloor * 0.85) {
          missing.push({ symbol: item.symbol, reason: '市值预筛' })
          skippedByCap++
          continue
        }
        const snap = await financials(item.symbol, q, {
          cikMap: map,
          refresh,
          quickCn: true,
          scanStrict: strict,
          macro,
          meta: { name: item.name || q.name, sector: item.sector },
        })
        if (snap) {
          const screened = screen(snap, { strict, asOf: generated_at.slice(0, 10) })
          const name = item.name || q.name || item.symbol
          const row: ScanRow = {
            ...screened,
            name,
            indices: item.indices,
            sector: item.sector,
            ah_pair_code: item.market === 'CN' ? lookupAhPair(item.symbol, pairs) : undefined,
            external_rating: ratings[item.symbol],
          }
          results.push(screened.passed ? { ...row, ...scanFigures(row, macro, generated_at) } : row)
        } else missing.push({ symbol: item.symbol, reason: '财报或股本不可用' })
      } catch {
        missing.push({ symbol: item.symbol, reason: '抓取或财报解析失败' })
      } finally {
        onProgress?.(++done, queue.length)
      }
    }
  }
  await Promise.all(Array.from({ length: clampWorkers(workers) }, processNext))
  if (!results.length) throw Error('未获取到财报，保留上次结果')
  const passed = rankPassed(results.filter((r) => r.passed))
  const rejected = results.filter((r) => !r.passed)
  return {
    generated_at,
    completed_at: now(),
    version: policy.version,
    policy_snapshot: policy,
    limit,
    missing,
    macro,
    strict,
    passed,
    rejected,
    stats: {
      markets,
      universe_counts: counts,
      scanned_target_count: queue.length,
      skipped_by_cap_count: skippedByCap,
      fetched_financials_count: results.length,
      passed_count: passed.length,
      rejected_count: rejected.length,
    },
  }
}

export function rankPassed(rows: ScanRow[]) {
  const verdictRank = (v?: string) =>
    v === '初估值得精算' ? 0 : v === '折价待排雷' ? 1 : v === '待附注复核' ? 2 : 3
  // Anti-overfitting v2: cap MoS contribution at 30% so extreme falling-knife overfits never beat clean compounders.
  const cappedMos = (r: ScanRow) => Math.min(r.mos_pct ?? -999, 30)
  return rows.sort(
    (a, b) =>
      verdictRank(a.draft_verdict) - verdictRank(b.draft_verdict) ||
      (a.risk_codes?.length ?? a.warnings?.length ?? 0) - (b.risk_codes?.length ?? b.warnings?.length ?? 0) ||
      b.triage_score - a.triage_score ||
      cappedMos(b) - cappedMos(a) ||
      a.symbol.localeCompare(b.symbol),
  )
}

export interface TechnicalSnapshot {
  symbol: string
  as_of: string
  price: number
  ma20: number | null
  ma50: number | null
  ma200: number | null
  price_vs_ma50_pct: number | null
  price_vs_ma200_pct: number | null
  rsi14: number | null
  drawdown_52w_pct: number | null
  up_down_vol_ratio_20d: number | null
  trend_regime: 'UPTREND' | 'CONSOLIDATION' | 'DOWNTREND' | 'FALLING_KNIFE'
  flow_signal: 'ACCUMULATION' | 'NEUTRAL' | 'DISTRIBUTION'
  put_call_vol_ratio: number | null
  put_call_oi_ratio: number | null
  timing_note: string
}

function toYahooTicker(symbol: string) {
  const id = ticker(symbol)
  if (id.market === 'CN') return id.symbol.endsWith('.SH') ? id.symbol.replace('.SH', '.SS') : id.symbol
  if (id.market === 'HK') return String(Number(id.symbol.split('.')[0])).padStart(4, '0') + '.HK'
  return id.symbol
}

export function computeTechnicals(
  symbol: string,
  closes: number[],
  volumes: number[],
  options?: { putCallVol?: number | null; putCallOi?: number | null },
): TechnicalSnapshot {
  const n = closes.length
  if (n < 5) throw Error('历史行情数据不足')
  const price = closes[n - 1]
  const avg = (k: number) => (n >= k ? round(closes.slice(-k).reduce((a, b) => a + b, 0) / k) : null)
  const ma20 = avg(20),
    ma50 = avg(50),
    ma200 = avg(200)
  const high52w = Math.max(...closes.slice(-252))
  const drawdown = high52w > 0 ? round(((price - high52w) / high52w) * 100, 1) : null

  let rsi14: number | null = null
  if (n >= 15) {
    let gains = 0,
      losses = 0
    for (let i = n - 14; i < n; i++) {
      const diff = closes[i] - closes[i - 1]
      if (diff > 0) gains += diff
      else losses -= diff
    }
    const avgG = gains / 14,
      avgL = losses / 14
    rsi14 = avgL === 0 ? 100 : round(100 - 100 / (1 + avgG / avgL), 1)
  }

  let upVol = 0,
    downVol = 0
  const start = Math.max(1, n - 20)
  for (let i = start; i < n; i++) {
    const v = volumes[i] || 0
    if (closes[i] >= closes[i - 1]) upVol += v
    else downVol += v
  }
  const udRatio = downVol > 0 ? round(upVol / downVol, 2) : null
  const vs50 = ma50 ? round(((price - ma50) / ma50) * 100, 1) : null
  const vs200 = ma200 ? round(((price - ma200) / ma200) * 100, 1) : null

  const trend_regime: TechnicalSnapshot['trend_regime'] =
    vs50 != null && vs200 != null && vs50 < -10 && vs200 < -15 && (rsi14 ?? 50) < 35
      ? 'FALLING_KNIFE'
      : ma50 != null && ma200 != null && price > ma50 && ma50 > ma200
        ? 'UPTREND'
        : ma50 != null && ma200 != null && price < ma50 && ma50 < ma200
          ? 'DOWNTREND'
          : 'CONSOLIDATION'

  const flow_signal: TechnicalSnapshot['flow_signal'] =
    udRatio == null
      ? 'NEUTRAL'
      : udRatio >= 1.25
        ? 'ACCUMULATION'
        : udRatio <= 0.75
          ? 'DISTRIBUTION'
          : 'NEUTRAL'

  const pcVol = options?.putCallVol ?? null
  const pcOi = options?.putCallOi ?? null
  const alerts: string[] = []
  if (trend_regime === 'FALLING_KNIFE') alerts.push('深幅破位（空头加速），谨防接飞刀，建议分批或等待企稳')
  else if (trend_regime === 'DOWNTREND') alerts.push('均线空头排列，宜左侧小仓分批建仓')
  else if (trend_regime === 'UPTREND') alerts.push('中长期均线多头，趋势与估值共振')
  else alerts.push('区间震荡筑底阶段')
  if (flow_signal === 'DISTRIBUTION') alerts.push(`20日放量下跌（涨跌量比 ${udRatio}）`)
  else if (flow_signal === 'ACCUMULATION') alerts.push(`20日资金承接偏强（涨跌量比 ${udRatio}）`)
  if (pcVol != null && pcVol >= 2.0) alerts.push(`期权看跌成交异常偏高（P/C ${pcVol}），核查潜在利空`)

  return {
    symbol: ticker(symbol).symbol,
    as_of: now().slice(0, 10),
    price: round(price),
    ma20,
    ma50,
    ma200,
    price_vs_ma50_pct: vs50,
    price_vs_ma200_pct: vs200,
    rsi14,
    drawdown_52w_pct: drawdown,
    up_down_vol_ratio_20d: udRatio,
    trend_regime,
    flow_signal,
    put_call_vol_ratio: pcVol,
    put_call_oi_ratio: pcOi,
    timing_note: alerts.join('；'),
  }
}

export async function technicalCheck(rawSymbol: string, refresh = false): Promise<TechnicalSnapshot> {
  const id = ticker(rawSymbol)
  const cacheFile = `cache/tech_${id.symbol}.json`
  const cached = refresh ? null : read<TechnicalSnapshot | null>(cacheFile, null, 0.5)
  if (cached) return cached
  const ySym = toYahooTicker(id.symbol)
  const chart = await json<{
    chart: {
      result?: {
        indicators: { quote: { close?: (number | null)[]; volume?: (number | null)[] }[] }
      }[]
    }
  }>(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySym)}?interval=1d&range=1y`)
  const q = chart.chart.result?.[0]?.indicators?.quote?.[0]
  if (!q?.close?.length) throw Error('未获取到历史行情走势')
  const closes: number[] = []
  const volumes: number[] = []
  for (let i = 0; i < q.close.length; i++) {
    const c = q.close[i]
    if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
      closes.push(c)
      volumes.push(typeof q.volume?.[i] === 'number' && Number.isFinite(q.volume[i]!) ? q.volume[i]! : 0)
    }
  }
  let putCallVol: number | null = null
  let putCallOi: number | null = null
  if (id.market === 'US') {
    try {
      const chain = await yahooClient.options(ySym)
      const first = chain.options?.[0]
      if (first) {
        const callVol = first.calls.reduce((s, o) => s + (o.volume || 0), 0)
        const putVol = first.puts.reduce((s, o) => s + (o.volume || 0), 0)
        const callOi = first.calls.reduce((s, o) => s + (o.openInterest || 0), 0)
        const putOi = first.puts.reduce((s, o) => s + (o.openInterest || 0), 0)
        if (callVol > 0) putCallVol = round(putVol / callVol, 2)
        if (callOi > 0) putCallOi = round(putOi / callOi, 2)
      }
    } catch {
      /* Options chain is optional enrichment; ignore errors gracefully. */
    }
  }
  const snap = computeTechnicals(id.symbol, closes, volumes, { putCallVol, putCallOi })
  save(cacheFile, snap)
  return snap
}

const clampWorkers = (n: number) => Math.max(1, Math.min(8, n))
export type Scan = Awaited<ReturnType<typeof scan>>
