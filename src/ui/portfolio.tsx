import { useState } from 'react'
import { ArrowUpRight, ChevronRight, ShieldAlert, ClipboardList, BookOpen, TrendingUp } from 'lucide-react'
import type { Monitor, Row } from '../screener/portfolio.js'
import { gateNames } from '../screener/valuation.js'
import { Stock, Table, num, pct, type Col, type Open } from './common.js'
import { Gate, ops, businesses } from './research.js'

type Props = { data: Monitor; open: Open }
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
    ['标的', (r) => <Stock item={r} open={open} />, (r) => r.symbol],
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
export function Home({ data: m, open, count }: { count: number } & Props) {
  const [ten, setTen] = useState(false)
  const metric = ten ? 'fixed_mult_irr_pct' : 'strict_perp_irr_pct'
  const top = [...m.ranked].sort((a, b) => b[metric] - a[metric]).slice(0, 8)
  const max = Math.max(15, Math.ceil(Math.max(...top.map((t) => t[metric])) / 5) * 5)
  const alerts = m.sentinels.filter((s) => s.breached)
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
          <h2>宏观因子集中度</h2>
          <p className="muted">
            根据终审 Gate 1 / 2 的 5 / 10 份示意权重计算，虚线为 {cap}% 上限。实际持仓需单独核对。
          </p>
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
                <b>H 股折价 {pct(a.h_discount_pct)}</b>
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
