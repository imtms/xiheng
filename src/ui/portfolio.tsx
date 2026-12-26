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
  type Admin,
  type Col,
  type Listing,
  type Open,
} from './common.js'
import { Gate, ops, businesses } from './research.js'

type Props = { data: Monitor; open: Open }
const tierLabels = { audited_preset: '精算', xiheng_report: '报告', auto_screen: '初筛' }
export function Ladder({
  rows,
  open,
  compact = false,
  draft = false,
}: {
  rows: Row[]
  open: Open
  compact?: boolean
  draft?: boolean
}) {
  const [strict, setStrict] = useState(false)
  const columns: Col<Row>[] = [
    [
      '标的',
      (r) => (
        <>
          <Stock item={r} open={open} />
          {!compact && (
            <div className="inline">
              <small className="badge">{tierLabels[r.evidence_tier]}</small>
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
    [
      '价格',
      (r) => (
        <>
          {r.currency} {num(r.price)}
          {r.historical ? (
            <small className="negative"> 历史价</small>
          ) : (
            !compact && <small className="company">{pct(r.change_pct)}</small>
          )}
        </>
      ),
      (r) => r.price,
    ],
    ['基准估值', (r) => num(r.base_val), (r) => r.base_val],
    [
      '安全边际',
      (r) => <span className={r.mos_pct > 0 ? 'green' : ''}>{pct(r.mos_pct)}</span>,
      (r) => r.mos_pct,
    ],
    [
      '永续 IRR',
      (r) => (
        <b className={r.strict_perp_irr_pct > 10 ? 'green' : ''}>
          {r.irr_bound}
          {pct(r.strict_perp_irr_pct)}
        </b>
      ),
      (r) => r.strict_perp_irr_pct,
    ],
    ['10Y IRR', (r) => pct(r.fixed_mult_irr_pct), (r) => r.fixed_mult_irr_pct],
  ]
  if (!compact)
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
  if (!compact && !draft) {
    columns.splice(1, 0, ['顺位', (r) => '#' + r.rank, (r) => r.rank])
    columns.splice(8, 0, ['悲观回撤', (r) => pct(r.bear_downside_pct), (r) => r.bear_downside_pct])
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
  const status = (r: Row) => r.draft_verdict || gateNames[r.gate_status]
  return (
    <Table
      rows={strict ? rows.filter((r) => r.strict_perp_irr_pct > 10) : rows}
      open={open}
      onReset={() => setStrict(false)}
      compact={compact}
      columns={columns}
      filters={Object.fromEntries([...new Set(rows.map(status))].map((x) => [x, (r: Row) => status(r) === x]))}
      extra={
        <button className="toggle" aria-pressed={strict} onClick={() => setStrict(!strict)}>
          永续 IRR &gt; 10%
        </button>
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
  const top = [...m.ranked].sort((a, b) => b[metric] - a[metric]).slice(0, 8)
  const max = Math.max(15, Math.ceil(Math.max(...top.map((t) => t[metric])) / 5) * 5)
  const alerts = m.sentinels.filter((s) => s.breached)
  const allRows = [...m.ranked, ...m.draft_ranked]
  const existingSet = new Set(allRows.map((r) => r.symbol))
  const buyZone = m.ranked.filter((r) => r.gate_status === 'GATE_2_ADD_CORE' || r.gate_status === 'GATE_1_STARTER')
  const unimportedReports = reports.filter((r) => convertible(r) && !existingSet.has(symbolKey(r.symbol)))
  const updatedReports = allRows.filter((r) => r.report_updated)
  const staleRows = allRows.filter((r) => r.staleness_days != null && r.staleness_days > 120)
  const freshUndervalued = (scan?.passed || []).filter(
    (r) => !existingSet.has(r.symbol) && (r.draft_verdict === '初估值得精算' || (r.mos_pct ?? -100) >= 0),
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
    ['library', '析衡报告', BookOpen, count],
    ['draft', '待核验候选', ClipboardList, m.draft_ranked.length],
    ['verified', '终审标的', TrendingUp, m.ranked.length],
    ['risk', '哨兵触发', ShieldAlert, alerts.length],
  ] as const
  return (
    <>
      <div className="metrics">
        {cards.map(([id, label, Icon, n]) => (
          <a key={id} href={'#' + id} className={'metric card ' + (id === 'risk' && n ? 'alert' : '')}>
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
            <h2>今日自动化待办</h2>
            <small className="muted">自动聚合买点、同步与风控，减少逐页翻查</small>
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
                {autoBusy === '同步报告中…'
                  ? autoBusy
                  : `一键同步报告 (${unimportedReports.length + updatedReports.length})`}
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
                    const r = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', { limit: 5 })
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
                <b className="green">{r.gate_status === 'GATE_2_ADD_CORE' ? 'G2' : 'G1'}</b> {r.symbol}{' '}
                MoS {pct(r.mos_pct)} · IRR {pct(r.strict_perp_irr_pct)}
              </button>
            ))
          ) : (
            <small className="muted">当前无终审标的触及 Gate 1/2 买点</small>
          )}
          {dueReviews.length > 0 && (
            <a className="badge watch" href="#admin">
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
              {['永续 IRR', '10Y IRR'].map((x, i) => (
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
              风险监控
              <ChevronRight />
            </a>
          </div>
          {alerts.slice(0, 3).map((s) => (
            <button className="warning" key={s.sentinel_id} onClick={() => open(s.symbol)}>
              <span>
                <b className="negative">{s.priority}</b>
                {s.symbol}
              </span>
              <span>{s.metric}</span>
              <span>
                当前 {s.current}
                {s.unit} · 触发 {ops[s.op]} {s.threshold}
                {s.unit}
              </span>
              <ChevronRight />
            </button>
          ))}
          {m.factor_audit.warnings.slice(0, Math.max(0, 3 - alerts.length)).map((w) => (
            <a key={w} className="warning" href="#risk">
              <b className="negative">因子集中</b>
              {w}
            </a>
          ))}
          {!alerts.length && !m.factor_audit.warnings.length && <p className="green">当前无触发项</p>}
        </div>
      </div>
      <Ladder rows={m.ranked.slice(0, 5)} open={open} compact />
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
export function Risk({ data: m, open }: Props) {
  const cap = m.factor_audit.max_single_real_factor_pct
  return (
    <>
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
      <Table
        id="risk-table"
        rows={[...m.sentinels].sort((a, b) => Number(b.breached) - Number(a.breached))}
        rowKey={(r) => r.symbol + r.sentinel_id}
        filters={{ 已触发: (r) => r.breached, P0: (r) => r.priority === 'P0' }}
        title={
          <div className="head">
            <h2>证伪哨兵</h2>
            <small>基于研究快照，行情刷新不更新财报</small>
          </div>
        }
        columns={[
          ['标的', (r) => <Stock item={r} open={open} />, (r) => r.symbol],
          ['级别', (r) => r.priority, (r) => r.priority],
          ['指标', (r) => r.metric],
          ['当前', (r) => r.current + r.unit],
          ['触发条件', (r) => ops[r.op] + ' ' + r.threshold + r.unit],
          [
            '状态',
            (r) => (
              <span className={'badge ' + (r.breached ? 'danger' : '')}>{r.breached ? '已触发' : '正常'}</span>
            ),
          ],
          ['复核事项', (r) => r.action],
        ]}
      />
    </>
  )
}
