import { z } from 'zod'
import type { CnYtdEbit } from './financials.js'
import type { Evidence } from './workflow.js'
import { autoMetric, now, operator, priority, symbolKey, type Sentinel, type Target } from './model.js'

export const comparisons = { lt: '<', lte: '≤', gt: '>', gte: '≥' }
export const metrics = {
  pe: ['市盈率', 'x'],
  pb: ['市净率', 'x'],
  opm_pct: ['营业利润率', '%'],
  fcf_to_ni_pct: ['FCF / 净利润', '%'],
  nd_ebitda: ['净债 / EBITDA', 'x'],
  roe_pct: ['ROE', '%'],
  rote_pct: ['有形净资产回报率', '%'],
} satisfies Record<NonNullable<Sentinel['auto_metric']>, string[]>
export const metricNotes = {
  pe: '最新报价与最近可用盈利，每日检查。亏损时待核实。',
  pb: '最新报价与可用每股净资产，每日检查。缺少每股净资产时待核实。',
  opm_pct: '公司整体 EBIT / 营收。港股取最新报告当期经营利润 / 同期营收，缺少披露时待核实。',
  fcf_to_ni_pct: '美股扣除股权激励，A 股扣除利息。港股估算值需另行复核。',
  nd_ebitda: '美股含租赁的广义净债 / EBITDA。其他市场需另行复核。',
  roe_pct: '当期净利润 / 同期末净资产，不采用历史中位数。',
  rote_pct: '当期净利润 / 同期末扣商誉净资产。港股缺少商誉明细时需另行复核。',
}
export const levels = { P0: '核心假设失效', P1: '经营预警', P2: '趋势观察' }
export const ruleSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(160),
    priority,
    thesis: z.string().trim().max(500),
    kind: z.enum(['number', 'event']),
    op: operator,
    threshold: z.number(),
    unit: z.string().trim().max(40),
    auto_metric: autoMetric.nullable(),
    action: z.string().trim().min(1).max(500),
    days: z.number().int().min(1).max(365),
  })
  .refine(
    (r) => !r.auto_metric || (r.kind === 'number' && r.unit === metrics[r.auto_metric][1]),
    '指标与单位不匹配',
  )
export type Rule = z.infer<typeof ruleSchema>
const findingSchema = z.object({
  checked: z.string(),
  date: z.string(),
  source: z.enum(['AI', '财报', '行情', '原快照']),
  value: z.number().nullable(),
  hit: z.boolean().nullable(),
  note: z.string(),
  url: z.string(),
  issue: z.string().optional(),
  model: z.string().optional(),
  published: z.string().optional(),
  expires: z.string().optional(),
  nextCheck: z.iso.date().optional(),
})
export type Finding = z.infer<typeof findingSchema>
const entrySchema = z.object({
  id: z.string(),
  rule: ruleSchema,
  paused: z.boolean(),
  history: z.array(findingSchema),
  basis: z.string().optional(),
})
export type Entry = z.infer<typeof entrySchema>
export const watchSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  entries: z.array(entrySchema).optional(),
  ideas: z.array(z.object({ id: z.string(), rule: ruleSchema, url: z.string() })).default([]),
  suggested: z.string().optional(),
})
export type Book = z.infer<typeof watchSchema>
export const condition = (r: Rule) =>
  r.kind === 'event' ? r.name : `${r.name} ${comparisons[r.op]} ${r.threshold}${r.unit}`
