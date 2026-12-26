import { mkdirSync, rmdirSync, statSync } from 'node:fs'
import {
  now,
  round,
  ticker,
  externalRatingSchema,
  type ExternalRating,
  type Quote,
  type Target,
  type Plan,
} from './model.js'
import { read, save, stateDir } from './storage.js'
import { initial, monitor, targets, stateSchema, sentinels, type MonitorOptions, type State } from './portfolio.js'
import { ahPairs, financials, getQuotes, lookupAhPair, rates, type Scan } from './market.js'
import { buildTarget } from './analysis.js'
import { context, reportFor, fromReport } from './reports.js'
import { applyPlan } from './lab.js'
import type { Changes } from './calibration.js'
import { evaluate } from './valuation.js'
import { readManifest } from '../services/repository.js'

export class Conflict extends Error {}
export function load() {
  return stateSchema.parse(read('portfolio.json', initial()))
}
export function loadExternalRatings() {
  return read<Record<string, ExternalRating>>('external_ratings.json', {})
}

const STALE_LOCK_MS = 30_000

function acquireLock(lock: string) {
  try {
    mkdirSync(lock)
    return
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  // Auto-recover orphaned lock directory left behind by SIGKILL / OOM crash.
  try {
    if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) {
      rmdirSync(lock)
      mkdirSync(lock)
      return
    }
  } catch {
    /* Fall through to standard conflict error */
  }
  throw new Conflict('工作台正在写入，请稍后刷新重试')
}

export function commit(state: State, expected: number, opts?: MonitorOptions) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const lock = stateDir + '/.write'
  acquireLock(lock)
  try {
    if (load().revision !== expected) throw new Conflict('数据已更新，请刷新后重试')
    const next = stateSchema.parse({ ...state, revision: expected + 1 })
    const report = monitor(next, undefined, opts ?? { ratings: loadExternalRatings() })
    save('portfolio.json', next)
    return report
  } finally {
    try {
      rmdirSync(lock)
    } catch {
      /* ignore */
    }
  }
}
export function find(state: State, symbol: string) {
  const target = targets(state).get(ticker(symbol).symbol)
  if (!target) throw Error('未找到标的')
  return target
}

export async function manifestDateMap() {
  try {
    const manifest = await readManifest()
    const map: Record<string, string> = {}
    for (const item of manifest.targets) {
      if (!item.analyzedAt) continue
      try {
        map[ticker(item.symbol).symbol] = item.analyzedAt
      } catch {
        map[item.symbol.toUpperCase()] = item.analyzedAt
      }
    }
    return map
  } catch {
    return {}
  }
}

export async function monitorWithContext(markets?: string[]) {
  const state = load()
  const [ratings, manifestDates] = [loadExternalRatings(), await manifestDateMap()]
  return monitor(state, markets, { ratings, manifestDates })
}

