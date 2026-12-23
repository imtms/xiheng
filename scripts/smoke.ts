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
    targets: [{ symbol: 'AAPL', name: 'Test Company', market: 'NASDAQ', analyzedAt: quote.automation.generatedAt }],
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
  assert.equal(health.analysisModel, 'gpt-6.2-sol')
  assert.equal(health.publishedTargets, 1)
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
  assert.equal((await trial.json()).price, 90)
  assert.equal((await post('watchlist/update', { ...draft, price: 90 })).status, 400)
  assert.equal((await post('watchlist/update', { ...draft, symbol: 'CB', status: 'verified' })).status, 400)
  assert.equal((await (await post('bark/test', {})).json()).sent, false)
  assert.equal(await readFile(privatePath, 'utf8'), snapshot)
  const changed = await (await post('watchlist/update', draft)).json()
  assert.equal(changed.draft_ranked[0].price, 100)
  assert.equal((await post('watchlist/update', draft)).status, 409)
  const restored = await (await post('watchlist/remove', { symbol: 'LII', revision: 2 })).json()
  assert.equal(restored.draft_ranked.length, 0)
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
  assert.equal((await fetch(base + '/data/screener/portfolio.json')).status, 404)
  assert.equal(await readFile(path.join(frontend, 'public/data/index.json'), 'utf8'), initialManifest)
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
