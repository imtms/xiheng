import { useState, useEffect } from 'react'
import { ArrowUpRight, ChevronRight, ShieldAlert, ClipboardList, BookOpen, TrendingUp, Zap } from 'lucide-react'
import type { Monitor, Row } from '../screener/portfolio.js'
import type { Scan } from '../screener/market.js'
import { gateNames } from '../screener/valuation.js'
import { isReviewDue } from '../lib/review.js'
import { symbolKey } from '../screener/model.js'
import {
  api,
  convertible,
  errorText,
  Stock,
  Table,
  num,
  pct,
  priceDay,
  type Admin,
  type Col,
  type Listing,
  type Open,
} from './common.js'
import type { Actions } from './sources.js'
import { figureColumns } from './comparison.js'
import { WatchQueue } from './watch.js'
import { businesses } from './research.js'

type Props = { data: Monitor; open: Open; watch: Open }
const tierLabels = { legacy: '历史研究', audited_preset: '精算', xiheng_report: '报告', auto_screen: '初筛' }
export function Ladder({
  rows,
  removedPresets = [],
  launch,
  addManual,
  open,
  watch,
  revision,
  queue,
  onMonitor,
  compact = false,
  draft = false,
}: {
  rows: Row[]
  removedPresets?: string[]
  launch?: (symbol: string) => void
  addManual?: () => void
  open: Open
  watch: Open
  queue?: Actions['queue']
  revision?: number
  onMonitor?: (m: Monitor, msg: string) => void
  compact?: boolean
  draft?: boolean
}) {
  const [strict, setStrict] = useState(false)
  const [extended, setExtended] = useState(false)
  const columns: Col<Row>[] = [
    ['标的', (r) => <Stock item={r} open={open} />, (r) => r.symbol],
    [
      draft ? '研究进度' : '跟踪状态',
      (r) => (
        <div className="decision-cell">
          <span
            className={
              'badge ' +
              (r.decision.gate === 'VETO'
                ? 'danger'
                : r.decision.actionable || (draft && r.decision.ready)
                  ? 'positive'
                  : r.decision.reasons.length
                    ? 'watch'
                    : '')
            }
          >
            {r.decision.label}
          </span>
          {!!r.decision.reasons.length && (
            <small className={r.decision.gate === 'VETO' ? 'negative' : ''}>
              {r.decision.gate === 'VETO' && '否决 · '}
              {r.decision.hint}
            </small>
          )}
        </div>
      ),
      (r) => r.decision.label,
    ],
    ...figureColumns<Row>((r) => (r.historical ? '历史 ' : '') + (priceDay(r.price_date) || '日期未知')),
  ]
  if (!compact && extended)
    columns.push(
      ['10Y IRR', (r) => pct(r.fixed_mult_irr_pct), (r) => r.fixed_mult_irr_pct],
      ['来源', (r) => tierLabels[r.evidence_tier] + (r.preset ? ' · 预置' : '')],
      ['涨跌幅', (r) => (r.historical || r.quote_source === 'scan' ? '—' : pct(r.change_pct))],
      [
        '外部评级',
        (r) =>
          [r.external_rating?.star_rating && r.external_rating.star_rating + '★', r.external_rating?.moat]
            .filter(Boolean)
            .join(' ') || '—',
      ],
      [
        '财报期末',
        (r) => (
          <>
            {r.financial_period || '—'}
            {r.checked_today && <small className="company">今日已查</small>}
          </>
        ),
      ],
      [
        '估值依据',
        (r) => (
          <>
            {r.model_period || '—'}
            {r.report_updated && <small className="company">报告已更新</small>}
          </>
        ),
      ],
      [
        '原始 IRR',
        (r) => (r.decision.source_bound || '') + pct(r.decision.source_irr),
        (r) => r.decision.source_irr,
      ],
      ['模型试算', (r) => r.draft_verdict ?? gateNames[r.gate_status]],
      [
        '隐含 10Y 增速',
        (r) =>
          r.implied_10y_rev_cagr_pct != null ? r.implied_rev_bound + pct(r.implied_10y_rev_cagr_pct) : '—',
        (r) => r.implied_10y_rev_cagr_pct,
      ],
      ['超额回报', (r) => pct(r.excess_irr_over_wacc_pct), (r) => r.excess_irr_over_wacc_pct],
      ['分型 / AI', (r) => businesses[r.business_type] + ' · ' + r.ai_wall, (r) => r.ai_wall],
      draft
        ? ['预警', (r) => r.flag_count, (r) => r.flag_count]
        : ['G1 / G2 参考价', (r) => num(r.gate1_price) + ' / ' + num(r.gate2_price), (r) => r.gate2_price],
    )
  if (!compact && extended && !draft) {
    columns.push(['顺位', (r) => '#' + r.rank, (r) => r.rank])
    columns.push(['悲观回撤', (r) => pct(r.bear_downside_pct), (r) => r.bear_downside_pct])
  }
  columns.push([
    '',
    (r) => (
      <div className="inline end research-actions">
        {!compact && r.decision.needsAI && launch && (
          <button onClick={() => launch?.(r.symbol)}>发起分析</button>
        )}
        {!compact && !draft && (
          <button className="link" onClick={() => watch(r.symbol)}>
            观察
          </button>
        )}
        <button className="link" onClick={() => open(r.symbol)}>
          {draft && r.decision.ready ? '核对并确认' : '查看依据'}
          <ChevronRight />
        </button>
      </div>
    ),
  ])
  async function change(rows: Row[], status: 'draft' | 'verified' | 'remove') {
    const next = await api<Monitor>('watchlist/batch', {
      revision,
      from: draft ? 'draft' : 'verified',
      status,
      symbols: rows.map((r) => r.symbol),
    })
    const msg =
      (status === 'remove' ? '已移出研究' : draft ? '已纳入最终列表' : '已退回候选') + ' ' + rows.length + ' 只'
    onMonitor?.(next, msg)
    return msg
  }
  const [restoring, setRestoring] = useState(false)
  async function restore(symbol: string) {
    if (restoring || !symbol || !confirm('用预置参数将 ' + symbol + ' 重新加入候选研究？不会自动恢复跟踪。'))
      return
    setRestoring(true)
    try {
      const next = await api<Monitor>('watchlist/restore-preset', { symbol, revision })
      onMonitor?.(next, symbol + ' 已重新加入候选研究')
    } catch (e) {
      alert(errorText(e))
    } finally {
      setRestoring(false)
    }
  }
  const focus: Record<string, string> = {
    '#ready': '待确认',
    '#needsAI': '缺少 AI 报告',
    '#priced': '价格达标',
    '#paused': '待复核',
  }
  const filters = Object.fromEntries(
    (draft ? ['待确认', '待复核'] : ['价格达标', '等待价格', '待复核']).map((label) => [
      label,
      (r: Row) => r.decision.label === label,
    ]),
  )
  return (
    <Table
      id="research-table"
      rows={
        strict ? rows.filter((r) => !r.historical && r.irr_bound !== '≤' && r.strict_perp_irr_pct > 10) : rows
      }
      defaultFilter={compact ? '' : focus[location.hash] || ''}
      open={open}
      scope={revision}
      batches={
        compact || !queue
          ? undefined
          : [
              draft
                ? {
                    label: '纳入最终列表',
                    can: (r) => r.decision.ready,
                    confirm: (rs) =>
                      '确认已逐只核验这 ' +
                      rs.length +
                      ' 只标的的财报、护城河和风险假设？将采用已保存参数，开启未暂停的观察条件。历史报价须先刷新。',
                    run: (rs) => change(rs, 'verified'),
                  }
                : {
                    label: '退回候选',
                    confirm: (rs) => '退回 ' + rs.length + ' 只并停止跟踪？保留模型、观察条件和历史。',
                    run: (rs) => change(rs, 'draft'),
                  },
              { label: '加入待分析', can: (r) => !queue.known.has(symbolKey(r.symbol)), run: queue.add },
              {
                label: '移出研究',
                danger: true,
                confirm: (rs) =>
                  '移出 ' +
                  rs.length +
                  ' 只标的并删除其私人模型、观察条件和历史？原报告会保留，自动同步将跳过这些标的。',
                run: (rs) => change(rs, 'remove'),
              },
            ]
      }
      onReset={() => {
        setStrict(false)
        setExtended(false)
      }}
      compact={compact}
      columns={columns}
      filters={filters}
      moreFilters={{
        show: extended,
        options: {
          '缺少 AI 报告': (r) => r.decision.needsAI,
          已否决: (r) => r.decision.gate === 'VETO',
          待补数据: (r) => r.decision.missingData,
        },
      }}
      extra={
        <>
          <button className="toggle" aria-pressed={strict} onClick={() => setStrict(!strict)}>
            基准隐含 IRR &gt; 10%
          </button>
          <button aria-pressed={extended} onClick={() => setExtended(!extended)}>
            {extended ? '收起' : '更多指标与筛选'}
          </button>
        </>
      }
      title={
        compact ? (
          <div className="head">
            <h2>最终列表</h2>
            <a className="link" href="#verified">
              全部跟踪标的
              <ChevronRight />
            </a>
          </div>
        ) : (
          <div className="head between wrap">
            <div>
              <small>
                {draft
                  ? '核对证据后，可将「待确认」标的纳入最终列表并开始跟踪。'
                  : '价格达标需原始和当前估值均过门槛、隐含 IRR 高于 10%，且无待处理风险。'}
              </small>
            </div>
            {draft && (
              <div className="inline">
                {!!removedPresets.length && (
                  <select
                    aria-label="重新加入已移出的预置标的"
                    disabled={restoring}
                    value=""
                    onChange={(e) => restore(e.target.value)}
                  >
                    <option value="">重新加入预置标的</option>
                    {removedPresets.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                )}
                <button onClick={addManual}>仅建财报初估</button>
              </div>
            )}
          </div>
        )
      }
    />
  )
}
export function Home({
  launch,
  data: m,
  open,
  watch,
  count,
  reports = [],
  admin,
  onMonitor,
}: {
  launch: (symbol?: string) => void
  count: number
  reports?: Listing[]
  admin?: Admin
  onMonitor?: (next: Monitor, msg: string) => void
} & Props) {
  const [ten, setTen] = useState(false)
  const [autoBusy, setAutoBusy] = useState('')
  const [scan, setScan] = useState<Scan | null>(null)
  useEffect(() => {
    api<{ scan: Scan | null }>('scan')
      .then((d) => setScan(d.scan))
      .catch(() => {})
  }, [])
  const metric = ten ? 'fixed_mult_irr_pct' : 'strict_perp_irr_pct'
  const top = m.ranked
    .filter((r) => !r.historical)
    .sort((a, b) => b[metric] - a[metric])
    .slice(0, 8)
  const max = Math.max(15, Math.ceil(Math.max(...top.map((t) => t[metric])) / 5) * 5)
  const alerts = m.observations.filter((s) => s.breached).sort((a, b) => a.priority.localeCompare(b.priority))
  const pending = m.observations.filter((s) => ['待核实', '已到期'].includes(s.status))
  const allRows = [...m.ranked, ...m.draft_ranked]
  const existingSet = new Set([...m.researchSymbols, ...m.removedSymbols])
  const buyZone = m.ranked.filter((r) => r.decision.actionable)
  const needsAI = m.draft_ranked.filter((r) => r.decision.needsAI)
  const ready = m.draft_ranked.filter((r) => r.decision.ready)
  const paused = m.ranked.filter((r) => r.decision.reasons.length)
  const waiting = admin?.targets.filter((t) => t.status === 'waiting').length || 0
  const unimportedReports = reports.filter((r) => convertible(r) && !existingSet.has(symbolKey(r.symbol)))
  const updatedReports = allRows.filter((r) => r.report_updated)
  const aged = allRows.filter((r) => r.staleness_days != null && r.staleness_days > 120)
  const staleRows = aged.filter((r) => !r.checked_today)
  const freshUndervalued = (scan?.passed || []).filter(
    (r) =>
      !r.valuation_error &&
      !existingSet.has(r.symbol) &&
      (r.draft_verdict === '初估值得精算' || (r.mos_pct ?? -100) >= 0),
  )
  const dueReviews = (admin?.targets || []).filter((t) => t.hasAnalysis && isReviewDue(t.nextReviewAt))

  async function runAuto(label: string, fn: () => Promise<void>) {
    if (autoBusy) return
    setAutoBusy(label)
    try {
      await fn()
    } catch (e) {
      onMonitor?.(m, errorText(e))
    } finally {
      setAutoBusy('')
    }
  }

  const cards = [
    ['waiting', '待分析', BookOpen, waiting],
    ['ready', '待确认', ClipboardList, ready.length],
    ['priced', '价格达标', TrendingUp, buyZone.length],
    ['triggered', '已触发条件', ShieldAlert, alerts.length],
  ] as const
  return (
    <>
      <div className="flow-card card">
        <div className="flow-heading">
          <h2>从一家公司开始</h2>
          <small>已有目标可直接发起分析。没有目标时，先用市场扫描寻找线索。</small>
        </div>
        <div className="flow-path">
          <a href="#scan">
            <b>市场扫描</b>
            <small>可选 · {scan ? scan.passed.length + ' 只通过初筛' : '发现线索'}</small>
          </a>
          <button onClick={() => launch()}>
            <b>析衡 AI ↗</b>
            <small>输入代码 · {count} 份报告</small>
          </button>
          <a href="#draft">
            <b>候选研究</b>
            <small>{m.draft_ranked.length} 只 · 自动核对</small>
          </a>
          <a href="#verified">
            <b>最终列表</b>
            <small>{m.watchTargets.length} 只 · 确认跟踪</small>
          </a>
          <a href="#risk">
            <b>观察与证伪</b>
            <small>{m.observations.length} 条条件</small>
          </a>
        </div>
      </div>
      <div className="metrics">
        {cards.map(([id, label, Icon, n]) => (
          <a key={id} href={'#' + id} className={'metric card ' + (id === 'triggered' && n ? 'alert' : '')}>
            <i>
              <Icon />
            </i>
            <span>{label}</span>
            <ArrowUpRight />
            <strong>{n}</strong>
          </a>
        ))}
      </div>
      <div className="card padded">
        <div className="between wrap">
          <div className="inline">
            <Zap size={16} />
            <h2>待处理</h2>
            {!!paused.length && (
              <a className="link" href="#paused">
                最终列表待复核 {paused.length} 只 →
              </a>
            )}
            {!!needsAI.length && (
              <a className="link" href="#needsAI">
                缺少 AI 报告 {needsAI.length} 只 →
              </a>
            )}
          </div>
          <div className="inline">
            {(unimportedReports.length > 0 || updatedReports.length > 0) && (
              <button
                disabled={!!autoBusy}
                onClick={() =>
                  runAuto('同步报告中…', async () => {
                    const r = await api<{ imported: string[]; updated: string[]; monitor: Monitor }>(
                      'reports/sync-all',
                      {},
                    )
                    onMonitor?.(
                      r.monitor,
                      `已同步报告：新带入 ${r.imported.length} 只，更新 ${r.updated.length} 只`,
                    )
                  })
                }
              >
                {autoBusy === '同步报告中…' ? autoBusy : '同步新报告与未调整草稿'}
              </button>
            )}
            {aged.length > staleRows.length && (
              <small>今日已检查 {aged.length - staleRows.length} 只财报，距期末仍超过 120 天</small>
            )}
            {staleRows.length > 0 && (
              <button
                disabled={!!autoBusy}
                onClick={() =>
                  runAuto('检查公开财报…', async () => {
                    const r = await api<{
                      refreshed: string[]
                      unchanged: string[]
                      failed: string[]
                      details: string[]
                      monitor: Monitor
                    }>('refresh-stale-financials', { max_days: 120 })
                    onMonitor?.(
                      r.monitor,
                      r.details.length === 1
                        ? r.details[0]
                        : `财报更新 ${r.refreshed.length} 只 · 暂无新一期 ${r.unchanged.length} 只 · 检查失败 ${r.failed.length} 只${r.failed.length ? '（' + r.failed.join('、') + '）' : ''}`,
                    )
                  })
                }
              >
                {autoBusy === '检查公开财报…' ? autoBusy : `检查财报更新 (${staleRows.length})`}
              </button>
            )}
            {freshUndervalued.length > 0 && (
              <button
                disabled={!!autoBusy}
                onClick={() =>
                  runAuto('保存扫描初估…', async () => {
                    const r = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', {
                      limit: 5,
                      at: scan?.generated_at,
                      revision: m.revision,
                    })
                    onMonitor?.(r.monitor, `已保存 ${r.added.length} 只扫描初估 · ${r.added.join('、')}`)
                  })
                }
              >
                {autoBusy === '保存扫描初估…'
                  ? autoBusy
                  : `仅保存扫描初估 (${Math.min(5, freshUndervalued.length)}/${freshUndervalued.length})`}
              </button>
            )}
          </div>
        </div>
        <div className="inline wrap">
          {buyZone.length > 0 ? (
            buyZone.slice(0, 5).map((r) => (
              <button key={r.symbol} onClick={() => open(r.symbol)}>
                <b className="green">{r.symbol}</b> MoS {pct(r.mos_pct)} · IRR {r.irr_bound}
                {pct(r.strict_perp_irr_pct)}
              </button>
            ))
          ) : (
            <small className="muted">目前没有同时满足价格和风险条件的标的</small>
          )}
          {dueReviews.length > 0 && (
            <a className="link" href="#due">
              {dueReviews.length} 份深度报告复核到期 →
            </a>
          )}
        </div>
      </div>
      <div className="overview">
        <div className="card" id="chart">
          <div className="between">
            <h2>模型回报排名 · 仅供比较</h2>
            <div className="segments">
              {['基准隐含 IRR', '10Y IRR'].map((x, i) => (
                <button key={i} aria-pressed={!!i === ten} onClick={() => setTen(!!i)}>
                  {x}
                </button>
              ))}
            </div>
          </div>
          <div className="legend">
            <i />
            高于 10%
            <i />
            其余<small>点击查看估值</small>
          </div>
          {top.length ? (
            <div className="plot">
              {Array.from({ length: max / 5 + 1 }, (_, i) => (
                <div
                  key={i}
                  className={'line ' + (i === 2 ? 'ref' : '')}
                  style={{ bottom: (i * 500) / max + '%' }}
                >
                  <span>{i * 5}%</span>
                </div>
              ))}
              {top.map((r) => (
                <button
                  key={r.symbol}
                  className="column"
                  title={r.name + ' · ' + pct(r[metric])}
                  onClick={() => open(r.symbol)}
                >
                  <div
                    className={'bar ' + (r[metric] > 10 ? 'high' : '')}
                    style={{ height: Math.max(0, (r[metric] * 100) / max) + '%' }}
                  >
                    <b>
                      {!ten && r.irr_bound}
                      {num(r[metric], 1)}
                    </b>
                  </div>
                  <small>{r.symbol.split('.')[0]}</small>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty">刷新行情后查看排名</div>
          )}
        </div>
        <div className="card alerts">
          <div className="between">
            <h2>优先复核</h2>
            <a className="link" href="#risk">
              观察与证伪
              <ChevronRight />
            </a>
          </div>
          {pending.length > 0 && (
            <a className="link" href="#pending">
              {pending.length} 项观察待复核 →
            </a>
          )}
          {alerts.slice(0, 3).map((s) => (
            <button className="warning" key={s.symbol + '/' + s.sentinel_id} onClick={() => watch(s.symbol)}>
              <span>
                <b className="negative">{s.priority}</b>
                {s.symbol}
              </span>
              <span>{s.condition}</span>
              <span>{s.current != null ? s.current + s.unit : '事件触发'}</span>
              <ChevronRight />
            </button>
          ))}
          {m.factor_audit.warnings.slice(0, Math.max(0, 3 - alerts.length)).map((w) => (
            <a key={w} className="warning" href="#risk">
              <b className="negative">因子集中</b>
              {w}
            </a>
          ))}
          {!alerts.length && !pending.length && !m.factor_audit.warnings.length && (
            <p className="green">当前无触发项</p>
          )}
        </div>
      </div>
      <Ladder rows={m.ranked.slice(0, 5)} open={open} watch={watch} compact />
      {!!m.draft_ranked.length && (
        <div className="card padded">
          <div className="between">
            <h2>候选研究</h2>
            <a className="link" href="#draft">
              进入候选研究
              <ChevronRight />
            </a>
          </div>
          <div className="inline">
            {m.draft_ranked.slice(0, 6).map((r) => (
              <button key={r.symbol} onClick={() => open(r.symbol)}>
                {r.symbol} · {r.decision.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
export function Risk({
  data: m,
  open,
  watch,
  onMonitor,
}: Props & { onMonitor: (m: Monitor, msg: string) => void }) {
  const cap = m.factor_audit.max_single_real_factor_pct
  return (
    <>
      <WatchQueue data={m} watch={watch} onMonitor={onMonitor} />
      <details className="risk-extras" open={!!m.factor_audit.warnings.length}>
        <summary>
          组合集中度与 A/H 比价{' '}
          {m.factor_audit.warnings.length > 0 && ' · ' + m.factor_audit.warnings.length + ' 项预警'}
        </summary>
        <div className="risk-grid">
          <div className="card padded">
            <h2>宏观因子与持仓集中度</h2>
            <p className="muted">
              根据最终列表 Gate 1 / 2 的 5 / 10 份示意权重计算，因子上限 {cap}% · 单股上限{' '}
              {m.factor_audit.max_single_stock_cost_pct}% · 前三合计上限 {m.factor_audit.max_top3_pct}%。
            </p>
            {m.factor_audit.actionable_count > 0 && (
              <p>
                达门槛 {m.factor_audit.actionable_count} 只 · 单股最高{' '}
                <b>{pct(m.factor_audit.max_single_share_pct)}</b> · 前三大合计{' '}
                <b>{pct(m.factor_audit.top3_share_pct)}</b>
              </p>
            )}
            {m.factor_audit.warnings.map((w) => (
              <p key={w} className="callout danger">
                {w}
              </p>
            ))}
            {!m.factor_audit.factors.length && <p>暂无达到门槛的标的</p>}
            {m.factor_audit.factors.map((f) => (
              <div key={f.real_factor} className="factor">
                <div className="between">
                  {f.real_factor}
                  <b className={f.breached ? 'negative' : 'green'}>{pct(f.indicative_share_pct)}</b>
                </div>
                <div className="track">
                  <i
                    style={{
                      width: f.indicative_share_pct + '%',
                      background: f.breached ? 'var(--red)' : undefined,
                    }}
                  />
                  <em style={{ left: cap + '%' }} />
                </div>
                {f.symbols.map((s) => (
                  <button key={s} className="link" onClick={() => open(s)}>
                    {s}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="card padded">
            <h2>A/H 税后比价</h2>
            <p className="muted">港币兑人民币 {m.macro.hkd_cny} · 按股息税差估算</p>
            {!m.ah_arbitrage.length && <p>暂无可比较的行情</p>}
            {m.ah_arbitrage.map((a) => (
              <div className="pair" key={a.symbol}>
                <div className="between">
                  <button className="link" onClick={() => open(a.symbol)}>
                    {a.name} · {a.symbol}
                  </button>
                  <div className="inline">
                    <small>{a.review_status === 'verified' ? '最终列表' : '候选研究'}</small>
                    <b>H 股折价 {pct(a.h_discount_pct)}</b>
                  </div>
                </div>
                <p>
                  ¥ {num(a.a_price_cny)} / HK$ {num(a.h_price_hkd)} · 股息率 {pct(a.dividend_yield_pct)}
                </p>
                <p>
                  {a.connect_recommendation} · 平衡点 {pct(a.connect_breakeven_disc_pct)}
                </p>
                {a.offshore_recommendation}
              </div>
            ))}
          </div>
        </div>
      </details>
    </>
  )
}
