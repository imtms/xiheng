import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw, Search, Sparkles, Plus, ExternalLink } from 'lucide-react'
import type { Monitor } from '../screener/portfolio.js'
import {
  comparisons,
  condition,
  findingText,
  levels,
  metrics,
  metricNotes,
  ruleSchema,
  type Rule,
  type Signal,
  type Finding,
} from '../screener/watch.js'
import type { WatchView } from '../screener/watch-service.js'
import { api, errorText, Modal, Table, type Open } from './common.js'

function watchLabel(status: string) {
  return status === '待核实' || status === '已到期' ? '待复核' : status
}
const order = ['已触发', '待复核', '未触发', '已暂停', '未设置']
const urgency = (status: string) => order.indexOf(watchLabel(status))
function Badge({ status }: { status: string }) {
  const label = watchLabel(status)
  const tone =
    label === '已触发' ? 'danger' : label === '未触发' ? 'positive' : label === '待复核' ? 'watch' : ''
  return <span className={'badge ' + tone}>{label}</span>
}
function reading(n: number, computed: boolean) {
  return computed ? Number(n.toFixed(4)) : n
}
function reviewReason(s: Signal) {
  if (s.recomputed && s.status !== '已到期' && s.status !== '待核实') return '利润表复算'
  if (s.carried) return '沿用上期 · ' + s.due + ' 复核'
  return s.status === '已到期' ? '已到期' : s.status === '待核实' ? s.issue || '待核实' : ''
}
export function WatchQueue({
  data,
  watch,
  onMonitor,
}: {
  data: Monitor
  watch: Open
  onMonitor: (next: Monitor, msg: string) => void
}) {
  const initialStatus =
    location.hash === '#pending' ? '待复核' : location.hash === '#triggered' ? '已触发' : '全部'
  const [flat, setFlat] = useState(initialStatus !== '全部')
  async function change(rows: Signal[], action: 'pause' | 'resume' | 'remove') {
    const grouped = new Map<string, string[]>()
    for (const r of rows) {
      if (!grouped.has(r.symbol)) grouped.set(r.symbol, [])
      grouped.get(r.symbol)!.push(r.sentinel_id)
    }
    const next = await api<Monitor>('watches/batch', {
      revision: data.revision,
      action,
      items: [...grouped].map(([symbol, ids]) => ({ symbol, ids })),
    })
    const msg =
      '已' +
      { pause: '暂停', resume: '恢复', remove: '删除' }[action] +
      ' ' +
      rows.length +
      ' 项观察，涉及 ' +
      grouped.size +
      ' 只标的'
    onMonitor(next, msg)
    return msg
  }
  const [query, setQuery] = useState(''),
    [priority, setPriority] = useState(''),
    [filter, setFilter] = useState<string>(initialStatus)
  const bySymbol = new Map<string, Signal[]>()
  for (const s of data.observations) {
    if (priority && s.priority !== priority) continue
    if (!bySymbol.has(s.symbol)) bySymbol.set(s.symbol, [])
    bySymbol.get(s.symbol)!.push(s)
  }
  const units = data.watchTargets
    .filter((t) => (t.symbol + ' ' + t.name).toLowerCase().includes(query.trim().toLowerCase()))
    .map((t) => {
      const signals = (bySymbol.get(t.symbol) ?? []).sort(
        (a, b) => urgency(a.status) - urgency(b.status) || a.priority.localeCompare(b.priority),
      )
      const first: Signal | undefined = signals[0]
      return { ...t, signals, first, label: watchLabel(first?.status ?? '未设置') }
    })
    .filter((t) => !priority || t.first)
    .sort(
      (a, b) =>
        urgency(a.label) - urgency(b.label) ||
        (a.first?.priority ?? '').localeCompare(b.first?.priority ?? '') ||
        a.symbol.localeCompare(b.symbol),
    )
  const signals = units.flatMap((t) => t.signals)
  const counts = new Map<string, number>()
  const labels = flat ? signals.map((s) => watchLabel(s.status)) : units.map((t) => t.label)
  counts.set('全部', labels.length)
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  const tabs = [
    '全部',
    ...order.filter((x) => x === filter || counts.has(x) || !['已暂停', '未设置'].includes(x)),
  ]
  const rows = units.filter((t) => filter === '全部' || filter === t.label)
  return (
    <div className="card watch-queue">
      <div className="watch-filter">
        <div className="segments">
          <button aria-pressed={!flat} onClick={() => setFlat(false)}>
            按标的
          </button>
          <button
            aria-pressed={flat}
            onClick={() => {
              setFlat(true)
              if (filter === '未设置') setFilter('全部')
            }}
          >
            按条件批量管理
          </button>
        </div>
        <label className="search">
          <Search />
          <input
            type="search"
            placeholder="搜索代码或名称"
            aria-label="搜索观察标的"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="观察级别"
          value={priority}
          onChange={(e) => {
            setPriority(e.target.value)
            if (filter === '未设置') setFilter('全部')
          }}
        >
          <option value="">全部级别</option>
          {Object.entries(levels).map(([k, v]) => (
            <option key={k} value={k}>
              {k} · {v}
            </option>
          ))}
        </select>
      </div>
      <div className="watch-tabs">
        {tabs.map((x) => (
          <button key={x} aria-pressed={filter === x} onClick={() => setFilter(x)}>
            {x} <b>{counts.get(x) ?? 0}</b>
          </button>
        ))}
      </div>
      <div className="watch-legend">
        <small>
          {flat ? '按条件计数 · 仅处理勾选的条件，暂停会保留历史' : '每只只计一次，已触发优先'} ·
          待复核包含到期和证据不足
        </small>
        <small>仅跟踪最终列表</small>
      </div>
      {flat ? (
        <Table<Signal>
          compact
          rows={signals.filter((s) => filter === '全部' || watchLabel(s.status) === filter)}
          open={watch}
          scope={data.revision}
          rowKey={(r) => r.symbol + ' / ' + r.sentinel_id}
          batches={[
            {
              label: '暂停',
              can: (r) => r.status !== '已暂停',
              confirm: (rs) => '暂停 ' + rs.length + ' 项观察与提醒，保留历史？',
              run: (rs) => change(rs, 'pause'),
            },
            {
              label: '恢复',
              can: (r) => r.status === '已暂停',
              confirm: (rs) => '恢复 ' + rs.length + ' 项观察与提醒？',
              run: (rs) => change(rs, 'resume'),
            },
            {
              label: '删除条件',
              danger: true,
              confirm: (rs) => '永久删除 ' + rs.length + ' 条观察条件及其历史？标的仍在最终列表。',
              run: (rs) => change(rs, 'remove'),
            },
          ]}
          columns={[
            [
              '标的',
              (r) => (
                <button className="stock" onClick={() => watch(r.symbol)}>
                  {r.symbol}
                  <small>{r.name}</small>
                </button>
              ),
              (r) => r.symbol,
            ],
            [
              '观察条件',
              (r) => (
                <div className="condition-text">
                  <b>{r.priority}</b> {r.condition}
                </div>
              ),
              (r) => r.priority,
            ],
            [
              '状态',
              (r) => (
                <>
                  <Badge status={r.status} />
                  {reviewReason(r) && (
                    <small className="company">{r.carried ? '沿用上期' : reviewReason(r)}</small>
                  )}
                  {r.previousHit && !r.breached && <small className="company">上次已触发</small>}
                </>
              ),
              (r) => urgency(r.status),
            ],
            ['上次读数', (r) => (r.current == null ? '—' : reading(r.current, r.recomputed) + r.unit)],
            ['复核日', (r) => r.due || '—', (r) => r.due],
          ]}
        />
      ) : (
        <>
          {' '}
          {rows.map(({ symbol, name, first: s, signals }) => (
            <button key={symbol} className="watch-unit" onClick={() => watch(symbol)}>
              <span>
                <b>{symbol}</b>
                <small>{name}</small>
              </span>
              <span className="watch-signal">
                {s ? (
                  <>
                    <b>{s.priority}</b> {s.condition}
                    <small>
                      {s.current != null
                        ? (s.source === '原快照' ? '历史快照 ' : '上次读数 ') +
                          reading(s.current, s.recomputed) +
                          s.unit +
                          ' · '
                        : ''}
                      {reviewReason(s) || s.asOf || (s.current == null ? '等待首次核实' : '日期未知')}
                      {s.previousHit && !s.breached ? ' · 上次已触发' : ''}
                    </small>
                  </>
                ) : (
                  '尚未设置观察条件'
                )}
              </span>
              <span>
                <Badge status={s?.status ?? '未设置'} />
                <small>{s ? signals.length + ' 项观察' : '开始设置'}</small>
              </span>
              <ChevronRight />
            </button>
          ))}
          {!rows.length && <div className="empty">暂无匹配标的</div>}
        </>
      )}
    </div>
  )
}