export async function detail(symbol: string) {
  const state = load(),
    rawTarget = find(state, symbol),
    quote = state.quotes[rawTarget.quote_code]
  if (!quote) throw Error('缺少价格，请先刷新行情')
  const ratings = loadExternalRatings()
  const target =
    !rawTarget.external_rating && ratings[rawTarget.symbol]
      ? { ...rawTarget, external_rating: ratings[rawTarget.symbol] }
      : rawTarget
  const date = quote.historical ? target.report_date : state.generated_at.slice(0, 10) || undefined
  let report = null,
    reportError = ''
  try {
    report = await context(target.symbol)
  } catch {
    reportError = '无法读取关联报告，以下仅显示已保存的研究数据。'
  }
  const latestReportDate = report?.listing.analyzedAt?.slice(0, 10)
  const ownDate = target.report_date || target.analyzed_at?.slice(0, 10) || ''
  const report_updated = !!(latestReportDate && ownDate && latestReportDate > ownDate)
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
    report_updated,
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
  const { symbol, quote_code, market } = ticker(raw)
  const ratings = loadExternalRatings()
  const attachMeta = (target: Target): Target => {
    const ah = target.market === 'CN' && !target.ah_pair_code ? lookupAhPair(target.symbol) : target.ah_pair_code
    const rating = target.external_rating || ratings[target.symbol]
    return {
      ...target,
      ...(ah ? { ah_pair_code: ah } : {}),
      ...(rating ? { external_rating: rating } : {}),
    }
  }
  if (source === 'report') {
    const item = await reportFor(raw)
    if (!item) throw Error('研究库未找到此标的')
    const target = attachMeta(fromReport(item.report))
    // Automatically fetch live quote when importing a report so the user does not have to manually refresh immediately.
    const live = await getQuotes([quote_code]).catch(() => ({} as Record<string, Quote>))
    const quote = live[quote_code] || { price: item.report.company.price, change_pct: 0, historical: true }
    return { target, quote }
  }
  if (source === 'scan') {
    const sheet = latestScan(),
      row = sheet?.passed.find((r) => r.symbol === symbol)
    if (!row || !sheet) throw Error('该标的不在本次通过名单，请重新获取财报')
    const target = attachMeta(buildTarget(row, row.name, row.sector || '', state.macro))
    target.report_date = sheet.generated_at.slice(0, 10)
    // Treat quotes from a scan completed within the last 24h as fresh rather than forcing a redundant refresh.
    const scanTs = Date.parse(sheet.generated_at.replace(' ', 'T') + '+08:00')
    const isFresh = Number.isFinite(scanTs) && Date.now() - scanTs < 24 * 3600000
    return { target, quote: { price: row.price, change_pct: 0, historical: !isFresh } }
  }
  const quote = (await getQuotes([quote_code]))[quote_code]
  if (!quote) throw Error('未获取到行情，请核对代码')
  const sourceReport = await reportFor(symbol)
  const snapshot = await financials(symbol, quote, {
    macro: state.macro,
    meta: { name: sourceReport?.listing.name || quote.name, sector: sourceReport?.listing.sector },
  })
  if (!snapshot) throw Error('未获取到可用财报，请核对代码或从已有报告带入')
  const target = attachMeta(
    buildTarget(
      snapshot,
      sourceReport?.listing.name || quote.name || symbol,
      sourceReport?.listing.sector || '',
      state.macro,
    ),
  )
  if (market === 'CN' && !target.ah_pair_code) {
    const ah = lookupAhPair(symbol)
    if (ah) target.ah_pair_code = ah
  }
  return { target, quote }
}
export function insert(state: State, target: Target, quote: Quote) {
  if (targets(state).has(target.symbol)) throw new Conflict('该标的已在工作台，请打开现有研究')
  state.custom.push({ ...target, review_status: 'draft', source: 'custom', analyzed_at: now() })
  state.quotes[target.quote_code] = quote
  return commit(state, state.revision)
}

function updatePriceSentinels(t: Target, price: number): Target {
  if (!t.sentinels.some((s) => s.auto_metric === 'pe' || s.auto_metric === 'pb')) return t
  const fs = t.forensic_summary
  const shares = Number(fs?.diluted_shares_b)
  const ni = Number(fs?.ni_b)
  const bps = Number(fs?.bps)
  let changed = false
  const nextSentinels = t.sentinels.map((s) => {
    if (s.auto_metric === 'pe' && shares > 0 && ni > 0) {
      const nextPe = round((price * shares) / ni, 1)
      if (nextPe !== s.current) {
        changed = true
        return { ...s, current: nextPe }
      }
    }
    if (s.auto_metric === 'pb' && bps > 0) {
      const nextPb = round(price / bps, 2)
      if (nextPb !== s.current) {
        changed = true
        return { ...s, current: nextPb }
      }
    }
    return s
  })
  return changed ? { ...t, sentinels: nextSentinels } : t
}

