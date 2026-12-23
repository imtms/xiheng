import { useState, useEffect } from 'react'
import { isReviewDue } from '../lib/review.js'
import { symbolKey } from '../screener/model.js'
import type { Scan } from '../screener/market.js'
import {
  api,
  convertible,
  date,
  errorText,
  num,
  pct,
  Preview,
  Stock,
  Table,
  type Listing,
  type Open,
  type Add,
  type Admin,
} from './common.js'

export type Actions = { existing: Set<string>; open: Open; add: Add; busy: boolean }
export function Library({ reports, existing, open, add, busy }: { reports: Listing[] } & Actions) {
  const known = (r: Listing) => existing.has(symbolKey(r.symbol))
  return (
    <Table
      rows={reports}
      title={
        <div className="head">
          <h2>析衡报告</h2>
          <small>分析日快照 · 带入后生成私人草稿</small>
        </div>
      }
      filters={{
        可带入: (r) => !known(r) && convertible(r),
        已在研究: known,
        仅查阅: (r) => !known(r) && !convertible(r),
        '隐含 IRR > 10%': (r) => (r.dcfImpliedIrr ?? 0) > 10,
      }}
      columns={[
        ['标的', (r) => <Stock item={r} />, (r) => r.symbol],
        ['分析日', (r) => date(r.analyzedAt), (r) => r.analyzedAt],
        ['分析价', (r) => (r.currency || '') + ' ' + num(r.price), (r) => r.price],
        ['综合估值', (r) => num(r.expectedValue), (r) => r.expectedValue],
        ['严格 DCF', (r) => num(r.dcfExpectedValue), (r) => r.dcfExpectedValue],
        ['隐含 IRR', (r) => pct(r.dcfImpliedIrr), (r) => r.dcfImpliedIrr],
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
                  带入候选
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
export function Scanner({ existing, open, add, busy }: Actions) {
  const [scan, setScan] = useState<Scan | null>(null),
    [job, setJob] = useState<Job>(),
    [error, setError] = useState(''),
    [waiting, setWaiting] = useState(false)
  async function load() {
    const data = await api<{ scan: Scan | null; job: Job }>('scan')
    setScan(data.scan)
    setJob(data.job)
    setError('')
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
              <option value="ALL">美股与 A 股</option>
              <option value="US">标普 500 与纳指 100</option>
              <option value="CN">沪深 300 与中证 A500</option>
            </select>
          </label>
          <label>
            每市场上限 · 0 为全部
            <input type="number" name="limit" required min="0" max="2000" defaultValue="20" />
          </label>
          <label>
            并发数
            <input name="workers" type="number" min="1" max="8" required defaultValue="6" />
          </label>
          <label className="inline">
            <input type="checkbox" name="refresh" />
            更新指数成分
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
        <small>数据源为 SEC 与东方财富。扫描完成后替换上次结果，不自动加入研究。</small>
        {stats && (
          <p>
            上次扫描 {scan?.generated_at}　指数池{' '}
            {Object.values(stats.universe_counts).reduce((a, b) => a + b, 0)}　计划 {stats.scanned_target_count}{' '}
            · 取得财报 {stats.fetched_financials_count}　通过 {stats.passed_count}　未通过{' '}
            {stats.rejected_count}
          </p>
        )}
      </div>
      {scan && (
        <Table
          key={scan.generated_at}
          id="scanner-table"
          rows={[...scan.passed, ...scan.rejected]}
          filters={{
            已通过: (r) => r.passed,
            未通过: (r) => !r.passed,
            存在预警: (r) => r.warnings.length > 0,
          }}
          defaultFilter="已通过"
          columns={[
            ['标的', (r) => <Stock item={r} />, (r) => r.symbol],
            ['优先分', (r) => <b>{r.triage_score}</b>, (r) => r.triage_score],
            ['扫描价', (r) => num(r.price), (r) => r.price],
            ['市值 (B)', (r) => num(r.mkt_cap_b, 1), (r) => r.mkt_cap_b],
            ['PE', (r) => num(r.pe), (r) => r.pe],
            ['ROIC', (r) => pct(r.roic_pct), (r) => r.roic_pct],
            ['ROE', (r) => pct(r.roe_pct), (r) => r.roe_pct],
            ['FCF 收益率', (r) => pct(r.fcf_ex_sbc_yield_pct), (r) => r.fcf_ex_sbc_yield_pct],
            ['净债/EBITDA', (r) => num(r.nd_ebitda), (r) => r.nd_ebitda],
            [
              '财务核查',
              (r) => (
                <details>
                  <summary className={r.passed ? '' : 'negative'}>
                    {r.passed ? '通过' : '未通过'} · {r.warnings.length} 项预警
                  </summary>
                  {r.report_end} · {r.indices.join(' / ')}
                  {[...r.fail_reasons, ...r.warnings].map((s, i) => (
                    <p key={i}>{s}</p>
                  ))}
                </details>
              ),
            ],
            [
              '',
              (r) =>
                existing.has(symbolKey(r.symbol)) ? (
                  <button className="link" onClick={() => open(r.symbol)}>
                    打开研究
                  </button>
                ) : r.passed ? (
                  <button disabled={busy} onClick={() => add(r.symbol, 'scan')}>
                    加入候选
                  </button>
                ) : (
                  '—'
                ),
            ],
          ]}
        />
      )}
    </>
  )
}
const labels = { waiting: '等待分析', analyzing: '分析中', ready: '已发布', failed: '分析失败' }
export function Publishing({ admin: a, reload }: { admin: Admin; reload: () => Promise<void> }) {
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
          ['标的', (r) => <Stock item={r} />, (r) => r.symbol],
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
                {r.reviewSource === 'ai' ? '模型安排' : '季度兜底'} · {r.reviewReason || '完成分析后设置'}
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