const blank: Rule = {
  priority: 'P1',
  name: '',
  thesis: '',
  op: 'lt',
  kind: 'number',
  threshold: 0,
  unit: '%',
  days: 90,
  action: '复核相关业务假设',
  auto_metric: null,
}
function Editor({
  rule,
  save,
  cancel,
  busy,
  local,
}: {
  rule: Rule
  save: (r: Rule) => void
  cancel: () => void
  busy: boolean
  local: boolean
}) {
  const [kind, setKind] = useState<string>(rule.auto_metric || rule.kind)
  const metric = metrics[kind as keyof typeof metrics]
  const [error, setError] = useState('')
  return (
    <form
      className="watch-editor"
      onSubmit={(e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        const result = ruleSchema.safeParse(
          Object.fromEntries([
            ...f.entries(),
            ['kind', kind === 'event' ? 'event' : 'number'],
            ['name', metric && rule.auto_metric === kind ? rule.name : (metric?.[0] ?? f.get('name'))],
            ['auto_metric', metric ? kind : null],
            ['unit', metric?.[1] ?? f.get('unit') ?? ''],
            ['threshold', Number(f.get('threshold'))],
            ['op', f.get('op') || 'gt'],
            ['days', Number(f.get('days'))],
          ]),
        )
        if (!result.success) {
          setError('请检查指标、单位和周期，必填项不能留空。')
          return
        }
        save(result.data)
      }}
    >
      <label>
        优先级
        <select name="priority" defaultValue={rule.priority}>
          {Object.entries(levels).map(([k, v]) => (
            <option key={k} value={k}>
              {k} · {v}
            </option>
          ))}
        </select>
      </label>
      <label>
        复核间隔（天）
        <input name="days" type="number" min="1" max="365" required defaultValue={rule.days} />
      </label>
      <label className="wide">
        观察方式
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="number">自定义数值 · AI 复核</option>
          <option value="event">事件条件 · AI 复核</option>
          <optgroup label="自动更新 · 也可 AI 复核">
            {Object.entries(metrics).map(([k, v]) => (
              <option value={k} key={k}>
                {v[0]} · {['pe', 'pb'].includes(k) ? '行情' : '财报'}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {metric && <small className="wide">{metricNotes[kind as keyof typeof metrics]}</small>}
      {!metric && (
        <label className="wide">
          {kind === 'event' ? '何时算触发' : '指标名称与统计口径'}
          <input
            required
            name="name"
            maxLength={160}
            defaultValue={rule.name}
            placeholder={kind === 'event' ? '例如，年度公告确认失去第一大客户' : '例如，北美分部单季营业利润率'}
          />
        </label>
      )}
      {kind !== 'event' && (
        <div className="wide watch-number">
          <label>
            方向
            <select name="op" defaultValue={rule.op}>
              {Object.entries(comparisons).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            触发阈值
            <input
              name="threshold"
              type="number"
              step="any"
              inputMode="decimal"
              required
              defaultValue={rule.threshold}
            />
          </label>
          <label>
            单位
            {metric ? (
              <input readOnly value={metric[1]} />
            ) : (
              <input name="unit" maxLength={40} defaultValue={rule.unit} placeholder="如 %、亿美元" />
            )}
          </label>
        </div>
      )}
      <label className="wide">
        要验证的假设
        <textarea
          name="thesis"
          maxLength={500}
          defaultValue={rule.thesis}
          placeholder="为什么这项变化值得关注？"
        />
      </label>
      <label className="wide">
        触发后要核对什么
        <input required name="action" maxLength={500} defaultValue={rule.action} />
      </label>
      {!local && (
        <small className="wide">
          修改条件、口径或假设后将重新开始记录。只调整级别、周期或复核动作会保留历史。
        </small>
      )}
      {error && (
        <span role="alert" className="negative wide">
          {error}
        </span>
      )}
      <div className="inline wide">
        <button className="primary" disabled={busy}>
          {local ? '确认并勾选' : '保存观察'}
        </button>
        <button type="button" onClick={cancel}>
          取消
        </button>
      </div>
    </form>
  )
}
function Source({ url }: { url: string }) {
  return url ? (
    <a className="link" target="_blank" rel="noreferrer" href={url}>
      核对来源 <ExternalLink size={12} />
    </a>
  ) : null
}
function EvidenceNote({ finding: f }: { finding: Finding }) {
  const { issue, note } = findingText(f)
  return (
    <>
      {issue && <b>{issue}</b>}
      {!!note && note !== issue && <p>{note}</p>}
      {f.source === 'AI' && (f.model || f.published) && (
        <small>
          {[
            f.model,
            f.date && (f.hit === null ? '检索数据期 ' : '数据期 ') + f.date,
            f.published && '披露 ' + f.published,
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      )}
    </>
  )
}
function History({ finding: f, unit }: { finding: Finding; unit: string }) {
  return (
    <div className="watch-history">
      <div className="inline">
        <small>
          {f.checked || '日期未知'} · {f.source}
        </small>
        <b>
          {f.hit === null ? (f.issue === '观察期未到' ? '未到期' : '待核实') : f.hit ? '已触发' : '未触发'}{' '}
          {f.value != null
            ? reading(f.value, f.source === '财报' && f.note.includes('年初至期末 EBIT 率')) + unit
            : ''}
        </b>
        <Source url={f.url} />
      </div>
      {f.date && !f.model && <small>数据期 {f.date}</small>}
      <EvidenceNote finding={f} />
    </div>
  )
}
export function WatchDialog({
  initial,
  close,
  refresh,
}: {
  initial: WatchView
  close: () => void
  refresh: () => void
}) {
  const [data, setData] = useState(initial),
    [ideas, setIdeas] = useState(initial.ideas),
    [tab, setTab] = useState<'watch' | 'ideas'>('watch')
  const [selected, setSelected] = useState<string[]>([]),
    [chosen, setChosen] = useState<string[]>([])
  const [edit, setEdit] = useState<{ id?: string; rule: Rule }>(),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(''),
    [msg, setMsg] = useState('')
  const path = 'watch/' + encodeURIComponent(data.symbol)
  useEffect(() => {
    document.getElementById('watch-dialog')?.scrollTo(0, 0)
  }, [edit, tab, error, msg])
  const running = !!data.job?.running,
    busy = saving || running
  const active = data.entries.filter((e) => !e.paused)
  const ids = active.filter((e) => (selected.length ? selected.includes(e.id) : !e.carried)).map((e) => e.id)
  const skipped = selected.length ? 0 : active.length - ids.length
  const paused = selected.filter((id) => !ids.includes(id))
  function bulk(operation: 'pause' | 'resume' | 'remove', chosenIds: string[]) {
    const label = { pause: '暂停', resume: '恢复', remove: '删除' }[operation]
    if (operation === 'remove' && !confirm('永久删除所选 ' + chosenIds.length + ' 项观察及其历史？')) return
    run({ action: 'batch', operation, ids: chosenIds }, '已' + label + ' ' + chosenIds.length + ' 项观察')
  }
  const shown = tab === 'ideas'
  function receive(next: WatchView) {
    setData(next)
    if (next.suggested !== data.suggested || next.ideas.length !== ideas.length) {
      setIdeas(next.ideas)
      setChosen([])
    }
    setSelected([])
    setEdit(undefined)
    refresh()
  }
  useEffect(() => {
    if (!running) return
    let stopped = false
    const timer = setInterval(async () => {
      try {
        const next = await api<WatchView>(path)
        if (stopped || next.job?.running) return
        stopped = true
        clearInterval(timer)
        receive(next)
        setError(next.job ? '' : '任务已中断，请核对上次结果。')
      } catch (e) {
        if (stopped) return
        // A demotion in another session ends polling as well as server-side tracking.
        if (e instanceof Error && 'status' in e && (e.status === 409 || e.status === 400)) {
          stopped = true
          clearInterval(timer)
          refresh()
          close()
          return
        }
        setError(errorText(e))
      }
    }, 3000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [running, path])
  async function run(body: object, message: string) {
    setSaving(true)
    setError('')
    setMsg('')
    try {
      receive(await api<WatchView>(path, { ...body, version: data.version }))
      setMsg(message)
      setTab('watch')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }
  async function ai(action: 'suggest' | 'check') {
    const suggest = action === 'suggest'
    if (!suggest && (!ids.length || ids.length > 12)) {
      setError('每次可复核 1 至 12 项，请勾选后再试。')
      return
    }
    if (
      !confirm(
        (suggest
          ? '生成一批新建议，替换当前未保存的建议，已跟踪的条件保持不变。'
          : '联网复核 ' + ids.length + ' 条观察并保存证据。') +
          '将向 ' +
          data.model +
          ' 发送该标的、条件及来源线索，可能产生费用。继续？',
      )
    )
      return
    setSaving(true)
    setError('')
    setMsg('')
    try {
      const job = await api<WatchView['job']>(path + '/ai', {
        action,
        confirmed: true,
        version: data.version,
        ids: suggest ? [] : ids,
      })
      setData({ ...data, job })
      setTab(suggest ? 'ideas' : 'watch')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
  function saveRule(rule: Rule) {
    if (shown && edit?.id) {
      setIdeas(ideas.map((i) => (i.id === edit.id ? { ...i, rule } : i)))
      if (!chosen.includes(edit.id)) setChosen([...chosen, edit.id])
      setEdit(undefined)
    } else {
      const old = data.entries.find((e) => e.id === edit?.id)
      if (
        old?.history.length &&
        (condition(old.rule) !== condition(rule) ||
          old.rule.kind !== rule.kind ||
          old.rule.thesis !== rule.thesis ||
          old.rule.auto_metric !== rule.auto_metric) &&
        !confirm('这会清除旧条件的观察记录，继续？')
      )
        return
      run({ action: 'save', items: [{ id: edit?.id, rule }] }, '观察条件已保存')
    }
  }
  return (
    <Modal
      id="watch-dialog"
      title={
        <>
          {data.symbol} · {data.name} <small>观察与证伪</small>
        </>
      }
      close={() => {
        if (!saving && (!(edit || chosen.length) || confirm('放弃尚未保存的勾选或编辑？'))) close()
      }}
    >
      <section>
        {edit ? (
          <h2>{edit.id ? '调整条件' : '新建观察'}</h2>
        ) : (
          <>
            <div className="between wrap">
              <div className="segments">
                <button
                  aria-pressed={!shown}
                  onClick={() => {
                    setTab('watch')
                    setError('')
                  }}
                >
                  观察清单 {data.entries.length}
                </button>
                <button
                  aria-pressed={shown}
                  onClick={() => {
                    setTab('ideas')
                    setError('')
                  }}
                >
                  AI 建议 {ideas.length}
                </button>
              </div>
              {!shown && (
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    setEdit({ rule: blank })
                    setError('')
                  }}
                >
                  <Plus />
                  手动添加
                </button>
              )}
            </div>
            <p className="muted">P0 核心假设失效　P1 经营预警　P2 趋势观察</p>
            <div className="inline watch-tools">
              <button
                disabled={busy || !data.configured}
                className={(!shown && !active.length) || (shown && !ideas.length) ? 'primary' : ''}
                onClick={() => ai('suggest')}
              >
                <Sparkles />
                {ideas.length ? 'AI 换一批' : 'AI 推荐一批'}
              </button>
              {shown ? (
                <button
                  className="primary"
                  disabled={busy || !chosen.length}
                  onClick={() =>
                    run(
                      {
                        action: 'save',
                        items: ideas
                          .filter((i) => chosen.includes(i.id))
                          .map((i) => ({ idea: i.id, rule: i.rule })),
                      },
                      '已加入 ' + chosen.length + ' 条观察',
                    )
                  }
                >
                  加入观察 · {chosen.length}
                </button>
              ) : (
                active.length > 0 && (
                  <button
                    className="primary"
                    disabled={busy || !data.configured || !ids.length || ids.length > 12}
                    onClick={() => ai('check')}
                  >
                    <RefreshCw />
                    AI 复核{selected.length ? '所选' : skipped ? '其余' : '全部'} · {ids.length}
                  </button>
                )
              )}
            </div>
            {!shown && skipped > 0 && <small>已跳过 {skipped} 项沿用上期结论的观察。勾选后可提前复核。</small>}
            {shown && !!ideas.length && (
              <button
                className="link"
                disabled={busy}
                onClick={() => setChosen(chosen.length === ideas.length ? [] : ideas.map((i) => i.id))}
              >
                {chosen.length === ideas.length ? '清空选择' : '全选建议'}
              </button>
            )}
            {!shown && !!data.entries.length && (
              <div className="inline watch-tools">
                <button
                  className="link"
                  disabled={busy}
                  onClick={() =>
                    setSelected(selected.length === data.entries.length ? [] : data.entries.map((e) => e.id))
                  }
                >
                  {selected.length === data.entries.length ? '清空选择' : '全选条件'}
                </button>
                {!!selected.length && (
                  <>
                    <button disabled={busy || !ids.length} onClick={() => bulk('pause', ids)}>
                      暂停 · {ids.length}
                    </button>
                    <button disabled={busy || !paused.length} onClick={() => bulk('resume', paused)}>
                      恢复 · {paused.length}
                    </button>
                    <button className="negative" disabled={busy} onClick={() => bulk('remove', selected)}>
                      删除 · {selected.length}
                    </button>
                  </>
                )}
                {ids.length > 12 && <small>AI 每次最多复核 12 项，请减少勾选。</small>}
              </div>
            )}
            {!data.configured && (
              <p className="callout watch">尚未配置 AI 服务。可先手动设置自动财报或行情条件。</p>
            )}
            {shown ? (
              <small>{data.suggested && data.suggested + ' · '}勾选后加入观察，可先调整级别和阈值。</small>
            ) : (
              <small>
                复核间隔决定下次检查时间。定期数据采用最新适用披露，数据期最长 185 天。{data.model}{' '}
                仅在确认后联网，可能产生费用。
              </small>
            )}
          </>
        )}
        {(error || msg || data.job) && (
          <p className={'callout ' + (error || data.job?.error ? 'watch' : 'positive')} role="status">
            {error || msg || data.job?.message}
            {running ? ' 可关闭，稍后重新打开查看。' : ''}
          </p>
        )}
        {edit ? (
          <Editor
            rule={edit.rule}
            save={saveRule}
            local={shown}
            busy={busy}
            cancel={() => {
              setEdit(undefined)
              setError('')
            }}
          />
        ) : shown ? (
          <>
            {!ideas.length && !running && (
              <div className="empty">点击「AI 推荐一批」获取针对这家公司的观察条件。</div>
            )}
            {ideas.map((i) => (
              <div key={i.id} className="watch-line">
                <label className="watch-check">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={chosen.includes(i.id)}
                    onChange={() => setChosen(toggle(chosen, i.id))}
                  />
                  <b>
                    {i.rule.priority} · {condition(i.rule)}
                  </b>
                </label>
                <p>{i.rule.thesis}</p>
                <small>
                  {i.rule.auto_metric ? '自动更新' : '手动 AI'} · 每 {i.rule.days} 天 · {i.rule.action}
                </small>
                <div className="inline">
                  <Source url={i.url} />
                  <button className="link" disabled={busy} onClick={() => setEdit(i)}>
                    调整条件
                  </button>
                </div>
              </div>
            ))}
          </>
        ) : (
          <>
            {!data.entries.length && <div className="empty">还没有观察条件。先让 AI 推荐，或手动添加。</div>}
            {[...data.entries]
              .sort(
                (a, b) =>
                  urgency(a.status) - urgency(b.status) || a.rule.priority.localeCompare(b.rule.priority),
              )
              .map((e) => (
                <div key={e.id} className="watch-line">
                  <div className="between">
                    <label className="watch-check">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={selected.includes(e.id)}
                        onChange={() => setSelected(toggle(selected, e.id))}
                      />
                      <b>
                        {e.rule.priority} · {condition(e.rule)}
                      </b>
                    </label>
                    <Badge status={e.status} />
                  </div>
                  <div className="inline watch-read">
                    {e.valid && (
                      <b>
                        {e.recomputed
                          ? '利润表复算'
                          : e.carried
                            ? '沿用上期'
                            : e.last?.hit === null || ['已到期', '待核实'].includes(e.status)
                              ? e.valid.hit
                                ? '上次已触发'
                                : '上次未触发'
                              : e.rule.kind === 'event'
                                ? '事件核实'
                                : '读数'}{' '}
                        {e.valid.value != null
                          ? reading(
                              e.valid.value,
                              e.recomputed ||
                                (e.valid.source === '财报' && e.valid.note.includes('年初至期末 EBIT 率')),
                            ) + e.rule.unit
                          : ''}
                      </b>
                    )}
                    <small>
                      {e.status === '已到期' && '已到期 · '}
                      {e.valid?.source === '原快照' ? (e.carried ? '原报告基期 · ' : '历史快照 · ') : ''}
                      {e.valid?.date || '暂无有效读数'} ·{' '}
                      {e.rule.auto_metric ? (data.managed ? '自动巡检' : '随数据刷新') : '手动 AI'} ·{' '}
                      {e.due && !e.paused ? '复核日 ' + e.due : '每 ' + e.rule.days + ' 天'}
                    </small>
                  </div>
                  {e.issue && e.issue !== e.last?.issue && <small className="company">{e.issue}</small>}
                  {!e.due && !e.paused && e.last?.nextCheck && (
                    <small className="company">建议复核日 {e.last.nextCheck}</small>
                  )}
                  {e.recomputed && e.valid && (
                    <div>
                      <small>
                        {e.valid.note} · 披露 {e.valid.published}。原 AI 引用未核实，保留在历史中。
                      </small>
                    </div>
                  )}
                  {!e.recomputed && !e.carried && e.last && (e.last.source === 'AI' || e.last.hit === null) && (
                    <div>
                      <EvidenceNote finding={e.last} />
                    </div>
                  )}
                  {e.carried && <small className="company">下期尚未到，继续按上期结果判断。</small>}
                  {e.carried && e.valid?.url && <Source url={e.valid.url} />}
                  {e.last?.url && <Source url={e.last.url} />}
                  {e.status === '已触发' && <p className="negative">{e.rule.action}</p>}
                  <details>
                    <summary>假设、证据与设置</summary>
                    <p>
                      {e.rule.thesis || e.rule.name} · {e.rule.action}
                      {e.rule.auto_metric && <small>{metricNotes[e.rule.auto_metric]}</small>}
                      {e.basis && <Source url={e.basis} />}
                    </p>
                    <div className="inline">
                      <button disabled={busy} onClick={() => setEdit(e)}>
                        编辑
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(
                            { action: e.paused ? 'resume' : 'pause', id: e.id },
                            e.paused ? '已恢复' : '已暂停',
                          )
                        }
                      >
                        {e.paused ? '恢复' : '暂停'}
                      </button>
                      <button
                        disabled={busy}
                        className="link negative"
                        onClick={() =>
                          confirm('删除此条件及其观察历史？') && run({ action: 'remove', id: e.id }, '已删除')
                        }
                      >
                        删除
                      </button>
                    </div>
                    {e.history.map((f, j) => (
                      <History key={j} finding={f} unit={e.rule.unit} />
                    ))}
                  </details>
                </div>
              ))}
          </>
        )}
      </section>
    </Modal>
  )
}