export async function refresh() {
  const state = load()
  // Best-effort A/H pair auto-backfill for CN custom targets so dual-listed stocks get live arbitrage automatically.
  const pairs = await ahPairs().catch(() => ({} as Record<string, string>))
  const backfilledCustom = state.custom.map((t) => {
    if (t.market === 'CN' && !t.ah_pair_code) {
      const ah = lookupAhPair(t.symbol, pairs)
      if (ah) return { ...t, ah_pair_code: ah }
    }
    return t
  })
  const draftState = { ...state, custom: backfilledCustom }
  const codes = [
    ...new Set(
      [...targets(draftState).values()].flatMap((t) =>
        t.ah_pair_code ? [t.quote_code, t.ah_pair_code] : [t.quote_code],
      ),
    ),
  ]
  const [fetched, fx] = await Promise.all([getQuotes(codes), rates(state.macro)])
  if (codes.length > 0 && !Object.keys(fetched).length)
    throw Error('行情服务暂不可用，保留原快照')
  // Partial quote refresh: keep previous quotes for any delisted/suspended/missing tickers instead of failing all.
  const mergedQuotes = { ...state.quotes, ...fetched }
  const missing = codes.filter((k) => !fetched[k])
  const warnings = [fx.warning, missing.length ? '部分代码未取到新价，沿用上次报价：' + missing.join('、') : ''].filter(
    Boolean,
  )
  const updatedCustom = backfilledCustom.map((t) => {
    const q = fetched[t.quote_code]
    return q ? updatePriceSentinels(t, q.price) : t
  })
  const manifestDates = await manifestDateMap()
  return commit(
    {
      ...state,
      custom: updatedCustom,
      quotes: mergedQuotes,
      macro: fx.macro,
      warning: warnings.join('；'),
      generated_at: now(),
    },
    state.revision,
    { ratings: loadExternalRatings(), manifestDates },
  )
}

// One-click batch import of top undervalued passed candidates from the latest scan (no paid LLM calls).
export function addBatchFromScan(opts?: { symbols?: string[]; limit?: number }) {
  const state = load()
  const sheet = latestScan()
  if (!sheet?.passed.length) throw Error('尚无可用的扫描结果，请先运行财务扫描')
  const existing = targets(state)
  const ratings = loadExternalRatings()
  const scanTs = Date.parse(sheet.generated_at.replace(' ', 'T') + '+08:00')
  const isFresh = Number.isFinite(scanTs) && Date.now() - scanTs < 24 * 3600000
  const chosen = opts?.symbols?.length
    ? sheet.passed.filter((r) => opts.symbols!.includes(r.symbol) && !existing.has(r.symbol))
    : sheet.passed
        .filter((r) => !existing.has(r.symbol) && (r.draft_verdict === '初估值得精算' || (r.mos_pct ?? -100) >= 0))
        .slice(0, Math.max(1, Math.min(20, opts?.limit ?? 5)))
  const added: string[] = []
  for (const row of chosen) {
    try {
      const target = buildTarget(row, row.name, row.sector || '', state.macro)
      target.report_date = sheet.generated_at.slice(0, 10)
      if (row.ah_pair_code) target.ah_pair_code = row.ah_pair_code
      else if (target.market === 'CN') {
        const ah = lookupAhPair(target.symbol)
        if (ah) target.ah_pair_code = ah
      }
      if (ratings[target.symbol]) target.external_rating = ratings[target.symbol]
      state.custom.push({ ...target, review_status: 'draft', source: 'custom', analyzed_at: now() })
      state.quotes[target.quote_code] = { price: row.price, change_pct: 0, historical: !isFresh }
      added.push(target.symbol)
    } catch {
      /* Skip malformed scan row */
    }
  }
  if (!added.length) return { added: [], monitor: monitor(state, undefined, { ratings }) }
  const report = commit(state, state.revision, { ratings })
  return { added, monitor: report }
}

// One-click sync a single target with the latest Xiheng strict DCF report, preserving memo, ratings, and review stage.
export async function syncReport(rawSymbol: string) {
  const state = load()
  const existing = find(state, rawSymbol)
  const item = await reportFor(existing.symbol)
  if (!item) throw Error('研究库未找到关联报告')
  const fresh = fromReport(item.report)
  const live = await getQuotes([fresh.quote_code]).catch(() => ({} as Record<string, Quote>))
  const quote = live[fresh.quote_code] || state.quotes[fresh.quote_code] || {
    price: item.report.company.price,
    change_pct: 0,
    historical: true,
  }
  const merged: Target = {
    ...fresh,
    source: 'custom',
    review_status: quote.historical ? 'draft' : existing.review_status,
    analyst_memo: existing.analyst_memo,
    ah_pair_code: existing.ah_pair_code || (fresh.market === 'CN' ? lookupAhPair(fresh.symbol) : undefined),
    external_rating: existing.external_rating || loadExternalRatings()[fresh.symbol],
    analyzed_at: now(),
    verified_at: !quote.historical && existing.review_status === 'verified' ? now() : undefined,
  }
  state.custom = state.custom.filter((c) => c.symbol !== existing.symbol)
  state.custom.push(merged)
  state.quotes[merged.quote_code] = quote
  const manifestDates = await manifestDateMap()
  return commit(state, state.revision, { ratings: loadExternalRatings(), manifestDates })
}

