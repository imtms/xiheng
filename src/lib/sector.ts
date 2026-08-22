export const sectorIds = [
  'technology',
  'healthcare',
  'industrial',
  'energy',
  'consumer',
  'financial',
  'materials',
  'funds',
  'other',
] as const

export type SectorId = typeof sectorIds[number]

export const sectorLabels: Record<SectorId, string> = {
  technology: '科技与半导体',
  healthcare: '医疗健康',
  industrial: '工业与基础设施',
  energy: '能源与公用事业',
  consumer: '消费与互联网',
  financial: '金融与支付',
  materials: '材料与资源',
  funds: '基金与多元资产',
  other: '其他',
}

export const isSectorId = (value: unknown): value is SectorId =>
  typeof value === 'string' && sectorIds.includes(value as SectorId)

interface SectorAnalysis {
  company: {
    symbol: string
    name: string
    market: string
    sector?: unknown
  }
  thesis?: Record<string, unknown>
  research?: Array<Record<string, unknown>>
}

const symbolGroups: Partial<Record<SectorId, Set<string>>> = {
  technology: new Set([
    '688008.SH', 'AAPL', 'ADSK', 'AMAT', 'AMD', 'AMKR', 'APH', 'ARM', 'AVGO', 'COHR',
    'GOOGL', 'IFX.DE', 'INTC', 'LRCX', 'MSFT', 'MU', 'NVDA', 'QCOM', 'SKHY', 'TER', 'TSM',
  ]),
  healthcare: new Set([
    '300760.SZ', '603259.SH', 'ABT', 'ALNY', 'ARGX', 'AZN', 'BEAM', 'BMY', 'BSX', 'DHR',
    'GEHC', 'GMAB', 'GSK', 'INCY', 'INSM', 'IOVA', 'ISRG', 'JNJ', 'KRYS', 'LLY', 'MDGL',
    'MRK', 'NBIX', 'NTRA', 'NVO', 'PFE', 'REGN', 'RLAY', 'RMD', 'RXRX', 'SDGR', 'SYK',
    'TEM', 'TGTX', 'TWST', 'VRTX',
  ]),
  industrial: new Set([
    'ABBN.SW', 'BWXT', 'CAT', 'EME', 'ETN', 'GE', 'HON', 'HUBB', 'LR.PA', 'PWR', 'SIE.DE',
    'SPCX', 'SU.PA', 'TT', 'VRT', 'WM',
  ]),
  energy: new Set([
    '300274.SZ', '300750.SZ', '600900', 'CEG', 'COP', 'CVX', 'ENR.DE', 'EQT', 'GEV', 'LNG',
    'NEE', 'NRG', 'SMR', 'TLN', 'VST',
  ]),
  consumer: new Set(['000333.SZ', '0700.HK', '2020.HK', '9988.HK', 'AMZN', 'PG', 'TSLA']),
  financial: new Set(['COIN', 'JPM', 'MA', 'SCHW', 'V']),
  materials: new Set(['600309.SH', '601899.SH', 'LIN', 'MLI']),
  funds: new Set(['SMT.L', 'URA', 'VOO', 'VXUS']),
}

const keywordRules: Array<[Exclude<SectorId, 'other'>, RegExp[]]> = [
  ['funds', [/\bETF\b/i, /\bFUND\b/i, /INVESTMENT TRUST/i, /基金|投资信托/i]],
  ['healthcare', [
    /PHARMA|THERAPEUT|BIOTECH|BIOSCI|HEALTHCARE|MEDICAL|SURGICAL|DIAGNOST/i,
    /CLINICAL|PATIENT|DRUG|DISEASE|ONCOLOG|IMMUNO|GENE THERAPY|RNA/i,
    /医药|医疗|生物|临床|药物|疾病|患者|诊断/i,
  ]],
  ['technology', [
    /SEMICONDUCT|SOFTWARE|COMPUT|MICROELECTRON|CHIP|CLOUD|DATA CENTER/i,
    /ARTIFICIAL INTELLIGENCE|MACHINE LEARNING|CYBERSECURITY/i,
    /科技|半导体|芯片|软件|云计算|数据中心|人工智能/i,
  ]],
  ['financial', [
    /BANK|FINANCIAL|BROKER|PAYMENT|CREDIT CARD|ASSET MANAGEMENT|INSURANCE/i,
    /CRYPTO|DIGITAL ASSET|EXCHANGE/i,
    /银行|金融|券商|支付|保险|数字资产|交易所/i,
  ]],
  ['energy', [
    /ENERGY|ELECTRICITY|POWER GENERATION|UTILITY|PETROLEUM|OIL AND GAS|NATURAL GAS/i,
    /NUCLEAR|URANIUM|RENEWABLE|SOLAR|WIND POWER|BATTERY/i,
    /能源|电力|公用事业|石油|天然气|核能|铀|光伏|风电|电池/i,
  ]],
  ['materials', [
    /CHEMICAL|MINING|COPPER|METAL|INDUSTRIAL GAS|SPECIALTY MATERIAL/i,
    /化工|矿业|铜|金属|工业气体|基础材料/i,
  ]],
  ['consumer', [
    /CONSUMER|RETAIL|E-COMMERCE|APPAREL|SPORTSWEAR|HOUSEHOLD|BEVERAGE|FOOD/i,
    /AUTOMOTIVE|ELECTRIC VEHICLE|ADVERTISING PLATFORM/i,
    /消费|零售|电商|服饰|体育|家电|汽车|广告平台/i,
  ]],
  ['industrial', [
    /INDUSTRIAL|AEROSPACE|MACHINERY|ELECTRIFICATION|INFRASTRUCTURE|CONSTRUCTION/i,
    /AUTOMATION|HVAC|ELECTRICAL EQUIPMENT|ENGINEERING/i,
    /工业|航空航天|机械|电气化|基础设施|建筑|自动化|装备/i,
  ]],
]

const searchableText = (analysis: SectorAnalysis) => [
  analysis.company.name,
  analysis.company.market,
  ...Object.values(analysis.thesis ?? {}),
  ...(analysis.research ?? []).flatMap((module) => Object.values(module)),
].filter((value): value is string => typeof value === 'string').join(' ')

export const inferSector = (analysis: SectorAnalysis): SectorId => {
  if (isSectorId(analysis.company.sector)) return analysis.company.sector

  const symbol = analysis.company.symbol.trim().toUpperCase()
  for (const [sector, symbols] of Object.entries(symbolGroups) as Array<[SectorId, Set<string>]>) {
    if (symbols.has(symbol)) return sector
  }

  const text = searchableText(analysis)
  const scores = keywordRules.map(([sector, patterns], priority) => ({
    sector,
    priority,
    score: patterns.reduce((score, pattern) => score + (pattern.test(text) ? 1 : 0), 0),
  })).sort((left, right) => right.score - left.score || left.priority - right.priority)

  return scores[0]?.score ? scores[0].sector : 'other'
}
