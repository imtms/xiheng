import 'dotenv/config'
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { macroSchema, targetSchema } from '../screener/model.js'
import { initial, targets, monitor } from '../screener/portfolio.js'
import { stateDir, save } from '../screener/storage.js'
import { commit } from '../screener/service.js'

const [dir, option] = process.argv.slice(2)
if (!dir || (option && option !== '--dry-run')) throw Error('import-screener <旧版 data 目录> [--dry-run]')
const legacy = (name: string) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
const row = z.object({
  symbol: z.string(),
  quote_code: z.string(),
  model_type: z.string(),
  price: z.number().positive(),
  change_pct: z.number().default(0),
  gate_status: z.string(),
  base_val: z.number(),
})
const old = z
  .object({
    generated_at: z.string(),
    macro: macroSchema,
    ranked: z.array(row),
    draft_ranked: z.array(row),
    ah_arbitrage: z.array(z.object({ ah_pair_code: z.string(), h_price_hkd: z.number().positive() })),
  })
  .parse(legacy('runs/latest_monitor.json'))
const s = initial()
s.generated_at = old.generated_at
s.macro = old.macro
s.custom = z.array(targetSchema).parse(legacy('user_watchlist.json'))
const members = targets(s)
if (new Set(s.custom.map((t) => t.symbol)).size !== s.custom.length) throw Error('自选记录存在重复代码')
for (const [stage, list] of [
  ['verified', old.ranked],
  ['draft', old.draft_ranked],
] as const) {
  for (const r of list) {
    const t = members.get(r.symbol)
    if (
      !t ||
      t.review_status !== stage ||
      t.model_type !== r.model_type ||
      t.quote_code !== r.quote_code ||
      s.quotes[r.quote_code]
    )
      throw Error('请先在旧版更新完整快照 · ' + r.symbol)
    s.quotes[r.quote_code] = { price: r.price, change_pct: r.change_pct }
  }
}
for (const pair of old.ah_arbitrage) s.quotes[pair.ah_pair_code] = { price: pair.h_price_hkd, change_pct: 0 }
const result = monitor(s)
if (result.missing.length) throw Error('缺少行情 ' + result.missing.join(','))
for (const r of [...result.ranked, ...result.draft_ranked]) {
  const prev = [...old.ranked, ...old.draft_ranked].find((t) => r.symbol === t.symbol)!
  if (r.gate_status !== prev.gate_status || Math.abs(r.base_val - prev.base_val) > 0.011)
    throw Error(
      '估值对照未通过 · ' +
        r.symbol +
        ' ' +
        prev.base_val +
        ' / ' +
        r.base_val +
        ' ' +
        prev.gate_status +
        ' / ' +
        r.gate_status,
    )
}
const files = [
  'runs/latest_scan.json',
  'cache/sec_cik_map.json',
  'cache/cn_index_000300.json',
  'cache/cn_index_000510.json',
  'cache/us_index_NDX100.json',
  'cache/us_index_SP500.json',
  'state.json',
]
const extras = files
  .filter((f) => existsSync(path.join(dir, f)))
  .map((f) => {
    const data = legacy(f)
    if (f === 'runs/latest_scan.json')
      z.object({
        stats: z.object({ passed_count: z.number() }),
        passed: z.array(z.object({ symbol: z.string() })),
        rejected: z.array(z.object({ symbol: z.string() })),
      }).parse(data)
    return { f, data, mtime: statSync(path.join(dir, f)).mtime }
  })
if (!option) {
  if (['portfolio.json', ...files].some((f) => existsSync(path.join(stateDir, f))))
    throw Error('目标已有私人数据，未覆盖')
  commit(s, 0, undefined, 'initial-import')
  for (const { f, data, mtime } of extras) {
    save(f, data)
    utimesSync(path.join(stateDir, f), mtime, mtime)
  }
}
console.log(
  option || '已导入',
  s.generated_at,
  '终审',
  result.ranked.length,
  '候选',
  result.draft_ranked.length,
  '自选及覆盖',
  s.custom.length,
  'A/H',
  result.ah_arbitrage.length,
  '辅助文件',
  extras.length,
)
