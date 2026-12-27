import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ReviewSource } from '../lib/review.js'
import { inferSector, isSectorId, type SectorId } from '../lib/sector.js'
import { requireValidSymbol } from '../lib/symbol.js'

const execFileAsync = promisify(execFile)

interface ManifestTarget {
  symbol: string
  name: string | null
  market: string | null
  sector?: SectorId
  analyzedAt: string
  price?: number | null
  currency?: string
  expectedValue?: number | null
  dcfExpectedValue?: number | null
  dcfImpliedIrr?: number | null
  nextReviewAt?: string
  reviewReason?: string
  reviewSource?: ReviewSource
}

interface TargetManifest {
  version: 1
  generatedAt: string
  targets: ManifestTarget[]
}

interface PublishableAnalysis {
  company: {
    symbol: string
    name: string
    market: string
    sector?: SectorId
    price?: number
    currency?: string
  }
  valuation?: {
    scenarios: Array<{ value: number; probability: number }>
    strictDcf?: {
      applicable?: boolean
      expectedValue?: number | null
      reverseDcf?: { impliedIrrPct?: number | null } | null
    }
  }
  thesis?: Record<string, unknown>
  research?: Array<Record<string, unknown>>
  automation?: {
    generatedAt?: string
    nextReviewAt?: string
    reviewReason?: string
    reviewSource?: ReviewSource
  }
}

export const frontendRepoPath = path.resolve(
  process.env.FRONTEND_REPO_PATH?.trim() || path.resolve(process.cwd(), '../stock-analysis-web'),
)

const manifestPath = path.join(frontendRepoPath, 'public/data/index.json')
const targetsDirectory = path.join(frontendRepoPath, 'public/data/targets')