export function compare(r: Rule, n: number) {
  return { lt: n < r.threshold, lte: n <= r.threshold, gt: n > r.threshold, gte: n >= r.threshold }[r.op]
}
export const today = () => now().slice(0, 10)
export const plusDays = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
const isoDate = z.iso.date()
export const validDay = (date: string) => isoDate.safeParse(date).success && date <= today()
export const priceMetric = (r: Rule) => r.auto_metric === 'pe' || r.auto_metric === 'pb'
export function entriesFor(t: Target, book?: Book): Entry[] {
  return (
    book?.entries ??
    t.sentinels.map((s) => {
      const rule: Rule = {
        name: s.name,
        priority: s.priority,
        thesis: '',
        action: s.action,
        op: s.op,
        threshold: s.threshold,
        kind: 'number',
        auto_metric: s.auto_metric ?? null,
        unit: s.unit,
        days: 90,
      }
      const fs = t.forensic_summary
      const date = String((s.auto_metric && fs?.report_end) || t.report_date || '').slice(0, 10)
      // Legacy screeners used zero as a fallback for unavailable ratios.
      const missing = !!s.auto_metric && s.current === 0 && fs?.[s.auto_metric] !== 0
      return {
        id: s.id,
        rule,
        paused: false,
        history: [
          {
            date,
            checked: date,
            source: '原快照',
            value: missing ? null : s.current,
            hit: missing ? null : compare(rule, s.current),
            note: '建档时的参考值，需复核数据期与口径。',
            url: '',
          },
        ],
      }
    })
  )
}
// Older checks all shared one failure prefix. Keep stored history intact.
export function findingText(f: Finding) {
  const legacy = '缺少可核验的同口径新证据。'
  if (f.source !== 'AI' || f.hit !== null || !f.note.startsWith(legacy)) return { issue: f.issue, note: f.note }
  const note = f.note.slice(legacy.length)
  if (note === '请检查来源、日期和单位。')
    return { issue: '旧版校验未通过', note: '未保存具体原因，下次复核会列明未通过的项目。' }
  return { issue: /超.{0,12}天.{0,3}窗口/.test(note) ? '旧版披露时限限制' : '上次复核未下结论', note }
}

// A scheduling result may defer a check, but cannot repair an intervening evidence failure.
const waiting = (f: Finding) => f.source === 'AI' && f.hit === null && f.issue === '观察期未到'

// A Q1/Q3 filing does not supersede a metric disclosed only at half-year and year-end.
function interimQuarter(report: Evidence | undefined, id: string, baseline: string, day: string) {
  if (!report?.semiannualIds?.includes(id)) return false
  const year = Number(baseline.slice(0, 4))
  return (
    (baseline.endsWith('-06-30') && day === year + '-09-30') ||
    (baseline.endsWith('-12-31') && day === year + 1 + '-03-31')
  )
}

function priorReading(e: Entry, f: Finding, t?: Target, report?: Evidence): Finding | undefined {
  const checked = f.checked.slice(0, 10)
  if (!validDay(checked) || !validDay(f.date) || f.date > checked) return
  if (e.rule.kind === 'number' && (f.value == null || compare(e.rule, f.value) !== f.hit)) return
  if (f.source !== '原快照') return f
  // A legacy snapshot is dated by the report, not the underlying KPI. Require an exact
  // match to the linked report and an explicit baseline before using its original period.
  const day = report?.baselineDates?.[e.id]
  const native = report?.native
  const k = native?.sentinels.find((s) => s.id === e.id)
  if (
    !t?.report_symbol ||
    !native ||
    symbolKey(t.report_symbol) !== native.symbol ||
    t.symbol !== native.symbol ||
    !day ||
    !validDay(day) ||
    day > checked ||
    !report?.financialDate ||
    (day !== report.financialDate && !interimQuarter(report, e.id, day, report.financialDate)) ||
    native.report_date !== checked ||
    t.report_date !== checked ||
    !k ||
    e.rule.kind !== 'number' ||
    k.current !== f.value ||
    k.name !== e.rule.name ||
    k.threshold !== e.rule.threshold ||
    k.unit !== e.rule.unit ||
    k.op !== e.rule.op
  )
    return
  return { ...f, date: day }
}

