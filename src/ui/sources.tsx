import { useState, useEffect } from 'react'
import { isReviewDue } from '../lib/review.js'
import { symbolKey } from '../screener/model.js'
import { figureColumns, Evidence } from './comparison.js'
import type { Scan, ScanRow } from '../screener/market.js'
import {
  api,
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
export type Actions = {
  compare: Open
  existing: Set<string>
  removed: Set<string>
  open: Open
  add: Add
  busy: boolean
  onMonitor?: (next: Monitor, msg: string) => void
}
export function Library({
  reports,
  existing,
  removed,
  open,
  add,
  busy,
  onMonitor,
  compare,
}: { reports: Listing[] } & Actions) {
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const known = (r: Listing) => existing.has(symbolKey(r.symbol))
  const unimportedCount = reports.filter((r) => !known(r) && !removed.has(r.key) && convertible(r)).length
  async function syncAll() {
    if (syncing) return
    setSyncing(true)
    setError('')
    try {
      const res = await api<{ imported: string[]; updated: string[]; monitor: Monitor }>('reports/sync-all', {})
      onMonitor?.(res.monitor, `已一键同步：新带入 ${res.imported.length} 只，更新 ${res.updated.length} 只`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSyncing(false)
    }
  }
  return (
    <Table<Listing>
      rows={reports}
      open={compare}
      title={
        <div className="head between wrap">
          <div>
            <h2>析衡报告</h2>
            {error && (
              <p className="negative" role="alert">
                {error}
              </p>
            )}
            <small>严格 DCF · 原估值日快照 · 点击标的对照来源</small>
          </div>
          <button className="primary" disabled={busy || syncing} onClick={syncAll}>
            {syncing ? '正在同步…' : `一键同步新/更新报告${unimportedCount ? ` (${unimportedCount})` : ''}`}
          </button>
        </div>
      }
      filters={{
        可带入: (r) => !known(r) && convertible(r),
        已在研究: known,
        仅查阅: (r) => !known(r) && !convertible(r),
        '隐含 IRR > 10%': (r) => (r.dcfImpliedIrr ?? 0) > 10,
      }}
      columns={[
        ['标的', (r) => <Stock item={{ ...r, symbol: r.key }} open={compare} />, (r) => r.key],
        ['分析日', (r) => date(r.analyzedAt), (r) => r.analyzedAt],
        ...figureColumns<Listing>((r) => priceDay(r.priceDate)),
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
        [
          '下次复核',
          (r) => (
            <span className={isReviewDue(r.nextReviewAt || null) ? 'negative' : ''}>
              {date(r.nextReviewAt)}
            </span>
          ),
          (r) => r.nextReviewAt,
        ],
        [
          '',
          (r) => (
            <div className="inline end">
              <Preview symbol={r.symbol} />
              {known(r) ? (
                <button onClick={() => open(r.symbol)}>打开研究</button>
              ) : convertible(r) ? (
                <button disabled={busy} onClick={() => add(r.symbol, 'report')}>
                  {removed.has(r.key) ? '重新带入' : '带入候选'}
                </button>
              ) : (
                <small title="缺少可用严格 DCF 或暂不支持该市场">仅查阅</small>
              )}
            </div>
          ),
        ],
      ]}
    />
  )
}
type Job = { running: boolean; done: number; total: number; error: string }
export function Scanner({ existing, open, add, busy, onMonitor, compare }: Actions) {
  const [extended, setExtended] = useState(false)
  const [scan, setScan] = useState<Scan | null>(null),
    [job, setJob] = useState<Job>(),
    [error, setError] = useState(''),
    [waiting, setWaiting] = useState(false),
    [ratingMsg, setRatingMsg] = useState(''),
    [queueMsg, setQueueMsg] = useState('')
  async function load() {
    const data = await api<{ scan: Scan | null; job: Job }>('scan')
    setScan(data.scan)
    setJob(data.job)
    setError('')
  }
  async function batchImport() {
    setQueueMsg('正在批量导入低估候选…')
    try {
      const res = await api<{ added: string[]; monitor: Monitor }>('watchlist/add-batch', { limit: 5 })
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
      const res = await api<{ imported: number; total: number; matched_targets: string[] }>('ratings/import', {
        csv,
        source: 'Morningstar',
      })
      await load()
      onMonitor?.(await api<Monitor>('monitor'), '外部评级已同步')
      setRatingMsg(
        `已导入 ${res.imported} 条（累计 ${res.total} 条，命中工作台标的 ${res.matched_targets.length} 只）。已同步至扫描和研究。`,
      )
    } catch (e) {
      setRatingMsg(errorText(e))
    }
  }
  async function sendToAdmin(sym: string) {
    setQueueMsg('')
    try {
      const r = await api<{ created?: boolean }>('admin/targets', { symbol: sym })
      setQueueMsg(
        r.created === false
          ? `${sym} 已在析衡分析列表中`
          : `${sym} 已加入「分析与发布」等待列表（需手动启动付费分析）`,
      )
    } catch (e) {
      setQueueMsg(errorText(e))
    }
  }
  useEffect(() => {
    load().catch((e) => setError(errorText(e)))
  }, [])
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
          数据源为 SEC（含 20-F IFRS）与东方财富（A 股两阶段剪枝 + 24h 缓存）。扫描结果不自动加入研究。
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
              上次扫描 {scan?.generated_at}
              {scan?.passed.some((r) => r.rebuilt)
                ? ' · 旧快照补算' + (!scan.macro ? '（当前宏观参数）' : '')
                : ''}{' '}
              · 点击标的对照来源（{scan?.strict === false ? '宽松预警' : '严格硬否决'}）　指数池{' '}
              {Object.values(stats.universe_counts).reduce((a, b) => a + b, 0)}　计划{' '}
              {stats.scanned_target_count}
              {stats.skipped_by_cap_count ? ` · 市值跳过 ${stats.skipped_by_cap_count}` : ''} · 取得财报{' '}
              {stats.fetched_financials_count}　通过 {stats.passed_count}　未通过 {stats.rejected_count}
            </p>
            {stats.passed_count > 0 && (
              <button className="primary" disabled={busy} onClick={batchImport}>
                一键导入前 5 只低估候选
              </button>
            )}
          </div>
        )}
      </div>
      {scan && (
        <Table
          open={compare}
          key={scan.generated_at}
          id="scanner-table"
          extra={
            <button aria-pressed={extended} onClick={() => setExtended(!extended)}>
              {extended ? '精简列' : '更多指标'}
            </button>
          }
          onReset={() => setExtended(false)}
          rows={[...scan.passed, ...scan.rejected]}
          filters={{
            初估值得精算: (r) => r.passed && r.draft_verdict === '初估值得精算',
            '安全边际 > 0%': (r) => r.passed && (r.mos_pct ?? -100) > 0,
            已通过: (r) => r.passed,
            未通过: (r) => !r.passed,
            存在预警: (r) => r.warnings.length > 0,
          }}
          defaultFilter="已通过"
          columns={[
            ['标的', (r) => <Stock item={r} open={compare} />, (r) => r.symbol],
            [
              '初估结论',
              (r) =>
                r.draft_verdict ? (
                  <span className={'badge ' + (r.draft_verdict === '初估值得精算' ? 'positive' : 'watch')}>
                    {r.draft_verdict}
                  </span>
                ) : (
                  '—'
                ),
              (r) => r.draft_verdict,
            ],
            ...figureColumns<ScanRow>(() => priceDay(scan.generated_at)),
            ...(extended
              ? ([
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
                          <span className="badge positive">
                            {r.external_rating.star_rating ? r.external_rating.star_rating + '★' : ''}
                            {r.external_rating.moat ? ' ' + r.external_rating.moat : ''}
                          </span>
                        )}
                        {r.ah_pair_code && <span className="badge">{r.ah_pair_code}</span>}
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
                  <summary className={r.passed ? '' : 'negative'}>
                    {r.passed ? '通过' : '未通过'} · {r.warnings.length} 项预警
                  </summary>
                  {r.valuation_error && <p>{r.valuation_error}</p>}
                  {r.report_end} · {r.indices.join(' / ')}
                  {[...r.fail_reasons, ...r.warnings].map((s, i) => (
                    <p key={i}>{s}</p>
                  ))}
                </details>
              ),
            ],
            [
              '',
              (r) => (
                <div className="inline end">
                  {existing.has(symbolKey(r.symbol)) ? (
                    <button className="link" onClick={() => open(r.symbol)}>
                      打开研究
                    </button>
                  ) : r.passed && !r.valuation_error ? (
                    <button disabled={busy} onClick={() => add(r.symbol, 'scan')}>
                      加入候选
                    </button>
                  ) : (
                    '—'
                  )}
                  {r.passed && (
                    <button className="link" disabled={busy} onClick={() => sendToAdmin(r.symbol)}>
                      送深度分析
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
const labels = { waiting: '等待分析', analyzing: '分析中', ready: '已发布', failed: '分析失败' }
export function Publishing({
  admin: a,
  reload,
  compare,
}: {
  compare: Open
  admin: Admin
  reload: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [symbol, setSymbol] = useState('')
  const pending = a.targets.filter((t) => t.pendingPush).length + a.pendingDeletions.length
  const due = a.targets.filter((t) => isReviewDue(t.nextReviewAt)).length
  async function run(path: string, success: string, confirmation?: string) {
    if (busy || (confirmation && !confirm(confirmation))) return
    setNotice('处理中…')
    setBusy(true)
    try {
      const result = await api<{ created?: boolean }>(
        'admin/' + path,
        path === 'targets' ? { symbol } : {},
        path.startsWith('targets/') && path.split('/').length === 2 ? 'DELETE' : 'POST',
      )
      if (path === 'targets') setSymbol('')
      setNotice(result.created === false ? '该代码已在列表中' : success)
      await reload()
    } catch (e) {
      setNotice(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="card padded">
        <div className="between wrap">
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault()
              run('targets', '已加入列表，等待手动启动分析')
            }}
          >
            <input
              aria-label="分析代码"
              placeholder="证券代码"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              required
              maxLength={24}
            />
            <button disabled={busy}>加入分析列表</button>
          </form>
          <button
            className="primary"
            disabled={busy || pending === 0 || a.targets.some((t) => t.status === 'analyzing')}
            onClick={() =>
              run(
                'publish',
                '推送已完成',
                '确认向前端仓库推送全部 ' +
                  pending +
                  ' 项变更？包含 ' +
                  a.pendingDeletions.length +
                  ' 项删除。',
              )
            }
          >
            一次性推送 · {pending}
          </button>
        </div>
        <p className="muted">
          {a.targets.length} 个任务 · {due} 个到期复核 · 发布范围仅包含析衡报告
          {a.pendingDeletions.length > 0 ? ' · 待删除 ' + a.pendingDeletions.join('、') : ''}
        </p>
        {notice && (
          <p role="status" className="callout watch">
            {notice}
          </p>
        )}
      </div>
      <Table
        rows={a.targets}
        filters={{
          到期复核: (r) => isReviewDue(r.nextReviewAt),
          待推送: (r) => r.pendingPush,
          分析失败: (r) => r.status === 'failed',
          等待分析: (r) => r.status === 'waiting',
          分析中: (r) => r.status === 'analyzing',
        }}
        columns={[
          [
            '标的',
            (r) => (
              <Stock item={{ ...r, symbol: symbolKey(r.symbol) }} open={r.hasAnalysis ? compare : undefined} />
            ),
            (r) => r.symbol,
          ],
          [
            '状态',
            (r) => (
              <>
                <span
                  className={
                    'badge ' + (r.status === 'failed' ? 'danger' : r.status === 'ready' ? 'positive' : 'watch')
                  }
                >
                  {r.status === 'ready' && r.pendingPush ? '分析完成' : labels[r.status]}
                </span>
                {r.pendingPush && <b className="badge watch">待推送</b>}
                {r.lastError && (
                  <details className="detail">
                    <summary>查看错误</summary>
                    {r.lastError}
                  </details>
                )}
              </>
            ),
          ],
          ['最近分析', (r) => date(r.lastAnalyzedAt), (r) => r.lastAnalyzedAt],
          ['最近发布', (r) => date(r.lastPublishedAt), (r) => r.lastPublishedAt],
          [
            '复核安排',
            (r) => (
              <details className="detail">
                <summary className={isReviewDue(r.nextReviewAt) ? 'negative' : ''}>
                  {isReviewDue(r.nextReviewAt)
                    ? '逾期 ' + Math.floor((Date.now() - Date.parse(r.nextReviewAt!)) / 86400000) + ' 天 · '
                    : ''}
                  {date(r.nextReviewAt)}
                </summary>
                {r.reviewSource === 'ai' ? '模型安排' : '季度兜底'} ·{' '}
                <Evidence text={r.reviewReason || '完成分析后设置'} />
              </details>
            ),
            (r) => r.nextReviewAt,
          ],
          [
            '',
            (r) => {
              const path = 'targets/' + encodeURIComponent(r.symbol),
                disabled = busy || r.status === 'analyzing'
              return (
                <div className="inline end">
                  {r.hasAnalysis && <Preview symbol={r.symbol} />}
                  <button
                    disabled={disabled}
                    onClick={() =>
                      run(
                        path + '/analyze',
                        r.symbol + ' 已加入分析队列',
                        '确认使用付费模型分析 ' + r.symbol + ' 并写入本地报告？',
                      )
                    }
                  >
                    {r.hasAnalysis ? '最新数据重析' : '启动分析'}
                  </button>
                  {r.hasAnalysis && (
                    <button
                      disabled={disabled}
                      onClick={() =>
                        run(
                          path + '/analyze-risk',
                          '已加入反方队列',
                          '确认使用付费模型重跑 ' + r.symbol + ' 反方分析？',
                        )
                      }
                    >
                      重跑反方
                    </button>
                  )}
                  <button
                    className="link negative"
                    disabled={disabled}
                    onClick={() =>
                      run(
                        path,
                        '已删除本地任务',
                        '删除 ' +
                          r.symbol +
                          ' 的任务及本地分析？已发布的内容将在下次推送时移除。私人研究会保留。',
                      )
                    }
                  >
                    删除
                  </button>
                </div>
              )
            },
          ],
        ]}
      />
    </>
  )
}
