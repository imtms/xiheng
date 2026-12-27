import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { autoMetric, now, operator, priority, type Target } from './model.js'
import { commit, Conflict, find, load } from './service.js'
import { context, watchEvidence } from './reports.js'
import type { Evidence } from './workflow.js'
import { analysisModel } from '../lib/analysis-config.js'
import { runWatchAnalysis } from '../services/analyzer.js'
import {
  compare,
  metrics,
  metricNotes,
  condition,
  entriesFor,
  observation,
  plusDays,
  priceMetric,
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
export function watchView(symbol: string, report?: Evidence) {
  const { t, book, entries, version } = snapshot(symbol)
  return {
    symbol: t.symbol,
    name: t.name,
    stage: t.review_status,
    version,
    managed: !!book.entries,
    ideas: book.ideas,
    suggested: book.suggested,
    entries: entries.map((e) => ({ ...e, ...observation(e, t, report) })),
    job: jobs.get(t.symbol),
    configured: !!process.env.OPENAI_API_KEY,
    model: analysisModel,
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

export function changeWatch(symbol: string, p: z.infer<typeof changeSchema>, report?: Evidence) {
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
  return watchView(symbol, report)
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
export const checkSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      published: z.string(),
      nextCheck: z.string(),
      unit: z.string(),
      value: z.number().nullable(),
      verdict: z.enum(['hit', 'clear', 'unknown']),
      evidence: z.enum([
        'latest_period',
        'current',
        'event',
        'not_due',
        'not_disclosed',
        'mismatch',
        'incomplete',
      ]),
      note: z.string(),
      url: z.string(),
    }),
  ),
})
function cited(url: string, urls: Set<string>) {
  if (url.length > 2048 || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return false
  if (urls.has(url)) return true
  // A PDF page anchor is local navigation, not part of the document request.
  if (!/\.pdf$/i.test(new URL(url).pathname)) return false
  const documentUrl = (s: string) => s.replace(/#page=\d+$/i, '')
  return [...urls].some((s) => documentUrl(s) === documentUrl(url))
}
type Check = Omit<z.infer<typeof checkSchema>['results'][number], 'nextCheck'> & { nextCheck?: string }

function checkIssue(e: Entry, r: Check, urls: Set<string>, maxAge: number) {
  switch (r.evidence) {
    case 'not_due':
      return r.verdict === 'unknown' && r.value === null ? '观察期未到' : '观察期未到，但返回了矛盾的读数'
    case 'not_disclosed':
      return '尚未披露'
    case 'mismatch':
      return '披露口径不符'
    case 'incomplete':
      return '证据不完整'
  }
  if (r.verdict === 'unknown') return '无法确认结论'
  if (!r.note.trim()) return '缺少核验依据'
  if (!cited(r.url, urls)) return '来源未在本次检索中核实'
  if (!validDay(r.date)) return '数据期缺失、无效或晚于今天'
  if (!validDay(r.published)) return '披露日期缺失、无效或晚于今天'
  if (r.date > r.published) return '数据期晚于披露日期'
  if (r.date < plusDays(today(), -maxAge)) return '数据期距今超过 ' + maxAge + ' 天'
  const prior = observation(e).valid
  if (prior?.date && prior.source !== '原快照') {
    if (r.date < prior.date) return '早于上次有效数据期'
    if (r.date === prior.date && prior.published && r.published < prior.published) return '同一期已有更新披露'
  }
  if (e.rule.kind === 'event')
    return r.evidence !== 'event' || r.value !== null ? '事件缺少明确的事件证据' : undefined
  if (r.evidence === 'event') return '数值条件不能按事件判断'
  if (priceMetric(e.rule) && r.evidence !== 'current') return '估值倍数缺少最新行情'
  if (r.unit.trim() !== e.rule.unit)
    return '单位不符，要求 ' + (e.rule.unit || '无单位') + '，返回 ' + (r.unit.trim().slice(0, 40) || '无单位')
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return '缺少可比较的实际数值'
}

export function applyChecks(
  entries: Entry[],
  results: Check[],
  urls: Set<string>,
  t?: Target,
  report?: Evidence,
) {
  let missing = 0
  for (const e of entries) {
    const matches = results.filter((x) => x.id === e.id)
    const r = matches.length === 1 ? matches[0] : undefined
    const maxAge = r?.evidence === 'current' ? 7 : 185
    const issue = r ? checkIssue(e, r, urls, maxAge) : matches.length ? '模型重复返回该条件' : '模型遗漏该条件'
    const nextCheck =
      issue === '观察期未到' &&
      r?.nextCheck &&
      z.iso.date().safeParse(r.nextCheck).success &&
      r.nextCheck > today()
        ? r.nextCheck
        : undefined
    const supported = r && !issue
    const event = e.rule.kind === 'event'
    record(e, {
      checked: now(),
      source: 'AI',
      model: analysisModel,
      issue,
      nextCheck,
      date: r && validDay(r.date) ? r.date : '',
      published: r && validDay(r.published) ? r.published : undefined,
      expires: supported ? plusDays(r.date, maxAge + 1) : undefined,
      url: r && cited(r.url, urls) ? r.url : '',
      value: supported && !event ? r.value : null,
      hit: !supported ? null : event ? r.verdict === 'hit' : compare(e.rule, r.value!),
      note: r?.note.trim().slice(0, 500) || issue || '',
    })
    if (issue && ['待核实', '已到期'].includes(observation(e, t, report).status)) missing++
  }
  return missing
}
export function reviewPrompt(selected: Entry[]) {
  const rules = selected.map(({ id, rule, basis, history }) => ({
    id,
    ...rule,
    sourceHint: basis || history.find((h) => h.url)?.url || '',
    // Original snapshots store the report creation day, not a verified period end.
    priorPeriod: history.find((h) => h.hit !== null && h.source !== '原快照')?.date || '',
  }))
  return `逐项联网复核。每个 id 仅返回一次。days 只表示下次检查间隔，不限制披露日期。sourceHint 和旧记录只作检索线索，必须检查有无更新或更正公告，url 填本次检索实际返回的一手来源完整链接。
date 是数据期末或事件日，published 是实际披露日期，均为 YYYY-MM-DD，禁止用今天冒充披露日期。note 简述具体事实、取值依据或缺口，不嵌入链接。
evidence 按下列口径填写：
latest_period 仅用于截至今天已核实为最新适用期的定期报告或周期性经营数据。包括最新季度或半年度数据，即使公告早于 days 天前仍可用。数据期末须在 ${plusDays(today(), -185)} 或之后。明确指定年份、季度或其他时段时，禁止拿别的期间替代。
current 用于行情、估值倍数或高频数据，须为最新可得且数据期距今不超过 7 天。event 仅用于有直接证据支持已发生或明确排除的事件，value=null，未查到公告不能判 clear。
number 必须给出同口径、同期间、同币种的实际数值，按规则原单位返回，百分比用百分点数。可据同一报告中的完整数据计算并在 note 给出算式。不得用预测、区间中点、定性描述或单期值代替指定的多期条件。仅按条件判断 hit 或 clear，后台独立比较阈值。
周期性指标首次核验应查找最近已披露且适用的基期。已披露新一期但未核实、口径变化、证据缺失时不得填 not_due。只有明确尚未到下一观察窗口才可填 not_due，nextCheck 填下一次应核验的北京时间日期 YYYY-MM-DD，不确定或其他情形填空字符串。不得为等待新一期而覆盖此前有效结论。
观察时点未到、尚未披露、口径不符、数据或证据不完整时，evidence 分别填 not_due、not_disclosed、mismatch、incomplete，verdict 必须为 unknown，value=null，缺失日期及来源留空，说明还缺什么、何时再查。\n${JSON.stringify(rules)}`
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
      `围绕该公司核心盈利假设和竞争优势，提出 6 条可独立跟踪、可证伪且互不重复的观察建议，覆盖 P0 核心假设失效、P1 经营预警、P2 趋势观察。优先业务指标和领先信号。每条 thesis 说明假设和阈值依据，action 写触发后要核对的问题，days 为复核间隔整数 7-180 天，与披露时限独立。优先选择已有可核实基期、后续可重复取得的数据，避免只有预测、定性区间或尚在远期的条件。url 为公开证据。number 的 name 写清指标、范围与期间，unit 写明单位与币种，百分比用 % 和百分点数。event 的 name 必须给出能判定的事件和时限，op=gt, threshold=0,unit 留空。尽量包含可自动读取的指标。auto_metric 仅当公司整体指标名称和单位与字典完全一致时填写对应键，其他情况填 null。禁止把分部、特殊口径或事件绑定自动值。字典：${JSON.stringify(metrics)}。避开已有条件。研究背景：${JSON.stringify({ sector: t.sector, business: t.business_type, factor: t.real_factor, evidence, existing: entries.map((e) => condition(e.rule)) })}`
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
  const input = base + reviewPrompt(selected)
  const { data, urls } = await runWatchAnalysis(checkSchema, 'watch_review', input)
  const report = await watchEvidence(t.symbol).catch(() => undefined)
  const next = requireLatest(t.symbol, request.version)
  const missing = applyChecks(
    next.entries.filter((e) => request.ids.includes(e.id)),
    data.results,
    urls,
    next.t,
    report,
  )
  next.book.entries = next.entries
  write(next)
  const states = next.entries
    .filter((e) => request.ids.includes(e.id))
    .map((e) => observation(e, next.t, report))
  const hits = states.filter((s) => s.status === '已触发').length
  const carried = states.filter((s) => s.carried).length
  return (
    `已复核 ${selected.length} 项 · ${hits} 项触发 · ${missing} 项待核实` +
    (carried ? ' · 其中 ' + carried + ' 项沿用上期' : '')
  )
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