// Batch-sync all unimported convertible reports into drafts and refresh outdated unmodified report models.
export async function syncAllReports() {
  const state = load()
  const existingMap = targets(state)
  const manifest = await readManifest()
  const ratings = loadExternalRatings()
  const imported: string[] = []
  const updated: string[] = []
  const skipped: string[] = []
  const toQuote: string[] = []
  const staged: { target: Target; fallbackPrice: number; isUpdate: boolean }[] = []

  for (const listing of manifest.targets) {
    if (listing.dcfExpectedValue == null || !(listing.price && listing.price > 0)) continue
    let sym: string
    try {
      sym = ticker(listing.symbol).symbol
    } catch {
      continue
    }
    const existing = existingMap.get(sym)
    if (!existing) {
      try {
        const found = await reportFor(listing.symbol)
        if (!found) continue
        const fresh = fromReport(found.report)
        if (fresh.market === 'CN' && !fresh.ah_pair_code) {
          const ah = lookupAhPair(fresh.symbol)
          if (ah) fresh.ah_pair_code = ah
        }
        if (ratings[fresh.symbol]) fresh.external_rating = ratings[fresh.symbol]
        staged.push({ target: fresh, fallbackPrice: found.report.company.price, isUpdate: false })
        toQuote.push(fresh.quote_code)
      } catch {
        skipped.push(sym)
      }
      continue
    }
    // Only auto-update existing report-derived targets that have no manual Model Lab overrides.
    const latestDate = listing.analyzedAt?.slice(0, 10) || ''
    const ownDate = existing.report_date || existing.analyzed_at?.slice(0, 10) || ''
    if (existing.report_symbol && latestDate && ownDate && latestDate > ownDate) {
      const hasManualEdits =
        !!existing.lab &&
        Object.values(existing.lab.plan.inputs).some((obj) => Object.keys(obj).length > 0)
      if (hasManualEdits) {
        skipped.push(sym)
        continue
      }
      try {
        const found = await reportFor(listing.symbol)
        if (!found) continue
        const fresh = fromReport(found.report)
        staged.push({
          target: {
            ...fresh,
            review_status: existing.review_status,
            analyst_memo: existing.analyst_memo,
            ah_pair_code: existing.ah_pair_code || (fresh.market === 'CN' ? lookupAhPair(fresh.symbol) : undefined),
            external_rating: existing.external_rating || ratings[fresh.symbol],
          },
          fallbackPrice: found.report.company.price,
          isUpdate: true,
        })
        toQuote.push(fresh.quote_code)
      } catch {
        skipped.push(sym)
      }
    }
  }

  if (!staged.length) {
    return {
      imported,
      updated,
      skipped,
      monitor: await monitorWithContext(),
    }
  }
  const liveQuotes = await getQuotes(toQuote).catch(() => ({} as Record<string, Quote>))
  for (const item of staged) {
    const q = liveQuotes[item.target.quote_code] ||
      state.quotes[item.target.quote_code] || {
        price: item.fallbackPrice,
        change_pct: 0,
        historical: true,
      }
    state.custom = state.custom.filter((c) => c.symbol !== item.target.symbol)
    state.custom.push({
      ...item.target,
      source: 'custom',
      review_status: q.historical ? 'draft' : item.target.review_status,
      analyzed_at: now(),
    })
    state.quotes[item.target.quote_code] = q
    if (item.isUpdate) updated.push(item.target.symbol)
    else imported.push(item.target.symbol)
  }
  const manifestDates = await manifestDateMap()
  const report = commit(state, state.revision, { ratings, manifestDates })
  return { imported, updated, skipped, monitor: report }
}

