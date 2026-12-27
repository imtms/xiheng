import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Only synthetic data; safe to run without network or production credentials.
const work = await mkdtemp(path.join(tmpdir(), 'xiheng-bun-smoke-'))
const bundles = path.resolve(process.env.BUNDLE_DIRECTORY || 'dist')
const app = path.join(work, 'app')
const frontend = path.join(work, 'frontend')
const tasks = path.join(work, 'tasks.json')
const quote = {
  company: { symbol: 'AAPL', name: 'Test Company', market: 'NASDAQ', sector: 'technology', price: 100, currency: 'USD' },
  valuation: { scenarios: [{ value: 80, probability: 25 }, { value: 120, probability: 50 }, { value: 160, probability: 25 }] },
  automation: { generatedAt: new Date().toISOString() },
}

let server: ReturnType<typeof Bun.spawn> | undefined
try {
  await cp(bundles, app, { recursive: true })
  await mkdir(path.join(frontend, 'dist/assets'), { recursive: true })
  await mkdir(path.join(frontend, 'public/data/targets'), { recursive: true })
  await writeFile(path.join(frontend, 'dist/index.html'), '<!doctype html><title>preview-smoke</title>')
  await writeFile(path.join(frontend, 'dist/assets/smoke.js'), '/* smoke */')
  await writeFile(path.join(frontend, 'public/data/targets/AAPL.json'), JSON.stringify(quote))
  await writeFile(path.join(frontend, 'public/data/index.json'), JSON.stringify({
    version: 1, generatedAt: quote.automation.generatedAt,
    targets: [{ symbol: 'AAPL', price: 88, currency: 'CNY', dcfExpectedValue: 150, name: 'Test Company', market: 'NASDAQ', analyzedAt: quote.automation.generatedAt }],
  }))
  const initialManifest = await readFile(path.join(frontend, 'public/data/index.json'), 'utf8')
  const testGit = process.env.SMOKE_GIT === '1'
  const git = (directory: string, args: string[]) => {
    const result = Bun.spawnSync(['git', '-C', directory, ...args], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    })
    assert.equal(result.exitCode, 0, result.stderr.toString())
    return result.stdout.toString()
  }
  const remote = path.join(work, 'remote.git')
  if (testGit) {
    git(work, ['init', '--bare', remote])
    git(frontend, ['init', '-b', 'main'])
    git(frontend, ['config', 'user.name', 'Smoke Test'])
    git(frontend, ['config', 'user.email', 'smoke@example.invalid'])
    git(frontend, ['add', '.'])
    git(frontend, ['commit', '-m', 'Synthetic fixture'])
    git(frontend, ['remote', 'add', 'origin', remote])
    git(frontend, ['push', '-u', 'origin', 'main'])
  }

  const socket = createServer()
  await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve))
  const address = socket.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()))
  const env = {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), TASKS_FILE: tasks,
    FRONTEND_REPO_PATH: frontend, OPENAI_API_KEY: '', OPENAI_BASE_URL: '', BARK_WEBHOOK_URL: '',
    NODE_ENV: 'production',
  }
  server = Bun.spawn([process.execPath, path.join(app, 'index.js')], { cwd: work, env, stdout: 'inherit', stderr: 'inherit' })
  const base = `http://127.0.0.1:${port}`
  let ready = false
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { ready = (await fetch(`${base}/api/health`)).ok } catch {}
    if (ready) break
    if (server.exitCode !== null) throw new Error('Bundled server exited before becoming ready')
    await Bun.sleep(50)
  }
  assert.ok(ready, 'Bundled server did not become ready')
  const health = await (await fetch(`${base}/api/health`)).json()
  assert.equal(health.ok, true)
  assert.equal(health.analysisModel, 'gpt-6.3-astra')
  assert.equal(health.publishedTargets, 1)
  const screener = async (path: string) => (await fetch(base + '/api/screener/' + path)).json()
  const listing = (await screener('reports')).targets[0]
  assert.deepEqual([listing.price, listing.currency, listing.expectedValue, listing.pw_val], [100, 'USD', 120, null])
  assert.equal(listing.dcfExpectedValue, undefined)
  const admin = await fetch(base)
  assert.ok((await admin.text()).includes('析衡'))
  assert.equal(admin.headers.get('x-frame-options'), 'DENY')
  assert.equal((await fetch(`${base}/workbench/app.js`)).status, 200)
  assert.equal((await fetch(`${base}/workbench/app.css`)).status, 200)
  const privatePath = path.join(work, 'screener/portfolio.json')
  await mkdir(path.dirname(privatePath))
  const snapshot = JSON.stringify({
    version: 1, revision: 1, generated_at: '2026-12-20 21:00:00', custom: [],
    macro: { hkd_cny: 0.85, usd_cny: 7.1, us_10y_rf: 0.045, cn_10y_rf: 0.02 },
    quotes: { usLII: { price: 100 }, usCB: { price: 210, historical: true } },
  })
  await writeFile(privatePath, snapshot)
  const post = (endpoint: string, body: unknown) => fetch(base + '/api/screener/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const draft = { symbol: 'LII', revision: 1, changes: { base_wacc_pct: 10.18 }, status: 'draft' }
  const trial = await post('calibrate/preview', { symbol: draft.symbol, changes: draft.changes, price: 90 })
  const trialData = await trial.json()
  assert.equal(trialData.price, 90)
  assert.equal(typeof trialData.implied_10y_rev_cagr_pct, 'number')
  assert.equal((await post('watchlist/update', { ...draft, price: 90 })).status, 400)
  assert.equal((await post('watchlist/update', { ...draft, symbol: 'CB', status: 'verified' })).status, 400)
  assert.equal((await (await post('bark/test', {})).json()).sent, false)
  assert.equal(await readFile(privatePath, 'utf8'), snapshot)
  const changed = await (await post('watchlist/update', draft)).json()
  assert.equal(changed.draft_ranked[0].price, 100)
  assert.equal((await post('watchlist/update', draft)).status, 409)
  // A stale browser clicking the old reset button must not accidentally delete the model.
  assert.equal((await post('watchlist/remove', { symbol: 'LII', revision: 2 })).status,409)
  const restored = await (await post('watchlist/reset', { symbol: 'LII', revision: 2 })).json()
  assert.deepEqual(restored.draft_ranked.map((r: {symbol: string}) => r.symbol), ['LII'])
  assert.ok(!restored.watchTargets.some((t: {symbol: string}) => t.symbol === 'LII'))
  assert.equal((await post('target/LII/sync-report', {})).status, 400)
  assert.equal((await post('target/LII/sync-report', { revision: 2 })).status, 409)
  const plan = {
    selection: 'oe_anchor', industry: 'consumer',
    inputs: { fcff_dcf: {}, insurer_excess_return: {}, oe_anchor: { oe0_b: 1.1, drag_pct: 5.75 } },
  }
  const beforeLab = await readFile(privatePath, 'utf8')
  const simulation = await post('calibrate/preview', { symbol: 'LII', plan, price: 80 })
  const compared = await simulation.json()
  assert.equal(compared.model_type, 'oe_anchor')
  assert.equal(compared.price, 80)
  const labDraft = { symbol: 'LII', revision: 3, plan, status: 'draft' }
  assert.equal((await post('watchlist/update', { ...labDraft, plan: { ...plan, selection: 'insurer_excess_return' } })).status, 400)
  assert.equal(await readFile(privatePath, 'utf8'), beforeLab)
  assert.equal((await post('watchlist/update', labDraft)).status, 200)
  const loaded = await (await fetch(base + '/api/screener/target/LII')).json()
  assert.deepEqual(loaded.target.lab.plan, plan)
  assert.equal(loaded.target.lab.origin.model_type, 'fcff_dcf')
  assert.equal(loaded.quote.price, 100)
  assert.equal((await post('watchlist/update', labDraft)).status, 409)
  // Verify Morningstar external ratings import & reverse-DCF implied 10Y growth exposure.
  const imported = await (
    await post('ratings/import', {
      csv: 'Ticker,Morningstar Rating,Economic Moat,Fair Value\nLII,4,Wide,410\n',
      source: 'Morningstar',
    })
  ).json()
  assert.equal(imported.imported, 1)
  assert.ok(imported.matched_targets.includes('LII'))
  const monAfter = await (await fetch(base + '/api/screener/monitor')).json()
  const liiRow = [...monAfter.ranked, ...monAfter.draft_ranked].find((r: { symbol: string }) => r.symbol === 'LII')
  assert.equal(liiRow.external_rating.moat, 'Wide')
  assert.equal(liiRow.external_rating.star_rating, 4)
  // Verify zero-click batch import from fresh scan treats price as live (historical: false)
  const scanPath = path.join(work, 'screener/runs/latest_scan.json')
  await mkdir(path.dirname(scanPath), { recursive: true })
  const freshAt = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
  await writeFile(
    scanPath,
    JSON.stringify({
      generated_at: freshAt,
      strict: true,
      passed: [
        {
          symbol: 'DECK',
          name: 'Deckers Outdoor',
          market: 'US',
          currency: 'USD',
          accounting_standard: 'US-GAAP',
          price: 100,
          report_end: freshAt.slice(0,10),
          bs_date: freshAt.slice(0,10),
          mkt_cap_b: 15,
          ev_b: 13.5,
          rev_b: 5.5,
          ebit_b: 1.25,
          ni_b: 1.0,
          cfo_b: 1.2,
          da_b: 0.1,
          true_capex_b: 0.12,
          soft_capex_b: 0,
          sbc_b: 0.05,
          fcf_ex_sbc_b: 1.03,
          cash_b: 1.6,
          debt_b: 0.1,
          op_lease_b: 0.2,
          equity_b: 2.5,
          negative_equity: false,
          goodwill_b: 0.05,
          // Old scans may lack goodwill_to_equity_pct and weighted valuation.
          nci_b: 0,
          diluted_shares_b: 0.15,
          net_debt_b: -1.5,
          broad_net_debt_b: -1.3,
          roic_pct: 38,
          rotic_pct: 40,
          roe_pct: 40,
          rev_cagr_pct: 14,
          ebit_margin_pct: 22.7,
          med_5y_opm_pct: 20,
          min_5y_opm_pct: 17,
          max_5y_opm_pct: 23,
          med_5y_rev_b: 4.2,
          ttm_vs_5y_rev_ratio: 1.3,
          is_peak_cycle: false,
          sbc_pct: 0.9,
          capex_pct: 2.2,
          da_pct: 1.8,
          eff_tax_pct: 22,
          pe: 15,
          ev_ebit: 10.8,
          fcf_ex_sbc_yield_pct: 6.9,
          nd_ebitda: -1.1,
          broad_nd_ebitda: -0.9,
          int_cov: 99,
          fcf_to_ni_pct: 103,
          pos_ni_years: 5,
          pos_cfo_years: 5,
          red_flags: [],
          passed: true,
          fail_reasons: [],
          warnings: [],
          triage_score: 35,
          indices: ['SP500'],
          sector: 'Consumer Discretionary',
          base_val: 145,
          mos_pct: 31,
          strict_perp_irr_pct: 14.2,
          implied_10y_rev_cagr_pct: -2.1,
          draft_verdict: '初估值得精算',
        },
      ],
      rejected: [],
      stats: {
        markets: ['US'],
        universe_counts: { US: 1 },
        scanned_target_count: 1,
        skipped_by_cap_count: 0,
        fetched_financials_count: 1,
        passed_count: 1,
        rejected_count: 0,
      },
    }),
  )
  // The legacy row must remain unchanged and cannot be imported as a new-policy result.
  const legacy = (await screener('scan')).scan
  assert.equal(legacy.passed[0].base_val, 145)
  assert.equal(legacy.passed[0].pw_val, undefined)
  assert.equal((await post('watchlist/add-batch', { symbols: ['DECK'] })).status, 400)
  const currentScan = JSON.parse(await readFile(scanPath, 'utf8'))
  currentScan.version = (await screener('policy')).version
  currentScan.passed[0].cum_fcf_to_ni_pct = 98
  currentScan.passed[0].fcf_years = 5
  await writeFile(scanPath, JSON.stringify(currentScan))
  const scanned = (await screener('scan')).scan.passed[0]
  assert.ok(scanned.pw_val > 0)
  assert.equal((await screener('sources/DECK')).scan.row.base_val, scanned.base_val)
  const dismiss = { at: freshAt, symbols: ['DECK'], revision: monAfter.revision, restore: false }
  assert.equal((await post('scan/batch', { ...dismiss, at: 'stale' })).status, 409)
  assert.equal((await post('scan/batch', dismiss)).status, 200)
  assert.equal((await screener('scan')).scan.passed.length, 0)
  assert.equal((await screener('scan?dismissed=1')).scan.passed[0].symbol, 'DECK')
  assert.equal((await post('scan/batch', dismiss)).status, 409)
  assert.equal((await post('watchlist/add-batch', { symbols: [] })).status, 400)
  assert.equal((await post('scan/batch', { ...dismiss, revision: monAfter.revision + 1, restore: true })).status, 200)
  const batch = await (await post('watchlist/add-batch', { symbols: ['DECK'] })).json()
  assert.deepEqual(batch.added, ['DECK'])
  const deckDetail = await (await fetch(base + '/api/screener/target/DECK')).json()
  assert.equal(deckDetail.quote.historical, false)
  assert.equal(deckDetail.target.forensic_summary.goodwill_to_equity_pct, null)
  const deckPreview = await (await post('calibrate/preview', { symbol: 'DECK' })).json()
  const deckDraft = (await screener('monitor')).draft_ranked.find((r: { symbol: string }) => r.symbol === 'DECK')
  for (const key of ['base_val', 'pw_val', 'mos_pct', 'strict_perp_irr_pct', 'valuation_date']) {
    assert.ok(scanned[key] != null, key)
    for (const row of [deckDraft, deckDetail.work, deckPreview]) assert.equal(row[key], scanned[key], key)
  }
  assert.equal(JSON.parse(await readFile(scanPath, 'utf8')).passed[0].base_val, 145)
  const observe = async () => (await fetch(base + '/api/screener/watch/LII')).json()
  assert.equal((await fetch(base + '/api/screener/watch/LII')).status, 409)
  assert.deepEqual((await screener('target/LII')).sentinels, [])
  const promote = { ...labDraft, status: 'verified', revision: batch.monitor.revision }
  assert.equal((await post('watchlist/update', promote)).status, 200)
  const before = await observe()
  assert.equal(before.configured, false)
  assert.equal((await post('watch/LII/ai', { action: 'suggest', version: before.version, confirmed: true })).status, 400)
  assert.equal((await observe()).version, before.version)
  const rule = {
    priority: 'P2', kind: 'number', name: '测试指标', threshold: -1.025, op: 'lt', unit: '%',
    thesis: '复核需求', action: '重审', days: 45, auto_metric: null,
  }
  const saveWatch = { action: 'save', version: before.version, items: [{ rule }] }
  const after = await (await post('watch/LII', saveWatch)).json()
  assert.equal(after.entries.length, before.entries.length + 1)
  assert.equal(after.entries.at(-1).status, '待核实')
  assert.equal((await post('watch/LII', saveWatch)).status, 409)
  assert.equal((await post('watch/LII', { ...saveWatch, version: after.version })).status, 400)
  const afterSave = await (await fetch(base + '/api/screener/target/LII')).json()
  assert.deepEqual(afterSave.target.lab.plan, plan)
  assert.equal(afterSave.sentinels.at(-1).threshold, -1.025)
  const paused = await (await post('watch/LII', { action: 'pause', version: after.version, id: after.entries.at(-1).id })).json()
  assert.equal(paused.entries.at(-1).status, '已暂停')
  const demoted = await (await post('watchlist/update', { ...labDraft, revision: afterSave.revision + 1 })).json()
  assert.ok(demoted.researchSymbols.includes('LII'))
  assert.ok(!demoted.watchTargets.some((r: { symbol: string }) => r.symbol === 'LII'))
  assert.ok(!demoted.observations.some((r: { symbol: string }) => r.symbol === 'LII'))
  const frozen = await readFile(privatePath, 'utf8')
  assert.equal((await post('watch/LII', { ...saveWatch, version: paused.version })).status, 409)
  assert.equal((await post('watch/LII/ai', { action: 'check', version: paused.version, confirmed: true, ids: [paused.entries.at(-1).id] })).status, 409)
  assert.equal(await readFile(privatePath, 'utf8'), frozen)
  assert.equal((await post('watchlist/update', { ...promote, revision: demoted.revision })).status, 200)
  const resumed = await observe()
  assert.deepEqual(resumed.entries, paused.entries)
  assert.notEqual(resumed.version, paused.version)
  assert.equal((await post('watch/LII', { action: 'resume', version: paused.version, id: paused.entries.at(-1).id })).status, 409)
  const live = await screener('monitor')
  const removed = await (await post('watchlist/remove', { symbol: 'DECK', revision: live.revision })).json()
  assert.ok(removed.removedSymbols.includes('DECK'))
  assert.ok(!removed.researchSymbols.includes('DECK'))
  assert.deepEqual((await (await post('watchlist/add-batch', { limit: 5 })).json()).added, [])
  const reintroduced = await (await post('watchlist/add', { symbol: 'DECK', source: 'scan' })).json()
  assert.ok(!reintroduced.removedSymbols.includes('DECK'))
  assert.equal(reintroduced.draft_ranked.find((r: {symbol:string}) => r.symbol === 'DECK').review_status, 'draft')
  assert.equal((await fetch(base + '/data/screener/portfolio.json')).status, 404)
  assert.equal(await readFile(path.join(frontend, 'public/data/index.json'), 'utf8'), initialManifest)
  // Reject a mixed-stage selection before any of its members are saved.
  const promoteBatch = { revision: reintroduced.revision, symbols: ['DECK', 'LII'], from: 'draft', status: 'verified' }
  assert.equal((await post('watchlist/batch', promoteBatch)).status, 409)
  assert.equal((await screener('monitor')).revision, reintroduced.revision)
  assert.equal((await post('watchlist/batch',{...promoteBatch,symbols:['DECK']})).status,409)
  assert.equal((await post('watchlist/update',{symbol:'DECK',revision:reintroduced.revision,status:'verified',changes:{ai_wall:'L0'}})).status,409)
  assert.equal((await screener('monitor')).revision,reintroduced.revision)
  // A sourced report permits tracking an existing model, but cannot manufacture a price signal.
  const deckReport = {...quote,company:{...quote.company,symbol:'DECK'},research:['business','moat','financials','risk'].map(id=>({id,rating:'positive',sourceUrls:['https://example.org/facts']}))}
  await writeFile(path.join(frontend,'public/data/targets/DECK.json'),JSON.stringify(deckReport))
  const index=JSON.parse(initialManifest)
  index.targets.push({...index.targets[0],symbol:'DECK'})
  await writeFile(path.join(frontend,'public/data/index.json'),JSON.stringify(index))
  const promoted = await (await post('watchlist/batch', { ...promoteBatch, symbols: ['DECK'] })).json()
  await writeFile(path.join(frontend,'public/data/index.json'),initialManifest)
  await rm(path.join(frontend,'public/data/targets/DECK.json'))
  assert.ok(promoted.watchTargets.some((t: { symbol: string }) => t.symbol === 'DECK'))
  const pausedItems = ['LII','CB'].map(symbol => ({symbol, ids: [promoted.observations.find((o: {symbol:string})=>o.symbol===symbol).sentinel_id]}))
  const group = {revision:promoted.revision,action:'pause',items:pausedItems}
  assert.equal((await post('watches/batch', {...group, items:[pausedItems[0], {symbol:'CB',ids:['absent']}]})).status,400)
  assert.equal((await screener('monitor')).revision, promoted.revision)
  const pausedGroup = await (await post('watches/batch',group)).json()
  assert.equal((await post('watches/batch',group)).status,409)
  for (const {symbol,ids} of pausedItems) {
    const v=await screener('watch/'+symbol)
    assert.equal(v.entries.find((e:{id:string})=>e.id===ids[0]).paused,true)
    const result = await (await post('watch/'+symbol,{action:'batch',operation:'resume',ids,version:v.version})).json()
    assert.equal(result.entries.find((e:{id:string})=>e.id===ids[0]).paused,false)
  }
  const demoteBatch={revision:pausedGroup.revision+2, symbols:['DECK','LII'],from:'verified',status:'draft'}
  const returned=await (await post('watchlist/batch',demoteBatch)).json()
  assert.ok(returned.draft_ranked.some((t:{symbol:string})=>t.symbol==='LII'))
  assert.deepEqual((await screener('target/LII')).target.lab.plan,plan)
  assert.equal((await post('watches/batch',{...group,revision:returned.revision})).status,409)
  const drop={...promoteBatch,revision:returned.revision,status:'remove'}
  assert.equal((await post('watchlist/batch',{...drop,symbols:['DECK','CB']})).status,409)
  assert.ok((await screener('monitor')).researchSymbols.includes('DECK'))
  const dropped = await (await post('watchlist/batch',drop)).json()
  assert.ok(dropped.removedPresets.includes('LII'))
  assert.ok(!dropped.observations.some((r: {symbol:string})=>r.symbol==='LII'))
  assert.ok(!JSON.parse(await readFile(privatePath,'utf8')).watches.LII)
  const latest = await screener('monitor')
  for(const sym of ['DECK','LII']) {
    assert.ok(!latest.researchSymbols.includes(sym))
    assert.ok(latest.removedSymbols.includes(sym))
  }
  const back = await (await post('watchlist/restore-preset',{symbol:'LII',revision:latest.revision})).json()
  assert.ok(back.draft_ranked.some((r:{symbol:string})=>r.symbol==='LII'))
  assert.ok(!back.removedSymbols.includes('LII') && !back.watchTargets.some((r:{symbol:string})=>r.symbol==='LII'))
  assert.equal((await post('watchlist/restore-preset',{symbol:'LII',revision:back.revision})).status,409)
  const again = await (await post('watchlist/remove',{symbol:'LII',revision:back.revision,confirmPreset:true})).json()
  assert.ok(!again.researchSymbols.includes('LII') && again.removedSymbols.includes('LII'))
  const preview = await fetch(`${base}/preview/AAPL`, { redirect: 'manual' })
  assert.equal(preview.status, 302)
  assert.equal(preview.headers.get('location'), '/AAPL')
  assert.ok((await (await fetch(`${base}/AAPL`)).text()).includes('preview-smoke'))
  assert.equal((await fetch(`${base}/assets/smoke.js`)).status, 200)
  assert.equal((await (await fetch(`${base}/data/targets/AAPL.json`)).json()).company.symbol, 'AAPL')
  const created = await fetch(`${base}/api/admin/targets`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: 'TYPO' }),
  })
  assert.equal(created.status, 201)
  assert.equal((await fetch(`${base}/api/admin/targets/TYPO`, { method: 'DELETE' })).status, 200)
  assert.equal((await fetch(`${base}/api/admin/targets/AAPL/analyze-risk`, { method: 'POST' })).status, 202)
  let target: { status: string; lastError: string } | undefined
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const state = await (await fetch(`${base}/api/admin/targets`)).json()
    assert.equal(state.targets.length, 1)
    target = state.targets[0]
    if (target?.status === 'failed') break
    await Bun.sleep(20)
  }
  assert.equal(target?.status, 'failed')
  assert.ok(target.lastError.includes('OPENAI_API_KEY'))
  if (testGit) {
    assert.equal((await fetch(`${base}/api/admin/targets/AAPL`, { method: 'DELETE' })).status, 200)
    const published = await (await fetch(`${base}/api/admin/publish`, { method: 'POST' })).json()
    assert.equal(published.result.pushed, true)
    assert.equal(published.result.count, 1)
    const publishedManifest = JSON.parse(git(remote, ['show', 'refs/heads/main:public/data/index.json']))
    assert.equal(publishedManifest.targets.length, 0)
    console.log('PASS: manual publish committed and pushed only to a temporary local Git remote')
  }
  server.kill('SIGTERM')
  assert.equal(await server.exited, 0)
  server = undefined

  if (testGit) {
    await writeFile(path.join(frontend, 'public/data/index.json'), initialManifest)
    await writeFile(path.join(frontend, 'public/data/targets/AAPL.json'), JSON.stringify(quote))
  }

  for (const name of ['rebuild-sectors', 'rebuild-valuations']) {
    const command = Bun.spawn([process.execPath, path.join(app, `scripts/${name}.js`)], { cwd: work, env, stdout: 'inherit', stderr: 'inherit' })
    assert.equal(await command.exited, 0)
  }
  const manifest = JSON.parse(await readFile(path.join(frontend, 'public/data/index.json'), 'utf8'))
  assert.equal(manifest.targets[0].sector, 'technology')
  assert.equal(manifest.targets[0].expectedValue, 120)
  console.log('PASS: bundled server, admin actions, preview, static data, job errors, shutdown and maintenance tools; no node_modules or network required')
} finally {
  if (server) {
    server.kill('SIGTERM')
    await server.exited
  }
  await rm(work, { recursive: true, force: true })
}
