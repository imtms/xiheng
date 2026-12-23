import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { presets } from '../src/screener/portfolio.js'
import { fallbackMacro as macro, targetSchema, planSchema, type Target } from '../src/screener/model.js'
import { applyPlan, planFor, templates, variant, sensitivity, selected, setup } from '../src/screener/lab.js'
import { calibrate, values } from '../src/screener/calibration.js'
import { evaluate } from '../src/screener/valuation.js'
const stock = (symbol: string) => presets.find((t) => t.symbol === symbol)!
const value = (t: Target) => evaluate(t, 100, macro, '2026-12-20')
test('native values and sensitivity center survive persistence for all presets', () => {
  for (const t of presets) {
    const copy = targetSchema.parse(JSON.parse(JSON.stringify(applyPlan(t, {}, planFor(t), macro))))
    assert.deepEqual(value(copy), value(t))
    for (const operating of [false, true]) {
      const matrix = sensitivity(copy, 100, macro, '2026-12-20', operating)
      assert.equal(matrix.rows.flatMap((r) => r.cells).length, 25)
      assert.deepEqual(matrix.rows[2].cells[2], value(t))
      if (operating) {
        const middle = matrix.rows[2].cells
        assert.ok(
          middle[1]!.base_val < middle[2]!.base_val && middle[3]!.base_val > middle[2]!.base_val,
          t.symbol,
        )
      }
      assert.ok(matrix.rows[1].cells[2]!.base_val > value(t).base_val)
    }
  }
})
test('all industry templates choose and calibrate the intended model without mutating the seed', () => {
  for (const [id, template] of Object.entries(templates)) {
    const seed = stock(
      template.model === 'insurer_excess_return' ? 'CB' : template.model === 'oe_anchor' ? '300750.SZ' : 'LII',
    )
    const prev = structuredClone(seed),
      p = planFor(seed)
    p.industry = id as typeof p.industry
    if (id === 'reit') {
      assert.throws(() => applyPlan(seed, {}, p, macro), /补录/)
      p.inputs.oe_anchor.oe0_b = 31
      assert.throws(() => applyPlan(seed, {}, p, macro), /AFFO/)
      p.inputs.oe_anchor.affo_b = 42
    }
    assert.equal(selected(seed, p), template.model)
    const next = applyPlan(seed, {}, p, macro)
    assert.equal(next.model_type, template.model)
    assert.ok(Math.abs(values(next).base_wacc_pct! - template.defaults.base_wacc_pct!) < 1e-6)
    assert.ok(Number.isFinite(value(next).base_val))
    assert.deepEqual(seed, prev)
  }
})
test('saving a different model retains source path and per-model overrides, including qualitative edits', () => {
  const original = stock('LII'),
    p = planFor(original)
  p.selection = 'insurer_excess_return'
  assert.throws(() => applyPlan(original, {}, p, macro), /有形/)
  p.inputs.insurer_excess_return = { equity_b: 3.782, base_rote_pct: 16.42 }
  p.inputs.fcff_dcf = { base_wacc_pct: 9.73 }
  p.inputs.oe_anchor = { oe0_b: 1.234, drag_pct: 6.7 }
  const saved = targetSchema.parse(applyPlan(original, { ai_wall: 'L3' }, p, macro))
  assert.equal(value(saved).gate_status, 'VETO')
  assert.equal(saved.model_type, 'insurer_excess_return')
  assert.equal(values(saved).equity_b, 3.782)
  p.selection = 'oe_anchor'
  const switched = targetSchema.parse(applyPlan(saved, {}, p, macro))
  assert.equal(values(switched).oe0_b, 1.234)
  assert.equal(switched.ai_wall, 'L3')
  p.selection = 'auto'
  const restored = applyPlan(switched, {}, p, macro)
  assert.equal(restored.model_type, 'fcff_dcf')
  assert.deepEqual(value(restored), value(calibrate(original, { base_wacc_pct: 9.73, ai_wall: 'L3' })))
  assert.equal(setup(restored, p, 'fcff_dcf', macro).source.base_wacc_pct, '系统预置')
})
test('cash flow alternate requires revenue, margin, capex and net equity adjustment', () => {
  const t = stock('CB'),
    p = planFor(t)
  p.selection = 'fcff_dcf'
  assert.throws(() => variant(t, p, 'fcff_dcf', macro), /基年收入/)
  p.inputs.fcff_dcf = { rev_b: 100, base_opm_pct: 22, capex_pct: 5, net_bridge_b: -8 }
  const alt = applyPlan(t, {}, p, macro)
  assert.equal(values(alt).net_bridge_b, -8)
  assert.equal(values(alt).rev_b, 100)
  assert.equal(value(alt).model_type, 'fcff_dcf')
})
test('linked terminal investment and ROIC, probability controls and invalid inputs', () => {
  const t = stock('LII'),
    p = planFor(t)
  p.industry = 'technology'
  p.inputs.fcff_dcf = { terminal_g_pct: 3, reinvest_pct: 15 }
  const recalculated = applyPlan(t, {}, p, macro)
  assert.ok(Math.abs(values(recalculated).ronic_pct! - 20) < 1e-7)
  assert.throws(() => calibrate(recalculated, { ronic_pct: 25, reinvest_pct: 10 }))
  for (const symbol of ['CB', 'LII', '300750.SZ']) {
    const seed = stock(symbol)
    assert.throws(() => calibrate(seed, { bear_pct: 12 }), /概率/)
    const weighted = value(calibrate(seed, { bear_pct: 0, base_pct: 100, bull_pct: 0 }))
    assert.equal(weighted.pw_val, weighted.base_val)
    assert.equal(weighted.strict_perp_irr_pct, value(seed).strict_perp_irr_pct)
    assert.throws(() => calibrate(seed, { base_wacc_pct: 6, terminal_g_pct: 6 }))
  }
  assert.throws(() => applyPlan(t, {}, { ...p, inputs: { ...p.inputs, oe_anchor: { price: 1 } } }, macro))
  assert.throws(() => planSchema.parse({ ...p, origin: t }))
  assert.throws(() => planSchema.parse({ ...p, selection: 'bad' }))
})
test('HK owner earnings use CNY units while cross-model equivalents use trading currency', () => {
  const t = stock('09999.HK'),
    p = planFor(t)
  assert.ok(t.model_type === 'oe_anchor')
  p.selection = 'fcff_dcf'
  p.inputs.fcff_dcf = { rev_b: 100, base_opm_pct: 20, capex_pct: 5, net_bridge_b: 2 }
  const alt = applyPlan(t, {}, p, macro)
  assert.ok(alt.model_type === 'fcff_dcf')
  assert.ok(Math.abs(alt.dist_oe0 - (t.oe_params.oe0_b * (1 - t.oe_params.reinv_drag)) / macro.hkd_cny) < 0.001)
})