// Batch-refresh stale public financial snapshots & auto_metric sentinels (> maxDays old).
export async function refreshStaleFinancials(maxDays = 120) {
  const report = await monitorWithContext()
  const staleSymbols = [...report.ranked, ...report.draft_ranked]
    .filter((r) => r.staleness_days != null && r.staleness_days > maxDays)
    .map((r) => r.symbol)
  const refreshed: string[] = []
  const failed: string[] = []
  let latestMonitor = report
  for (const sym of staleSymbols) {
    try {
      latestMonitor = await refreshFinancials(sym)
      refreshed.push(sym)
    } catch {
      failed.push(sym)
    }
  }
  return { refreshed, failed, monitor: latestMonitor }
}

// Refresh live SEC/Eastmoney financial snapshot & auto_metric sentinels without altering manual valuation inputs.
export async function refreshFinancials(rawSymbol: string) {
  const state = load()
  const existing = find(state, rawSymbol)
  const q = state.quotes[existing.quote_code] || (await getQuotes([existing.quote_code]))[existing.quote_code]
  if (!q) throw Error('缺少价格，无法刷新财报')
  const snap = await financials(existing.symbol, q, {
    macro: state.macro,
    refresh: true,
    meta: { name: existing.name, sector: existing.sector },
  })
  if (!snap) throw Error('未获取到最新公开财报')
  const fresh = buildTarget(snap, existing.name, existing.sector || '', state.macro)
  const metricMap: Partial<Record<NonNullable<Target['sentinels'][number]['auto_metric']>, number | null>> = {
    pe: snap.pe,
    pb: 'pb' in snap ? snap.pb : null,
    opm_pct: snap.ebit_margin_pct,
    fcf_to_ni_pct: snap.fcf_to_ni_pct,
    nd_ebitda: snap.market === 'US' && 'broad_nd_ebitda' in snap ? snap.broad_nd_ebitda : snap.nd_ebitda,
    roe_pct: snap.roe_pct,
    rote_pct: snap.equity_b > 0 ? round((snap.ni_b / Math.max(snap.equity_b - snap.goodwill_b, snap.equity_b * 0.45)) * 100, 1) : null,
  }
  const updatedSentinels = existing.sentinels.map((s) => {
    const val = s.auto_metric ? metricMap[s.auto_metric] : undefined
    return typeof val === 'number' && Number.isFinite(val) ? { ...s, current: val } : s
  })
  const nextTarget: Target = {
    ...existing,
    source: 'custom',
    forensic_summary: fresh.forensic_summary,
    sentinels: updatedSentinels,
    analyzed_at: now(),
  }
  state.custom = state.custom.filter((c) => c.symbol !== existing.symbol)
  state.custom.push(nextTarget)
  state.quotes[existing.quote_code] = q
  return commit(state, state.revision)
}

function parseCsvLine(line: string) {
  const out: string[] = []
  let cur = '',
    inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"'
        i++
      } else inQuotes = !inQuotes
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  out.push(cur.trim())
  return out
}

export function parseExternalRatingsCsv(csvText: string, source = 'Morningstar') {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) throw Error('CSV 内容为空或缺少数据行')
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase())
  const col = (...patterns: RegExp[]) => headers.findIndex((h) => patterns.some((re) => re.test(h)))
  const symIdx = col(/^ticker$/, /^symbol$/, /代码/, /ticker|symbol/)
  if (symIdx < 0) throw Error('未识别到 Ticker / Symbol 列')
  const starIdx = col(/star/, /morningstar rating/, /星级/)
  const moatIdx = col(/moat/, /护城河/)
  const fvIdx = col(/fair value/, /公允价值/)

  const today = now().slice(0, 10)
  const parsed: Record<string, ExternalRating> = {}
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line)
    const rawSym = (cells[symIdx] || '').replace(/^[A-Z]+:/, '').trim()
    if (!rawSym) continue
    let sym: string
    try {
      sym = ticker(rawSym).symbol
    } catch {
      continue
    }
    const entry: Partial<ExternalRating> = { source, updated_at: today }
    if (starIdx >= 0 && cells[starIdx]) {
      const m = cells[starIdx].match(/[1-5]/)
      if (m) entry.star_rating = Number(m[0])
    }
    if (moatIdx >= 0 && cells[moatIdx]) {
      const text = cells[moatIdx].toLowerCase()
      if (text.includes('wide') || text.includes('宽')) entry.moat = 'Wide'
      else if (text.includes('narrow') || text.includes('窄')) entry.moat = 'Narrow'
      else if (text.includes('none') || text.includes('无')) entry.moat = 'None'
    }
    if (fvIdx >= 0 && cells[fvIdx]) {
      const v = Number(cells[fvIdx].replace(/[^0-9.]/g, ''))
      if (Number.isFinite(v) && v > 0) entry.fair_value = round(v)
    }
    if (entry.star_rating != null || entry.moat != null || entry.fair_value != null) {
      parsed[sym] = externalRatingSchema.parse(entry)
    }
  }
  return parsed
}

