import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { autoMetric, now, operator, priority, type Target } from './model.js'
import { commit, Conflict, find, load } from './service.js'
import { context } from './reports.js'
import { runWatchAnalysis } from '../services/analyzer.js'
import {
  compare,
  metrics,
  metricNotes,
  condition,
  entriesFor,
  observation,
  plusDays,
  record,
  ruleSchema,
  today,
  validDay,
  type Book,
  type Entry,
  type Rule,
} from './watch.js'

const id = z.string().min(1).max(200)
const version = z.string().length(64)
const edit = z.strictObject({ id: id.optional(), idea: id.optional(), rule: ruleSchema })
export const changeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), version, items: z.array(edit).min(1).max(12) }),
  z.strictObject({ action: z.enum(['pause', 'resume', 'remove']), version, id }),
  z.strictObject({
    action: z.literal('batch'),
    operation: z.enum(['pause', 'resume', 'remove']),
    version,
    ids: z.array(id).min(1).max(40),
  }),
])
export const requestSchema = z.strictObject({
  version,
  action: z.enum(['suggest', 'check']),
  confirmed: z.literal(true),
  ids: z.array(id).max(12).default([]),
})
type Request = z.infer<typeof requestSchema>
type Job = { running: boolean; message: string; error?: boolean }
const jobs = new Map<string, Job>()

function snapshot(symbol: string) {
  const state = load(),
    t = find(state, symbol)
  // Also rechecked before persisting an in-flight AI response.
  if (t.review_status !== 'verified') throw new Conflict('仅终审标的可跟踪证伪，请先转入终审。')
  const book: Book = state.watches?.[t.symbol] ?? { ideas: [] }
  const entries = entriesFor(t, book)
  const version = createHash('sha256')
    .update(JSON.stringify([book.revision, t.verified_at, entries, book.ideas, book.suggested]))
    .digest('hex')
  return { state, t, book, entries, version }
}
type Snapshot = ReturnType<typeof snapshot>
function requireLatest(symbol: string, version: string) {
  const data = snapshot(symbol)
  if (data.version !== version) throw new Conflict('观察数据已改变，请重新打开后核对。')
  return data
}
export function watchView(symbol: string) {
  const { t, book, entries, version } = snapshot(symbol)
  return {
    symbol: t.symbol,
    name: t.name,
    stage: t.review_status,
    version,
    managed: !!book.entries,
    ideas: book.ideas,
    suggested: book.suggested,
    entries: entries.map((e) => ({ ...e, ...observation(e) })),
    job: jobs.get(t.symbol),
    configured: !!process.env.OPENAI_API_KEY,
  }
}
export type WatchView = ReturnType<typeof watchView>
function write({ state, t, book }: Snapshot) {
  state.watches ??= {}
  book.revision = state.revision + 1
  state.watches[t.symbol] = book
  commit(state, state.revision)
}
function lookup(entries: Entry[], key: string) {
  const e = entries.find((x) => x.id === key)
  if (!e) throw Error('请重新选择观察项')
  return e
}
function key(r: Rule) {
  return condition(r).replace(/\s/g, '').toLowerCase()
}
function applyEntries(entries: Entry[], ids: string[], action: 'pause' | 'resume' | 'remove') {
  for (const id of new Set(ids)) {
    const e = lookup(entries, id)
    if (action === 'remove') entries.splice(entries.indexOf(e), 1)
    else e.paused = action === 'pause'
  }
}

export function batchWatches(
  revision: number,
  action: 'pause' | 'resume' | 'remove',
  items: { symbol: string; ids: string[] }[],
) {
  const state = load()
  if (state.revision !== revision) throw new Conflict('观察数据已改变，请刷新后核对')
  state.watches ??= {}
  const touched = new Set<string>()
  for (const item of items) {
    const t = find(state, item.symbol)
    if (t.review_status !== 'verified' || jobs.get(t.symbol)?.running || touched.has(t.symbol))
      throw new Conflict(t.symbol + ' 不在终审、正在复核或重复选择，请刷新')
    const book: Book = state.watches[t.symbol] ?? { ideas: [] }
    const entries = entriesFor(t, book)
    applyEntries(entries, item.ids, action)
    book.entries = entries
    book.revision = revision + 1
    state.watches[t.symbol] = book
    touched.add(t.symbol)
  }
  const result = commit(state, revision)
  for (const symbol of touched) jobs.delete(symbol)
  return result
}

