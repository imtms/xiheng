import { useRef, useState } from 'react'
import type { Changes } from '../screener/calibration.js'
import { applyPlan, planFor, selected } from '../screener/lab.js'
import { modelNames as models, type Plan, type Target } from '../screener/model.js'
import { ModelControls, Comparison, Matrix, planEdits } from './model-lab.js'
import { gateNames, evaluate, type Evaluation } from '../screener/valuation.js'
import type { Detail } from '../screener/service.js'
import type { Monitor } from '../screener/portfolio.js'
import { api, errorText, num, pct, Modal, Preview, date, type Saved } from './common.js'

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
        <Gate v={v} />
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
          <span>安全边际</span>
          <b>{pct(v.mos_pct)}</b>
        </div>
        <div className="between">
          <span>永续 IRR</span>
          <b>
            {v.irr_bound}
            {pct(v.strict_perp_irr_pct)}
          </b>
        </div>
        <div className="between">
          <span>恒定倍数 10Y IRR</span>
          <b>{pct(v.fixed_mult_irr_pct)}</b>
        </div>
        <div className="between">
          <span>折现率 / 超额回报</span>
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
        调整前基准 {num(original.base_val)} · 永续 IRR {original.irr_bound}
        {pct(original.strict_perp_irr_pct)}
      </small>
      <p>
        Gate 1 参考价 {num(v.gate1_price)}　Gate 2 参考价 {num(v.gate2_price)}
      </p>
      <small>参考价仅考虑安全边际和永续 IRR。最终结论还受商业模式、AI 防御和十年回报约束。</small>
    </>
  )
}
export function Research({ detail: d, close, saved }: { detail: Detail; close: () => void; saved: Saved }) {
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
  const result = useRef<HTMLElement>(null)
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
  async function persist(status: 'draft' | 'verified' | 'remove') {
    if (busy) return
    const remove = status === 'remove'
    if (
      remove &&
      !confirm(
        t.overrides_preset ? '放弃自定义校准并恢复预置参数？' : '从私人研究中移除此标的？析衡原报告会保留。',
      )
    )
      return
    if (verified && status === 'draft' && !confirm('退回候选后会停止参与终审监控，继续吗？')) return
    if (status === 'verified' && !confirm('确认已核验财报、护城河与风险假设？将以真实行情保存，纳入终审监控。'))
      return
    setBusy(true)
    try {
      const result = await api<Monitor>('watchlist/' + (remove ? 'remove' : 'update'), {
        symbol: t.symbol,
        revision: d.revision,
        ...(remove ? {} : { changes: change, status, plan }),
      })
      saved(
        result,
        t.symbol +
          (remove
            ? t.overrides_preset
              ? ' 已恢复预置'
              : ' 已移出研究池'
            : status === 'verified'
              ? ' 已保存至终审阶梯'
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
          {t.symbol} · {t.name} <span className="badge">{verified ? '终审' : '候选'}</span>
        </>
      }
      close={dismiss}
    >
      <div id="steps" className="segments">
        {['1 研究依据', '2 模型与参数', '3 试算与确认'].map((x, i) => (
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
          {d.reportError && <p className="callout watch">{d.reportError}</p>}
          {quote.historical && (
            <p className="callout watch">历史价格 · {t.report_date}。请保存草稿并刷新行情后再转入终审。</p>
          )}
          {step === 0 ? (
            <>
              <div className="between">
                <h2>
                  {models[t.model_type]} · {businesses[t.business_type]}
                </h2>
                {report && <Preview symbol={report.listing.symbol} />}
              </div>
              <p>
                {t.real_factor} · AI 防御 {t.ai_wall} · {t.currency} {num(quote.price)}
              </p>
              {d.ah && (
                <p className="callout positive">
                  H 股折价 {pct(d.ah.h_discount_pct)} · 港股通平衡点 {pct(d.ah.connect_breakeven_disc_pct)} ·{' '}
                  {d.ah.connect_recommendation}
                </p>
              )}
              {d.sentinels
                .filter((s) => s.breached)
                .map((s) => (
                  <p key={s.sentinel_id} className="callout danger">
                    {s.priority} · {s.metric} 已触发，{s.action}
                  </p>
                ))}
              {t.analyst_memo && <p className="callout positive">{t.analyst_memo}</p>}
              {t.analysis_notes.length > 0 && (
                <ul>
                  {t.analysis_notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
              {t.forensic_summary && (
                <details>
                  <summary>
                    财报期末 {t.forensic_summary.report_end} · ROIC {t.forensic_summary.roic_pct ?? '—'}% · ROE{' '}
                    {t.forensic_summary.roe_pct ?? '—'}%
                  </summary>
                  {Object.entries(t.forensic_summary).map(([k, x]) => (
                    <div key={k} className="between">
                      <small>{k}</small>
                      {x ?? '—'}
                    </div>
                  ))}
                </details>
              )}
              {report && (
                <>
                  <h3>析衡报告 · {date(report.listing.analyzedAt)}</h3>
                  <p>
                    分析价 {num(report.listing.price)} · 严格 DCF 加权值 {num(report.listing.dcfExpectedValue)}{' '}
                    · 隐含 IRR {pct(report.listing.dcfImpliedIrr)}
                  </p>
                  {report.research.map((r, i) => (
                    <details key={i}>
                      <summary>{r.title}</summary>
                      <p>{r.conclusion}</p>
                      <p className="negative">{r.risk}</p>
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
              <h3>证伪哨兵 · {d.sentinels.length}</h3>
              {d.sentinels.map((s) => (
                <article key={s.sentinel_id}>
                  <b className={s.breached ? 'negative' : ''}>
                    {s.priority} · {s.metric} · {s.breached ? '已触发' : '正常'}
                  </b>
                  <p>
                    {s.current}
                    {s.unit}　触发条件 {ops[s.op]} {s.threshold}
                    {s.unit}
                  </p>
                  {s.action}
                </article>
              ))}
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
                请复核常态盈利、资本开支、股本、负债、竞争优势及可能推翻投资假设的事实。只有终审记录参与因子护栏和通知。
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
        {t.source === 'custom' && (
          <button className="link negative" disabled={busy} onClick={() => persist('remove')}>
            {t.overrides_preset ? '恢复预置' : '移出研究'}
          </button>
        )}
        {step > 0 && (
          <button disabled={busy} onClick={() => go(step - 1)}>
            上一步
          </button>
        )}
        {step < 2 ? (
          <button className="primary" disabled={busy || (step === 1 && !!error)} onClick={() => go(step + 1)}>
            {step === 0 ? '模型与参数' : '试算与确认'}
          </button>
        ) : (
          <>
            <button disabled={busy || !!error} onClick={() => persist('draft')}>
              {verified ? '退回候选' : '保存草稿'}
            </button>
            <button
              className="primary"
              disabled={busy || !!error || quote.historical}
              onClick={() => persist('verified')}
            >
              {verified ? '保存终审' : '转入终审'}
            </button>
          </>
        )}
      </footer>
    </Modal>
  )
}
export const ops = { lt: '<', lte: '≤', gt: '>', gte: '≥' }
