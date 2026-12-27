import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Search, X } from 'lucide-react'
import { ticker, symbolKey, marketCurrency } from '../screener/model.js'
import type { ReportListing } from '../screener/reports.js'
import type { AnalysisTask } from '../services/tasks.js'
import type { Monitor } from '../screener/portfolio.js'

export type Listing = ReportListing
export type Admin = { version?: string; targets: AnalysisTask[]; pendingDeletions: string[] }
export type Open = (symbol: string) => void
export type Add = (symbol: string, source: 'scan' | 'live' | 'report') => void
export type Saved = (data: Monitor, message: string) => void
export async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<T> {
  const r = await fetch('/api/' + (path.startsWith('admin/') ? '' : 'screener/') + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await r.json()
  if (!r.ok) throw Object.assign(Error(data.error || '请求失败'), { status: r.status })
  return data
}
export const num = (n?: number | null, digits = 2) => (n == null ? '—' : n.toFixed(digits))
export const pct = (n?: number | null) => (n == null ? '—' : num(n) + '%')
export const date = (s?: string | null) =>
  s && Number.isFinite(Date.parse(s))
    ? new Date(s).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
    : '—'
// The workbench stores local timestamps without a zone. Preserve the recorded calendar day.
export const priceDay = (s?: string) =>
  !s ? undefined : /^\d{4}-\d{2}-\d{2}( |$)/.test(s) ? s.slice(0, 10) : date(s)
export const errorText = (e: unknown) => (e instanceof Error ? e.message : '请求失败')
export function convertible(r: Listing) {
  try {
    const market = ticker(r.symbol).market
    return r.dcfExpectedValue != null && !!r.price && r.currency === marketCurrency[market]
  } catch {
    return false
  }
}
export function Preview({ symbol }: { symbol: string }) {
  return (
    <a className="link" target="_blank" rel="noreferrer" href={'/preview/' + encodeURIComponent(symbol)}>
      原报告
      <ExternalLink size={14} />
    </a>
  )
}
export function Stock({ item, open }: { item: { symbol: string; name?: string | null }; open?: Open }) {
  const content = (
    <>
      {symbolKey(item.symbol)}
      <small title={item.name || ''}>{item.name}</small>
    </>
  )
  return open ? (
    <button className="stock" onClick={() => open(item.symbol)}>
      {content}
    </button>
  ) : (
    <span className="stock">{content}</span>
  )
}
export function Modal({
  id,
  title,
  close,
  children,
}: {
  id: string
  title: ReactNode
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      id={id}
      aria-labelledby={id + '-title'}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="head">
        <h2 id={id + '-title'}>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export type Col<T> = [string, (row: T) => ReactNode, ((row: T) => number | string | null | undefined)?]
type Item = { symbol: string; name?: string | null; market?: string | null }
export type Batch<T> = {
  label: string
  can?: (row: T) => boolean
  confirm?: (rows: T[]) => string
  danger?: boolean
  run: (rows: T[]) => Promise<string>
}
export const queueAnalysis = async (rows: Item[]) => {
  const { created } = await api<{ created: number }>('admin/targets/batch', {
    symbols: rows.map((r) => r.symbol),
  })
  return '已加入待分析 ' + created + ' 只，已存在 ' + (rows.length - created) + ' 只。请在析衡 AI 手动启动。'
}
export function Table<T extends Item>({
  rows,
  columns,
  id,
  filters,
  moreFilters,
  defaultFilter = '',
  extra,
  onReset,
  title,
  rowKey,
  batches,
  scope,
  compact = false,
  open,
}: {
  rows: T[]
  columns: Col<T>[]
  id?: string
  filters?: Record<string, (row: T) => boolean>
  moreFilters?: { show: boolean; options: Record<string, (row: T) => boolean> }
  defaultFilter?: string
  extra?: ReactNode
  onReset?: () => void
  title?: ReactNode
  rowKey?: (row: T) => string
  batches?: Batch<T>[]
  scope?: string | number
  compact?: boolean
  open?: Open
}) {
  const [query, setQuery] = useState(''),
    [market, setMarket] = useState(''),
    [filter, setFilter] = useState(defaultFilter),
    [sort, setSort] = useState(-1),
    [asc, setAsc] = useState(false)
  function group(r: T) {
    if (!r.market) return ''
    if (/\.(SW|DE|PA|L)$/i.test(r.symbol)) return '其他'
    try {
      return { US: '美股', CN: 'A 股', HK: '港股' }[ticker(r.symbol).market]
    } catch {
      return '其他'
    }
  }
  const markets = [...new Set(rows.map(group).filter(Boolean))]
  // Keep deep links and active refinements visible when the extra columns are collapsed.
  const predicate = filters?.[filter] ?? moreFilters?.options[filter]
  useEffect(() => {
    if (market && !markets.includes(market)) setMarket('')
    if (filter && !predicate) setFilter('')
  }, [market, filter, markets, predicate])
  const data = rows.filter(
    (r) =>
      (!market || market === group(r)) &&
      (!filter || predicate?.(r)) &&
      ((r.symbol + ' ' + r.name).toLowerCase().includes(query.trim().toLowerCase()) ||
        symbolKey(r.symbol) === symbolKey(query.trim())),
  )
  const keyOf = rowKey ?? ((r: T) => r.symbol)
  const [picked, setPicked] = useState(new Set<string>())
  const [working, setWorking] = useState('')
  const [feedback, setFeedback] = useState('')
  const selected = data.filter((r) => picked.has(keyOf(r)))
  const all = !!data.length && selected.length === data.length
  const visibleKeys = batches ? JSON.stringify(data.map(keyOf)) : ''
  useEffect(() => {
    setPicked((prev) => (prev.size ? new Set() : prev))
  }, [query, market, filter, scope, visibleKeys])
  async function perform(batch: Batch<T>, rows: T[]) {
    if (working || !rows.length) return
    const skip = selected.length - rows.length
    if (
      batch.confirm &&
      !confirm(
        batch.confirm(rows) +
          '\n' +
          rows
            .slice(0, 15)
            .map((r) => r.symbol)
            .join('、') +
          (rows.length > 15 ? ' 等' : '') +
          (skip ? '\n另外 ' + skip + ' 项不适用，不会变更。' : ''),
      )
    )
      return
    setWorking(batch.label)
    setFeedback('')
    try {
      const result = await batch.run(rows)
      setFeedback(result + (skip ? ' · 跳过不适用的 ' + skip + ' 项' : ''))
      setPicked(new Set())
    } catch (e) {
      setFeedback(errorText(e))
    } finally {
      setWorking('')
    }
  }
  const headers = columns.map((c) => c[0]).join('|')
  useEffect(() => {
    setSort(-1)
  }, [headers])
  const key = columns[sort]?.[2]
  if (key)
    data.sort((a, b) => {
      const x = key(a),
        y = key(b)
      if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1
      return (
        (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh-CN')) *
        (asc ? 1 : -1)
      )
    })
  function order(i: number) {
    setAsc(i === sort ? !asc : i === 0)
    setSort(i)
  }
  return (
    <div className="card">
      {title}
      {!compact && (
        <div className="toolbar">
          <label className="search">
            <Search />
            <input
              aria-label="搜索标的"
              type="search"
              placeholder="搜索代码或名称"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {(markets.length > 1 || market) && (
            <select aria-label="市场" value={market} onChange={(e) => setMarket(e.target.value)}>
              <option value="">全部市场</option>
              {markets.map((m) => (
                <option key={m} value={m!}>
                  {m}
                </option>
              ))}
            </select>
          )}
          {filters && (
            <select aria-label="筛选状态" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">全部状态</option>
              {Object.keys(filters).map((f) => (
                <option key={f}>{f}</option>
              ))}
              {moreFilters && (moreFilters.show || moreFilters.options[filter]) && (
                <optgroup label="更多筛选">
                  {Object.keys(moreFilters.options)
                    .filter((f) => moreFilters.show || f === filter)
                    .map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                </optgroup>
              )}
            </select>
          )}
          {extra}
          <select
            className="sort-mobile"
            aria-label="排序"
            value={sort}
            onChange={(e) => order(+e.target.value)}
          >
            <option value="-1">默认排序</option>
            {columns.map(
              ([title, , by], i) =>
                by && (
                  <option key={i} value={i}>
                    {title}
                  </option>
                ),
            )}
          </select>
          {sort >= 0 && (
            <button className="sort-mobile" onClick={() => setAsc(!asc)}>
              {asc ? '升序' : '降序'}
            </button>
          )}
          <button
            className="link"
            onClick={() => {
              setQuery('')
              setMarket('')
              setFilter(defaultFilter)
              setPicked(new Set())
              setFeedback('')
              setSort(-1)
              onReset?.()
            }}
          >
            重置
          </button>
          <small id="count">{data.length} 条</small>
        </div>
      )}
      {batches && (!!data.length || working || feedback) && (
        <div className="batch-bar inline" role="group" aria-label="批量操作">
          {!!data.length && (
            <label className="pick">
              <input
                type="checkbox"
                aria-label="全选筛选结果"
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = !!selected.length && !all
                }}
                disabled={!!working}
                onChange={() => setPicked(all ? new Set() : new Set(data.map(keyOf)))}
              />
              {selected.length ? '已选 ' + selected.length + ' / ' + data.length : '全选筛选结果'}
            </label>
          )}
          {!!selected.length &&
            batches.map((b) => {
              const rows = b.can ? selected.filter(b.can) : selected
              return (
                <button
                  key={b.label}
                  className={b.danger ? 'negative' : ''}
                  disabled={!!working || !rows.length}
                  onClick={() => perform(b, rows)}
                >
                  {b.label} · {rows.length}
                </button>
              )
            })}
          {!!selected.length && (
            <button className="link" disabled={!!working} onClick={() => setPicked(new Set())}>
              清空选择
            </button>
          )}
          {(working || feedback) && <small role="status">{working ? working + '中…' : feedback}</small>}
        </div>
      )}
      {!data.length ? (
        <div className="empty">暂无匹配记录</div>
      ) : (
        <div className="table-wrap">
          <table id={id}>
            <thead>
              <tr>
                {columns.map(([label, , by], i) => (
                  <th key={label} aria-sort={sort === i ? (asc ? 'ascending' : 'descending') : undefined}>
                    {by ? (
                      <button onClick={() => order(i)}>
                        {label}
                        {sort === i ? asc ? <ArrowUp /> : <ArrowDown /> : <ArrowUpDown />}
                      </button>
                    ) : (
                      label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr
                  key={keyOf(r)}
                  className={picked.has(keyOf(r)) ? 'selected-row' : undefined}
                  data-row={open ? r.symbol : undefined}
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest('button,a,summary,details,input,label,select'))
                      open?.(r.symbol)
                  }}
                >
                  {columns.map(([label, cell], i) => (
                    <td key={label} data-label={label}>
                      {batches && i === 0 ? (
                        <div className="pick-cell">
                          <label className="pick">
                            <input
                              type="checkbox"
                              disabled={!!working}
                              aria-label={'选择 ' + keyOf(r)}
                              checked={picked.has(keyOf(r))}
                              onChange={() => {
                                const next = new Set(picked)
                                if (!next.delete(keyOf(r))) next.add(keyOf(r))
                                setPicked(next)
                              }}
                            />
                          </label>
                          <div>{cell(r)}</div>
                        </div>
                      ) : (
                        cell(r)
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
