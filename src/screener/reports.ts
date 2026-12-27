import { readAnalysis, readManifest, valuationSummary } from '../services/repository.js'
import type { StrictDcfResult } from '../lib/dcf-engine.js'
import {
  ticker,
  marketCurrency,
  targetSchema,
  clamp,
  round,
  symbolKey,
  type Target,
  type FCFF,
  type Sentinel,
} from './model.js'
import type { Evidence } from './workflow.js'
import { createMigrationReviewSchedule, isReviewDue } from '../lib/review.js'
import { classify } from './analysis.js'
import { cnYtdEbit, type Statement } from './financials.js'
import { read } from './storage.js'

// Use an explicit period paired with the actual KPI value. Never use a future test date,
// a forecast, the report generation date, or another metric's balance sheet date.
export function kpiBaseline(k: { cadence?: string; hypothesis: string; current: number; unit: string }) {
  const explicit = /基线(?:为)?(?:截至)?\s*(\d{4}-\d{2}-\d{2})/.exec(k.cadence ?? '')?.[1]
  const match =
    /^(?:截至)?(?:(\d{4}-\d{2}-\d{2})|(\d{4})年(上半年|下半年|前三季度|一季度|全年))(?:为|确认|达)\s*([+−-]?\d+(?:\.\d+)?)([^，,；;。\s]*)/.exec(
      typeof k.hypothesis === 'string' ? k.hypothesis.trim() : '',
    )
  if (!match) return explicit
  const [, iso, year, term, number, unit] = match
  const ends: Record<string, string> = {
    上半年: '06-30',
    下半年: '12-31',
    前三季度: '09-30',
    一季度: '03-31',
    全年: '12-31',
  }
  const day = iso || year + '-' + ends[term]
  if (typeof k.unit !== 'string') return
  const expectedUnit = k.unit.trim().replace(/\s+CNY$/, '')
  if ((explicit && explicit !== day) || Number(number.replace('−', '-')) !== k.current || unit !== expectedUnit)
    return
  return day
}

