import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  BookOpen,
  ScanSearch,
  ClipboardList,
  Layers,
  ShieldCheck,
  Bell,
  Moon,
  Sun,
  RefreshCw,
  Clock3,
  Plus,
  X,
  ChartNoAxesCombined,
} from 'lucide-react'
import { symbolKey } from '../screener/model.js'
import { CompareDialog } from './comparison.js'
import type { Detail, Sources } from '../screener/service.js'
import type { Monitor } from '../screener/portfolio.js'
import {
  api,
  convertible,
  queueAnalysis,
  errorText,
  Modal,
  num,
  pct,
  type Add,
  type Listing,
  type Saved,
  type Admin,
} from './common.js'
import { Home, Ladder, Risk } from './portfolio.js'
import { Library, Scanner } from './sources.js'
import { WatchDialog } from './watch.js'
import type { WatchView } from '../screener/watch-service.js'
import { Research } from './research.js'
import './styles.css'

const nav = [
  ['home', '研究总览', LayoutDashboard],
  ['library', '报告与分析', BookOpen],
  ['scan', '市场扫描', ScanSearch],
  ['draft', '候选研究', ClipboardList],
  ['verified', '终审阶梯', Layers],
  ['risk', '观察与证伪', ShieldCheck],
] as const
const current = (route: string) => {
  const hash = route.slice(1)
  const aliases: Record<string, string> = {
    admin: 'library',
    due: 'library',
    reports: 'library',
    triggered: 'risk',
    pending: 'risk',
  }
  return nav.find(([id]) => id === (aliases[hash] ?? hash)) || nav[0]
}
type Bark = { configured: boolean; target: string; alerts: { title: string; body: string }[] }
function Notifications({ close }: { close: () => void }) {
  const [data, setData] = useState<Bark>(),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    api<Bark>('bark/preview')
      .then(setData)
      .catch((e) => setMessage(errorText(e)))
  }, [])
  async function test(dry_run: boolean) {
    if (!dry_run && !confirm('发送一条真实的 Bark 测试推送？')) return
    setBusy(true)
    try {
      const r = await api<{ payload: object }>('bark/test', { dry_run })
      setMessage(dry_run ? JSON.stringify(r.payload, null, 2) : '已送达')
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal close={close} id="bark-dialog" title="Bark 通知">
      <section>
        <p>{!data ? '加载中…' : data.configured ? data.target : '未配置 BARK_WEBHOOK_URL，可预览通知内容。'}</p>
        <small>以下为终审全量预览。自动去重仅在运行通知命令时生效。</small>
        {data?.alerts.map((a) => (
          <article key={a.title}>
            <b>{a.title}</b>
            <pre>{a.body}</pre>
          </article>
        ))}
        {!data?.alerts.length && <p>暂无提醒</p>}
      </section>
      {message && <pre role="status">{message}</pre>}
      <footer>
        <button disabled={busy} onClick={() => test(true)}>
          预览测试内容
        </button>
        <button className="primary" disabled={busy || !data?.configured} onClick={() => test(false)}>
          发送测试推送
        </button>
      </footer>
    </Modal>
  )
}
function App() {
  const [hashRoute, setHashRoute] = useState(location.hash)
  const [view, title] = current(hashRoute)
  const [dark, setDark] = useState(() => localStorage.getItem('xh-theme') === 'dark'),
    [data, setMonitor] = useState<Monitor>(),
    [admin, setAdmin] = useState<Admin>({ targets: [], pendingDeletions: [] }),
    [reports, setReports] = useState<Listing[]>([])
  const [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(''),
    [dialog, setDialog] = useState<'add' | 'bark' | Detail | WatchView | Sources>(),
    [symbol, setSymbol] = useState(''),
    [localError, setLocalError] = useState('')
  const autoRefreshed = useRef(false)
  const reloadId = useRef(0)
  function setData(next: Monitor) {
    // A slow background request must never undo a more recent review in the UI.
    setMonitor((prev) => (prev && prev.revision > next.revision ? prev : next))
  }
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('xh-theme', dark ? 'dark' : 'light')
  }, [dark])
  // Auto-refresh stale quotes silently once when opening the workbench (>15 min old).
  useEffect(() => {
    if (!data || autoRefreshed.current) return
    const ts = data.generated_at ? Date.parse(data.generated_at.replace(' ', 'T') + '+08:00') : 0
    if (ts && Date.now() - ts < 15 * 60_000) {
      autoRefreshed.current = true
      return
    }
    autoRefreshed.current = true
    api<Monitor>('refresh', {})
      .then((next) => setData(next))
      .catch(() => {
        /* Silent fallback to cached snapshot when offline */
      })
  }, [data])
  async function reload() {
    const request = ++reloadId.current
    const [tasks, manifest] = await Promise.all([
      api<Admin>('admin/targets'),
      api<{ targets: Listing[] }>('reports'),
    ])
    if (request !== reloadId.current) return
    setAdmin(tasks)
    setReports(manifest.targets)
  }
  const load = () =>
    api<Monitor>('monitor')
      .then(setData)
      .catch((e) => setNotice(errorText(e)))
  useEffect(() => {
    load()
    reload().catch((e) => setNotice(errorText(e)))
    const hash = () => {
      setHashRoute(location.hash)
      setNotice('')
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', hash)
    return () => window.removeEventListener('hashchange', hash)
  }, [])
  useEffect(() => {
    if (view !== 'risk' && view !== 'home') return
    const update = () => {
      if (document.visibilityState === 'visible' && !dialog) load()
    }
    const timer = setInterval(update, 60000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [view, dialog])
  const running = admin.targets.some((t) => t.status === 'analyzing')
  useEffect(() => {
    if (view === 'library') reload().catch((e) => setNotice(errorText(e)))
    if (!running && view !== 'library') return
    const timer = setInterval(() => reload().catch((e) => setNotice(errorText(e))), 5000)
    return () => clearInterval(timer)
  }, [running, view])
  const existing = new Set(data?.researchSymbols.map(symbolKey) || [])
  const matching = reports.find((r) => symbolKey(r.symbol) === symbolKey(symbol))
  const found = existing.has(symbolKey(symbol))
  const close = () => {
    setDialog(undefined)
    setLocalError('')
  }
  // Mutations return an immediate monitor without linked report versions. Restore them after a save.
  useEffect(() => {
    if (data?.versions_checked === false && !dialog) load()
  }, [data, dialog])
  const saved: Saved = (data, text) => {
    setData(data)
    close()
    setNotice(text)
  }
  async function action(label: string, fn: () => Promise<void>) {
    if (busy) return
    setBusy(label)
    setLocalError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      if (dialog === 'add') setLocalError(errorText(e))
      else setNotice(errorText(e))
    } finally {
      setBusy('')
    }
  }
  const open = (s: string) =>
    action('正在读取研究…', async () => setDialog(await api<Detail>('target/' + encodeURIComponent(s))))
  const watch = (s: string) =>
    action('正在读取观察…', async () => setDialog(await api<WatchView>('watch/' + encodeURIComponent(s))))
  const add: Add = (s, source) => {
    if (existing.has(symbolKey(s))) return open(s)
    action('正在生成候选草稿…', async () => {
      const next = await api<Monitor>('watchlist/add', { symbol: s, source })
      setData(next)
      setSymbol('')
      setDialog(await api<Detail>('target/' + encodeURIComponent(s)))
    })
  }
  const compare = (s: string) =>
    action('正在对照来源…', async () => setDialog(await api<Sources>('sources/' + encodeURIComponent(s))))
  const queue = {
    known: new Set(admin.targets.map((t) => symbolKey(t.symbol))),
    add: async (rows: { symbol: string }[]) => {
      const msg = await queueAnalysis(rows)
      await reload().catch(() => setNotice('任务已提交，请刷新查看分析列表'))
      return msg
    },
  }
  const props = {
    queue,
    compare,
    existing,
    revision: data?.revision,
    removed: new Set(data?.removedSymbols),
    open,
    add,
    busy: !!busy,
    onMonitor: (next: Monitor, msg: string) => {
      setData(next)
      setNotice(msg)
    },
  }
  const counts: Record<string, number> = {
    library: new Set([...reports.map((r) => r.key), ...admin.targets.map((t) => symbolKey(t.symbol))]).size,
    draft: data?.draft_ranked.length || 0,
    verified: data?.ranked.length || 0,
    risk: data?.observations.filter((x) => x.breached).length || 0,
  }
  const macro = data && (
    <>
      <h4>宏观参数</h4>
      {[
        ['美债 10Y', pct(data.macro.us_10y_rf * 100)],
        ['中债 10Y', pct(data.macro.cn_10y_rf * 100)],
        ['USD / CNY', num(data.macro.usd_cny, 4)],
        ['HKD / CNY', num(data.macro.hkd_cny, 4)],
      ].map(([k, x]) => (
        <div className="between" key={k}>
          {k}
          <b>{x}</b>
        </div>
      ))}
    </>
  )
  return (
    <>
      <aside>
        <a href="#home" className="brand">
          <ChartNoAxesCombined size={37} />
          <span>
            析衡 <b>研究后台</b>
          </span>
        </a>
        <nav>
          {nav.map(([id, name, Icon]) => (
            <a key={id} id={'tab-' + id} aria-current={view === id ? 'page' : undefined} href={'#' + id}>
              <Icon />
              {name}
              {counts[id] > 0 && (
                <b>
                  {id === 'risk' ? '触发 ' : ''}
                  {counts[id]}
                </b>
              )}
            </a>
          ))}
        </nav>
        <div id="macro">{macro}</div>
        <div className="utilities">
          <button aria-label="Bark 通知" onClick={() => setDialog('bark')}>
            <Bell />
            <span>Bark 通知</span>
          </button>
          <button aria-label="切换主题" onClick={() => setDark(!dark)}>
            {dark ? <Sun /> : <Moon />}
            <span>{dark ? '浅色' : '深色'}模式</span>
          </button>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <h1>{title}</h1>
            <div id="updated">
              <Clock3 />
              行情快照 · {data?.generated_at || '尚未刷新'}
            </div>
          </div>
          <div className="actions">
            <button
              aria-label="刷新行情"
              id="btn-refresh-monitor"
              disabled={!!busy}
              onClick={() =>
                action('正在获取行情与宏观参数…', async () => {
                  setData(await api<Monitor>('refresh', {}))
                  setNotice('已刷新行情，财报与研究假设保持不变')
                })
              }
            >
              <RefreshCw />
              <span>刷新行情</span>
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() => {
                setSymbol('')
                setLocalError('')
                setDialog('add')
              }}
            >
              <Plus />
              添加候选
            </button>
          </div>
        </header>
        {(notice || busy) && (
          <div id="notice" className="watch" role="status">
            {busy || notice}
            {!busy && (
              <button className="icon" aria-label="关闭提示" onClick={() => setNotice('')}>
                <X />
              </button>
            )}
          </div>
        )}
        <div id="view" key={view}>
          {data?.warning && <div className="callout watch">{data.warning}</div>}
          {!!data?.missing.length && (
            <div className="callout watch">
              缺少 {data.missing.length} 只行情，请刷新后查看 · {data.missing.join('、')}
            </div>
          )}
          {view === 'library' ? (
            <Library
              key={hashRoute}
              reports={reports}
              admin={admin}
              reload={reload}
              verified={new Set(data?.watchTargets.map((t) => t.symbol))}
              {...props}
            />
          ) : view === 'scan' ? (
            <Scanner {...props} />
          ) : !data ? (
            <div className="empty">
              <button onClick={load}>重新读取快照</button>
            </div>
          ) : view === 'home' ? (
            <Home
              data={data}
              open={open}
              watch={watch}
              count={reports.length}
              reports={reports}
              admin={admin}
              onMonitor={props.onMonitor}
            />
          ) : view === 'risk' ? (
            <Risk key={hashRoute} data={data} open={open} watch={watch} onMonitor={props.onMonitor} />
          ) : (
            <Ladder
              queue={queue}
              rows={view === 'draft' ? data.draft_ranked : data.ranked}
              draft={view === 'draft'}
              revision={data.revision}
              onMonitor={props.onMonitor}
              watch={watch}
              open={open}
            />
          )}
          {view === 'home' && <div className="card mobile-macro">{macro}</div>}
        </div>
      </main>
      {dialog && typeof dialog === 'object' && 'work' in dialog && !('target' in dialog) ? (
        <CompareDialog data={dialog} close={close} {...props} />
      ) : dialog === 'bark' ? (
        <Notifications close={close} />
      ) : dialog === 'add' ? (
        <Modal
          id="add-dialog"
          title="添加私人研究候选"
          close={() => {
            if (!busy) close()
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              add(symbol, matching && convertible(matching) ? 'report' : 'live')
            }}
          >
            <section>
              <label>
                证券代码
                <input
                  autoFocus
                  required
                  maxLength={24}
                  placeholder="AAPL、600519.SH 或 0700.HK"
                  value={symbol}
                  onChange={(e) => {
                    setSymbol(e.target.value.trim().toUpperCase())
                    setLocalError('')
                  }}
                />
              </label>
              <p>
                {found
                  ? '已有研究记录，将直接打开。'
                  : matching && convertible(matching)
                    ? matching.name + ' · 可从析衡严格 DCF 带入历史假设。'
                    : '输入美股、A 股或港股代码获取公开财报（美股支持 US-GAAP 与 20-F IFRS，港股支持东方财富财报或析衡严格 DCF）。'}
              </p>
              <small>新标的先进入私人候选池，不调用付费模型。需要生成报告请在「报告与分析」加入待分析。</small>
              {(localError || busy) && (
                <p className="negative" role="status">
                  {busy || localError}
                </p>
              )}
            </section>
            <footer>
              {!found && matching && convertible(matching) && (
                <button type="button" disabled={!!busy} onClick={() => add(symbol, 'live')}>
                  拉取最新财报
                </button>
              )}
              <button className="primary" disabled={!!busy}>
                {found ? '打开研究' : matching && convertible(matching) ? '从报告带入' : '拉取财报建模'}
              </button>
            </footer>
          </form>
        </Modal>
      ) : (
        dialog &&
        ('entries' in dialog ? (
          <WatchDialog initial={dialog} refresh={load} close={close} />
        ) : (
          <Research detail={dialog} saved={saved} close={close} watch={watch} />
        ))
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
