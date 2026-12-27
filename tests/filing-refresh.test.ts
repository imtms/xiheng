import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { fallbackMacro } from '../src/screener/model.js'
import { hkSnapshot, type Statement } from '../src/screener/financials.js'
import { filingStatus } from '../src/screener/valuation.js'
import { presets } from '../src/screener/portfolio.js'

const row = (day: string, type: string, sales: number, profit: number, shares = 2) => ({
  REPORT_DATE: day + ' 00:00:00',
  DATE_TYPE_CODE: type,
  CURRENCY: 'HKD',
  OPERATE_INCOME: sales * 1e9,
  HOLDER_PROFIT: profit * 1e9,
  BASIC_EPS: profit / shares,
  NETCASH_OPERATE: (profit + 1) * 1e9,
  BPS: 12,
  ISSUED_COMMON_SHARES: shares * 1e9,
})
const fy = row('2025-12-31', '001', 80, 14)
const current = row('2026-06-30', '002', 44, 9, 3)
const prior = row('2025-06-30', '002', 38, 7)
const read = (data: Statement[]) => hkSnapshot('02020.HK', 85, data, fallbackMacro)
test('HK interim: trailing flows, point-in-time shares and equity, annual history kept separate', () => {
  const snap = read([fy, current, prior])!
  assert.equal(snap.report_end, '2026-06-30')
  assert.equal(snap.bs_date, snap.report_end)
  assert.equal(snap.rev_b, 86)
  assert.equal(snap.ni_b, 16)
  assert.equal(snap.cfo_b, 17)
  assert.equal(snap.diluted_shares_b, 3)
  assert.equal(snap.equity_b, 36)
  assert.equal(snap.reported_opm_pct, null)
  const disclosed = read([
    { ...fy, OPERATE_PROFIT: 18e9 },
    { ...current, OPERATE_PROFIT: 11e9 },
    { ...prior, OPERATE_PROFIT: 9e9 },
  ])!
  assert.equal(disclosed.reported_opm_pct, 25)
  assert.equal(disclosed.ebit_margin_pct, 23.3)
  assert.equal(snap.pos_ni_years, 1)
  assert.equal(snap.med_5y_rev_b, 80)
  assert.equal(read([row('2026-03-31', '003', 24, 5), fy, row('2025-03-31', '003', 22, 3)])!.ni_b, 16)
  assert.equal(
    read([row('2026-09-30', '002', 42, 6), row('2026-03-31', '001', 90, 15), row('2025-09-30', '002', 40, 7)])!
      .rev_b,
    92,
  )
})
test('HK incomplete or incompatible interim figures cannot masquerade as annual cash flows', () => {
  for (const rows of [
    [current, fy],
    [current, fy, { ...prior, CURRENCY: 'USD' }],
    [current, fy, { ...prior, HOLDER_PROFIT: null }],
  ]) {
    assert.equal(read(rows)?.report_end, '2025-12-31')
    assert.equal(read(rows)?.ni_b, 14)
  }
  assert.equal(read([current]), null)
})
test('checking a filing never changes the age of the reporting period or the model anchor', () => {
  const model = presets.find((t) => t.model_type === 'insurer_excess_return')!
  const target = {
    ...model,
    bs_date: '2025-12-31',
    forensic_summary: { report_end: '2026-06-30', checked_at: '2026-12-27 13:24:01' },
  }
  const status = filingStatus(target, '2026-12-27')
  assert.equal(status.model_period, '2025-12-31')
  assert.equal(status.financial_period, '2026-06-30')
  assert.equal(status.staleness_days, 180)
  assert.equal(status.checked_today, true)
  assert.equal(filingStatus(target, '2026-12-28').checked_today, false)
})