interface Report {
  company: {
    symbol: string
    name: string
    currency: string
    sector?: string
    price: number
    updatedAt?: string
    market?: string
    status?: string
  }
  automation?: { generatedAt?: string; valuationGeneratedAt?: string }
  valuation: {
    strictDcf?: StrictDcfResult
    scenarios?: { value: number; probability: number }[]
    holdingYears?: number
  }
  thesis?: { oneLine?: string }
  research?: {
    id: string
    rating?: string
    title: string
    conclusion: string
    risk: string
    sourceUrls: string[]
  }[]
  kpis?: {
    id: string
    priority: string
    name: string
    current: number
    threshold: number
    unit: string
    trigger: string
    hypothesis: string
    cadence?: string
  }[]
}
type Listing = Awaited<ReturnType<typeof readManifest>>['targets'][number]
function summarize(listing: Listing, report: Report) {
  const c = report.company,
    d = report.valuation.strictDcf
  const summary = valuationSummary(report)
  const applicable = !!summary.currency && !!d?.applicable && d.tradingCurrency === summary.currency
  const base = applicable ? d?.scenarios.find((s) => s.id === 'base')?.intrinsicValuePerShare : null
  const generated = report.automation?.generatedAt || listing.analyzedAt
  return {
    ...listing,
    ...summary,
    name: c.name || listing.name,
    market: c.market || listing.market,
    analyzedAt: generated,
    key: symbolKey(listing.symbol),
    status: c.status,
    holdingYears: report.valuation.holdingYears,
    priceDate: c.updatedAt,
    valuationDate: d?.valuationDate,
    financialDate: d?.balanceSheetDate,
    valuationGeneratedAt: report.automation?.valuationGeneratedAt || generated,
    weightedMos: applicable ? d.marginOfSafetyPct : null,
    base_val: base ?? null,
    pw_val: applicable ? (summary.dcfExpectedValue ?? null) : null,
    mos_pct: base && base > 0 && summary.price ? round((1 - summary.price / base) * 100) : null,
    strict_perp_irr_pct: applicable ? (summary.dcfImpliedIrr ?? null) : null,
    dcfExpectedValue: applicable ? summary.dcfExpectedValue : undefined,
    dcfImpliedIrr: applicable ? summary.dcfImpliedIrr : undefined,
    issue: d?.applicable && !applicable ? '交易币种与报告不一致' : d?.notApplicableReason || '',
  }
}
export type ReportListing = ReturnType<typeof summarize>
// Read the listing's figures from the same file as the preview, including legacy manifests.
function evidenceFor(listing: ReportListing, report: Report): Evidence {
  const names: Record<string, string> = {
    business: '商业模式',
    moat: '护城河',
    financials: '财务',
    risk: '反方论证',
  }
  const negative: string[] = [],
    uncertain: string[] = [],
    missing: string[] = []
  for (const [key, label] of Object.entries(names)) {
    const part = report.research?.find((x) => x.id === key)
    if (
      !part?.rating ||
      !['positive', 'negative', 'uncertain'].includes(part.rating) ||
      !part.sourceUrls?.some((url) => URL.canParse(url) && /^https?:\/\//.test(url))
    )
      missing.push(label)
    if (part?.rating === 'negative') negative.push(label)
    if (part?.rating === 'uncertain') uncertain.push(label)
  }
  let native: Target | undefined
  try {
    native = fromReport(report)
  } catch {
    /* Some sectors have no convertible FCFF. */
  }
  return {
    version: listing.valuationGeneratedAt,
    status: listing.status,
    financialDate: listing.financialDate ?? undefined,
    baselineDates: Object.fromEntries(
      (report.kpis ?? []).flatMap((k) => {
        const day = kpiBaseline(k)
        return day ? [[listing.key + '-' + k.id, day]] : []
      }),
    ),
    semiannualIds: (report.kpis ?? [])
      .filter((k) => /^(半年报|中报)(?:、|及|和|与)年报(?:[；;]|$)/.test(k.cadence ?? ''))
      .map((k) => listing.key + '-' + k.id),
    // Read only when the condition explicitly requires a cumulative mainland income statement.
    get cnYtdEbit() {
      if (!/^\d{6}\.(SH|SZ)$/.test(listing.key)) return
      try {
        const data = read<Statement[][] | null>('cache/fin_cn_' + listing.key + '.json', null)
        const row = data?.[2]?.[0]
        if (!row || data?.[0]?.[0]?.REPORT_DATE !== row.REPORT_DATE) return
        return cnYtdEbit(listing.key, row)
      } catch {
        return undefined
      }
    },
    due: isReviewDue(
      listing.nextReviewAt ?? createMigrationReviewSchedule(listing.valuationGeneratedAt).nextReviewAt,
    ),
    negative,
    uncertain,
    missing,
    native,
  }
}

export async function reportCatalog(only?: Set<string>, evidence?: Map<string, Evidence>) {
  const manifest = await readManifest()
  const seen = new Set<string>()
  const items = [...manifest.targets]
    .sort((a, b) => b.analyzedAt.localeCompare(a.analyzedAt))
    .filter((r) => {
      const key = symbolKey(r.symbol)
      if (seen.has(key) || (only && !only.has(key))) return false
      seen.add(key)
      return true
    })
  const targets = await Promise.all(
    items.map(async (listing) => {
      try {
        const report = await readAnalysis<Report>(listing.symbol)
        if (symbolKey(report.company.symbol) !== symbolKey(listing.symbol)) throw Error('报告标的不一致')
        const row = summarize(listing, report)
        if (evidence) evidence.set(row.key, evidenceFor(row, report))
        return row
      } catch {
        return {
          ...summarize(listing, {
            company: {
              symbol: listing.symbol,
              name: listing.name || '',
              currency: listing.currency || '',
              price: 0,
            },
            valuation: {},
          }),
          issue: '原报告无法匹配，暂停带入',
        }
      }
    }),
  )
  return { ...manifest, targets: targets.sort((a, b) => a.key.localeCompare(b.key)) }
}
export async function reportFor(symbol: string) {
  const key = symbolKey(symbol)
  const listing = (await readManifest()).targets
    .filter((r) => symbolKey(r.symbol) === key)
    .sort((a, b) => b.analyzedAt.localeCompare(a.analyzedAt))[0]
  if (!listing) return null
  const report = await readAnalysis<Report>(listing.symbol)
  if (symbolKey(report.company.symbol) !== key) throw Error('报告代码与索引不一致')
  return { listing: summarize(listing, report), report }
}
export async function watchEvidence(symbol: string) {
  const source = await reportFor(symbol)
  return source ? evidenceFor(source.listing, source.report) : undefined
}
export async function context(symbol: string) {
  const source = await reportFor(symbol)
  if (!source) return null
  const { listing, report } = source
  const d = report.valuation.strictDcf
  const s = d?.scenarios.find((x) => x.id === 'base'),
    first = s?.years[0]
  const suggestions =
    listing.pw_val != null && s && first
      ? {
          base_wacc_pct: s.wacc.waccPct,
          terminal_g_pct: s.terminal.perpetualGrowthPct,
          base_opm_pct: first.ebitMarginPct,
          y1_growth_pct: first.yoyPct,
          capex_pct: round((first.capex / first.revenue) * 100),
        }
      : null
  return {
    listing,
    thesis: report.thesis?.oneLine,
    kpis: report.kpis || [],
    research: report.research || [],
    suggestions,
    auditWarnings: d?.auditWarnings || [],
  }
}
export function fromReport(report: Report) {
  const { company, valuation } = report,
    d = valuation.strictDcf
  if (!d?.applicable || d.scenarios.length !== 3 || !(company.price > 0))
    throw Error('报告缺少可转换的严格 DCF 或分析价，请使用最新财报建模')
  const identity = ticker(company.symbol)
  const currency = marketCurrency[identity.market]
  if (
    company.currency?.trim().toUpperCase() !== currency ||
    d.tradingCurrency !== currency ||
    !(d.fxRateToTrading > 0)
  )
    throw Error('交易币种或市场不支持自动换算，请查看原报告')
  // Convert reporting amounts and diluted shares separately to billions in the quote currency.
  // The manifest rounds FX to four decimals. Recover tiny rates from the largest positive pair.
  const largest = d.scenarios.reduce((a, b) => (a.intrinsicValuePerShare > b.intrinsicValuePerShare ? a : b))
  const ratio = largest.intrinsicValuePerShare / largest.bridge.intrinsicValuePerShareReporting
  const recover = d.fxRateToTrading < 0.1 && ratio > 0 && Math.abs(ratio - d.fxRateToTrading) < 0.000051
  const unit = (d.unitScale * (recover ? ratio : d.fxRateToTrading)) / 1e9
  const base = d.scenarios.find((s) => s.id === 'base')!,
    year = base.years[0]
  if (year.yoyPct == null || year.yoyPct <= -100 || !year.revenue) throw Error('无法还原报告基年收入')
  const revenue = year.revenue / (1 + year.yoyPct / 100)
  const bridge = base.bridge
  const shares = (bridge.effectiveDilutedShares * bridge.shareUnitScale) / 1e9
  function scenario(id: 'bear' | 'base' | 'bull'): FCFF {
    const s = valuation.strictDcf!.scenarios.find((v) => v.id === id)!
    const first = s.years[0],
      b = s.bridge
    const delta = s.years.map((y, i) => y.revenue - (s.years[i - 1]?.revenue ?? revenue))
    const pos = delta.map(Math.abs).indexOf(Math.max(...delta.map(Math.abs)))
    const nwc = delta[pos] ? s.years[pos].deltaNwc / delta[pos] : 0
    // Discount factors retain more precision than the displayed two-decimal WACC.
    const displayed = s.wacc.waccPct / 100
    const implied = (s.terminal.tvRoic / s.terminal.pvTvRoic) ** (1 / (10 + (s.stub?.fractionOfYear || 0))) - 1
    const wacc = implied > 0 && Math.abs(implied - displayed) <= 0.000051 ? implied : displayed
    return {
      prob: s.probability,
      wacc,
      ke: s.wacc.costOfEquityPct / 100,
      g: s.terminal.perpetualGrowthPct / 100,
      ronic: s.terminal.ronicPct / 100,
      tax: first.taxRatePct / 100,
      da_pct: first.da / first.revenue,
      dnwc_pct: nwc,
      rev_growths: s.years.map((y, i) => y.revenue / (s.years[i - 1]?.revenue ?? revenue) - 1),
      ebit_margins: s.years.map((y) => y.ebitMarginPct / 100),
      capex_pcts: s.years.map((y) => y.capex / y.revenue),
      report: {
        stub: s.stub?.fractionOfYear || 0,
        stubFlow: (s.stub?.fcff || 0) * unit,
        stubPeriod: s.stub?.discountPeriod || 0,
        periods: s.years.map((y) => y.discountPeriod),
        extra: s.years.map((y) => y.extraReinvestment / y.revenue),
        bridgeDelta: (b.equityValueBs - b.enterpriseValueBs) * unit,
        shares: (b.effectiveDilutedShares * b.shareUnitScale) / 1e9,
        nonOp: bridge.nonOpInvestmentsNet * unit,
      },
    }
  }
  const profile = classify(company.name, company.sector || '')
  const sentinels: Sentinel[] = []
  for (const k of report.kpis || []) {
    if (!['below', 'above'].includes(k.trigger) || !Number.isFinite(k.current) || !Number.isFinite(k.threshold))
      continue
    sentinels.push({
      id: identity.symbol + '-' + k.id,
      name: k.name,
      current: k.current,
      threshold: k.threshold,
      unit: k.unit || '',
      action: k.hypothesis || '复核原报告',
      priority: k.priority === 'P0' || k.priority === 'P2' ? k.priority : 'P1',
      op: k.trigger === 'below' ? 'lt' : 'gt',
    })
  }
  const cbNotes = (bridge.convertibles || []).map(
    (cb) =>
      `可转债 ${cb.label}：${cb.status === 'converted' ? '按转股稀释处理' : '按债务保留'}（行权价 ${cb.conversionPriceTrading}）`,
  )
  const leaseNote = `租赁口径：${bridge.leaseAccountingMode === 'capitalized_ifrs16' ? 'IFRS 16 资本化（已扣经营租赁负债）' : '现金租金计入 EBIT（不重复扣租赁负债）'}`
  return targetSchema.parse({
    ...identity,
    name: company.name,
    currency,
    model_type: 'fcff_dcf',
    evidence_tier: 'xiheng_report',
    sector: company.sector,
    report_symbol: company.symbol,
    report_date: d.valuationDate,
    report_generated_at: report.automation?.valuationGeneratedAt || report.automation?.generatedAt,
    published: {
      date: d.valuationDate,
      price: company.price,
      bear: d.scenarios.find((s) => s.id === 'bear')!.intrinsicValuePerShare,
      base: base.intrinsicValuePerShare,
      bull: d.scenarios.find((s) => s.id === 'bull')!.intrinsicValuePerShare,
      weighted: d.expectedValue,
      irr: d.reverseDcf?.impliedIrrPct ?? null,
      growth: d.reverseDcf?.implied10yRevCagrPct ?? null,
    },
    business_type: profile.cyclical ? 'cyclical_leader' : 'cash_cow',
    ai_wall: profile.ai_wall,
    real_factor: profile.factor || '待核验',
    base_rev: revenue * unit,
    dist_oe0: Math.max(0, year.fcff * unit),
    fixed_g10: clamp((base.years[9].revenue / revenue) ** 0.1 - 1, 0, 0.12),
    scenarios: { bear: scenario('bear'), base: scenario('base'), bull: scenario('bull') },
    bridge: {
      bs_date: d.balanceSheetDate || d.valuationDate,
      cash: bridge.recognizedCash * unit,
      min_op_cash: bridge.minOperatingCash * unit,
      debt:
        (Math.max(0, bridge.totalDebt - bridge.convertedDebtRemoved) +
          bridge.operatingLeaseDebt +
          bridge.provisionsTotal) *
        unit,
      non_op_net: bridge.nonOpInvestmentsNet * unit,
      nci: bridge.minorityInterestAmount * unit,
      post_bs_outflow: (bridge.postBsDividends + bridge.postBsBuybacks) * unit,
      diluted_shares: shares,
    },
    sentinels,
    analysis_notes: [
      `来自析衡 ${d.valuationDate} 严格 DCF，按报告汇率折为 ${currency}，沿用各情景股本与权益调整。原日采用报告值，改参数或跨日重算时受报表精度影响。`,
      leaseNote,
      ...cbNotes,
      '复核提示：恒定倍数暂用首年非负 FCFF 与十年营收复合增速（上限 12%）估算。请校准可分配盈余与长期增速，复核商业模式、AI 防御和因子。',
      ...(recover ? ['报告汇率精度不足，使用报告两种币种的每股价值比率近似还原。'] : []),
      ...d.auditWarnings,
    ],
  })
}
