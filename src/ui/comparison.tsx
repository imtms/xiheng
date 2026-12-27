import { gateNames } from '../screener/valuation.js'
import type { Sources } from '../screener/service.js'
import { modelNames, symbolKey } from '../screener/model.js'
import {
  Modal,
  Preview,
  date,
  priceDay,
  num,
  pct,
  convertible,
  type Add,
  type Col,
  type Open,
} from './common.js'

type Figures = {
  price?: number | null
  currency?: string
  base_val?: number | null
  pw_val?: number | null
  mos_pct?: number | null
  strict_perp_irr_pct?: number | null
  irr_bound?: string
}
const irr = (r: Figures) =>
  r.strict_perp_irr_pct == null ? '—' : (r.irr_bound || '') + pct(r.strict_perp_irr_pct)
const money = (r: Figures) => (r.price == null ? '—' : (r.currency || '') + ' ' + num(r.price))
export function figureColumns<T extends Figures>(asOf: (r: T) => string | undefined): Col<T>[] {
  return [
    [
      '股价',
      (r) => (
        <>
          {money(r)}
          <small className="company">{asOf(r) || '日期未知'}</small>
        </>
      ),
      (r) => r.price,
    ],
    ['基准估值', (r) => num(r.base_val), (r) => r.base_val],
    ['加权估值', (r) => num(r.pw_val), (r) => r.pw_val],
    [
      '基准安全边际',
      (r) => <span className={(r.mos_pct ?? 0) > 0 ? 'green' : ''}>{pct(r.mos_pct)}</span>,
      (r) => r.mos_pct,
    ],
    [
      '基准隐含折现率',
      (r) => (
        <b className={(r.strict_perp_irr_pct ?? 0) > 10 && r.irr_bound !== '≤' ? 'green' : ''}>{irr(r)}</b>
      ),
      (r) => r.strict_perp_irr_pct,
    ],
  ]
}
export function Evidence({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g).map((part, i) => {
        const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part)
        return link ? (
          <a className="citation" href={link[2]} key={i} target="_blank" rel="noreferrer">
            {link[1]}
          </a>
        ) : (
          part
        )
      })}
    </>
  )
}
export function Comparison({ data }: { data: Sources }) {
  const { work, scan, report } = data
  const a = report?.listing,
    s = scan?.row
  const models = { ...modelNames, fcff_dcf: 'FCFF DCF' }
  type Params = {
    base_wacc_pct?: number
    terminal_g_pct?: number
    base_opm_pct?: number
    y1_growth_pct?: number | null
    capex_pct?: number
  }
  const items: {
    title: string
    model: string
    asOf?: string
    period?: string
    quote?: string
    r: Figures
    params?: Params
  }[] = []
  if (work)
    items.push({
      title: work.review_status === 'verified' ? '最终列表' : '候选研究',
      model: models[work.model_type],
      asOf: work.valuation_date,
      period: String(work.financialDate || ''),
      quote: priceDay(work.priceDate),
      r: work,
      params: work.assumptions,
    })
  if (a)
    items.push({
      title: 'AI 报告',
      model: a.pw_val != null ? '严格 DCF' : '无严格 DCF',
      asOf: a.valuationDate,
      period: a.financialDate || undefined,
      quote: priceDay(a.priceDate),
      r: a,
      params: report?.suggestions ?? undefined,
    })
  if (s)
    items.push({
      title: '市场扫描',
      model: s.model_type ? models[s.model_type] : s.passed ? '待补数据' : '未通过',
      asOf: s.valuation_date,
      period: s.report_end,
      quote: priceDay(scan?.at),
      r: s,
      params: scan?.assumptions,
    })
  const axes: [string, (item: (typeof items)[number]) => string][] = [
    ['估值模型', (i) => i.model],
    ['估值基准期末', (i) => i.period || '—'],
    ['估值日', (i) => i.asOf || '—'],
    ['价格日期', (i) => i.quote || '—'],
    ['股价', (i) => money(i.r)],
    ['基准估值', (i) => num(i.r.base_val)],
    ['加权估值', (i) => num(i.r.pw_val)],
    ['基准安全边际', (i) => pct(i.r.mos_pct)],
    ['基准隐含折现率', (i) => irr(i.r)],
  ]
  if (!items.length) return <p className="muted">尚无可对照的报告、扫描或工作台估值。</p>
  const assumptions: [string, (item: (typeof items)[number]) => string][] = [
    [
      '折现率',
      (i) =>
        i.params
          ? (i.model === models.fcff_dcf || i.model === '严格 DCF' ? 'WACC ' : 'Ke ') +
            pct(i.params.base_wacc_pct)
          : '—',
    ],
    ['永续增速', (i) => pct(i.params?.terminal_g_pct)],
    ['营收增速', (i) => (i.model === models.oe_anchor ? '—' : pct(i.params?.y1_growth_pct))],
    ['EBIT 率', (i) => pct(i.params?.base_opm_pct)],
    ['资本支出率', (i) => pct(i.params?.capex_pct)],
  ]
  const grid = { gridTemplateColumns: 'minmax(70px,1fr) repeat(' + items.length + ',minmax(0,1fr))' }
  const dates = new Set(items.map((i) => i.asOf).filter(Boolean))
  return (
    <>
      <div className="compare-grid" style={grid}>
        <div>
          <b>每股</b>
          {items.map((i) => (
            <b key={i.title}>{i.title}</b>
          ))}
        </div>
        {axes.map(([label, read]) => (
          <div key={label}>
            <span>{label}</span>
            {items.map((i) => (
              <span key={i.title}>{read(i)}</span>
            ))}
          </div>
        ))}
      </div>
      {work?.checked_at && (
        <p className="muted">
          公开财报期末 {work.financial_period} · 最近检查 {work.checked_at} · 估值基准单独维护
        </p>
      )}
      {items.some((i) => i.params) && (
        <details>
          <summary>对照基准假设</summary>
          <div className="compare-grid" style={grid}>
            <div>
              <b>参数</b>
              {items.map((i) => (
                <b key={i.title}>{i.title}</b>
              ))}
            </div>
            {assumptions.map(([label, read]) => (
              <div key={label}>
                <span>{label}</span>
                {items.map((i) => (
                  <span key={i.title}>{read(i)}</span>
                ))}
              </div>
            ))}
          </div>
          <small>营收增速、EBIT 率和资本支出占营收比例取 FCFF 预测首年。空项表示不适用或缺少数据。</small>
        </details>
      )}
      <p className="muted">
        安全边际统一按 1 − 股价 / 基准估值。加权估值使用各自的情景概率。用现价和基准现金流反推隐含折现率。FCFF 对应 WACC，权益模型对应股权成本。行情与扫描的价格日期为采集日。
      </p>
      {dates.size > 1 && <p className="callout watch">估值日期不同。对照时请同时核对股价、财报期和假设。</p>}
      {a && (
        <p>
          AI 报告 · {a.status || '研究快照'} · {date(a.analyzedAt)}
          {a.expectedValue != null && (
            <>
              {' '}
              · {a.holdingYears ? a.holdingYears + ' 年' : ''}情景目标价 {a.currency} {num(a.expectedValue)}
            </>
          )}
          {a.weightedMos != null && <> · 原报告加权安全边际 {num(a.weightedMos, 1) + '%'}</>}
          {a.issue && ' · ' + a.issue}
        </p>
      )}
      {scan && s && (
        <>
          <p>
            市场扫描 · {s.passed ? s.draft_verdict || '初筛通过' : '未通过'}
            {scan.rebuilt ? ' · 旧快照补算' + (scan.currentMacro ? '（当前宏观参数）' : '') : ''}
            {s.valuation_error && ' · ' + s.valuation_error}
          </p>
          {s.prior && (
            <details>
              <summary>补算前的扫描记录</summary>
              <p>
                基准 {num(s.prior.base_val)} · 加权 {num(s.prior.pw_val)} · 安全边际 {pct(s.prior.mos_pct)} ·
                隐含折现率 {irr(s.prior)}
              </p>
            </details>
          )}
          {s.warnings.length + s.fail_reasons.length > 0 && (
            <details>
              <summary>
                财务核查 · {s.fail_reasons.length} 项未通过，{s.warnings.length} 项预警
              </summary>
              {[...s.fail_reasons, ...s.warnings].map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </details>
          )}
        </>
      )}
      {work && (
        <p>
          工作台模型试算 · {work.draft_verdict || gateNames[work.gate_status]} ·{' '}
          {work.edited ? '人工保存 · ' : ''}
          {work.evidence_tier === 'audited_preset'
            ? '预置研究'
            : work.evidence_tier === 'xiheng_report'
              ? '报告导入'
              : work.scanAt
                ? '扫描导入'
                : work.evidence_tier === 'legacy'
                  ? '历史研究'
                  : '财报建模'}
          {work.from_published ? ' · 沿用原日估值' : ' · 按工作台参数重算'}
          {work.historical ? ' · 历史价' : ''}
        </p>
      )}
      {report?.thesis && (
        <p>
          <Evidence text={report.thesis} />
        </p>
      )}
      {!!report?.kpis.length && (
        <details>
          <summary>报告观察指标 · {report.kpis.length}</summary>
          {report.kpis.map((k, i) => (
            <p key={i}>
              <b>
                {k.priority} · {k.name}
              </b>
              　{Number.isFinite(k.current) ? k.current + (k.unit || '') : '—'} ·{' '}
              {k.trigger === 'below' ? '低于' : k.trigger === 'above' ? '高于' : '阈值'} {k.threshold}
              {k.unit}
              <br />
              <Evidence text={k.hypothesis || ''} />
            </p>
          ))}
        </details>
      )}
    </>
  )
}
export function CompareDialog({
  data,
  close,
  existing,
  add,
  open,
  busy,
}: {
  data: Sources
  close: () => void
  existing: Set<string>
  add: Add
  open: Open
  busy: boolean
}) {
  const { symbol, scan, report } = data,
    a = report?.listing
  return (
    <Modal id="compare-dialog" title={<>{symbol} · 来源对照</>} close={close}>
      <section>
        <h3>{a?.name || scan?.row.name || data.work?.name}</h3>
        {data.reportError && <p className="negative">{data.reportError}</p>}
        <Comparison data={data} />
      </section>
      <footer>
        {a && <Preview symbol={a.symbol} />}
        {existing.has(symbolKey(symbol)) ? (
          <button
            disabled={busy}
            className="primary"
            onClick={() => {
              close()
              open(symbol)
            }}
          >
            打开研究
          </button>
        ) : (
          <>
            {scan?.row.passed && !scan.row.valuation_error && (
              <button
                disabled={busy}
                onClick={() => {
                  close()
                  add(symbol, 'scan')
                }}
              >
                按扫描建模
              </button>
            )}
            {a && convertible(a) && (
              <button
                disabled={busy}
                className="primary"
                onClick={() => {
                  close()
                  add(symbol, 'report')
                }}
              >
                按报告建模
              </button>
            )}
          </>
        )}
      </footer>
    </Modal>
  )
}
const fieldLabels: Record<string, string> = {
  report_end: '财报期末',
  checked_at: '最近检查',
  reported_opm_pct: '当期营业利润率',
  revenue_b: '收入',
  equity_b: '净资产',
  goodwill_b: '商誉',
  goodwill_to_equity_pct: '商誉 / 净资产',
  ni_b: '净利润',
  diluted_shares_b: '稀释股本',
  cash_b: '现金',
  debt_b: '债务',
  fcf_ex_sbc_b: '调整后自由现金流',
  ebit_margin_pct: '近十二个月 EBIT 率',
  med_5y_opm_pct: '五年 EBIT 率中位数',
  mkt_cap_b: '建模市值',
  roic_pct: 'ROIC',
  roe_pct: 'ROE',
  pe: '建模 PE',
  fcf_ex_sbc_yield_pct: '自由现金流收益率',
  fcf_to_ni_pct: 'FCF / 净利润',
  int_cov: '利息覆盖倍数',
  pos_ni_years: '盈利年数',
  ev_ebit: 'EV / EBIT',
  nd_ebitda: '净债 / EBITDA',
  sbc_pct: '股权激励 / 营收',
  bps: '每股净资产',
  pb: '建模 PB',
}
export function Fact({
  field,
  value,
  currency,
}: {
  field: string
  value: number | string | null
  currency: string
}) {
  const unit = field.endsWith('_pct')
    ? '%'
    : field === 'diluted_shares_b'
      ? ' 十亿股'
      : field.endsWith('_b')
        ? ' 十亿 ' + currency
        : field === 'bps'
          ? ' ' + currency
          : field === 'pos_ni_years'
            ? ' 年'
            : '×'
  return (
    <div className="between">
      <small>{fieldLabels[field] || field}</small>
      {typeof value === 'number'
        ? num(value, field === 'pos_ni_years' ? 0 : field.endsWith('_b') ? 3 : 2) + unit
        : (value ?? '—')}
    </div>
  )
}
