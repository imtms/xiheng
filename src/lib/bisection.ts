export const solveBisection = (
  fn: (x: number) => number,
  target: number,
  low: number,
  high: number,
  increasing: boolean,
  iterations = 48,
  tolerance = Math.max(1e-6, target * 1e-5),
): number | null => {
  const fLow = fn(low)
  const fHigh = fn(high)
  if (!Number.isFinite(fLow) || !Number.isFinite(fHigh)) return null
  if (increasing) {
    if (target < fLow || target > fHigh) return null
  } else {
    if (target > fLow || target < fHigh) return null
  }
  let lo = low
  let hi = high
  for (let i = 0; i < iterations; i += 1) {
    const mid = (lo + hi) / 2
    const val = fn(mid)
    if (!Number.isFinite(val)) return null
    if (Math.abs(val - target) <= tolerance) return mid
    if (increasing ? val < target : val > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}
