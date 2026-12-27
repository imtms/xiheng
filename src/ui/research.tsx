import { Comparison as SourceComparison, Evidence, Fact } from './comparison.js'
import { useEffect, useRef, useState } from 'react'
import type { Changes } from '../screener/calibration.js'
import { applyPlan, planFor, selected } from '../screener/lab.js'
import { modelNames as models, type Plan, type Target } from '../screener/model.js'
import { ModelControls, Comparison, Matrix, planEdits } from './model-lab.js'
import { gateNames, evaluate, type Evaluation } from '../screener/valuation.js'
import type { Detail } from '../screener/service.js'
import type { Monitor } from '../screener/portfolio.js'
import type { TechnicalSnapshot } from '../screener/market.js'
import {
  api,
  convertible,
  errorText,
  num,
  pct,
  Modal,
  Preview,
  date,
  priceDay,
  type Saved,
} from './common.js'

export const businesses = { cash_cow: '现金牛', cyclical_leader: '周期龙头', compounder: '复利型' }
export function Gate({ v }: { v: Evaluation }) {
  const tone =
    v.ai_wall === 'L3'
      ? 'danger'
      : v.draft_verdict
        ? v.draft_verdict === '初估值得精算'
          ? 'positive'
          : 'watch'
        : v.gate_status === 'GATE_2_ADD_CORE'
          ? 'positive'
          : v.gate_status === 'GATE_1_STARTER'
            ? 'watch'
            : ''
  return <span className={'badge ' + tone}>{v.draft_verdict || gateNames[v.gate_status]}</span>
}
function Valuation({ v, original }: { v: Evaluation; original: Evaluation }) {
  const series = [v.bear_val, v.base_val, v.bull_val]
  return (
    <>
      <div className="between">
        <h2>三情景估值 · {v.currency}</h2>
        <small>模型试算 · {v.draft_verdict || gateNames[v.gate_status]}</small>
      </div>
      <div className="scenario">
        {series.map((x, i) => (
          <div className="scenario-row" key={i}>
            <span>
              {['悲观', '基准', '乐观'][i]} {v.probabilities[i]}%
            </span>
            <div className="track">
              <i style={{ width: (Math.max(0, x) / Math.max(1, ...series)) * 100 + '%' }} />
            </div>
            <b>{num(x)}</b>
          </div>
        ))}
      </div>
      <div className="results">
        <div className="between">
          <span>概率加权估值</span>
          <b>{num(v.pw_val)}</b>
        </div>
        <div className="between">
          <span>基准安全边际</span>
          <b>{pct(v.mos_pct)}</b>
        </div>
        <div className="between">
          <span>基准隐含折现率</span>
          <b>
            {v.irr_bound}
            {pct(v.strict_perp_irr_pct)}
          </b>
        </div>
        <div className="between">
          <span>固定倍数回报简式</span>
          <b>{pct(v.fixed_mult_irr_pct)}</b>
        </div>
        {v.holder_irr_pct != null && (
          <div className="between">
            <span>十年股东现金流情景 IRR</span>
            <b>{pct(v.holder_irr_pct)}</b>
          </div>
        )}
        {v.unanchored_oe_val != null && (
          <small>所有者收益未校准值 {num(v.unanchored_oe_val)}。校准锚与基准同源，不能独立验证估值。</small>
        )}
        {v.stress && (
          <small>
            稳态零增长 {num(v.zero_growth_val)} · 经营下行 {num(v.stress.operating.value)} · 扩产{' '}
            {num(v.stress.investment.value)} · 前瞻盈利 {num(v.stress.forward.value)} · 联合压力{' '}
            {num(v.stress.combined.value)}
          </small>
        )}
        {v.overfit_warnings.map((s) => (
          <small key={s}>{s}</small>
        ))}
        {v.implied_10y_rev_cagr_pct != null && (
          <div className="between">
            <span>隐含 10Y 营收增速</span>
            <b>
              {v.implied_rev_bound}
              {pct(v.implied_10y_rev_cagr_pct)}
            </b>
          </div>
        )}
        <div className="between">
          <span>要求折现率 / 隐含利差</span>
          <b>
            {pct(v.hurdle_rate_pct)} / {pct(v.excess_irr_over_wacc_pct)}
          </b>
        </div>
        <div className="between">
          <span>悲观情景涨跌</span>
          <b>{pct(v.bear_downside_pct)}</b>
        </div>
        <div className="between">
          <span>试算价格</span>
          <b>{num(v.price)}</b>
        </div>
      </div>
      <small>
        调整前基准 {num(original.base_val)} · 基准隐含折现率 {original.irr_bound}
        {pct(original.strict_perp_irr_pct)}
      </small>
      <p>
        Gate 1 参考价 {num(v.gate1_price)}　Gate 2 参考价 {num(v.gate2_price)}
      </p>
      <small>参考价仅考虑安全边际和基准隐含折现率。最终结论还受商业模式、AI 防御和十年回报约束。</small>
    </>
  )
}
export function Research({
  detail: d,
  close,
  saved,
  watch,
}: {
  watch: (symbol: string) => void
  detail: Detail
  close: () => void
  saved: Saved
}) {
  const { target: t, quote, report } = d,
    verified = t.review_status === 'verified'
  const [step, setStep] = useState(0),
    [change, setChanges] = useState<Changes>({}),
    [price, setPrice] = useState(String(quote.price)),
    [feedback, setFeedback] = useState(''),
    [busy, setBusy] = useState(false)
  const editor = useRef<HTMLElement>(null)
  const [plan, setPlan] = useState(() => planFor(t))
  const [panel, setPanel] = useState(0)
  const [tech, setTech] = useState<TechnicalSnapshot | null>(null)
  const [techLoading, setTechLoading] = useState(false)
  const [actionMsg, setActionMsg] = useState('')
  const result = useRef<HTMLElement>(null)
  // Auto-load cached/live technical & flow check in the background when opening a target (zero clicks needed).
  useEffect(() => {
    let activeFlag = true
    setTech(null)
    api<TechnicalSnapshot>('technical/' + encodeURIComponent(t.symbol))
      .then((snap) => {
        if (activeFlag) setTech(snap)
      })
      .catch(() => {
        /* Silent when offline or unavailable */
      })
    return () => {
      activeFlag = false
    }
  }, [t.symbol])
  async function loadTechnical(forceRefresh = false) {
    setTechLoading(true)
    setActionMsg('')
    try {
      setTech(
        await api<TechnicalSnapshot>(
          'technical/' + encodeURIComponent(t.symbol) + (forceRefresh ? '?refresh=1' : ''),
        ),
      )
    } catch (e) {
      setActionMsg(errorText(e))
    } finally {
      setTechLoading(false)
    }
  }
  async function syncLatestReport() {
    const impact = t.lab ? '重新应用已保存的模型参数。' : '旧版模型没有独立参数记录，原数值假设会被替换。'
    if (
      busy ||
      !confirm('采用最新报告作为建模依据。' + impact + '未保存的修改会丢失，已管理的观察清单保留。继续？')
    )
      return
    setBusy(true)
    setActionMsg('正在同步最新析衡报告估值与哨兵…')
    try {
      const next = await api<Monitor>('target/' + encodeURIComponent(t.symbol) + '/sync-report', {
        revision: d.revision,
      })
      saved(next, t.symbol + ' 已同步最新析衡报告（保留备忘与外部评级）')
    } catch (e) {
      setActionMsg(errorText(e))
      setBusy(false)
    }
  }
  async function queueDeepAnalysis() {
    setActionMsg('')
    try {
      const r = await api<{ created?: boolean }>('admin/targets', { symbol: t.symbol })
      setActionMsg(
        r.created === false
          ? `${t.symbol} 已在析衡分析列表中`
          : `${t.symbol} 已加入「析衡 AI」待分析列表（需手动启动付费分析）`,
      )
    } catch (e) {
      setActionMsg(errorText(e))
    }
  }
  async function syncFinancials() {
    if (busy) return
    setBusy(true)
    setActionMsg('正在刷新公开财报…')
    try {
      const next = await api<Monitor & { financialUpdate: { message: string } }>(
        'target/' + encodeURIComponent(t.symbol) + '/refresh-financials',
        {},
      )
      saved(next, next.financialUpdate.message)
    } catch (e) {
      setActionMsg(errorText(e))
      setBusy(false)
    }
  }
  const edits = planEdits(t, plan)
  const updatePlan = (next: Plan) => {
    setPlan(next)
    setFeedback('')
  }
  const start: Changes = {
    ai_wall: t.ai_wall,
    business_type: t.business_type,
    real_factor: t.real_factor,
    analyst_memo: t.analyst_memo || '',
  }
  const input = { ...start, ...change }
  const edited = Object.keys(change),
    simulated = Number(price) !== quote.price
  function edit(key: string, value: string) {
    const next = { ...change, [key]: value }
    if (value === start[key]) delete next[key]
    setChanges(next)
    setFeedback('')
  }
  function go(i: number) {
    setStep(i)
    if (i === 2) setPanel(0)
    if (editor.current) {
      editor.current.scrollTop = 0
      editor.current.parentElement!.scrollTop = 0
    }
  }
  const original = evaluate(t, quote.price, d.macro, d.date)
  let error = '',
    active: Target | undefined,
    v: Evaluation | undefined
  try {
    active = applyPlan(t, change, plan, d.macro)
    v = evaluate(active, Number(price), d.macro, d.date)
  } catch (e) {
    error = errorText(e)
  }
  async function persist(status: 'draft' | 'verified' | 'remove' | 'reset') {
    if (busy) return
    const remove = status === 'remove'
    const reset = status === 'reset'
    if (reset && !confirm('放弃自定义校准并恢复预置参数？研究阶段和观察记录保持不变。')) return
    if (
      remove &&
      !confirm(
        '从研究中移出 ' + t.symbol + ' 并删除私人模型、观察条件和历史？原报告会保留，自动同步将跳过此标的。',
      )
    )
      return
    if (
      verified &&
      status === 'draft' &&
      !confirm('退回候选后停止跟踪证伪，保留观察条件和历史记录。继续吗？')
    )
      return
    if (
      status === 'verified' &&
      !confirm('确认已核验财报、护城河与风险假设？将以真实行情保存，纳入最终列表并启用未暂停的观察条件。')
    )
      return
    setBusy(true)
    try {
      const result = await api<Monitor>('watchlist/' + (remove || reset ? status : 'update'), {
        symbol: t.symbol,
        revision: d.revision,
        ...(remove
          ? { confirmPreset: !!(t.overrides_preset || t.source === 'preset') }
          : reset
            ? {}
            : { changes: change, status, plan }),
      })
      saved(
        result,
        t.symbol +
          (reset
            ? ' 已恢复预置参数'
            : remove
              ? ' 已移出研究'
              : status === 'verified'
                ? ' 已保存至最终列表'
                : ' 已保存至候选研究'),
      )
    } catch (e) {
      setFeedback(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const dismiss = () => {
    if (!busy && (!(edited.length + edits.length) || confirm('放弃未保存的校准？'))) close()
  }
  return (
    <Modal
      id="target-dialog"
      title={
        <>
          {t.symbol} · {t.name} <small> · {verified ? '最终列表' : '候选研究'}</small>
        </>
      }
      close={dismiss}
    >
      <div id="steps" className="segments">
        {['1 证据与风险', '2 模型与参数', '3 情景试算'].map((x, i) => (
          <button key={i} aria-pressed={step === i} onClick={() => go(i)}>
            {x}
          </button>
        ))}
      </div>
      {(error || feedback) && (
        <div role="alert" id="calibrate-feedback">
          {error || feedback}
        </div>
      )}
      <div className="workbench">
        <section id="editor" ref={editor}>
          <div className="callout workflow-note">
            <b className={d.decision.gate === 'VETO' ? 'negative' : ''}>
              {d.decision.label}
              {d.decision.gate === 'VETO'
                ? ' · 否决'
                : d.decision.actionable
                  ? ' · ' + gateNames[d.decision.gate]
                  : ''}{' '}
              · 已保存数据
            </b>
            <p>{d.decision.reasons.join('；') || d.decision.hint}</p>
            {d.decision.reviewNote && <p>{d.decision.reviewNote}</p>}
            <small>
              估值基准期末 {d.decision.period || '未知'} · 原始基准隐含折现率 {d.decision.source_bound}
              {pct(d.decision.source_irr)} · 模拟价不参与判断
            </small>
            {d.work && (
              <p>
                公开财报期末 {d.work.financial_period || '未知'}
                {d.work.staleness_days != null ? ' · 距今 ' + d.work.staleness_days + ' 天' : ''}
                <br />
                最近检查 {d.work.checked_at || '暂无记录'} · 刷新公开财报会保留估值假设
                {d.work.model_period && d.work.financial_period > d.work.model_period && (
                  <>
                    <br />
                    公开财报已更新，请另行复核估值基准。
                  </>
                )}
              </p>
            )}
          </div>
          {d.reportError && <p className="callout watch">{d.reportError}</p>}
          {d.report_updated && report && convertible(report.listing) && (
            <div className="callout watch between wrap">
              <span>
                关联的析衡深度报告已于 {date(report.listing.valuationGeneratedAt)} 更新，建议同步最新估值与
                KPI。
              </span>
              <button className="primary" disabled={busy} onClick={syncLatestReport}>
                一键同步最新报告
              </button>
            </div>
          )}
          {quote.historical && (
            <p className="callout watch">
              历史价格 · {priceDay(quote.as_of) || '日期未知'}。
              {verified ? '请刷新行情后再保存。' : '请保存草稿并刷新行情后再纳入最终列表。'}
            </p>
          )}
          {step === 0 ? (
            <>
              <div className="between">
                <h2>
                  {models[t.model_type]} · {businesses[t.business_type]}
                </h2>
                <div className="inline">
                  {report ? (
                    <Preview symbol={report.listing.symbol} />
                  ) : (
                    <button className="link" disabled={busy} onClick={queueDeepAnalysis}>
                      加入待分析
                    </button>
                  )}
                  <button className="link" disabled={busy} onClick={syncFinancials}>
                    {verified ? '刷新财报与哨兵' : '刷新财报'}
                  </button>
                </div>
              </div>
              <p>
                {t.real_factor} · AI 防御 {t.ai_wall} · {t.currency} {num(quote.price)}
              </p>
              <details className="source-details">
                <summary>
                  来源对照 ·{' '}
                  {['工作台', d.report && 'AI 报告', d.scan && '市场扫描'].filter(Boolean).join(' / ')}
                </summary>
                <SourceComparison data={d} />
                {t.report_symbol &&
                  !t.report_generated_at &&
                  !d.report_updated &&
                  report &&
                  convertible(report.listing) && (
                    <div className="callout watch between wrap">
                      <span>旧版导入未记录估值版本。可手动改用当前报告。</span>
                      <button type="button" disabled={busy} onClick={syncLatestReport}>
                        重新带入报告
                      </button>
                    </div>
                  )}
              </details>
              {t.external_rating && (
                <p className="callout positive">
                  外部评级（{t.external_rating.source}）：
                  {t.external_rating.star_rating ? `${t.external_rating.star_rating} 星` : ''}
                  {t.external_rating.moat ? ` · 护城河 ${t.external_rating.moat}` : ''}
                  {t.external_rating.fair_value ? ` · 公允参考 ${t.external_rating.fair_value}` : ''}
                </p>
              )}
              {actionMsg && <p className="callout watch">{actionMsg}</p>}
              <details>
                <summary>趋势与资金面</summary>
                <div className="between">
                  <button className="link" disabled={techLoading} onClick={() => loadTechnical(true)}>
                    {techLoading ? '刷新中…' : tech ? '强制刷新' : '拉取趋势与量价'}
                  </button>
                </div>
                {tech && (
                  <div className="callout watch">
                    <b>
                      {tech.trend_regime} · {tech.flow_signal}
                    </b>
                    <p>
                      MA50 {num(tech.ma50)}（{pct(tech.price_vs_ma50_pct)}）· MA200 {num(tech.ma200)}（
                      {pct(tech.price_vs_ma200_pct)}）· RSI14 {num(tech.rsi14, 1)} · 52W 回撤{' '}
                      {pct(tech.drawdown_52w_pct)}
                    </p>
                    <p>
                      20日涨跌量比 {num(tech.up_down_vol_ratio_20d)}
                      {tech.put_call_vol_ratio != null ? ` · 期权 P/C 成交比 ${tech.put_call_vol_ratio}` : ''}
                      {tech.put_call_oi_ratio != null ? ` · OI 比 ${tech.put_call_oi_ratio}` : ''}
                    </p>
                    <small>{tech.timing_note}</small>
                  </div>
                )}
              </details>
              {d.ah && (
                <p className="callout positive">
                  H 股折价 {pct(d.ah.h_discount_pct)} · 港股通平衡点 {pct(d.ah.connect_breakeven_disc_pct)} ·{' '}
                  {d.ah.connect_recommendation}
                </p>
              )}
              {verified ? (
                <button
                  className="watch-entry between"
                  disabled={busy}
                  onClick={() => {
                    if (!(edited.length + edits.length) || confirm('放弃未保存的校准并打开观察清单？')) {
                      close()
                      watch(t.symbol)
                    }
                  }}
                >
                  <b>观察与证伪</b>
                  <span>
                    {d.sentinels.filter((s) => s.breached).length} 触发 ·{' '}
                    {d.sentinels.filter((s) => ['待核实', '已到期'].includes(s.status)).length} 待复核 →
                  </span>
                </button>
              ) : (
                <small>纳入最终列表后才开始跟踪证伪。</small>
              )}
              {t.analyst_memo && <p className="callout positive">{t.analyst_memo}</p>}
              {t.analysis_notes.length > 0 && (
                <details>
                  <summary>研究笔记与预警 · {t.analysis_notes.length}</summary>
                  <ul>
                    {t.analysis_notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </details>
              )}
              {t.forensic_summary && (
                <details>
                  <summary>
                    财报期末 {t.forensic_summary.report_end} · ROIC {t.forensic_summary.roic_pct ?? '—'}% ·
                    ROE {t.forensic_summary.roe_pct ?? '—'}%
                  </summary>
                  {Object.entries(t.forensic_summary).map(([k, x]) => (
                    <Fact key={k} field={k} value={x} currency={t.currency} />
                  ))}
                </details>
              )}
              {report && (
                <>
                  <h3>析衡报告 · {date(report.listing.analyzedAt)}</h3>
                  {report.thesis && (
                    <p>
                      <Evidence text={report.thesis} />
                    </p>
                  )}
                  {report.research.map((r, i) => (
                    <details key={i}>
                      <summary>{r.title}</summary>
                      <p>
                        <Evidence text={r.conclusion} />
                      </p>
                      <p className="negative">
                        <Evidence text={r.risk} />
                      </p>
                    </details>
                  ))}
                  {!!report.auditWarnings.length && (
                    <details>
                      <summary>估值审计提示</summary>
                      {report.auditWarnings.map((w, i) => (
                        <p key={i}>{w}</p>
                      ))}
                    </details>
                  )}
                </>
              )}
            </>
          ) : step === 1 ? (
            <>
              <div className="between">
                <h2>估值模型控制台</h2>
                <button
                  className="link"
                  onClick={() => {
                    setChanges({})
                    setPlan(planFor(t))
                    setPrice(String(quote.price))
                    setFeedback('')
                  }}
                >
                  撤销全部修改
                </button>
              </div>
              <div className="lab-jump">
                <button className="link" onClick={() => result.current?.scrollIntoView({ block: 'start' })}>
                  查看估值、对照与敏感性 ↓
                </button>
              </div>
              <ModelControls d={d} p={plan} set={updatePlan} active={active}>
                <h3>商业判断与核验</h3>
                <div className="fields">
                  <label>
                    商业模式
                    <select
                      aria-label="商业模式"
                      value={input.business_type}
                      onChange={(e) => edit('business_type', e.target.value)}
                    >
                      {Object.entries(businesses).map(([k, x]) => (
                        <option key={k} value={k}>
                          {x}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    AI 防御
                    <select
                      aria-label="AI 防御"
                      value={input.ai_wall}
                      onChange={(e) => edit('ai_wall', e.target.value)}
                    >
                      {['L0', 'L1', 'L2', 'L3'].map((x) => (
                        <option key={x} value={x}>
                          {x} ·{' '}
                          {
                            (
                              {
                                L0: '刚需或高壁垒',
                                L1: 'AI 增效或高黏性',
                                L2: '需持续跟踪',
                                L3: '替代风险，否决',
                              } as Record<string, string>
                            )[x]
                          }
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="wide">
                    宏观因子
                    <input
                      value={input.real_factor}
                      maxLength={80}
                      onChange={(e) => edit('real_factor', e.target.value)}
                    />
                  </label>
                  <label className="wide">
                    年报核验备忘
                    <textarea
                      value={input.analyst_memo}
                      rows={2}
                      maxLength={140}
                      onChange={(e) => edit('analyst_memo', e.target.value)}
                    />
                  </label>
                </div>
              </ModelControls>
            </>
          ) : (
            <>
              <div className="between">
                <h2>模拟买入价 · {t.currency}</h2>
                <b className="badge positive">{models[selected(t, plan)]}</b>
              </div>
              <div className="inline">
                <input
                  id="whatif-input"
                  aria-label="模拟买入价"
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
                <button onClick={() => setPrice(String(quote.price))}>恢复原价 {num(quote.price)}</button>
              </div>
              <input
                aria-label="价格滑块"
                type="range"
                min=".01"
                max={quote.price * 2}
                step=".01"
                value={price || 0}
                onChange={(e) => setPrice(e.target.value)}
              />
              <p className={'callout ' + (simulated ? 'watch' : 'positive')}>
                模拟价仅用于本次试算。保存后将按 {t.currency} {num(quote.price)} 计算。
              </p>
              <h3>待保存修改 · {edited.length + edits.length}</h3>
              {edits.map((text) => (
                <article key={text}>{text}</article>
              ))}
              {edited.map((k) => (
                <article key={k}>
                  {
                    (
                      {
                        business_type: '商业模式',
                        ai_wall: 'AI 防御',
                        real_factor: '宏观因子',
                        analyst_memo: '核验备忘',
                      } as Record<string, string>
                    )[k]
                  }
                  　{start[k] || '空'} → {input[k] || '空'}
                </article>
              ))}
              <p>
                请复核常态盈利、资本开支、股本、负债、竞争优势及可能推翻投资假设的事实。只有最终列表中的标的参与因子护栏和通知。
              </p>
            </>
          )}
        </section>
        <section id="valuation" ref={result}>
          <div className="segments lab-tabs">
            {['估值结果', '模型对照', '敏感性'].map((x, i) => (
              <button
                key={x}
                aria-pressed={panel === i}
                onClick={() => {
                  setPanel(i)
                  if (result.current) result.current.scrollTop = 0
                }}
              >
                {x}
              </button>
            ))}
          </div>
          {panel === 1 ? (
            <Comparison
              d={d}
              p={plan}
              set={updatePlan}
              changes={change}
              price={Number(price)}
              jump={() => go(1)}
            />
          ) : v && active ? (
            panel === 2 ? (
              <Matrix d={d} t={active} price={Number(price)} />
            ) : (
              <Valuation v={v} original={original} />
            )
          ) : (
            <p>修正输入后继续试算</p>
          )}
          <button className="link lab-back" onClick={() => go(1)}>
            ↑ 返回模型与参数
          </button>
        </section>
      </div>
      <footer>
        <button className="link negative" disabled={busy} onClick={() => persist('remove')}>
          移出研究
        </button>
        {t.overrides_preset && (
          <button className="link" disabled={busy} onClick={() => persist('reset')}>
            恢复预置参数
          </button>
        )}
        {step > 0 && (
          <button disabled={busy} onClick={() => go(step - 1)}>
            上一步
          </button>
        )}
        {step < 2 && (
          <button disabled={busy || (step === 1 && !!error)} onClick={() => go(step + 1)}>
            {step === 0 ? '模型与参数' : '试算与确认'}
          </button>
        )}
        <button disabled={busy || !!error} onClick={() => persist('draft')}>
          {verified ? '退回候选' : '保存草稿'}
        </button>
        <button
          className="primary"
          disabled={busy || !!error || quote.historical || (!verified && !d.decision.ready)}
          onClick={() => persist('verified')}
        >
          {verified ? '保存研究' : d.decision.ready ? '纳入最终列表' : '暂不可纳入'}
        </button>
      </footer>
    </Modal>
  )
}