const writeAtomic = async (filePath: string, contents: string) => {
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.tmp`
  await writeFile(temporaryPath, contents, 'utf8')
  await rename(temporaryPath, filePath)
}
const writeJsonAtomic = (filePath: string, value: unknown) =>
  writeAtomic(filePath, JSON.stringify(value, null, 2) + '\n')

export const valuationSummary = (analysis: {
  company: { price?: number; currency?: string }
  valuation?: Partial<NonNullable<PublishableAnalysis['valuation']>>
}) => {
  const price = analysis.company.price
  const scenarios = analysis.valuation?.scenarios ?? []
  const hasValuation =
    scenarios.length > 0 &&
    scenarios.every((scenario) => Number.isFinite(scenario.value) && Number.isFinite(scenario.probability))
  const strictDcf = analysis.valuation?.strictDcf
  const dcfExpectedValue =
    strictDcf?.applicable &&
    typeof strictDcf.expectedValue === 'number' &&
    Number.isFinite(strictDcf.expectedValue)
      ? strictDcf.expectedValue
      : undefined
  const dcfImpliedIrr =
    strictDcf?.applicable &&
    typeof strictDcf.reverseDcf?.impliedIrrPct === 'number' &&
    Number.isFinite(strictDcf.reverseDcf.impliedIrrPct)
      ? strictDcf.reverseDcf.impliedIrrPct
      : undefined
  return {
    price: typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null,
    currency: analysis.company.currency?.trim().toUpperCase() || '',
    expectedValue: hasValuation
      ? scenarios.reduce((total, scenario) => total + scenario.value * (scenario.probability / 100), 0)
      : null,
    dcfExpectedValue,
    dcfImpliedIrr,
  }
}

export const readManifest = async (): Promise<TargetManifest> => {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as TargetManifest
    if (!Array.isArray(manifest.targets)) throw Error('报告索引格式异常，已停止更新')
    return {
      version: 1,
      generatedAt: manifest.generatedAt,
      targets: manifest.targets,
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : ''
    if (code === 'ENOENT') return { version: 1, generatedAt: new Date().toISOString(), targets: [] }
    throw error
  }
}

export const readAnalysis = async <T>(rawSymbol: string): Promise<T> => {
  const symbol = requireValidSymbol(rawSymbol)
  return JSON.parse(await readFile(path.join(targetsDirectory, `${symbol}.json`), 'utf8')) as T
}

// Risk jobs may run in parallel, but a manifest read/modify/write must be indivisible.
let manifestWrites = Promise.resolve()
function changeManifest<T>(write: () => Promise<T>) {
  const result = manifestWrites.then(write)
  manifestWrites = result.then(
    () => {},
    () => {},
  )
  return result
}

type Finish = () => Promise<unknown>
async function previousFile(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return null
  }
}

// Restore exact bytes if the index or the associated task update fails after a file change.
async function writeReport(
  targets: string[],
  analysis: PublishableAnalysis | null,
  index: TargetManifest | null,
  finish?: Finish,
) {
  const changed = new Map<string, string | null>()
  const oldIndex = index && (await previousFile(manifestPath))
  const restore = (file: string, data: string | null) =>
    data === null ? unlink(file) : writeAtomic(file, data)
  let indexWritten = false
  try {
    for (const target of targets) {
      const previous = await previousFile(target)
      if (analysis) await writeJsonAtomic(target, analysis)
      else if (previous !== null) await unlink(target)
      else continue
      changed.set(target, previous)
    }
    if (index) {
      await writeJsonAtomic(manifestPath, index)
      indexWritten = true
    }
    await finish?.()
  } catch (e) {
    const undo = [...changed].map(([file, previous]) => restore(file, previous))
    if (indexWritten) undo.push(restore(manifestPath, oldIndex))
    await Promise.all(undo)
    throw e
  }
  return changed.size > 0
}

export const saveAnalysis = <T extends PublishableAnalysis>(analysis: T, finish?: Finish) =>
  changeManifest(async () => {
    const symbol = requireValidSymbol(analysis.company.symbol)
    const analyzedAt = analysis.automation?.generatedAt || new Date().toISOString()
    const targetPath = path.join(targetsDirectory, `${symbol}.json`)
    const manifest = await readManifest()
    const nextTarget: ManifestTarget = {
      symbol,
      name: analysis.company.name,
      market: analysis.company.market,
      sector: isSectorId(analysis.company.sector) ? analysis.company.sector : inferSector(analysis),
      analyzedAt,
      ...valuationSummary(analysis),
      ...(analysis.automation?.nextReviewAt ? { nextReviewAt: analysis.automation.nextReviewAt } : {}),
      ...(analysis.automation?.reviewReason ? { reviewReason: analysis.automation.reviewReason } : {}),
      ...(analysis.automation?.reviewSource ? { reviewSource: analysis.automation.reviewSource } : {}),
    }
    const targets = [nextTarget, ...manifest.targets.filter((target) => target.symbol !== symbol)].sort(
      (left, right) => left.symbol.localeCompare(right.symbol),
    )

    await writeReport(
      [targetPath],
      analysis,
      { version: 1, generatedAt: new Date().toISOString(), targets },
      finish,
    )
  })

export const rebuildManifestSectors = () =>
  changeManifest(async () => {
    const manifest = await readManifest()
    let changed = 0
    const counts: Partial<Record<SectorId, number>> = {}
    const targets: ManifestTarget[] = []

    for (const target of manifest.targets) {
      const analysis = await readAnalysis<PublishableAnalysis>(target.symbol)
      const sector = isSectorId(analysis.company.sector) ? analysis.company.sector : inferSector(analysis)
      counts[sector] = (counts[sector] ?? 0) + 1
      if (target.sector !== sector) changed += 1
      targets.push({ ...target, sector })
    }

    if (changed > 0) {
      await writeJsonAtomic(manifestPath, {
        version: 1,
        generatedAt: new Date().toISOString(),
        targets,
      } satisfies TargetManifest)
    }

    return { total: targets.length, changed, counts }
  })

export const rebuildManifestValuations = () =>
  changeManifest(async () => {
    const manifest = await readManifest()
    let changed = 0
    const targets: ManifestTarget[] = []

    for (const target of manifest.targets) {
      const summary = valuationSummary(await readAnalysis<PublishableAnalysis>(target.symbol))
      if (
        target.price !== summary.price ||
        target.currency !== summary.currency ||
        target.expectedValue !== summary.expectedValue ||
        target.dcfExpectedValue !== summary.dcfExpectedValue ||
        target.dcfImpliedIrr !== summary.dcfImpliedIrr
      )
        changed += 1
      targets.push({ ...target, ...summary })
    }

    if (changed > 0) {
      await writeJsonAtomic(manifestPath, {
        ...manifest,
        generatedAt: new Date().toISOString(),
        targets,
      })
    }

    return { total: targets.length, changed }
  })

export const deleteAnalysis = (raw: string | string[], finish?: Finish) =>
  changeManifest(async () => {
    const symbols = new Set((typeof raw === 'string' ? [raw] : raw).map(requireValidSymbol))
    const paths = [...symbols].map((s) => path.join(targetsDirectory, s + '.json'))
    const manifest = await readManifest()
    const targets = manifest.targets.filter((t) => !symbols.has(t.symbol))
    const index =
      targets.length === manifest.targets.length
        ? null
        : { ...manifest, generatedAt: new Date().toISOString(), targets }
    const removedFile = await writeReport(paths, null, index, finish)
    return { removed: removedFile || !!index }
  })

const runGit = (args: string[]) => execFileAsync('git', ['-C', frontendRepoPath, ...args])

export const pushAnalyses = async (symbols: string[], deletedSymbols: string[] = []) => {
  const validSymbols = [...new Set(symbols.map(requireValidSymbol))]
  const validDeletedSymbols = [...new Set(deletedSymbols.map(requireValidSymbol))]
  if (validSymbols.length === 0 && validDeletedSymbols.length === 0) return { committed: false }

  await runGit([
    'add',
    '-A',
    '--',
    'public/data/index.json',
    ...validSymbols.map((symbol) => `public/data/targets/${symbol}.json`),
    ...validDeletedSymbols.map((symbol) => `public/data/targets/${symbol}.json`),
  ])
  let committed = false
  try {
    await runGit(['diff', '--cached', '--quiet'])
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 1) throw error
    const message =
      validSymbols.length === 0 && validDeletedSymbols.length === 1
        ? `Delete ${validDeletedSymbols[0]} analysis`
        : validDeletedSymbols.length === 0 && validSymbols.length === 1
          ? `Publish ${validSymbols[0]} analysis`
          : `Publish ${validSymbols.length + validDeletedSymbols.length} stock analysis changes`
    await runGit(['commit', '-m', message])
    committed = true
  }

  await runGit(['pull', '--rebase', 'origin', 'main'])
  await runGit(['push', 'origin', 'main'])
  return { committed }
}
