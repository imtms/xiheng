import { useState, useEffect } from 'react'
import { isReviewDue } from '../lib/review.js'
import { symbolKey, policy } from '../screener/model.js'
import { figureColumns, Evidence } from './comparison.js'
import type { Scan, ScanRow } from '../screener/market.js'
import {
  api,
  queueAnalysis,
  convertible,
  date,
  priceDay,
  errorText,
  num,
  pct,
  Preview,
  Stock,
  Table,
  type Listing,
  type Col,
  type Open,
  type Add,
  type Admin,
} from './common.js'

import type { Monitor } from '../screener/portfolio.js'
function scanWarnings(row: ScanRow) {
  return [...new Set([...row.warnings, ...(row.overfit_warnings || [])])]
}

export type Actions = {
  launch: (s: string) => void
  queue: { known: Set<string>; add: typeof queueAnalysis }
  compare: Open
  revision?: number
  existing: Set<string>
  removed: Set<string>
  open: Open
  add: Add
  busy: boolean
  onMonitor?: (next: Monitor, msg: string) => void
}
type Job = { running: boolean; done: number; total: number; error: string }
export function Scanner({ launch, queue, existing, open, add, busy, onMonitor, compare, revision }: Actions) {
  const [dismissed, setDismissed] = useState(false)
  const [hidden, setHidden] = useState(0)
  const [extended, setExtended] = useState(false)
  const [scan, setScan] = useState<Scan | null>(null),
    [job, setJob] = useState<Job>(),
    [error, setError] = useState(''),
    [waiting, setWaiting] = useState(false),
    [ratingMsg, setRatingMsg] = useState(''),
    [queueMsg, setQueueMsg] = useState('')
  async function load() {
    const data = await api<{ scan: Scan | null; job: Job; dismissed: number }>(
      'scan' + (dismissed ? '?dismissed=1' : ''),
    )
    setScan(data.scan)
    setHidden(data.dismissed)
    if (dismissed && !data.dismissed) setDismissed(false)
    setJob(data.job)
    setError('')
  }
  async function changeList(rs: ScanRow[]) {
    const next = await api<Monitor>('scan/batch', {
      at: scan?.generated_at,
      revision,
      symbols: rs.map((r) => r.symbol),
      restore: dismissed,
    })
    const msg = (dismissed ? '已恢复 ' : '已移出本次扫描 ') + rs.length + ' 只'
    onMonitor?.(next, msg)
    await load()
    return msg
  }
  async function importRows(rs: ScanRow[]) {
    const result = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', {
      at: scan?.generated_at,
      revision,
      symbols: rs.map((r) => r.symbol),
    })
    const msg =
      '已加入候选 ' + result.added.length + ' 只，未带入 ' + (rs.length - result.added.length) + ' 只'
    onMonitor?.(result.monitor, msg)
    return msg
  }
  async function batchImport() {
    setQueueMsg('正在批量导入低估候选…')
    try {
      const res = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', {
        limit: 5,
        at: scan?.generated_at,
        revision,
      })
      if (res.added.length) {
        onMonitor?.(res.monitor, `已一键导入 ${res.added.length} 只低估候选：${res.added.join('、')}`)
        setQueueMsg(`已一键导入 ${res.added.length} 只：${res.added.join('、')}`)
      } else {
        setQueueMsg('本次扫描暂无新的「初估值得精算」未入池标的')
      }
    } catch (e) {
      setQueueMsg(errorText(e))
    }
  }
  async function importCsv(file: File | null) {
    if (!file) return
    setRatingMsg('正在导入外部评级…')
    try {
      const csv = await file.text()
      const res = await api<{ imported: number; total: number; matched_targets: string[] }>(
        'ratings/import',
        {
          csv,
          source: 'Morningstar',
        },
      )
      await load()
      onMonitor?.(await api<Monitor>('monitor'), '外部评级已同步')
      setRatingMsg(
        `已导入 ${res.imported} 条（累计 ${res.total} 条，命中工作台标的 ${res.matched_targets.length} 只）。已同步至扫描和研究。`,
      )
    } catch (e) {
      setRatingMsg(errorText(e))
    }
  }
  useEffect(() => {
    load().catch((e) => setError(errorText(e)))
  }, [dismissed])
  useEffect(() => {
    if (!job?.running) return
    const timer = setInterval(async () => {
      try {
        const next = await api<Job>('scan/status')
        if (next.running) setJob(next)
        else await load()
      } catch (e) {
        setError(errorText(e))
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [job?.running])
  const stats = scan?.stats
  return (
    <>
      <div className="card padded">
        <form
          id="scan-form"
          className="inline"
          onSubmit={async (e) => {
            e.preventDefault()
            setWaiting(true)
            setError('')
            const p = new FormData(e.currentTarget)
            try {
              setJob(
                await api<Job>('scan/run', {
                  market: p.get('market'),
                  workers: Number(p.get('workers')),
                  limit: Number(p.get('limit')),
                  refresh: p.has('refresh'),
                  strict: p.has('strict'),
                }),
              )
            } catch (e) {
              setError(errorText(e))
            } finally {
              setWaiting(false)
            }
          }}
        >
          <label>
            指数范围
            <select name="market">
              <option value="ALL">美股与 A 股（含中盘）</option>
              <option value="US">标普 500 / 纳指 100 / 标普 400</option>
              <option value="CN">沪深 300 / 中证 A500 / 中证 500</option>
            </select>
          </label>
          <label>
            每市场上限 · 0 为全部
            <input type="number" name="limit" required min="0" max="2000" defaultValue="0" />
          </label>
          <label>
            并发数
            <input name="workers" type="number" min="1" max="8" required defaultValue="6" />
          </label>
          <label className="inline">
            <input type="checkbox" name="strict" defaultChecked />
            严格法证硬否决
          </label>
          <label className="inline">
            <input type="checkbox" name="refresh" />
            更新指数与财报缓存
          </label>
          <button className="primary" disabled={waiting || job?.running || !job}>
            {job?.running ? '扫描中 ' + job.done + ' / ' + (job.total || '…') : '启动财务扫描'}
          </button>
        </form>
        {(error || job?.error) && (
          <p role="alert" className="negative">
            {error || job?.error}
          </p>
        )}
        <small>
          可选发现渠道 · SEC 与东方财富。选中标的可送析衡 AI，也可先保存初估。扫描结果不直接进入最终列表。
        </small>
        <details>
          <summary>导入外部评级 CSV</summary>
          <small>支持 Morningstar 星级、护城河和公允价值。</small>
          <div className="inline">
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="导入 Morningstar CSV"
              onChange={(e) => importCsv(e.target.files?.[0] || null)}
            />
          </div>
          {ratingMsg && <p className="callout watch">{ratingMsg}</p>}
        </details>
        {queueMsg && <p className="callout positive">{queueMsg}</p>}
        {stats && (
          <div className="between wrap">
            <p>
              原始扫描统计 {scan?.generated_at} ·{' '}
              {scan?.version === policy.version ? '策略 ' + scan.version : '历史策略，仅供对照，请重新扫描'}
              {scan?.passed.some((r) => r.rebuilt)
                ? ' · 旧快照补算' + (!scan.macro ? '（当前宏观参数）' : '')
                : ''}{' '}
              · {dismissed ? '当前仅显示本次已移出的结果' : '点击标的对照来源'}（
              {scan?.strict === false ? '宽松预警' : '严格硬否决'}）　指数池{' '}
              {Object.values(stats.universe_counts).reduce((a, b) => a + b, 0)}　计划{' '}
              {stats.scanned_target_count}
              {stats.skipped_by_cap_count ? ` · 市值跳过 ${stats.skipped_by_cap_count}` : ''} · 取得财报{' '}
              {stats.fetched_financials_count}　通过 {stats.passed_count}　未通过 {stats.rejected_count}
            </p>
            {!!hidden && (
              <button
                aria-pressed={dismissed}
                onClick={() => {
                  setScan(null)
                  setDismissed(!dismissed)
                }}
              >
                {dismissed ? '返回扫描结果' : '已移出 · ' + hidden}
              </button>
            )}
            {!dismissed && scan?.version === policy.version && !!scan.passed.length && (
              <button
                className="primary"
                disabled={busy || job?.running || revision == null}
                onClick={batchImport}
              >
                前 5 只仅做初估
              </button>
            )}
          </div>
        )}
      </div>
      {scan && (
        <Table
          open={dismissed ? undefined : compare}
          key={scan.generated_at + String(dismissed)}
          id="scanner-table"
          scope={revision}
          batches={
            job?.running || revision == null
              ? undefined
              : dismissed
                ? [{ label: '恢复到本次扫描', run: changeList }]
                : [
                    {
                      label: '加入候选',
                      can: (r) =>
                        scan.version === policy.version &&
                        r.passed &&
                        !r.valuation_error &&
                        !existing.has(symbolKey(r.symbol)),
                      confirm: (rs) =>
                        '将 ' + rs.length + ' 只通过初筛的标的加入候选？已移出研究的标的将重新加入。',
                      run: importRows,
                    },
                    {
                      label: '加入待分析',
                      can: (r) => r.passed && !queue.known.has(symbolKey(r.symbol)),
                      run: queue.add,
                    },
                    {
                      label: '移出本次扫描',
                      danger: true,
                      confirm: (rs) =>
                        '移出本次扫描中的 ' +
                        rs.length +
                        ' 只？可从已移出列表恢复，不影响已有研究或下次扫描。',
                      run: changeList,
                    },
                  ]
          }
          extra={
            <button aria-pressed={extended} onClick={() => setExtended(!extended)}>
              {extended ? '收起' : '更多指标与筛选'}
            </button>
          }
          onReset={() => setExtended(false)}
          rows={[...scan.passed, ...scan.rejected]}
          filters={{
            已通过: (r) => r.passed,
            未通过: (r) => !r.passed,
          }}
          moreFilters={{
            show: extended,
            options: {
              初估值得精算: (r) => r.passed && r.draft_verdict === '初估值得精算',
              '安全边际 > 0%': (r) => r.passed && (r.mos_pct ?? -100) > 0,
              存在预警: (r) => scanWarnings(r).length > 0,
              资料待核: (r) => !!r.data_gaps?.length,
            },
          }}
          defaultFilter={dismissed ? '' : '已通过'}
          columns={[
            ['标的', (r) => <Stock item={r} open={dismissed ? undefined : compare} />, (r) => r.symbol],
            [
              '初筛',
              (r) => (
                <span className={'badge ' + (r.passed ? 'positive' : 'danger')}>
                  {r.passed ? '已通过' : '未通过'}
                </span>
              ),
              (r) => Number(r.passed),
            ],
            ...figureColumns<ScanRow>(() => priceDay(scan.generated_at)),
            ...(extended
              ? ([
                  ['初估结论', (r) => r.draft_verdict || '—', (r) => r.draft_verdict],
                  [
                    '零增长情景',
                    (r) =>
                      r.zero_growth_val != null
                        ? `${num(r.zero_growth_val)} (${pct(r.zero_growth_mos_pct)})`
                        : '—',
                    (r) => r.zero_growth_mos_pct,
                  ],
                  [
                    '隐含 10Y 增速',
                    (r) => (r.implied_rev_bound || '') + pct(r.implied_10y_rev_cagr_pct),
                    (r) => r.implied_10y_rev_cagr_pct,
                  ],
                  ['优先分', (r) => <b>{r.triage_score}</b>, (r) => r.triage_score],
                  ['PE', (r) => num(r.pe), (r) => r.pe],
                  ['ROIC', (r) => pct(r.roic_pct), (r) => r.roic_pct],
                  ['FCF 收益率', (r) => pct(r.fcf_ex_sbc_yield_pct), (r) => r.fcf_ex_sbc_yield_pct],
                  [
                    '外部 / A-H',
                    (r) => (
                      <div className="inline">
                        {r.external_rating && (
                          <span>
                            {r.external_rating.star_rating ? r.external_rating.star_rating + '★' : ''}
                            {r.external_rating.moat ? ' ' + r.external_rating.moat : ''}
                          </span>
                        )}
                        {r.ah_pair_code && <span>{r.ah_pair_code}</span>}
                        {!r.external_rating && !r.ah_pair_code && '—'}
                      </div>
                    ),
                  ],
                ] as Col<ScanRow>[])
              : []),
            [
              '财务核查',
              (r) => (
                <details>
                  <summary className={r.passed && !r.valuation_error ? '' : 'negative'}>
                    {r.valuation_error
                      ? '估值异常'
                      : r.fail_reasons.length
                        ? r.fail_reasons.length + ' 项未通过'
                        : scanWarnings(r).length
                          ? scanWarnings(r).length + ' 项预警'
                          : '查看依据'}
                  </summary>
                  {r.valuation_error && <p>{r.valuation_error}</p>}
                  {r.report_end} · {r.indices.join(' / ')}
                  {r.fail_reasons.map((s, i) => (
                    <p className="negative" key={i}>
                      未通过 · {s}
                    </p>
                  ))}
                  {scanWarnings(r).map((s) => (
                    <p key={s}>复核 · {s}</p>
                  ))}
                  {(r.data_notes || []).map((s) => (
                    <p key={s}>提示 · {s}</p>
                  ))}
                  {r.income_tag && (
                    <p>
                      {r.income_tag} · {r.statement_currency} · 利润 {r.income_period} · 经营现金流{' '}
                      {r.cfo_period || '—'} · 披露 {r.filing_date || '—'}
                    </p>
                  )}
                  {!r.is_financial && !r.quick_only && (
                    <p>
                      TTM 营收同比 {pct(r.recent_rev_yoy_pct)} · 利润率变化 {num(r.opm_trend_pp)} 个百分点 ·
                      累计现金转化 {pct(r.cum_fcf_to_ni_pct)}（{r.fcf_years ?? '—'} 年） · 分配{' '}
                      {pct(r.shareholder_payout_pct)}（{r.payout_basis || '口径未记录'}）
                    </p>
                  )}
                  {r.stress && (
                    <p>
                      每股压力估值（相对基准变化） · 经营下行 {num(r.stress.operating.value)}（
                      {num(r.stress.operating.delta)}） · 扩产 {num(r.stress.investment.value)}（
                      {num(r.stress.investment.delta)}） · 前瞻盈利 {num(r.stress.forward.value)}（
                      {num(r.stress.forward.delta)}） · 联合 {num(r.stress.combined.value)}（
                      {num(r.stress.combined.delta)}）
                    </p>
                  )}
                  {r.holder_irr_pct != null && (
                    <p>
                      十年股东现金流情景 IRR {pct(r.holder_irr_pct)} · 退出倍数不变，留存现金期末按{' '}
                      {pct(policy.stage1_forensic_rules.retained_fcf_haircut * 100)} 回收
                    </p>
                  )}
                </details>
              ),
            ],
            [
              '',
              (r) => (
                <div className="inline end">
                  {dismissed ? (
                    <button
                      disabled={!!job?.running}
                      onClick={() => changeList([r]).catch((e) => setQueueMsg(errorText(e)))}
                    >
                      恢复
                    </button>
                  ) : existing.has(symbolKey(r.symbol)) ? (
                    <button className="link" onClick={() => open(r.symbol)}>
                      打开研究
                    </button>
                  ) : r.passed && !r.valuation_error && scan.version === policy.version ? (
                    <button disabled={busy} onClick={() => add(r.symbol, 'scan')}>
                      仅做初估
                    </button>
                  ) : (
                    '—'
                  )}
                  {!dismissed && (
                    <button className="primary" disabled={busy} onClick={() => launch(r.symbol)}>
                      {queue.known.has(symbolKey(r.symbol)) ? '分析选项' : '发起分析'}
                    </button>
                  )}
                </div>
              ),
            ],
          ]}
        />
      )}
    </>
  )
}
type Task = Admin['targets'][number]
type RecordRow = Partial<Listing> & { symbol: string; report?: Listing; task?: Task }
const labels = { waiting: '待分析', analyzing: '分析中', ready: '已完成', failed: '分析失败' }

export function Library({
  reports,
  admin: a,
  reload,
  verified,
  existing,
  removed,
  open,
  add,
  busy: loading,
  onMonitor,
  compare,
  revision,
}: Actions & { reports: Listing[]; admin: Admin; reload: () => Promise<void>; verified: Set<string> }) {
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState('')
  const [symbol, setSymbol] = useState('')
  const [more, setMore] = useState(false)
  const busy = loading || working
  const pending = a.targets.filter((t) => t.pendingPush).length + a.pendingDeletions.length
  const byKey = new Map(reports.map((r) => [r.key, r]))
  const rows: RecordRow[] = a.targets.map((task) => {
    const key = symbolKey(task.symbol)
    const report = byKey.get(key)
    byKey.delete(key)
    return {
      ...report,
      symbol: task.symbol,
      name: report?.name || task.name || '',
      market: report?.market || task.market || '',
      task,
      report,
    }
  })
  for (const report of byKey.values()) rows.push({ ...report, report })
  const known = (r: RecordRow) => existing.has(symbolKey(r.symbol))
  const research = (r: RecordRow) =>
    verified.has(symbolKey(r.symbol))
      ? '最终列表'
      : known(r)
        ? '候选研究'
        : removed.has(symbolKey(r.symbol))
          ? '已移出'
          : '未加入'
  const eligible = (r: RecordRow) => !!r.report && !known(r) && convertible(r.report)
  const due = (r: RecordRow) => !!r.task?.hasAnalysis && isReviewDue(r.task.nextReviewAt)
  const deleting = (r: RecordRow) => !!r.task && r.task.status !== 'analyzing'
  async function run(fn: () => Promise<string>, confirmation?: string) {
    if (busy || (confirmation && !confirm(confirmation))) return
    setWorking(true)
    setNotice('处理中…')
    try {
      setNotice(await fn())
      await reload()
    } catch (e) {
      setNotice(errorText(e))
    } finally {
      setWorking(false)
    }
  }
  async function sync(list?: RecordRow[]) {
    const result = await api<{ imported: string[]; updated: string[]; monitor: Monitor }>(
      list ? 'reports/add-batch' : 'reports/sync-all',
      list ? { symbols: list.map((r) => r.symbol), revision } : {},
    )
    const msg =
      '已加入候选 ' +
      result.imported.length +
      ' 只' +
      (list
        ? '，未带入 ' + (list.length - result.imported.length) + ' 只'
        : '，更新未调整草稿 ' + result.updated.length + ' 只')
    onMonitor?.(result.monitor, msg)
    return msg
  }
  const deletePrompt = (rs: RecordRow[]) =>
    '删除 ' +
    rs.length +
    ' 个任务及其本地报告？其中 ' +
    rs.filter((r) => r.task?.lastPublishedAt).length +
    ' 份已发布报告将在下次推送时下架。私人研究与观察保留。'
  async function remove(rs: RecordRow[]) {
    setWorking(true)
    try {
      const r = await api<{ count: number }>('admin/targets/remove-batch', {
        version: a.version,
        symbols: rs.map((r) => r.symbol),
      })
      await reload()
      return '已删除 ' + r.count + ' 个任务'
    } finally {
      setWorking(false)
    }
  }
  const newTask = async () => {
    const symbols = symbol.split(/[，,、\s]+/).filter(Boolean)
    if (!symbols.length) throw Error('请输入证券代码')
    const msg = await queueAnalysis(symbols.map((symbol) => ({ symbol })))
    setSymbol('')
    return msg
  }
  return (
    <Table<RecordRow>
      id="library-table"
      scope={a.version}
      rows={rows}
      open={compare}
      defaultFilter={
        location.hash === '#waiting'
          ? '待分析'
          : location.hash === '#due'
            ? '到期复核'
            : location.hash === '#reports'
              ? '已有报告'
              : ''
      }
      title={
        <div className="padded">
          <h2>分析任务与报告发布</h2>
          <div className="between wrap">
            <form
              className="inline"
              onSubmit={(e) => {
                e.preventDefault()
                run(newTask)
              }}
            >
              <input
                aria-label="分析代码"
                placeholder="代码，可用逗号分隔"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                required
              />
              <button disabled={busy}>加入待分析</button>
            </form>
            <div className="inline">
              <button
                disabled={busy || revision == null}
                onClick={() =>
                  run(
                    () => sync(),
                    '将所有可导入的新报告加入候选并同步未调整草稿，跳过已移出和最终列表中的标的。继续？',
                  )
                }
              >
                同步全部适用报告
              </button>
              <button
                className="primary"
                disabled={busy || !pending || a.targets.some((t) => t.status === 'analyzing')}
                onClick={() =>
                  run(
                    async () => {
                      await api('admin/publish', { version: a.version })
                      return '推送已完成'
                    },
                    '向前端仓库推送全部 ' +
                      pending +
                      ' 项变更，含 ' +
                      a.pendingDeletions.length +
                      ' 项下架。继续？',
                  )
                }
              >
                推送全部变更 · {pending}
              </button>
            </div>
          </div>
          <p className="muted">
            {reports.length} 份报告 · {rows.filter(due).length} 份到期复核 ·
            新分析完成后自动接收可转换的估值，报告仍按原日展示。推送仅影响公开报告。
          </p>
          {!!a.pendingDeletions.length && <p className="negative">待下架 {a.pendingDeletions.join('、')}</p>}
          {notice && (
            <p role="status" className="callout watch">
              {notice}
            </p>
          )}
        </div>
      }
      extra={
        <button aria-pressed={more} onClick={() => setMore(!more)}>
          {more ? '收起' : '更多指标与筛选'}
        </button>
      }
      batches={[
        {
          label: '加入候选',
          can: (r) => !busy && revision != null && eligible(r),
          confirm: (rs) => '从 ' + rs.length + ' 份严格 DCF 报告带入私人候选？曾移出的标的将重新加入。',
          run: sync,
        },
        {
          label: '删除任务与报告',
          danger: true,
          can: (r) => !busy && deleting(r),
          confirm: deletePrompt,
          run: remove,
        },
      ]}
      onReset={() => setMore(false)}
      filters={{
        待分析: (r) => r.task?.status === 'waiting',
        分析中: (r) => r.task?.status === 'analyzing',
        分析失败: (r) => r.task?.status === 'failed',
        已完成: (r) => !r.task || r.task.status === 'ready',
      }}
      moreFilters={{
        show: more,
        options: {
          已有报告: (r) => !!r.report,
          待推送: (r) => !!r.task?.pendingPush,
          到期复核: due,
          可带入: eligible,
          已在研究: known,
          仅查阅: (r) => !!r.report && !known(r) && !convertible(r.report),
          '隐含折现率 > 10%': (r) => (r.dcfImpliedIrr ?? 0) > 10,
        },
      }}
      columns={[
        ['标的', (r) => <Stock item={r} open={compare} />, (r) => r.symbol],
        [
          '分析与发布',
          (r) => {
            const t = r.task
            return t ? (
              <div className="task-cell">
                <span
                  className={
                    'badge ' +
                    (t.status === 'failed' ? 'danger' : t.status === 'ready' ? 'positive' : 'watch')
                  }
                >
                  {labels[t.status]}
                </span>
                {t.pendingPush && <small className="company">待推送</small>}
                {t.lastError && (
                  <details className="detail">
                    <summary>查看错误</summary>
                    {t.lastError}
                  </details>
                )}
              </div>
            ) : (
              <span className="badge positive">已完成</span>
            )
          },
          (r) => r.task?.status ?? 'ready',
        ],
        [
          '复核安排',
          (r) =>
            r.task?.nextReviewAt ? (
              <details className="detail">
                <summary className={due(r) ? 'negative' : ''}>
                  {due(r)
                    ? '逾期 ' +
                      Math.floor((Date.now() - Date.parse(r.task.nextReviewAt)) / 86400000) +
                      ' 天 · '
                    : ''}
                  {date(r.task.nextReviewAt)}
                </summary>
                {r.task.reviewSource === 'ai' ? '模型安排' : '季度兜底'} ·{' '}
                <Evidence text={r.task.reviewReason || ''} />
              </details>
            ) : (
              '—'
            ),
          (r) => r.task?.nextReviewAt,
        ],
        ...figureColumns<RecordRow>((r) => priceDay(r.priceDate)).filter(
          ([label]) => more || ['基准估值', '基准隐含折现率'].includes(label),
        ),
        ...(more
          ? ([
              ['私人研究', (r) => research(r)],
              ['加入时间', (r) => date(r.task?.requestedAt), (r) => r.task?.requestedAt],
              [
                '情景目标价',
                (r) => (
                  <>
                    {num(r.expectedValue)}
                    <small className="company">{r.holdingYears ? r.holdingYears + ' 年' : ''}</small>
                  </>
                ),
                (r) => r.expectedValue,
              ],
              ['最近分析', (r) => date(r.task?.lastAnalyzedAt), (r) => r.task?.lastAnalyzedAt],
              ['最近发布', (r) => date(r.task?.lastPublishedAt), (r) => r.task?.lastPublishedAt],
            ] as Col<RecordRow>[])
          : []),
        [
          '',
          (r) => {
            const t = r.task
            const disabled = busy || !deleting(r)
            const analyze = (risk: boolean) =>
              run(
                async () => {
                  await api(
                    'admin/targets/' + encodeURIComponent(r.symbol) + (risk ? '/analyze-risk' : '/analyze'),
                    {},
                  )
                  return r.symbol + ' 已加入分析队列'
                },
                '确认使用付费模型' + (risk ? '重跑反方' : '分析') + ' ' + r.symbol + ' 并写入本地报告？',
              )
            return (
              <div className="task-actions">
                <div className="inline end">
                  {r.report && <Preview symbol={r.report.symbol} />}
                  {known(r) ? (
                    <button onClick={() => open(r.symbol)}>打开研究</button>
                  ) : eligible(r) ? (
                    <button disabled={busy} onClick={() => add(r.symbol, 'report')}>
                      {research(r) === '已移出' ? '重新带入' : '加入候选'}
                    </button>
                  ) : r.report ? (
                    <small title="无可转换估值">仅查阅</small>
                  ) : null}
                  {t && !t.hasAnalysis && (
                    <button disabled={disabled} onClick={() => analyze(false)}>
                      启动分析
                    </button>
                  )}
                </div>
                {t && (
                  <details>
                    <summary>管理任务</summary>
                    <div className="inline end">
                      {t.hasAnalysis && (
                        <>
                          <button disabled={disabled} onClick={() => analyze(false)}>
                            最新数据重析
                          </button>
                          <button disabled={disabled} onClick={() => analyze(true)}>
                            重跑反方
                          </button>
                        </>
                      )}
                      <button
                        className="link negative"
                        disabled={disabled}
                        onClick={() => run(() => remove([r]), deletePrompt([r]) + ' ' + r.symbol)}
                      >
                        删除任务与报告
                      </button>
                    </div>
                  </details>
                )}
              </div>
            )
          },
        ],
      ]}
    />
  )
}
