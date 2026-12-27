import { randomUUID } from 'node:crypto'
import { mergeStrict, type StrictChecks } from './scan-checks.js'
import type { Evidence } from './workflow.js'
import { mkdirSync, rmdirSync, statSync } from 'node:fs'
import {
  now,
  policy,
  round,
  ticker,
  symbolKey,
  externalRatingSchema,
  type ExternalRating,
  type Quote,
  type Target,
  type Plan,
} from './model.js'
import { read, save, stateDir } from './storage.js'
import {
  initial,
  isHistorical,
  presets,
  presetBasis,
  monitor,
  targets,
  stateSchema,
  valuationDate,
  newerReport,
  type MonitorOptions,
  type State,
} from './portfolio.js'
import {
  today,
  validDay,
  plusDays,
  observeMetrics,
  priceMetric,
  observation,
  type MetricMap,
} from './watch.js'
import {
  ahPairs,
  financials,
  getQuotes,
  lookupAhPair,
  rates,
  rankPassed,
  scanFigures,
  scanTarget,
  type ScanRow,
  type Scan,
} from './market.js'
import { buildTarget } from './analysis.js'
import { reportCatalog, context, reportFor, fromReport } from './reports.js'
import { applyPlan } from './lab.js'
import { values, type Changes } from './calibration.js'
import { evaluate, filingStatus, modelPeriod } from './valuation.js'

export class Conflict extends Error {}
const scanPath = 'runs/latest_scan.json'
const checkPath = 'runs/strict_checks.json'

export function strictChecks() {
  return read<StrictChecks | null>(checkPath, null) ?? mergeStrict({}, read<Scan | null>(scanPath, null))
}

export function persistScan(sheet: Scan) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const lock = stateDir + '/.write'
  acquireLock(lock)
  try {
    const previous = read<Scan | null>(scanPath, null)
    const archive = (s: Scan) =>
      save('runs/history/' + s.generated_at.replace(/[^0-9]/g, '') + '-' + randomUUID() + '.json', s)
    if (previous && !previous.version) archive(previous)
    archive(sheet)
    save(checkPath, mergeStrict(strictChecks(), sheet))
    if (!previous || previous.generated_at <= sheet.generated_at) save(scanPath, sheet)
  } finally {
    rmdirSync(lock)
  }
}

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

type ReviewAction = Target['review_status'] | 'remove' | 'reset'
type Transition = { symbols: string[]; status: ReviewAction } | 'initial-import'

// Only an explicit review action may change an existing stage. Automatic writers can add drafts.
function checkTransition(before: State, after: State, action?: Transition) {
  if (action === 'initial-import') {
    if (before.revision || before.custom.length) throw new Conflict('工作台已有记录，不可重复迁移')
    return
  }
  const previous = targets(before)
  const next = targets(after)
  for (const [symbol, prior] of previous) {
    const target = next.get(symbol)
    if (target?.review_status === prior.review_status) continue
    if (!action?.symbols.includes(symbol) || action.status !== (target?.review_status ?? 'remove'))
      throw new Conflict('标的阶段发生变化，请重新核对 ' + symbol)
  }
  for (const [symbol, t] of next) {
    if (!previous.has(symbol) && t.review_status !== 'draft') throw Error('新研究必须先进入候选')
  }
  for (const symbol of action?.symbols ?? [])
    if (next.get(symbol)?.review_status === 'verified') invalidateWatch(after, symbol, after.revision)
}

function invalidateWatch(state: State, symbol: string, revision: number) {
  state.watches ??= {}
  const book = (state.watches[symbol] ??= { ideas: [] })
  book.revision = revision
}