export function changeWatch(symbol: string, p: z.infer<typeof changeSchema>) {
  const data = requireLatest(symbol, p.version)
  const { entries, book, t } = data
  if (jobs.get(t.symbol)?.running) throw new Conflict('请等待该标的的 AI 复核完成。')
  if (p.action === 'save') {
    for (const { rule, id, idea } of p.items) {
      if (idea && !book.ideas.some((i) => i.id === idea)) throw new Conflict('建议已更新，请重新勾选。')
      if (entries.some((e) => e.id !== id && key(e.rule) === key(rule)))
        throw Error('已存在相同条件 · ' + rule.name)
      if (id) {
        const e = lookup(entries, id)
        if (
          condition(e.rule) !== condition(rule) ||
          e.rule.kind !== rule.kind ||
          e.rule.thesis !== rule.thesis ||
          e.rule.auto_metric !== rule.auto_metric
        ) {
          e.history = []
          delete e.basis
          e.id = t.symbol + '-' + randomUUID()
        }
        e.rule = rule
      } else {
        if (entries.length >= 40) throw Error('每只标的最多保存 40 项，请先整理已有观察。')
        entries.push({
          id: t.symbol + '-' + randomUUID(),
          rule,
          paused: false,
          history: [],
          basis: book.ideas.find((i) => i.id === idea)?.url,
        })
      }
      book.ideas = book.ideas.filter((i) => i.id !== idea && key(i.rule) !== key(rule))
    }
  } else {
    if (p.action === 'batch') applyEntries(entries, p.ids, p.operation)
    else applyEntries(entries, [p.id], p.action)
  }
  book.entries = entries
  write(data)
  jobs.delete(t.symbol)
  return watchView(symbol)
}

