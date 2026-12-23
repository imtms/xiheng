import { policy, now } from './model.js'
import type { Monitor } from './portfolio.js'
import { read, save } from './storage.js'
type AlertState = {
  gates: Record<string, string>
  sentinels: Record<string, boolean>
  ah_winners: Record<string, string>
}
function webhook() {
  const raw = process.env.BARK_WEBHOOK_URL?.trim()
  if (!raw) return
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url
  } catch {
    /* Do not expose a malformed credential in an exception. */
  }
}
export function barkStatus() {
  const url = webhook()
  return { configured: !!url, target: url ? url.origin + '/••••' : '' }
}
export const message = (title: string, body: string, urgent = false) => ({
  title,
  body,
  group: policy.bark_alerts.group,
  level: urgent ? 'timeSensitive' : 'active',
  sound: 'minuet',
})
export function alerts(
  report: Monitor,
  force = false,
  previous: AlertState = read('state.json', { gates: {}, sentinels: {}, ah_winners: {} }),
) {
  const next = structuredClone(previous),
    out: ReturnType<typeof message>[] = []
  const cfg = policy.bark_alerts
  if (cfg.notify_on_gate_upgrade) {
    for (const gate of ['GATE_2_ADD_CORE', 'GATE_1_STARTER']) {
      const lines = report.ranked
        .filter((r) => r.gate_status === gate && (force || previous.gates[r.symbol] !== gate))
        .map(
          (r) =>
            `${r.symbol} ${r.name} · ${r.currency} ${r.price} · MoS ${r.mos_pct}% · 永续 IRR ${r.strict_perp_irr_pct}% · 10Y IRR ${r.fixed_mult_irr_pct}%`,
        )
      if (lines.length)
        out.push(
          message(
            (gate === 'GATE_2_ADD_CORE' ? 'Gate 2 重仓' : 'Gate 1 观察') + ' · ' + lines.length + ' 只',
            lines.join('\n'),
            gate === 'GATE_2_ADD_CORE',
          ),
        )
    }
    for (const r of report.ranked) next.gates[r.symbol] = r.gate_status
  }
  if (cfg.notify_on_sentinel_breach) {
    const lines = report.sentinels
      .filter((s) => s.breached && (force || !previous.sentinels[s.sentinel_id]))
      .map(
        (s) =>
          `[${s.priority}] ${s.symbol} · ${s.metric} ${s.current}${s.unit} · 阈值 ${s.op} ${s.threshold}${s.unit} · ${s.action}`,
      )
    if (lines.length) out.push(message('证伪哨兵 · ' + lines.length + ' 项触发', lines.join('\n'), true))
    for (const s of report.sentinels) next.sentinels[s.sentinel_id] = s.breached
  }
  if (cfg.notify_on_ah_arbitrage_flip) {
    const lines = report.ah_arbitrage
      .filter(
        (a) => force || (previous.ah_winners[a.symbol] && previous.ah_winners[a.symbol] !== a.winner_connect),
      )
      .map((a) => `${a.symbol} H 股折价 ${a.h_discount_pct}% · ${a.connect_recommendation}`)
    if (lines.length) out.push(message('A/H 税后比价切换', lines.join('\n')))
    for (const a of report.ah_arbitrage) next.ah_winners[a.symbol] = a.winner_connect
  }
  return { alerts: out, next }
}
export async function send(payload: ReturnType<typeof message>, dry_run = true) {
  const result = { dry_run, payload, ...barkStatus() },
    url = webhook()
  if (dry_run) return { ...result, sent: false }
  if (!url) throw Error('尚未配置 Bark 地址')
  const ok = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  })
    .then(async (r) => r.ok && ((await r.json()) as { code: number }).code === 200)
    .catch(() => false)
  if (!ok) throw Error('Bark 未确认送达，请检查配置')
  return { ...result, sent: true }
}
export async function notify(report: Monitor, dry: boolean, force: boolean) {
  const data = alerts(report, dry || force)
  for (const msg of data.alerts) console.log(await send(msg, dry))
  if (!dry) save('state.json', { ...data.next, last_run_at: now() })
}
