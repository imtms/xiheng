import { useState, type ReactNode } from 'react'
import { ArrowRight, RotateCcw, Settings2 } from 'lucide-react'
import { modelNames, type Plan, type Target, type Model } from '../screener/model.js'
import { fieldInfo, values, type Field, type Changes } from '../screener/calibration.js'
import {
  modelIds,
  planFor,
  recommended,
  selected,
  setup,
  sensitivity,
  suggestIndustry,
  templates,
  variant,
} from '../screener/lab.js'
import { evaluate, type Evaluation } from '../screener/valuation.js'
import type { Detail } from '../screener/service.js'
import { num, pct, errorText } from './common.js'

export type EditPlan = (plan: Plan) => void
type Props = { d: Detail; p: Plan; set: EditPlan; active?: Target }
const industryName = (id: Plan['industry']) => (id === 'original' ? '原始假设' : templates[id].name)
const selectionName = (s: Plan['selection']) => (s === 'auto' ? '自动推荐' : modelNames[s])
const probability: Field[] = ['bear_pct', 'base_pct', 'bull_pct']
const core: Record<Model, Field[]> = {
  fcff_dcf: ['base_wacc_pct', 'base_opm_pct', 'y1_growth_pct', 'capex_pct', 'non_op_net'],
  insurer_excess_return: ['base_wacc_pct', 'base_rote_pct', 'base_g1_pct', 'equity_b'],
  oe_anchor: ['base_wacc_pct', 'oe0_b', 'y1_growth_pct', 'drag_pct'],
}
export function planEdits(t: Target, p: Plan) {
  const old = planFor(t)
  const edits: string[] = []
  if (old.industry !== p.industry)
    edits.push('行业模板 · ' + industryName(old.industry) + ' → ' + industryName(p.industry))
  if (old.selection !== p.selection || selected(t, p) !== t.model_type)
    edits.push(
      '主模型 · ' +
        modelNames[t.model_type] +
        ' → ' +
        selectionName(p.selection) +
        '（' +
        modelNames[selected(t, p)] +
        '）',
    )
  for (const m of modelIds) {
    const from = old.inputs[m],
      to = p.inputs[m]
    for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (from[k] !== to[k])
        edits.push(
          modelNames[m] +
            ' · ' +
            fieldInfo(m, k as Field)[0] +
            '　' +
            (from[k] ?? '沿用') +
            ' → ' +
            (to[k] ?? '恢复来源值'),
        )
    }
  }
  return edits
}
export function ModelControls({ d, p, set, active, children }: Props & { children: ReactNode }) {
  const t = d.target,
    m = selected(t, p),
    rec = recommended(t, p),
    hint = suggestIndustry(t)
  const { original, source, template, required, defaults, notes } = setup(t, p, m, d.macro)
  const entered = p.inputs[m],
    computed = active ? values(active) : {}
  const currency = t.currency === 'HKD' && m === 'oe_anchor' ? 'CNY' : t.currency
  const keys = [...new Set<Field>([...required, ...core[m], ...(Object.keys(defaults) as Field[])])].filter(
    (k) => required.includes(k) || k in defaults,
  )
  const main = keys.filter((k) => core[m].includes(k) || required.includes(k))
  const advanced = keys.filter((k) => !main.includes(k) && !probability.includes(k))
  const get = (k: Field) => entered[k] ?? computed[k] ?? defaults[k]
  function change(k: Field, v?: number) {
    const next = { ...entered }
    if (v != null && k === 'ronic_pct') delete next.reinvest_pct
    if (v != null && k === 'reinvest_pct') delete next.ronic_pct
    if (v === undefined) delete next[k]
    else next[k] = v
    set({ ...p, inputs: { ...p.inputs, [m]: next } })
  }
  function render(k: Field) {
    const [name, min, max, precision] = fieldInfo(m, k)
    const label = name
    const manual = k in entered
    const base = original[k],
      value = get(k)
    const isDerived =
      !(k in template) &&
      !manual &&
      base != null &&
      value != null &&
      num(base, precision) !== num(value, precision)
    const tag = manual
      ? '人工修改'
      : k === 'ronic_pct' && 'reinvest_pct' in entered
        ? '再投资率反推'
        : isDerived
          ? '联动推导'
          : k in template
            ? '行业模板'
            : source[k]
    const suggestion =
      m === 'fcff_dcf' ? d.report?.suggestions?.[k as keyof NonNullable<typeof d.report.suggestions>] : null
    const invalid =
      manual &&
      (!Number.isFinite(value) || value! < min || value! > max || +value!.toFixed(precision) !== value)
    return (
      <div className="assumption" key={k}>
        <label>
          {label}
          <input
            type="number"
            step="any"
            min={Number.isFinite(min) ? min : undefined}
            max={Number.isFinite(max) ? max : undefined}
            aria-label={label}
            aria-invalid={invalid}
            inputMode="decimal"
            placeholder={required.includes(k) ? '必须补录' : undefined}
            value={value == null || !Number.isFinite(value) ? '' : manual ? value : num(value, precision)}
            onChange={(e) => change(k, e.target.value === '' ? NaN : Number(e.target.value))}
          />
        </label>
        <div className="origin">
          <small className={manual ? 'green' : ''}>
            {tag}
            {manual && defaults[k] != null ? ' · 原 ' + num(defaults[k], precision) : ''}
          </small>
          {manual && (
            <button className="icon" title="恢复来源值" aria-label={'恢复' + label} onClick={() => change(k)}>
              <RotateCcw size={13} />
            </button>
          )}
        </div>
        {suggestion != null && <small>析衡首年 {num(suggestion, precision)}</small>}
      </div>
    )
  }
  const total = probability.reduce((s, k) => s + (get(k) ?? 0), 0)
  return (
    <div className="lab-controls">
      <div className="fields lab-select">
        <label>
          行业模板
          <select
            value={p.industry}
            onChange={(e) => set({ ...p, industry: e.target.value as Plan['industry'], selection: 'auto' })}
          >
            <option value="original">原始假设</option>
            {Object.entries(templates).map(([k, v]) => (
              <option key={k} value={k}>
                {v.name}
                {k === hint ? ' · 建议' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          主估值模型
          <select
            value={p.selection}
            onChange={(e) => set({ ...p, selection: e.target.value as Plan['selection'] })}
          >
            <option value="auto">自动 · {modelNames[rec]}</option>
            {modelIds.map((k) => (
              <option key={k} value={k}>
                {modelNames[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="lab-context">
        <div className="between">
          <b>{modelNames[m]}</b>
          <small>
            {p.selection === 'auto' ? '自动推荐' : '手动选择'} · {currency} 十亿
          </small>
        </div>
        <p>
          {p.industry === 'original'
            ? '当前沿用原始模型假设。' +
              (hint !== 'original' ? '可参考「' + industryName(hint) + '」模板。' : '')
            : '模板建议用' + modelNames[rec] + '。仅替换该模型的默认假设，已有人工输入优先。'}
        </p>
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {p.industry !== 'original' && Object.keys(template).length > 0 && (
          <small>
            示例假设 ·{' '}
            {Object.entries(template)
              .map(([k, v]) => fieldInfo(m, k as Field)[0].replace(' (%)', '') + ' ' + v + '%')
              .join(' / ')}
          </small>
        )}
        {m === 'fcff_dcf' && (
          <div className="inline wrap">
            {typeof t.forensic_summary?.med_5y_opm_pct === 'number' &&
              get('base_opm_pct') != null &&
              Math.abs(t.forensic_summary.med_5y_opm_pct - get('base_opm_pct')!) >= 1.5 && (
                <button
                  type="button"
                  className="link"
                  onClick={() => change('base_opm_pct', Number(t.forensic_summary!.med_5y_opm_pct))}
                >
                  一键套用 5Y 中位利润率 ({t.forensic_summary.med_5y_opm_pct}%)
                </button>
              )}
            {d.report?.suggestions && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  const s = d.report!.suggestions!
                  set({
                    ...p,
                    inputs: {
                      ...p.inputs,
                      fcff_dcf: {
                        ...entered,
                        base_wacc_pct: s.base_wacc_pct,
                        base_opm_pct: s.base_opm_pct,
                        ...(s.y1_growth_pct != null ? { y1_growth_pct: s.y1_growth_pct } : {}),
                        capex_pct: s.capex_pct,
                      },
                    },
                  })
                }}
              >
                一键套用析衡首年假设
              </button>
            )}
          </div>
        )}
      </div>
      <div className="fields">{main.map(render)}</div>
      <details className="lab-expand" key={'advanced' + m}>
        <summary>
          <Settings2 />
          高级参数与终值
        </summary>
        <p>修改基准假设时，其他情景按原差异联动。金额按上方币种填写，股本按十亿股填写。</p>
        <div className="fields">
          {advanced.map(render)}
          {m === 'fcff_dcf' && (
            <small className="wide">
              永续增长率 = 增量 ROIC × 再投资率。修改后两项中的任一项，系统会反推另一项。
            </small>
          )}
        </div>
      </details>
      <details className="lab-expand">
        <summary>
          三情景权重{' '}
          <span className={Math.abs(total - 100) < 1e-7 ? 'green' : 'negative'}>合计 {num(total)}%</span>
        </summary>
        <div className="fields weights">{probability.map(render)}</div>
        <small>仅改变概率加权价值，隐含折现率采用基准现金流反推。</small>
      </details>
      <details className="lab-expand">
        <summary>参数来源与原值</summary>
        <p>「原值」为首次启用控制台时保留的建模输入。历史调整无法追溯的部分单独标明。</p>
        {keys.map((k) => (
          <article key={k} className="trace">
            <span>
              {fieldInfo(m, k)[0]}
              <small>{source[k]}</small>
            </span>
            <b>
              {num(original[k], fieldInfo(m, k)[3])} → {num(get(k), fieldInfo(m, k)[3])}
            </b>
          </article>
        ))}
        {t.financial_source && t.forensic_summary && (
          <>
            <h3>
              {t.financial_source} 财报 · {t.forensic_summary.report_end}
            </h3>
            {Object.entries({
              revenue_b: '收入',
              equity_b: '净资产',
              ni_b: '净利润',
              diluted_shares_b: '稀释股本',
              cash_b: '现金',
              debt_b: '债务',
            }).map(([k, name]) => (
              <div className="between" key={k}>
                <small>{name} (B)</small>
                {t.forensic_summary?.[k] ?? '—'}
              </div>
            ))}
          </>
        )}
      </details>
      {Object.keys(entered).length > 0 && (
        <button className="link" onClick={() => set({ ...p, inputs: { ...p.inputs, [m]: {} } })}>
          <RotateCcw />
          清除当前模型的人工参数
        </button>
      )}
      {children}
    </div>
  )
}

export function Comparison({
  d,
  p,
  set,
  changes,
  price,
  jump,
}: Props & { changes: Changes; price: number; jump: (m: Model) => void }) {
  const active = selected(d.target, p)
  return (
    <>
      <div className="between">
        <h2>模型对照</h2>
        <small>
          {d.target.currency} {num(price)}
        </small>
      </div>
      <p>各模型采用同一价格和日期，只有主模型参与排名。切换后保留其他模型的假设。</p>
      {modelIds.map((m) => {
        let v: Evaluation | undefined,
          error = ''
        try {
          v = evaluate(variant(d.target, p, m, d.macro, changes), price, d.macro, d.date)
        } catch (e) {
          error = errorText(e)
        }
        return (
          <div className={'compare-card ' + (m === active ? 'current' : '')} key={m}>
            <div className="between">
              <b>{modelNames[m]}</b>
              {m === active ? (
                <span className="badge positive">主模型</span>
              ) : (
                <button
                  className="link"
                  onClick={() => {
                    set({ ...p, selection: m })
                    jump(m)
                  }}
                >
                  {v ? '设为主模型' : '补录假设'}
                  <ArrowRight />
                </button>
              )}
            </div>
            {v ? (
              <>
                <div className="compare-values">
                  <div>
                    <small>基准价值</small>
                    <strong>{num(v.base_val)}</strong>
                  </div>
                  <div>
                    <small>安全边际</small>
                    <strong>{pct(v.mos_pct)}</strong>
                  </div>
                  <div>
                    <small>基准隐含折现率</small>
                    <strong>
                      {v.irr_bound}
                      {pct(v.strict_perp_irr_pct)}
                    </strong>
                  </div>
                </div>
                <small>
                  加权 {num(v.pw_val)} · 固定倍数回报简式 {pct(v.fixed_mult_irr_pct)}
                </small>
                {m !== (d.target.lab?.origin.model_type ?? d.target.model_type) && (
                  <p>跨模型试算 · 请核对可比性及现金流口径</p>
                )}
              </>
            ) : (
              <p className="negative">{error}</p>
            )}
          </div>
        )
      })}
    </>
  )
}

export function Matrix({ d, t, price }: { d: Detail; t: Target; price: number }) {
  const [operating, setOperating] = useState(false),
    [index, setIndex] = useState(12)
  const { rows, columns, driver } = sensitivity(t, price, d.macro, d.date, operating)
  const focus = rows[Math.floor(index / 5)].cells[index % 5]
  const rate = t.model_type === 'fcff_dcf' ? 'WACC' : 'Ke'
  return (
    <div className="sensitivity">
      <div className="between">
        <h2>敏感性分析</h2>
        <small>每股价值 · {t.currency}</small>
      </div>
      <div className="segments">
        {[false, true].map((x) => (
          <button
            key={String(x)}
            aria-pressed={x === operating}
            onClick={() => {
              setOperating(x)
              setIndex(12)
            }}
          >
            {x ? '经营假设' : '永续增速'}
          </button>
        ))}
      </div>
      <p>
        纵轴 {rate} · 横轴 {fieldInfo(t.model_type, driver)[0]}
      </p>
      <div className="heat">
        <small>{rate}</small>
        {columns.map((c) => (
          <small key={c}>{num(c)}</small>
        ))}
        {rows.map(({ rate, cells }, i) => (
          <div className="heat-row" key={i}>
            <small>{num(rate)}</small>
            {cells.map((v, j) => {
              const id = i * 5 + j
              return (
                <button
                  key={id}
                  title={v ? '安全边际 ' + pct(v.mos_pct) : '超出模型有效范围'}
                  className={id === 12 ? 'central' : ''}
                  aria-pressed={id === index}
                  disabled={!v}
                  onClick={() => setIndex(id)}
                  style={
                    v
                      ? {
                          background:
                            'color-mix(in srgb, var(' +
                            (v.mos_pct >= 0 ? '--bar' : '--red') +
                            ') ' +
                            Math.min(32, 6 + Math.abs(v.mos_pct) * 0.45) +
                            '%,var(--paper))',
                        }
                      : undefined
                  }
                >
                  {v ? num(v.base_val, 1) : '—'}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <small>中心为当前假设。绿色表示正安全边际，红色表示负值。横线表示假设无效。</small>
      {focus && (
        <div className="results">
          <div className="between">
            <span>
              {rate} / {operating ? '经营假设' : '永续增长率'}
            </span>
            <b>
              {pct(rows[Math.floor(index / 5)].rate)} / {pct(columns[index % 5])}
            </b>
          </div>
          <div className="between">
            <span>基准价值</span>
            <b>{num(focus.base_val)}</b>
          </div>
          <div className="between">
            <span>安全边际</span>
            <b>{pct(focus.mos_pct)}</b>
          </div>
          <div className="between">
            <span>基准隐含折现率</span>
            <b>
              {focus.irr_bound}
              {pct(focus.strict_perp_irr_pct)}
            </b>
          </div>
        </div>
      )}
      <p>点选仅查看试算。隐含折现率由价格和现金流反推，单改折现率通常只影响估值。</p>
    </div>
  )
}
