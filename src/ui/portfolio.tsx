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
import { Gate, businesses } from './research.js'

type Props = { data: Monitor; open: Open; watch: Open }
const tierLabels = { legacy: '历史研究', audited_preset: '精算', xiheng_report: '报告', auto_screen: '初筛' }
export function Ladder({
  rows,
  open,
  watch,
  revision,
  queue,
  onMonitor,
  compact = false,
  draft = false,
}: {
  rows: Row[]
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
    [
      '标的',
      (r) => (
        <>
          <Stock item={r} open={open} />
          {!compact && (
            <div className="inline">
              <small className="badge">{tierLabels[r.evidence_tier]}</small>
              {r.preset && <small title="可退回候选或恢复预置，不可移出">预置</small>}
              {r.historical ? (
                <small className="negative">历史价</small>
              ) : (
                r.quote_source !== 'scan' && <small>{pct(r.change_pct)}</small>
              )}
              {r.external_rating && (
                <small className="badge positive">
                  {r.external_rating.star_rating ? r.external_rating.star_rating + '★' : ''}
                  {r.external_rating.moat ? ' ' + r.external_rating.moat : ''}
                </small>
              )}
              {r.report_updated && <small className="badge watch">报告已更新</small>}
              {r.staleness_days != null && r.staleness_days > 120 && (
                <small className="badge danger">账龄 {r.staleness_days}天</small>
              )}
            </div>
          )}
        </>
      ),
      (r) => r.symbol,
    ],
    [draft ? '初筛结论' : '终审结论', (r) => <Gate v={r} />, (r) => r.draft_verdict || r.gate_status],
    ...figureColumns<Row>((r) => (r.historical ? '历史 ' : '') + (priceDay(r.price_date) || '日期未知')),
    ['10Y IRR', (r) => pct(r.fixed_mult_irr_pct), (r) => r.fixed_mult_irr_pct],
  ]
  if (!compact && !draft)
    columns.splice(1, 0, [
      '跟踪',
      (r) => (
        <button className="link" onClick={() => watch(r.symbol)}>
          观察
        </button>
      ),
    ])
  if (!compact && extended)
    columns.push(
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
      <button className="link" onClick={() => open(r.symbol)}>
        研究
        <ChevronRight />
      </button>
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
      (status === 'remove' ? '已移出研究' : draft ? '已转入终审' : '已退回候选') + ' ' + rows.length + ' 只'
    onMonitor?.(next, msg)
    return msg
  }
  const status = (r: Row) => r.draft_verdict || gateNames[r.gate_status]
  return (
    <Table
      rows={strict ? rows.filter((r) => r.strict_perp_irr_pct > 10) : rows}
      open={open}
      scope={revision}
      batches={
        compact || !queue
          ? undefined
          : [
              draft
                ? {
                    label: '转入终审',
                    can: (r) => !r.historical,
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
                can: (r) => !r.preset,
                confirm: (rs) =>
                  '移出 ' +
                  rs.length +
                  ' 只研究并删除其私人模型、观察条件和历史？保留原报告。预置标的不可移出。',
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
      filters={Object.fromEntries([...new Set(rows.map(status))].map((x) => [x, (r: Row) => status(r) === x]))}
      extra={
        <>
          <button className="toggle" aria-pressed={strict} onClick={() => setStrict(!strict)}>
            基准隐含 IRR &gt; 10%
          </button>
          <button aria-pressed={extended} onClick={() => setExtended(!extended)}>
            {extended ? '精简列' : '更多指标'}
          </button>
        </>
      }
      title={
        compact ? (
          <div className="head">
            <h2>终审阶梯</h2>
            <a className="link" href="#verified">
              全部终审
              <ChevronRight />
            </a>
          </div>
        ) : undefined
      }
    />
  )
}
export function Home({
  data: m,
  open,
  watch,
  count,
  reports = [],
  admin,
  onMonitor,
}: {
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
  const buyZone = m.ranked.filter(
    (r) => !r.historical && (r.gate_status === 'GATE_2_ADD_CORE' || r.gate_status === 'GATE_1_STARTER'),
  )
  const unimportedReports = reports.filter((r) => convertible(r) && !existingSet.has(symbolKey(r.symbol)))
  const updatedReports = allRows.filter((r) => r.report_updated)
  const staleRows = allRows.filter((r) => r.staleness_days != null && r.staleness_days > 120)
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
    ['reports', '已有报告', BookOpen, count],
    ['draft', '待核验候选', ClipboardList, m.draft_ranked.length],
    ['verified', '终审标的', TrendingUp, m.ranked.length],
    ['triggered', '触发条件', ShieldAlert, alerts.length],
  ] as const
  return (
    <>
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
            <h2>今日待办</h2>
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
            {staleRows.length > 0 && (
              <button
                disabled={!!autoBusy}
                onClick={() =>
                  runAuto('刷新陈旧财报…', async () => {
                    const r = await api<{ refreshed: string[]; failed: string[]; monitor: Monitor }>(
                      'refresh-stale-financials',
                      { max_days: 120 },
                    )
                    onMonitor?.(
                      r.monitor,
                      `已刷新 ${r.refreshed.length} 只陈旧财报${r.failed.length ? `（跳过 ${r.failed.length} 只）` : ''}`,
                    )
                  })
                }
              >
                {autoBusy === '刷新陈旧财报…' ? autoBusy : `一键刷新陈旧财报 (${staleRows.length})`}
              </button>
            )}
            {freshUndervalued.length > 0 && (
              <button
                className="primary"
                disabled={!!autoBusy}
                onClick={() =>
                  runAuto('导入低估候选…', async () => {
                    const r = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', {
                      limit: 5,
                      at: scan?.generated_at,
                      revision: m.revision,
                    })
                    onMonitor?.(r.monitor, `已一键导入 ${r.added.length} 只低估候选：${r.added.join('、')}`)
                  })
                }
              >
                {autoBusy === '导入低估候选…'
                  ? autoBusy
                  : `一键导入低估发现 (${Math.min(5, freshUndervalued.length)}/${freshUndervalued.length})`}
              </button>
            )}
          </div>
        </div>
        <div className="inline wrap">
          {buyZone.length > 0 ? (
            buyZone.slice(0, 5).map((r) => (
              <button key={r.symbol} onClick={() => open(r.symbol)}>
                <b className="green">{r.gate_status === 'GATE_2_ADD_CORE' ? 'G2' : 'G1'}</b> {r.symbol} MoS{' '}
                {pct(r.mos_pct)} · IRR {r.irr_bound}
                {pct(r.strict_perp_irr_pct)}
              </button>
            ))
          ) : (
            <small className="muted">当前无终审标的触及 Gate 1/2 买点</small>
          )}
          {dueReviews.length > 0 && (
            <a className="badge watch" href="#due">
              {dueReviews.length} 份深度报告复核到期 →
            </a>
          )}
        </div>
      </div>
      <div className="overview">
        <div className="card" id="chart">
          <div className="between">
            <h2>终审回报排名</h2>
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
              {pending.length} 项到期或待核实 →
            </a>
          )}
          {alerts.slice(0, 3).map((s) => (
            <button className="warning" key={s.sentinel_id} onClick={() => watch(s.symbol)}>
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
      <div className="card padded">
        <div className="between">
          <h2>候选待核验</h2>
          <a className="link" href="#draft">
            进入候选研究
            <ChevronRight />
          </a>
        </div>
        <div className="inline">
          {m.draft_ranked.slice(0, 6).map((r) => (
            <button key={r.symbol} onClick={() => open(r.symbol)}>
              {r.symbol} · {r.flag_count} 项预警
            </button>
          ))}
        </div>
      </div>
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
              根据终审 Gate 1 / 2 的 5 / 10 份示意权重计算，因子上限 {cap}% · 单股上限{' '}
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
                    <span className="badge">{a.review_status === 'verified' ? '终审' : '候选'}</span>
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
