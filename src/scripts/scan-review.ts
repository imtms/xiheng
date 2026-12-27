import { cohorts, type Outcome } from '../screener/cohorts.js'
import type { Scan } from '../screener/market.js'

const [path, followup] = Bun.argv.slice(2)
if (!path) throw Error('请提供归档的扫描 JSON 路径，可选第二个参数为随访 JSON 数组')
const scan: Scan = await Bun.file(path).json()
const outcomes: Outcome[] = followup ? await Bun.file(followup).json() : []
console.log(JSON.stringify(cohorts(scan, outcomes), null, 2))