function cumulativeMargin(rule: Rule) {
  return rule.auto_metric === 'opm_pct' && /年初至|年内累计|年初起|YTD/i.test(rule.thesis)
}
function sameEbitBasis(rule: Rule, row: CnYtdEbit) {
  if (
    !validDay(row.date) ||
    !validDay(row.published) ||
    row.published < row.date ||
    !Number.isFinite(row.value)
  )
    return false
  const basis = rule.thesis.replace(/\s/g, '')
  return (
    rule.unit === '%' &&
    /合并(?:年初至期末|年内累计|年初至报告期末)EBIT[（(]利润总额(?:加|[+＋])利息费用[）)](?:除以|[÷/])同期营业收入/i.test(
      basis,
    )
  )
}

// Neither the failed AI citation nor its text supplies a value. Recompute from a matching statement.
function statementReading(e: Entry, t?: Target, report?: Evidence): Finding | undefined {
  const last = e.history.find((f) => !waiting(f))
  if (
    t?.market !== 'CN' ||
    last?.source !== 'AI' ||
    last.hit !== null ||
    last.issue !== '来源未在本次检索中核实' ||
    !cumulativeMargin(e.rule)
  )
    return
  const row = report?.cnYtdEbit
  const checked = last.checked.slice(0, 10)
  if (
    !row ||
    row.symbol !== t.symbol ||
    !sameEbitBasis(e.rule, row) ||
    row.date !== last.date ||
    row.published !== last.published ||
    !validDay(checked) ||
    row.published > checked ||
    (report?.financialDate && report.financialDate > row.date)
  )
    return
  const hit = compare(e.rule, row.value)
  const prior = e.history.find((h) => h.hit !== null)
  if (prior && (prior.date > row.date || (prior.date === row.date && prior.hit !== hit))) return
  const { date, published, value, note } = row
  return {
    date,
    published,
    value,
    note,
    checked: last.checked,
    source: '财报',
    hit,
    url: '',
    expires: plusDays(date, 186),
  }
}