// Keep the model schema simple. Apply stricter bounds and cross-field checks locally.
const suggestionSchema = z.object({
  ideas: z.array(
    z.object({
      name: z.string(),
      auto_metric: autoMetric.nullable(),
      priority,
      thesis: z.string(),
      kind: z.enum(['number', 'event']),
      op: operator,
      threshold: z.number(),
      unit: z.string(),
      days: z.number(),
      action: z.string(),
      url: z.string(),
    }),
  ),
})
const checkSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      published: z.string(),
      unit: z.string(),
      value: z.number().nullable(),
      verdict: z.enum(['hit', 'clear', 'unknown']),
      note: z.string(),
      url: z.string(),
    }),
  ),
})
function cited(url: string, urls: Set<string>) {
  return urls.has(url) && url.length <= 2048 && /^https?:\/\//i.test(url) && URL.canParse(url)
}
export function applyChecks(
  entries: Entry[],
  results: z.infer<typeof checkSchema>['results'],
  urls: Set<string>,
) {
  let missing = 0
  for (const e of entries) {
    const matches = results.filter((x) => x.id === e.id)
    const r = matches[0],
      prior = observation(e).valid
    const event = e.rule.kind === 'event'
    const supported =
      matches.length === 1 &&
      r.verdict !== 'unknown' &&
      !!r.note.trim() &&
      cited(r.url, urls) &&
      validDay(r.date) &&
      validDay(r.published) &&
      r.date <= r.published &&
      r.published >= plusDays(today(), -e.rule.days) &&
      r.date >= plusDays(today(), -185) &&
      (!prior?.date || prior.source === '原快照' || r.date >= prior.date) &&
      (event
        ? r.value === null
        : r.unit.trim() === e.rule.unit && typeof r.value === 'number' && Number.isFinite(r.value))
    if (!supported) missing++
    record(e, {
      checked: now(),
      source: 'AI',
      date: supported ? r.date : '',
      url: matches.length === 1 && cited(r.url, urls) ? r.url : '',
      value: supported && !event ? r.value : null,
      hit: !supported ? null : event ? r.verdict === 'hit' : compare(e.rule, r.value!),
      note: supported
        ? r.note.slice(0, 500) + ' · 披露 ' + r.published
        : '缺少可核验的同口径新证据。' +
          (matches.length === 1 && r.verdict === 'unknown' ? r.note.slice(0, 300) : '请检查来源、日期和单位。'),
    })
  }
  return missing
}
async function analyze(t: Target, request: Request, entries: Entry[]) {
  const base = `截至北京时间 ${today()}，核查 ${t.symbol} ${t.name}（${t.market}，${t.currency}）。自动指标口径 ${JSON.stringify(metricNotes)}。仅选适用市场和口径。`
  if (request.action === 'suggest') {
    const report = await context(t.symbol).catch(() => null)
    const evidence = report?.research
      .filter((r) => ['business', 'moat', 'risk', 'financials'].includes(r.id))
      .map((r) => [r.title, r.conclusion, r.risk])
    const input =
      base +
      `围绕该公司核心盈利假设和竞争优势，提出 6 条可独立跟踪、可证伪且互不重复的观察建议，覆盖 P0 核心假设失效、P1 经营预警、P2 趋势观察。优先业务指标和领先信号。每条 thesis 说明假设和阈值依据，action 写触发后要核对的问题，days 为复核间隔整数 7-180 天，url 为公开证据。number 的 name 写清指标、范围与期间，unit 写明单位与币种，百分比用 % 和百分点数。event 的 name 必须给出能判定的事件和时限，op=gt, threshold=0,unit 留空。尽量包含可自动读取的指标。auto_metric 仅当公司整体指标名称和单位与字典完全一致时填写对应键，其他情况填 null。禁止把分部、特殊口径或事件绑定自动值。字典：${JSON.stringify(metrics)}。避开已有条件。研究背景：${JSON.stringify({ sector: t.sector, business: t.business_type, factor: t.real_factor, evidence, existing: entries.map((e) => condition(e.rule)) })}`
    const { data, urls } = await runWatchAnalysis(suggestionSchema, 'watch_suggestions', input)
    const seen = new Set(entries.map((e) => key(e.rule)))
    const ideas: Book['ideas'] = []
    for (const { url, ...raw } of data.ideas.slice(0, 12)) {
      const metric = raw.auto_metric
      const parsed = ruleSchema.safeParse({
        ...raw,
        auto_metric:
          metric && raw.kind === 'number' && raw.name === metrics[metric][0] && raw.unit === metrics[metric][1]
            ? metric
            : null,
      })
      if (!parsed.success || !parsed.data.thesis || !cited(url, urls) || seen.has(key(parsed.data))) continue
      seen.add(key(parsed.data))
      ideas.push({ id: randomUUID(), rule: parsed.data, url })
    }
    if (!ideas.length) throw Error('没有可核验的新建议，保留上批结果。')
    const next = requireLatest(t.symbol, request.version)
    next.book.ideas = ideas
    next.book.suggested = now()
    write(next)
    return '新增 ' + ideas.length + ' 条建议，勾选保存后生效。'
  }
  const selected = entries.filter((e) => request.ids.includes(e.id))
  const input =
    base +
    `逐项联网复核下列条件，按原 id 每项仅返回一次。仅接受确有披露的一手资料，url 必须与检索结果完全相同。date 是指标期末或事件日期，published 是证据披露日期，均为 YYYY-MM-DD。必须是最近 days 天内披露且适用最新期间。number 只填同一口径、期间、币种和单位的实际数值（% 用百分点数），event 填 null 并判断 hit 或 clear。note 简述可核对事实和口径，不重复判定。无最新披露、仅估算、口径不符或没有找到事件，均不能推断未触发，verdict 必须为 unknown 并说明缺口。${JSON.stringify(selected.map(({ id, rule }) => ({ id, ...rule })))}`
  const { data, urls } = await runWatchAnalysis(checkSchema, 'watch_review', input)
  const next = requireLatest(t.symbol, request.version)
  const missing = applyChecks(
    next.entries.filter((e) => request.ids.includes(e.id)),
    data.results,
    urls,
  )
  next.book.entries = next.entries
  write(next)
  const hits = next.entries.filter(
    (e) => request.ids.includes(e.id) && observation(e).status === '已触发',
  ).length
  return `已复核 ${selected.length} 项 · ${hits} 项触发 · ${missing} 项待核实`
}
export function startWatch(symbol: string, p: Request) {
  const { t, entries } = requireLatest(symbol, p.version)
  if (jobs.get(t.symbol)?.running) throw new Conflict('该标的已有 AI 任务进行中。')
  if (!process.env.OPENAI_API_KEY) throw Error('后台未配置 AI 服务，可先手动设置观察。')
  if (
    p.action === 'check' &&
    (!p.ids.length || new Set(p.ids).size !== p.ids.length || p.ids.some((id) => lookup(entries, id).paused))
  )
    throw Error('请选择 1 至 12 条启用的观察。')
  const job: Job = {
    running: true,
    message: p.action === 'suggest' ? 'AI 正在查找证据并拟定建议…' : 'AI 正在逐项联网复核…',
  }
  jobs.set(t.symbol, job)
  void analyze(t, p, entries)
    .then((message) => {
      job.message = message
    })
    .catch((error) => {
      job.error = true
      job.message =
        error instanceof Conflict ? error.message : 'AI 未取得可用结果，原有数据已保留。请稍后重试。'
    })
    .finally(() => {
      job.running = false
    })
  return job
}
