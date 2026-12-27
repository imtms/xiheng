import 'dotenv/config'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import {
  prepare,
  insert,
  latestScan,
  persistScan,
  load,
  monitorWithContext,
  refresh,
  syncAllReports,
  refreshDueWatches,
} from '../screener/service.js'
import { scan, universe } from '../screener/market.js'
import { policy, ticker } from '../screener/model.js'
import { gateNames, evaluate } from '../screener/valuation.js'
import { send, notify, message } from '../screener/bark.js'
import { save, write } from '../screener/storage.js'
import { listTasks } from '../services/tasks.js'
import { isReviewDue } from '../lib/review.js'

const flag = { type: 'boolean' } as const,
  str = { type: 'string' } as const
const {
  positionals: [command, symbol],
  values: o,
} = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    market: str,
    limit: str,
    workers: str,
    refresh: flag,
    add: flag,
    notify: flag,
    'force-notify': flag,
    'dry-run': flag,
    offline: flag,
    loose: flag,
    'with-scan': flag,
  },
})
const market = z.enum(['CN', 'US', 'HK', 'ALL']).parse(o.market?.toUpperCase() || 'ALL')
const dry = !!o['dry-run']
if (market === 'HK' && ['scan', 'universe'].includes(command)) throw Error('港股仅支持监控或报告导入')
const markets = market === 'US' || market === 'CN' ? ([market] as ('US' | 'CN')[]) : (['CN', 'US'] as const)
function output(name: string, data: unknown, md: string) {
  if (name !== 'scan') save('runs/latest_' + name + '.json', data)
  write('runs/latest_' + name + '.md', md + '\n')
  console.log(md)
}
switch (command) {
  case 'monitor': {
    if (!o.offline) await refresh()
    const m = await monitorWithContext(market === 'ALL' ? undefined : [market])
    const rows = [...m.ranked, ...m.draft_ranked]
    output(
      'monitor' + (market === 'ALL' ? '' : '_' + market),
      m,
      [
        `# 研究快照 · ${m.generated_at}`,
        m.warning,
        '|代码|公司|价格|基准|安全边际|隐含折现率|隐含10Y增速|固定倍数回报简式|结论|',
        '|---|---|---:|---:|---:|---:|---:|---:|---|',
        ...rows.map(
          (r) =>
            `|${r.symbol}|${r.name}|${r.currency} ${r.price}${r.historical ? ' (历史)' : ''}|${r.base_val}|${r.mos_pct}%|${r.irr_bound}${r.strict_perp_irr_pct}%|${r.implied_10y_rev_cagr_pct != null ? r.implied_rev_bound + r.implied_10y_rev_cagr_pct + '%' : '—'}|${r.fixed_mult_irr_pct}%|${r.decision.label + ' · ' + r.decision.hint}|`,
        ),
        ...m.factor_audit.warnings,
        ...m.sentinels.filter((s) => s.breached).map((s) => s.symbol + ' ' + s.metric + ' · ' + s.action),
        ...m.ah_arbitrage.map(
          (a) => a.symbol + ' ' + a.connect_recommendation + ' · ' + a.offshore_recommendation,
        ),
        ...m.missing.map((s) => '缺报价 ' + s),
      ].join('\n'),
    )
    if (dry || o.notify || o['force-notify']) {
      if (o.offline && !dry) throw Error('离线模式仅支持预览通知')
      const tasks = await listTasks().catch(() => [])
      const dueReviews = tasks
        .filter((t) => t.hasAnalysis && t.nextReviewAt && isReviewDue(t.nextReviewAt))
        .map((t) => ({ symbol: t.symbol, name: t.name, nextReviewAt: t.nextReviewAt! }))
      await notify(m, dry, !!o['force-notify'], { scan: latestScan(), dueReviews })
    }
    break
  }
  case 'scan': {
    const count = z.coerce.number().int()
    const s = await scan(
      [...markets],
      count
        .min(0)
        .max(2000)
        .parse(o.limit || 0),
      count
        .min(1)
        .max(8)
        .parse(o.workers || 6),
      o.refresh,
      undefined,
      o.loose ? false : (policy.stage1_forensic_rules.strict_forensic_veto ?? true),
      load().macro,
    )
    const lines = s.passed.map(
      (r) =>
        `- ${r.symbol} ${r.name} · 评分 ${r.triage_score} · PE ${r.pe} · ${[...new Set([...r.warnings, ...(r.overfit_warnings || [])])].join('、')}`,
    )
    const title = `初筛通过 ${s.passed.length} / ${s.stats.fetched_financials_count} · ${s.generated_at}`
    persistScan(s)
    output('scan', s, ['# ' + title, ...lines].join('\n'))
    if (o.notify || dry) console.log(await send(message(title, lines.slice(0, 5).join('\n')), dry))
    break
  }
  case 'universe':
    for (const m of markets) console.log(JSON.stringify(await universe(m, o.refresh)))
    break
  case 'analyze': {
    if (!symbol || (market !== 'ALL' && ticker(symbol).market !== market))
      throw Error('请提供匹配市场的证券代码')
    const state = load(),
      { target, quote } = await prepare(symbol, 'live', state)
    console.log(JSON.stringify({ target, evaluation: evaluate(target, quote.price, state.macro) }, null, 2))
    if (o.add) insert(state, target, quote)
    break
  }
  case 'daily':
  case 'autopilot': {
    // Unattended daily pipeline: live quotes + macro + A/H backfill -> sync AI reports -> optional scan -> Bark digest.
    // Never invokes paid LLM calls, trades, or git push/deploy.
    if (!o.offline) await refresh()
    const synced = o.offline ? { imported: [], updated: [] } : await syncAllReports()
    const watchFailures = o.offline ? [] : await refreshDueWatches()
    let scanData = latestScan()
    if (o['with-scan'] && !o.offline) {
      const count = z.coerce.number().int()
      scanData = await scan(
        [...markets],
        count
          .min(0)
          .max(2000)
          .parse(o.limit || 0),
        count
          .min(1)
          .max(8)
          .parse(o.workers || 6),
        o.refresh,
        undefined,
        o.loose ? false : (policy.stage1_forensic_rules.strict_forensic_veto ?? true),
        load().macro,
      )
      persistScan(scanData)
    }
    const m = await monitorWithContext(market === 'ALL' ? undefined : [market])
    const tasks = await listTasks().catch(() => [])
    const dueReviews = tasks
      .filter((t) => t.hasAnalysis && t.nextReviewAt && isReviewDue(t.nextReviewAt))
      .map((t) => ({ symbol: t.symbol, name: t.name, nextReviewAt: t.nextReviewAt! }))
    const watchActions = m.observations.filter((s) => ['已触发', '待核实', '已到期'].includes(s.status))
    const buyZone = m.ranked.filter((r) => r.decision.actionable)
    const topScan = (scanData?.version === policy.version ? scanData.passed : [])
      .filter((r) => r.draft_verdict === '初估值得精算')
      .slice(0, 8)
    output(
      'daily',
      {
        generated_at: m.generated_at,
        synced: { imported: synced.imported, updated: synced.updated },
        buyZone,
        dueReviews,
        topScan,
        watchActions,
        watchFailures,
      },
      [
        `# 析衡每日自动巡检 · ${m.generated_at}`,
        `报告同步：新带入 ${synced.imported.length} 只 / 更新 ${synced.updated.length} 只`,
        `终审触发买点（Gate 1/2）：${buyZone.length} 只`,
        ...buyZone.map(
          (r) =>
            `- ${r.symbol} ${r.name} · ${gateNames[r.decision.gate]} · MoS ${r.mos_pct}% · 隐含折现率 ${r.strict_perp_irr_pct}%`,
        ),
        `扫描低估发现（初估值得精算）：${topScan.length} 只`,
        ...topScan.map(
          (r) =>
            `- ${r.symbol} ${r.name} · MoS ${r.mos_pct ?? '—'}% · 隐含折现率 ${r.strict_perp_irr_pct ?? '—'}% · 优先分 ${r.triage_score}`,
        ),
        ...watchFailures.map((symbol) => '- 观察财报更新失败 · ' + symbol),
        ...watchActions.map((s) => `- 终审 · ${s.symbol} ${s.priority} ${s.status} · ${s.condition}`),
        ...m.factor_audit.warnings.map((w) => `- 护栏预警：${w}`),
        ...dueReviews.map((r) => `- 报告到期复核：${r.symbol} ${r.name || ''}（${r.nextReviewAt}）`),
      ].join('\n'),
    )
    if (dry || o.notify || o['force-notify']) {
      if (o.offline && !dry) throw Error('离线模式仅支持预览通知')
      await notify(m, dry, !!o['force-notify'], { scan: scanData, dueReviews })
    }
    break
  }
  case 'notify-test':
    console.log(await send(message('析衡 · 测试', '研究工作台通知测试'), dry))
    break
  default:
    throw Error('命令可选 monitor / daily / universe / scan / analyze <代码> / notify-test')
}
