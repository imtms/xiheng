import { policy, now } from './model.js'
import type { Monitor } from './portfolio.js'
import type { Scan } from './market.js'
import { read, save } from './storage.js'

type AlertState = {
  gates: Record<string, string>
  sentinels: Record<string, boolean>
  ah_winners: Record<string, string>
  factors?: Record<string, boolean>
  scan_candidates?: string[]
  due_reviews?: string[]
}
export type ExtraAlerts = {
  scan?: Scan | null
  dueReviews?: { symbol: string; name?: string | null; nextReviewAt: string }[]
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
  extra?: ExtraAlerts,
) {
  const next: AlertState = {
    gates: { ...previous.gates },
    sentinels: { ...previous.sentinels },
    ah_winners: { ...previous.ah_winners },
    factors: { ...(previous.factors || {}) },
    scan_candidates: [...(previous.scan_candidates || [])],
    due_reviews: [...(previous.due_reviews || [])],
  }
  const out: ReturnType<typeof message>[] = []
  const cfg = policy.bark_alerts
  if (cfg.notify_on_gate_upgrade) {
    for (const gate of ['GATE_2_ADD_CORE', 'GATE_1_STARTER']) {
      const lines = report.ranked
        .filter(
          (r) =>
            r.decision.actionable && r.decision.gate === gate && (force || previous.gates[r.symbol] !== gate),
        )
        .map(
          (r) =>
            `${r.symbol} ${r.name} · ${r.currency} ${r.price} · MoS ${r.mos_pct}% · 隐含折现率 ${r.strict_perp_irr_pct}% · 固定倍数回报简式 ${r.fixed_mult_irr_pct}%`,
        )
      if (lines.length)
        out.push(
          message(
            (gate === 'GATE_2_ADD_CORE' ? 'Gate 2 价格达标' : 'Gate 1 价格达标') + ' · ' + lines.length + ' 只',
            lines.join('\n'),
            gate === 'GATE_2_ADD_CORE',
          ),
        )
    }
    for (const r of report.ranked) if (!r.historical) next.gates[r.symbol] = r.decision.gate
  }
  if (cfg.notify_on_sentinel_breach) {
    const lines = report.sentinels
      .filter((s) => s.breached && (force || !previous.sentinels[s.sentinel_id]))
      .map(
        (s) =>
          `[${s.priority}] ${s.symbol} · ${s.condition}${s.kind === 'number' ? ' · 实际 ' + s.current + s.unit : ''} · ${s.action}`,
      )
    if (lines.length) out.push(message('证伪哨兵 · ' + lines.length + ' 项触发', lines.join('\n'), true))
    for (const s of report.sentinels)
      if (s.breached || s.status === '未触发') next.sentinels[s.sentinel_id] = s.breached
  }
  if (cfg.notify_on_ah_arbitrage_flip) {
    const verifiedAh = report.ah_arbitrage.filter((a) => a.review_status === 'verified')
    const lines = verifiedAh
      .filter(
        (a) => force || (previous.ah_winners[a.symbol] && previous.ah_winners[a.symbol] !== a.winner_connect),
      )
      .map((a) => `${a.symbol} H 股折价 ${a.h_discount_pct}% · ${a.connect_recommendation}`)
    if (lines.length) out.push(message('A/H 税后比价切换', lines.join('\n')))
    for (const a of verifiedAh) next.ah_winners[a.symbol] = a.winner_connect
  }
  if (report.factor_audit.warnings.length) {
    const prevFactors = previous.factors || {}
    const freshWarnings = report.factor_audit.warnings.filter((w) => force || !prevFactors[w])
    if (freshWarnings.length)
      out.push(message('组合集中度护栏预警 · ' + freshWarnings.length + ' 项', freshWarnings.join('\n'), true))
    next.factors = Object.fromEntries(report.factor_audit.warnings.map((w) => [w, true]))
  } else {
    next.factors = {}
  }
  if (cfg.notify_on_new_scan_candidates && extra?.scan?.version === policy.version && extra.scan.passed.length) {
    const seen = new Set(previous.scan_candidates || [])
    const fresh = extra.scan.passed.filter((r) => force || !seen.has(r.symbol))
    if (fresh.length)
      out.push(
        message(
          '新扫描初筛候选 · ' + fresh.length + ' 只',
          fresh
            .slice(0, 6)
            .map(
              (r) =>
                `${r.symbol} ${r.name}` +
                (r.mos_pct != null ? ` · MoS ${r.mos_pct}%` : '') +
                (r.strict_perp_irr_pct != null ? ` · 隐含折现率 ${r.strict_perp_irr_pct}%` : '') +
                ` · 优先分 ${r.triage_score} · ${r.draft_verdict || "待复核"}`,
            )
            .join('\n'),
        ),
      )
    next.scan_candidates = extra.scan.passed.map((r) => r.symbol)
  }
  if (extra?.dueReviews?.length) {
    const seenDue = new Set(previous.due_reviews || [])
    const freshDue = extra.dueReviews.filter((r) => force || !seenDue.has(r.symbol + '@' + r.nextReviewAt))
    if (freshDue.length)
      out.push(
        message(
          '析衡报告复核到期 · ' + freshDue.length + ' 只',
          freshDue.map((r) => `${r.symbol} ${r.name || ''} · 到期日 ${r.nextReviewAt}`).join('\n'),
        ),
      )
    next.due_reviews = extra.dueReviews.map((r) => r.symbol + '@' + r.nextReviewAt)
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
export async function notify(report: Monitor, dry: boolean, force: boolean, extra?: ExtraAlerts) {
  const data = alerts(report, dry || force, undefined, extra)
  for (const msg of data.alerts) console.log(await send(msg, dry))
  if (!dry) save('state.json', { ...data.next, last_run_at: now() })
}