export function commit(state: State, expected: number, opts?: MonitorOptions, action?: Transition) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const lock = stateDir + '/.write'
  acquireLock(lock)
  try {
    const current = load()
    if (state.revision !== expected || current.revision !== expected)
      throw new Conflict('数据已更新，请刷新后重试')
    const next = stateSchema.parse({ ...state, revision: expected + 1 })
    checkTransition(current, next, action)
    const report = monitor(next, undefined, {
      ...(opts ?? { ratings: loadExternalRatings() }),
      strictChecks: strictChecks(),
    })
    if (action && action !== 'initial-import' && action.status === 'verified') {
      const prior = targets(current)
      for (const symbol of action.symbols) {
        if (prior.get(symbol)?.review_status === 'verified') continue
        const row = report.ranked.find((r) => r.symbol === symbol)
        if (!row?.decision.ready) throw new Conflict(symbol + ' · ' + (row?.decision.hint ?? '请刷新行情'))
      }
    }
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

export async function decisionInputs(state = load()) {
  const inputs = new Map<string, Evidence>()
  try {
    await reportCatalog(new Set(targets(state).keys()), inputs)
  } catch {
    inputs.clear()
    console.warn('暂时无法读取析衡报告，依赖报告的研究按缺少证据处理')
  }
  return inputs
}

export async function monitorWithContext(markets?: string[]) {
  const state = load()
  return monitor(state, markets, {
    ratings: loadExternalRatings(),
    evidence: await decisionInputs(state),
    strictChecks: strictChecks(),
  })
}

export async function sources(raw: string, state = load()) {
  const symbol = symbolKey(raw)
  const target = targets(state).get(symbol)
  const quote = target && state.quotes[target.quote_code]
  const sheet = latestScan(state)
  const row =
    sheet?.passed.find((r) => r.symbol === symbol) ?? sheet?.rejected.find((r) => r.symbol === symbol)
  let assumptions
  if (row?.passed && sheet?.version === policy.version && !row.valuation_error) {
    try {
      assumptions = values(scanTarget(row, sheet.macro || state.macro, sheet.generated_at))
    } catch {
      // Older snapshots can still be read even if the inputs cannot be reconstructed.
    }
  }
  const scan =
    row && sheet
      ? {
          row,
          at: sheet.generated_at,
          rebuilt: row.rebuilt,
          currentMacro: row.rebuilt && !sheet.macro,
          assumptions,
        }
      : null
  let reportError = ''
  const report = await context(symbol).catch(() => {
    reportError = '无法读取关联报告，保留其他来源。'
    return null
  })
  const work =
    target && quote
      ? {
          ...evaluate(target, quote.price, state.macro, valuationDate(target, quote, state.generated_at)),
          priceDate: quote.as_of || (!quote.historical ? state.generated_at : undefined),
          financialDate: modelPeriod(target),
          assumptions: values(target),
          via: quote.via,
          scanAt: target.scan_at,
          reportDate: target.report_date,
          edited: !!(target.lab || target.edited),
          historical: isHistorical(quote),
        }
      : null
  return { symbol, scan, report, reportError, work }
}
export type Sources = Awaited<ReturnType<typeof sources>>
export async function detail(symbol: string) {
  const state = load(),
    rawTarget = find(state, symbol),
    quote = state.quotes[rawTarget.quote_code]
  if (!quote) throw Error('缺少价格，请先刷新行情')
  const ratings = loadExternalRatings()
  const target = ratings[rawTarget.symbol]
    ? { ...rawTarget, external_rating: ratings[rawTarget.symbol] }
    : rawTarget
  const date = valuationDate(target, quote, state.generated_at)
  const linked = await sources(target.symbol, state)
  const report_updated = newerReport(target, linked.report?.listing.valuationGeneratedAt)
  const view = monitor(state, undefined, {
    ratings,
    evidence: await decisionInputs(state),
    strictChecks: strictChecks(),
  })
  const ah = view.ah_arbitrage.find((a) => a.symbol === target.symbol)
  const decision = [...view.ranked, ...view.draft_ranked].find((r) => r.symbol === target.symbol)!.decision
  return {
    target,
    quote: { ...quote, historical: isHistorical(quote) },
    macro: state.macro,
    date,
    revision: state.revision,
    sentinels: view.observations.filter((s) => s.symbol === target.symbol),
    ...linked,
    decision,
    report_updated,
    ah,
  }
}
export type Detail = Awaited<ReturnType<typeof detail>>
export function preview(symbol: string, changes: Changes, price?: number, plan?: Plan) {
  const s = load(),
    t = applyPlan(find(s, symbol), changes, plan, s.macro),
    q = s.quotes[t.quote_code]
  return evaluate(t, price ?? q?.price, s.macro, valuationDate(t, q, s.generated_at))
}
export function update(
  symbol: string,
  revision: number,
  changes: Changes,
  status: ReviewAction,
  plan?: Plan,
  evidence?: Map<string, Evidence>,
) {
  const s = load()
  if (s.revision !== revision) throw new Conflict('工作台已更新，请重新打开标的')
  const t = find(s, symbol)
  applyReview(s, t, status, changes, plan)
  return commit(s, revision, { ratings: loadExternalRatings(), evidence }, { symbols: [t.symbol], status })
}

export function reviewBatch(
  raw: string[],
  revision: number,
  from: Target['review_status'],
  status: Target['review_status'] | 'remove',
  evidence?: Map<string, Evidence>,
) {
  const s = load()
  if (s.revision !== revision || from === status) throw new Conflict('研究阶段已变化，请刷新后重试')
  const symbols = [...new Set(raw.map((x) => ticker(x).symbol))]
  if (!symbols.length) throw Error('请选择研究标的')
  for (const symbol of symbols) {
    const t = find(s, symbol)
    if (t.review_status !== from) throw new Conflict(symbol + ' 已不在原阶段，请刷新')
    applyReview(s, t, status)
  }
  return commit(s, revision, { ratings: loadExternalRatings(), evidence }, { symbols, status })
}

// A batch changes the stage only. Preserve the user's calibrated model exactly.
function applyReview(s: State, t: Target, status: ReviewAction, changes?: Changes, plan?: Plan) {
  s.custom = s.custom.filter((c) => c.symbol !== t.symbol)
  if (status === 'reset') {
    const preset = presets.find((p) => p.symbol === t.symbol)
    if (!preset || !t.overrides_preset) throw Error('当前标的没有可重置的预置参数')
    if (t.review_status === 'draft') s.custom.push({ ...preset, source: 'custom', review_status: 'draft' })
  } else if (status === 'remove') {
    s.removedSymbols = [...new Set([...(s.removedSymbols ?? []), t.symbol])]
    delete s.watches?.[t.symbol]
    // Retain a dated quote for manual preset re-entry or a remaining A/H pair.
    if (
      !presets.some((p) => p.symbol === t.symbol) &&
      ![...targets(s).values()].some(
        (other) => other.ah_pair_code === t.quote_code || other.quote_code === t.quote_code,
      )
    )
      delete s.quotes[t.quote_code]
  } else {
    const q = s.quotes[t.quote_code]
    if (status === 'verified' && (!q || isHistorical(q))) throw Error('请先刷新行情，再转入终审')
    const next = changes ? applyPlan(t, changes, plan, s.macro) : t
    s.custom.push({
      ...next,
      edited: true,
      source: 'custom',
      review_status: status,
      verified_at: status === 'verified' ? now() : undefined,
    })
  }
}

export function restorePreset(raw: string, revision: number) {
  const state = load()
  const symbol = ticker(raw).symbol
  const preset = presets.find((p) => p.symbol === symbol)
  if (state.revision !== revision || !preset || !state.removedSymbols?.includes(symbol))
    throw new Conflict('预置标的已变化，请刷新后重试')
  const quote = state.quotes[preset.quote_code]
  if (!quote) throw Error('缺少预置报价，请通过财报初估或分析报告重新带入')
  return insert(state, preset, quote.via ? quote : { ...quote, historical: true })
}

export function changeScanList(symbols: string[], at: string, revision: number, restore: boolean) {
  const state = load()
  const scan = read<Scan | null>('runs/latest_scan.json', null)
  if (!scan || scan.generated_at !== at || state.revision !== revision)
    throw new Conflict('扫描或研究已更新，请刷新')
  const rows = new Set([...scan.passed, ...scan.rejected].map((r) => symbolKey(r.symbol)))
  const hidden = new Set(state.dismissedScan?.at === at ? state.dismissedScan.symbols : [])
  for (const symbol of symbols.map(symbolKey)) {
    if (!rows.has(symbol)) throw Error('标的不在本次扫描中')
    if (restore) hidden.delete(symbol)
    else hidden.add(symbol)
  }
  state.dismissedScan = { at, symbols: [...hidden] }
  return commit(state, revision)
}
export function latestScan(state = load(), dismissed = false) {
  const sheet = read<Scan | null>('runs/latest_scan.json', null)
  if (!sheet) return null
  const ratings = loadExternalRatings()
  for (const row of [...sheet.passed, ...sheet.rejected]) {
    row.symbol = symbolKey(row.symbol)
    row.warnings ??= []
    row.fail_reasons ??= []
    row.indices ??= []
    if (ratings[row.symbol]) row.external_rating = ratings[row.symbol]
    if (
      sheet.version === policy.version &&
      row.passed &&
      !row.valuation_error &&
      (row.pw_val == null ||
        row.base_val == null ||
        !row.valuation_date ||
        !row.model_type ||
        row.mos_pct == null ||
        row.strict_perp_irr_pct == null)
    ) {
      // Rebuild the entire set together, keeping the original for audit. Never rewrite the snapshot.
      const { base_val, pw_val, mos_pct, strict_perp_irr_pct } = row
      if ([base_val, pw_val, mos_pct, strict_perp_irr_pct].some((n) => n != null))
        row.prior = { base_val, pw_val, mos_pct, strict_perp_irr_pct }
      Object.assign(row, scanFigures(row, sheet.macro || state.macro, sheet.generated_at))
      row.rebuilt = true
    }
  }
  if (sheet.passed.some((r) => r.rebuilt)) rankPassed(sheet.passed)
  const hidden = new Set(state.dismissedScan?.at === sheet.generated_at ? state.dismissedScan.symbols : [])
  sheet.passed = sheet.passed.filter((r) => hidden.has(r.symbol) === dismissed)
  sheet.rejected = sheet.rejected.filter((r) => hidden.has(r.symbol) === dismissed)
  return sheet
}
export function fromScan(row: ScanRow, sheet: Scan, state: State) {
  if (sheet.version !== policy.version) throw Error('历史扫描仅供对照，请按当前策略重新扫描')
  if (!row.passed || row.valuation_error) throw Error(row.valuation_error || '扫描未通过')
  const target = scanTarget(row, sheet.macro || state.macro, sheet.generated_at)
  if (target.market === 'CN' && !target.ah_pair_code) target.ah_pair_code = lookupAhPair(target.symbol)
  if (row.external_rating) target.external_rating = row.external_rating
  const quote: Quote = {
    price: row.price,
    change_pct: 0,
    as_of: sheet.generated_at,
    via: 'scan',
  }
  quote.historical = isHistorical(quote)
  return { target, quote }
}
export async function prepare(raw: string, source: 'report' | 'scan' | 'live', state = load()) {
  const { symbol, quote_code, market } = ticker(raw)
  const ratings = loadExternalRatings()
  const attachMeta = (target: Target): Target => {
    const ah =
      target.market === 'CN' && !target.ah_pair_code ? lookupAhPair(target.symbol) : target.ah_pair_code
    const rating = ratings[target.symbol] || target.external_rating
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
    const live = await getQuotes([quote_code]).catch(() => ({}) as Record<string, Quote>)
    const quote: Quote = live[quote_code] || {
      price: item.report.company.price,
      change_pct: 0,
      historical: true,
      via: 'report',
      as_of: item.report.company.updatedAt,
    }
    return { target, quote }
  }
  if (source === 'scan') {
    const sheet = latestScan(state),
      row = sheet?.passed.find((r) => r.symbol === symbol)
    if (!row || !sheet) throw Error('该标的不在本次通过名单，请重新获取财报')
    return fromScan(row, sheet, state)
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
  state.removedSymbols = state.removedSymbols?.filter((s) => s !== target.symbol)
  state.custom.push({
    ...target,
    review_status: 'draft',
    verified_at: undefined,
    source: 'custom',
    analyzed_at: now(),
  })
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
  const pairs = await ahPairs().catch(() => ({}) as Record<string, string>)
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
  if (codes.length > 0 && !Object.keys(fetched).length) throw Error('行情服务暂不可用，保留原快照')
  // Partial quote refresh: keep previous quotes for any delisted/suspended/missing tickers instead of failing all.
  const mergedQuotes = { ...state.quotes, ...fetched }
  const missing = codes.filter((k) => !fetched[k])
  for (const code of missing) {
    const old = state.quotes[code]
    if (old && !old.historical)
      mergedQuotes[code] = {
        ...old,
        historical: true,
        via: old.via ?? 'market',
        as_of: old.as_of || state.generated_at,
      }
  }
  const warnings = [
    fx.warning,
    missing.length ? '部分代码未取到新价，沿用上次报价：' + missing.join('、') : '',
  ].filter(Boolean)
  for (const t of targets(draftState).values()) {
    if (t.review_status !== 'verified') continue
    const book = state.watches?.[t.symbol]
    if (!book?.entries?.some((e) => priceMetric(e.rule) && !e.paused)) continue
    const q = fetched[t.quote_code],
      fs = t.forensic_summary
    const shares = Number(fs?.diluted_shares_b),
      ni = Number(fs?.ni_b),
      bps = Number(fs?.bps)
    const end = String(fs?.report_end ?? '').slice(0, 10)
    if (!q || q.historical || !validDay(end) || end < plusDays(today(), -185)) continue
    observeMetrics(
      book,
      {
        ...(shares > 0 && ni > 0 ? { pe: round((q.price * shares) / ni, 1) } : {}),
        ...(bps > 0 ? { pb: round(q.price / bps) } : {}),
      },
      now().slice(0, 10),
      '行情',
      '最新报价 / 财报基数 · ' + end,
    )
  }
  const updatedCustom = backfilledCustom.map((t) => {
    const q = fetched[t.quote_code]
    return q && t.review_status === 'verified' ? updatePriceSentinels(t, q.price) : t
  })
  const evidence = await decisionInputs(state)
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
    { ratings: loadExternalRatings(), evidence },
  )
}

// One-click batch import of top undervalued passed candidates from the latest scan (no paid LLM calls).
export function addBatchFromScan(opts?: {
  symbols?: string[]
  limit?: number
  at?: string
  revision?: number
}) {
  const state = load()
  const sheet = latestScan(state)
  if (
    (opts?.at && opts.at !== sheet?.generated_at) ||
    (opts?.revision !== undefined && opts.revision !== state.revision)
  )
    throw new Conflict('扫描或研究已更新，请刷新')
  if (!sheet?.passed.length) throw Error('尚无可用的扫描结果，请先运行财务扫描')
  if (sheet.version !== policy.version) throw Error('历史扫描仅供对照，请按当前策略重新扫描')
  const existing = targets(state)
  const ratings = loadExternalRatings()
  const removed = new Set(state.removedSymbols)
  const selected = new Set(opts?.symbols?.map(symbolKey))
  const chosen = opts?.symbols?.length
    ? sheet.passed.filter((r) => selected.has(r.symbol) && !existing.has(r.symbol))
    : sheet.passed
        .filter(
          (r) =>
            !existing.has(r.symbol) &&
            !removed.has(r.symbol) &&
            !r.valuation_error &&
            (r.draft_verdict === '初估值得精算' || (r.mos_pct ?? -100) >= 0),
        )
        .slice(0, Math.max(1, Math.min(20, opts?.limit ?? 5)))
  const added: string[] = []
  for (const row of chosen) {
    try {
      const { target, quote } = fromScan(row, sheet, state)
      if (existing.has(target.symbol)) continue
      existing.set(target.symbol, target)
      removed.delete(target.symbol)
      state.custom.push({ ...target, review_status: 'draft', source: 'custom', verified_at: undefined })
      state.quotes[target.quote_code] = quote
      added.push(target.symbol)
    } catch {
      /* Skip malformed scan row */
    }
  }
  if (!added.length)
    return { added: [], monitor: monitor(state, undefined, { ratings, strictChecks: strictChecks() }) }
  state.removedSymbols = [...removed]
  const report = commit(state, state.revision, { ratings })
  return { added, monitor: report }
}

// One-click sync a single target with the latest Xiheng strict DCF report, preserving memo, ratings, and review stage.
export async function syncReport(rawSymbol: string, revision: number) {
  const state = load()
  if (state.revision !== revision) throw new Conflict('工作台已更新，请重新打开标的')
  const existing = find(state, rawSymbol)
  if (!existing.report_symbol) throw new Conflict('当前研究未关联报告模型，请先对照来源')
  const item = await reportFor(existing.symbol)
  if (!item) throw Error('研究库未找到关联报告')
  const fresh = fromReport(item.report)
  const live = await getQuotes([fresh.quote_code]).catch(() => ({}) as Record<string, Quote>)
  const quote = live[fresh.quote_code] ||
    (state.quotes[fresh.quote_code]?.historical ? undefined : state.quotes[fresh.quote_code]) || {
      price: item.report.company.price,
      change_pct: 0,
      historical: true,
      via: 'report' as const,
      as_of: item.report.company.updatedAt,
    }
  if (existing.review_status === 'verified' && isHistorical(quote))
    throw new Conflict('缺少有效行情，保留原终审记录，请刷新后再同步')
  const merged: Target = {
    ...fresh,
    ...(existing.lab || existing.edited
      ? {
          ai_wall: existing.ai_wall,
          business_type: existing.business_type,
          real_factor: existing.real_factor,
          edited: true,
        }
      : {}),
    forensic_summary: existing.forensic_summary,
    financial_source: existing.financial_source,
    source: 'custom',
    review_status: existing.review_status,
    analyst_memo: existing.analyst_memo,
    ah_pair_code: existing.ah_pair_code || (fresh.market === 'CN' ? lookupAhPair(fresh.symbol) : undefined),
    external_rating: loadExternalRatings()[fresh.symbol] || existing.external_rating,
    analyzed_at: now(),
    verified_at: existing.verified_at,
  }
  state.custom = state.custom.filter((c) => c.symbol !== existing.symbol)
  state.custom.push(existing.lab ? applyPlan(merged, {}, existing.lab.plan, state.macro) : merged)
  state.quotes[merged.quote_code] = quote
  if (merged.review_status === 'verified') invalidateWatch(state, merged.symbol, state.revision + 1)
  const evidence = await decisionInputs(state)
  return commit(state, state.revision, { ratings: loadExternalRatings(), evidence })
}

// Batch-sync all unimported convertible reports into drafts and refresh outdated unmodified report models.
export async function syncAllReports(
  selection?: { symbols: string[]; revision: number },
  automatic?: Set<string>,
) {
  const state = load()
  if (selection && selection.revision !== state.revision) throw new Conflict('研究已更新，请刷新')
  const selected = selection && new Set(selection.symbols.map(symbolKey))
  const existingMap = targets(state)
  const removed = new Set(state.removedSymbols)
  const manifest = await reportCatalog(selected ?? automatic)
  const ratings = loadExternalRatings()
  const imported: string[] = []
  const updated: string[] = []
  const skipped: string[] = []
  const toQuote: string[] = []
  const staged: { target: Target; fallbackPrice: number; priceDate?: string; isUpdate: boolean }[] = []

  for (const listing of manifest.targets) {
    if (listing.dcfExpectedValue == null || !(listing.price && listing.price > 0)) continue
    let sym: string
    try {
      sym = ticker(listing.symbol).symbol
    } catch {
      continue
    }
    if (selected ? existingMap.has(sym) : removed.has(sym)) {
      skipped.push(sym)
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
        staged.push({
          target: fresh,
          fallbackPrice: found.report.company.price,
          priceDate: found.report.company.updatedAt,
          isUpdate: false,
        })
        toQuote.push(fresh.quote_code)
      } catch {
        skipped.push(sym)
      }
      continue
    }
    // Only auto-update existing report-derived targets that have no manual Model Lab overrides.
    const firstReport =
      !!automatic &&
      existing.model_type === 'fcff_dcf' &&
      existing.evidence_tier === 'auto_screen' &&
      !existing.report_symbol
    if (firstReport || newerReport(existing, listing.valuationGeneratedAt)) {
      if (
        presetBasis(existing) ||
        existing.lab ||
        existing.edited ||
        existing.review_status === 'verified' ||
        existing.analyst_memo ||
        (!firstReport && !existing.report_generated_at)
      ) {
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
            forensic_summary: existing.forensic_summary,
            financial_source: existing.financial_source,
            analyst_memo: existing.analyst_memo,
            ah_pair_code:
              existing.ah_pair_code || (fresh.market === 'CN' ? lookupAhPair(fresh.symbol) : undefined),
            external_rating: ratings[fresh.symbol] || existing.external_rating,
          },
          fallbackPrice: found.report.company.price,
          priceDate: found.report.company.updatedAt,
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
  const liveQuotes = await getQuotes(toQuote).catch(() => ({}) as Record<string, Quote>)
  for (const item of staged) {
    const q = liveQuotes[item.target.quote_code] ||
      (state.quotes[item.target.quote_code]?.historical
        ? undefined
        : state.quotes[item.target.quote_code]) || {
        price: item.fallbackPrice,
        via: 'report' as const,
        as_of: item.priceDate,
        change_pct: 0,
        historical: true,
      }
    state.custom = state.custom.filter((c) => c.symbol !== item.target.symbol)
    state.custom.push({
      ...item.target,
      source: 'custom',
      review_status: 'draft',
      verified_at: undefined,
      analyzed_at: now(),
    })
    state.quotes[item.target.quote_code] = q
    if (item.isUpdate) updated.push(item.target.symbol)
    else imported.push(item.target.symbol)
  }
  if (selected) state.removedSymbols = state.removedSymbols?.filter((s) => !imported.includes(s))
  const evidence = await decisionInputs(state)
  const report = commit(state, state.revision, { ratings, evidence })
  return { imported, updated, skipped, monitor: report }
}

// Batch-refresh stale public financial snapshots & auto_metric sentinels (> maxDays old).
export async function refreshStaleFinancials(maxDays = 120) {
  const report = await monitorWithContext()
  const stale = [...report.ranked, ...report.draft_ranked].filter(
    (r) => r.staleness_days != null && r.staleness_days > maxDays && !r.checked_today,
  )
  const refreshed: string[] = [],
    unchanged: string[] = [],
    failed: string[] = []
  const details: string[] = []
  for (const row of stale) {
    try {
      const result = await refreshFinancials(row.symbol)
      if (!result.financialUpdate) throw Error('未完成财报检查')
      const { advanced, message } = result.financialUpdate
      if (advanced) refreshed.push(row.symbol)
      else unchanged.push(row.symbol)
      details.push(message)
    } catch (error) {
      failed.push(row.symbol)
      details.push(row.symbol + ' · ' + (error instanceof Error ? error.message : '财报请求失败'))
    }
  }
  return {
    refreshed,
    unchanged,
    failed,
    details,
    monitor: stale.length ? await monitorWithContext() : report,
  }
}

// Refresh live SEC/Eastmoney financial snapshot & auto_metric sentinels without altering manual valuation inputs.
export async function refreshFinancials(
  rawSymbol: string,
  watchOnly = false,
): Promise<ReturnType<typeof monitor> & { financialUpdate?: { advanced: boolean; message: string } }> {
  const state = load()
  const existing = find(state, rawSymbol)
  const verified = existing.review_status === 'verified'
  // A target can leave final review while an earlier symbol is being refreshed.
  if (watchOnly && !verified) return monitor(state, undefined, { strictChecks: strictChecks() })
  const book = verified ? state.watches?.[existing.symbol] : undefined
  const needsPrice = watchOnly && book?.entries?.some((e) => !e.paused && priceMetric(e.rule))
  const q =
    (!needsPrice && state.quotes[existing.quote_code]) ||
    (await getQuotes([existing.quote_code]))[existing.quote_code]
  if (!q) throw Error('缺少价格，无法刷新财报')
  const snap = await financials(existing.symbol, q, {
    macro: state.macro,
    refresh: true,
    meta: { name: existing.name, sector: existing.sector },
  })
  if (!snap) throw Error('未获取到最新公开财报')
  const source = snap.market === 'US' ? 'SEC' : '东方财富'
  const metricMap: MetricMap = {
    pe: snap.pe,
    pb: 'pb' in snap ? snap.pb : null,
    opm_pct: snap.market === 'HK' ? snap.reported_opm_pct : snap.ebit_margin_pct,
    fcf_to_ni_pct: snap.fcf_to_ni_pct,
    nd_ebitda: snap.market === 'US' && 'broad_nd_ebitda' in snap ? snap.broad_nd_ebitda : snap.nd_ebitda,
    roe_pct: snap.roe_pct,
    rote_pct:
      snap.equity_b > 0
        ? round((snap.ni_b / Math.max(snap.equity_b - snap.goodwill_b, snap.equity_b * 0.45)) * 100, 1)
        : null,
  }
  const end = String(snap.report_end).slice(0, 10)
  if (!validDay(end)) throw Error('公开财报期末无效，保留原数据')
  if (snap.market === 'HK' && snap.latest_disclosed > end)
    throw Error(snap.latest_disclosed + ' 缺少同口径数据，无法计算近十二个月财报，保留原记录')
  const before = filingStatus(existing).financial_period
  if (validDay(before) && end < before) throw Error('数据源仅提供 ' + end + '，已保留较新的 ' + before)
  // Screening proxies (HK cash flows, domestic median ROE, estimated EBITDA)
  // must not independently confirm or dismiss a company-specific observation.
  const equity = snap.equity_b
  const tangible = equity - snap.goodwill_b
  const aligned = String(snap.bs_date).slice(0, 10) === end
  observeMetrics(
    book,
    {
      opm_pct: metricMap.opm_pct,
      fcf_to_ni_pct: snap.market === 'HK' ? null : metricMap.fcf_to_ni_pct,
      nd_ebitda: snap.market === 'US' && aligned ? metricMap.nd_ebitda : null,
      roe_pct: aligned && equity > 0 ? round((100 * snap.ni_b) / equity, 2) : null,
      rote_pct:
        aligned && snap.market !== 'HK' && tangible > 0 ? round((100 * snap.ni_b) / tangible, 2) : null,
    },
    end,
    '财报',
    source,
    'cn_ytd_ebit' in snap ? (snap.cn_ytd_ebit ?? null) : undefined,
  )
  if (watchOnly) {
    if (needsPrice) {
      const fresh = validDay(end) && end >= plusDays(today(), -185)
      observeMetrics(
        book,
        {
          pe: fresh && snap.pe && snap.pe > 0 ? snap.pe : null,
          pb: fresh && metricMap.pb && metricMap.pb > 0 ? metricMap.pb : null,
        },
        today(),
        '行情',
        '最新报价 / 财报基数 · ' + end,
      )
    }
    return commit(state, state.revision)
  }
  const fresh = buildTarget(snap, existing.name, existing.sector || '', state.macro)
  const updatedSentinels = existing.sentinels.map((s) => {
    const val = verified && s.auto_metric ? metricMap[s.auto_metric] : undefined
    return typeof val === 'number' && Number.isFinite(val) ? { ...s, current: val } : s
  })
  const nextTarget: Target = {
    ...existing,
    source: 'custom',
    forensic_summary: {
      ...fresh.forensic_summary,
      ...(snap.market === 'HK' ? { reported_opm_pct: snap.reported_opm_pct } : {}),
      checked_at: now(),
    },
    screen_risks: fresh.screen_risks,
    strict_failures: fresh.strict_failures,
    financial_source: fresh.financial_source,
    sentinels: updatedSentinels,
  }
  state.custom = state.custom.filter((c) => c.symbol !== existing.symbol)
  state.custom.push(nextTarget)
  state.quotes[existing.quote_code] = q
  const advanced = !validDay(before) || end > before
  const anchor = modelPeriod(nextTarget)
  const message =
    existing.symbol +
    ' · ' +
    (advanced
      ? '财报已更新 ' + (validDay(before) ? before + ' → ' : '') + end
      : '已检查，暂无新一期财报 · ' + end) +
    (anchor && anchor !== end ? ' · 估值仍基于 ' + anchor : '')
  return { ...commit(state, state.revision), financialUpdate: { advanced, message } }
}

// Only opted-in, due automatic metrics. No AI or publishing in unattended work.
export async function refreshDueWatches() {
  const state = load()
  const failed: string[] = []
  const members = targets(state)
  for (const [symbol, book] of Object.entries(state.watches ?? {})) {
    if (members.get(symbol)?.review_status !== 'verified') continue
    if (
      !book.entries?.some(
        (e) =>
          !e.paused &&
          e.rule.auto_metric &&
          e.history[0]?.checked.slice(0, 10) !== today() &&
          (priceMetric(e.rule) || ['待核实', '已到期'].includes(observation(e, members.get(symbol)).status)),
      )
    )
      continue
    try {
      await refreshFinancials(symbol, true)
    } catch {
      failed.push(symbol)
    }
  }
  return failed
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
    const sheet = latestScan(state)
    const scanRow =
      sheet?.passed.find((r) => r.symbol === sym) || sheet?.rejected.find((r) => r.symbol === sym)
    const rating = loadExternalRatings()[sym] || target?.external_rating
    const parts: string[] = []
    if (target) {
      const fs = target.forensic_summary
      parts.push(
        `私人工作台已有记录：商业分型 ${target.business_type}，AI 防御 ${target.ai_wall}，因子 ${target.real_factor}` +
          (fs
            ? `，财报期末 ${fs.report_end ?? '—'}（ROIC ${fs.roic_pct ?? '—'}%，ROE ${fs.roe_pct ?? '—'}%，EBIT率 ${fs.ebit_margin_pct ?? '—'}%，FCF/净利 ${fs.fcf_to_ni_pct ?? '—'}%，SBC/营收 ${fs.sbc_pct ?? '—'}%，净债/EBITDA ${fs.nd_ebitda ?? '—'}x）`
            : ''),
      )
      const notes = target.analysis_notes.filter((n) => /预警|周期|L2|负净资产|低谷/.test(n)).slice(0, 5)
      if (notes.length) parts.push('重点核查红旗：' + notes.join('；'))
    }
    if (scanRow && sheet) {
      parts.push(
        '扫描时间 ' +
          sheet.generated_at +
          '，数据仅作历史对照，若与其他来源冲突应核实财报期、会计口径及币种，不混用异日价格。',
      )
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