export function importExternalRatings(csvText: string, source = 'Morningstar') {
  const incoming = parseExternalRatingsCsv(csvText, source)
  const existing = loadExternalRatings()
  const merged: Record<string, ExternalRating> = { ...existing }
  for (const [sym, rating] of Object.entries(incoming)) {
    merged[sym] = externalRatingSchema.parse({ ...(existing[sym] || {}), ...rating })
  }
  save('external_ratings.json', merged)
  const state = load()
  const matched = [...targets(state).keys()].filter((sym) => sym in incoming)
  return {
    imported: Object.keys(incoming).length,
    total: Object.keys(merged).length,
    matched_targets: matched,
    ratings: merged,
  }
}

// Build a read-only forensic context snippet from private screener data for AI deep-dive analyzer.
export function forensicBriefFor(rawSymbol: string): string | undefined {
  let sym: string
  try {
    sym = ticker(rawSymbol).symbol
  } catch {
    return undefined
  }
  try {
    const state = load()
    const target = targets(state).get(sym)
    const scanRow = latestScan()?.passed.find((r) => r.symbol === sym) || latestScan()?.rejected.find((r) => r.symbol === sym)
    const rating = target?.external_rating || loadExternalRatings()[sym]
    const parts: string[] = []
    if (target) {
      const fs = target.forensic_summary
      parts.push(
        `私人工作台已有记录：商业分型 ${target.business_type}，AI 防御 ${target.ai_wall}，因子 ${target.real_factor}` +
          (fs ? `，财报期末 ${fs.report_end ?? '—'}（ROIC ${fs.roic_pct ?? '—'}%，ROE ${fs.roe_pct ?? '—'}%，EBIT率 ${fs.ebit_margin_pct ?? '—'}%，FCF/净利 ${fs.fcf_to_ni_pct ?? '—'}%，SBC/营收 ${fs.sbc_pct ?? '—'}%，净债/EBITDA ${fs.nd_ebitda ?? '—'}x）` : ''),
      )
      const notes = target.analysis_notes.filter((n) => /预警|周期|L2|负净资产|低谷/.test(n)).slice(0, 5)
      if (notes.length) parts.push('重点核查红旗：' + notes.join('；'))
    } else if (scanRow) {
      parts.push(
        `公开财报初筛快照（${scanRow.report_end}）：ROIC ${scanRow.roic_pct ?? '—'}%，ROE ${scanRow.roe_pct ?? '—'}%，EBIT率 ${scanRow.ebit_margin_pct ?? '—'}%，FCF/净利 ${scanRow.fcf_to_ni_pct ?? '—'}%，净债/EBITDA ${scanRow.nd_ebitda ?? '—'}x，初筛${scanRow.passed ? '通过' : '未通过'}。`,
      )
      const flags = [...scanRow.fail_reasons, ...scanRow.warnings].slice(0, 5)
      if (flags.length) parts.push('已检出财务红旗：' + flags.join('；'))
    }
    if (rating) {
      parts.push(
        `外部参考评级（${rating.source}）：${rating.star_rating ? rating.star_rating + '星' : ''}${rating.moat ? ' / 护城河 ' + rating.moat : ''}${rating.fair_value ? ' / 公允参考 ' + rating.fair_value : ''}。`,
      )
    }
    return parts.length ? parts.join('\n') : undefined
  } catch {
    return undefined
  }
}
