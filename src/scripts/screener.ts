import 'dotenv/config'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { prepare, insert, load, refresh } from '../screener/service.js'
import { scan, universe } from '../screener/market.js'
import { ticker } from '../screener/model.js'
import { monitor } from '../screener/portfolio.js'
import { gateNames, evaluate } from '../screener/valuation.js'
import { send, notify, message } from '../screener/bark.js'
import { save, write } from '../screener/storage.js'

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
  },
})
const market = z.enum(['CN', 'US', 'HK', 'ALL']).parse(o.market?.toUpperCase() || 'ALL')
const dry = !!o['dry-run']
if (market === 'HK' && ['scan', 'universe'].includes(command)) throw Error('港股仅支持监控或报告导入')
const markets = market === 'US' || market === 'CN' ? ([market] as ('US' | 'CN')[]) : (['CN', 'US'] as const)
function output(name: string, data: unknown, md: string) {
  save('runs/latest_' + name + '.json', data)
  write('runs/latest_' + name + '.md', md + '\n')
  console.log(md)
}
switch (command) {
  case 'monitor': {
    if (!o.offline) await refresh()
    const m = monitor(load(), market === 'ALL' ? undefined : [market])
    const rows = [...m.ranked, ...m.draft_ranked]
    output(
      'monitor' + (market === 'ALL' ? '' : '_' + market),
      m,
      [
        `# 研究快照 · ${m.generated_at}`,
        m.warning,
        '|代码|公司|价格|基准|安全边际|永续 IRR|十年 IRR|结论|',
        '|---|---|---:|---:|---:|---:|---:|---|',
        ...rows.map(
          (r) =>
            `|${r.symbol}|${r.name}|${r.currency} ${r.price}${r.historical ? ' (历史)' : ''}|${r.base_val}|${r.mos_pct}%|${r.irr_bound}${r.strict_perp_irr_pct}%|${r.fixed_mult_irr_pct}%|${r.draft_verdict || gateNames[r.gate_status]}|`,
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
      await notify(m, dry, !!o['force-notify'])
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
    )
    const lines = s.passed.map(
      (r) => `- ${r.symbol} ${r.name} · 评分 ${r.triage_score} · PE ${r.pe} · ${r.warnings.join('、')}`,
    )
    const title = `初筛通过 ${s.passed.length} / ${s.stats.fetched_financials_count} · ${s.generated_at}`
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
  case 'notify-test':
    console.log(await send(message('析衡 · 测试', '研究工作台通知测试'), dry))
    break
  default:
    throw Error('命令可选 monitor / universe / scan / analyze <代码> / notify-test')
}