export function observation(e: Entry, t?: Target, report?: Evidence) {
  const last = e.history[0]
  const valid = e.history.find((f) => f.hit !== null)
  const deferred = !!last && waiting(last)
  const statement = statementReading(e, t, report)
  const prior = deferred
    ? (statement ??
      (valid && e.history.find((f) => !waiting(f)) === valid ? priorReading(e, valid, t, report) : undefined))
    : undefined
  const basis = deferred ? prior : (statement ?? last)
  const checked = basis?.checked.slice(0, 10) ?? ''
  const interval = priceMetric(e.rule) && basis?.source === '行情' ? 1 : e.rule.days
  let due = checked && validDay(checked) ? plusDays(checked, interval) : ''
  if (basis?.expires && basis.expires < due) due = basis.expires
  if (prior) {
    const hardLimit = plusDays(prior.date, priceMetric(e.rule) || prior.source === '行情' ? 8 : 186)
    if (hardLimit < due) due = hardLimit
    // Do not roll a deadline forward on repeated early checks.
    for (const f of e.history) {
      if (!waiting(f)) break
      if (!validDay(f.checked.slice(0, 10)) || f.checked.slice(0, 10) < checked) due = ''
      if (f.nextCheck && f.nextCheck < due) due = f.nextCheck
    }
  }
  // A new financial period discovered after verification needs a new check, even
  // before the scheduled date. A newer quote alone is not a new financial period.
  const newer =
    !!basis &&
    basis.hit !== null &&
    e.rule.kind === 'number' &&
    !priceMetric(e.rule) &&
    basis.source !== '行情' &&
    [report?.financialDate, t?.forensic_summary?.report_end].some(
      (d) =>
        typeof d === 'string' &&
        validDay(d) &&
        d > basis.date &&
        (deferred || d > checked || !!statement) &&
        !interimQuarter(report, e.id, basis.date, d),
    )
  const status = e.paused
    ? '已暂停'
    : !basis || basis.hit === null || !due || newer
      ? '待核实'
      : due <= today()
        ? '已到期'
        : basis.hit
          ? '已触发'
          : '未触发'
  const carried = deferred && (status === '未触发' || status === '已触发')
  const issue = newer
    ? '已有更新财报，需重新核验'
    : deferred && !prior
      ? '观察期未到，缺少可沿用的同口径结论'
      : !statement && !prior && last?.hit === null
        ? findingText(last).issue
        : undefined
  return {
    status,
    due: status === '待核实' ? '' : due,
    valid: prior ?? statement ?? valid,
    last,
    carried,
    issue,
    recomputed: !!statement,
  }
}
export function sentinels(t: Target, book?: Book, report?: Evidence) {
  if (t.review_status !== 'verified') return []
  return entriesFor(t, book).map((e) => {
    const { status, due, valid, last, carried, issue, recomputed } = observation(e, t, report)
    const { name: metric, priority, op, threshold, unit, action, kind, auto_metric } = e.rule
    return {
      symbol: t.symbol,
      name: t.name,
      stage: t.review_status,
      sentinel_id: e.id,
      metric,
      priority,
      op,
      threshold,
      unit,
      action,
      kind,
      auto_metric,
      status,
      due,
      current: valid?.value ?? null,
      asOf: valid?.date,
      previousHit: valid?.hit,
      issue,
      carried,
      recomputed,
      source: carried || recomputed ? valid?.source : last?.source,
      condition: condition(e.rule),
      breached: status === '已触发',
    }
  })
}
export type Signal = ReturnType<typeof sentinels>[number]
export function record(e: Entry, f: Finding) {
  const last = e.history[0]
  // Keep the most recent usable reading even through repeated inconclusive checks.
  const valid = e.history.find((h) => h.hit !== null)
  if (
    last &&
    last.source === f.source &&
    last.checked.slice(0, 10) === f.checked.slice(0, 10) &&
    last.date === f.date &&
    last.value === f.value &&
    last.hit === f.hit &&
    last.note === f.note &&
    last.model === f.model &&
    last.issue === f.issue &&
    last.nextCheck === f.nextCheck &&
    last.published === f.published &&
    last.url === f.url
  )
    e.history.shift()
  // Bound history without losing the last usable reading, an intervening failure,
  // or the earliest outstanding deadline in a series of scheduling-only checks.
  const history = [f, ...e.history]
  const barrier = history.find((h) => !waiting(h))
  const keep = new Set([barrier, f.hit === null ? valid : f])
  if (waiting(f)) {
    let earliest: Finding | undefined
    for (const h of history) {
      if (!waiting(h)) break
      if (h.nextCheck && (!earliest?.nextCheck || h.nextCheck < earliest.nextCheck)) earliest = h
    }
    if (earliest) keep.add(earliest)
  }
  while (history.length > 20) {
    let i = history.length - 1
    while (keep.has(history[i])) i--
    history.splice(i, 1)
  }
  e.history = history
}

export type MetricMap = Partial<Record<NonNullable<Sentinel['auto_metric']>, number | null>>
export function observeMetrics(
  book: Book | undefined,
  values: MetricMap,
  date: string,
  source: '行情' | '财报',
  note: string,
  ytd?: CnYtdEbit | null,
) {
  for (const e of book?.entries ?? []) {
    const k = e.rule.auto_metric
    if (e.paused || !k || !(k in values)) continue
    const cumulative = ytd !== undefined && cumulativeMargin(e.rule)
    const statement = cumulative && ytd && ytd.date === date && sameEbitBasis(e.rule, ytd) ? ytd : undefined
    const n = cumulative ? statement?.value : values[k]
    const prior = observation(e).valid
    const usable =
      typeof n === 'number' &&
      Number.isFinite(n) &&
      validDay(date) &&
      date >= plusDays(today(), -185) &&
      (!prior?.date || prior.source === '原快照' || date >= prior.date)
    if (!usable && prior?.source === 'AI' && date < prior.date) continue
    record(e, {
      source,
      checked: now(),
      date,
      value: usable ? n : null,
      hit: usable ? compare(e.rule, n) : null,
      published: statement?.published,
      expires: statement && usable ? plusDays(date, 186) : undefined,
      note: usable ? (statement?.note ?? note) : '缺少同口径新数据或财报期末过旧，需核实。',
      url: '',
    })
  }
}
