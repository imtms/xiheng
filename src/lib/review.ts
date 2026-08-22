export type ReviewSource = 'ai' | 'fallback' | 'migration'

export interface ReviewSchedule {
  nextReviewAt: string
  reviewReason: string
  reviewSource: ReviewSource
}

const dayMs = 24 * 60 * 60 * 1000
const fallbackDays = 90
const maximumAiReviewDays = 120

const addDays = (value: string, days: number) => {
  const timestamp = Date.parse(value)
  const base = Number.isFinite(timestamp) ? timestamp : Date.now()
  return new Date(base + days * dayMs).toISOString()
}

const parseReviewDate = (value: string) => {
  const trimmed = value.trim()
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T12:00:00.000Z`)
    : Date.parse(trimmed)
  return Number.isFinite(timestamp) ? timestamp : null
}

export const createAiReviewSchedule = (
  rawNextReviewDate: string,
  rawReason: string,
  generatedAt: string,
): ReviewSchedule => {
  const generatedTimestamp = Date.parse(generatedAt)
  const reviewTimestamp = parseReviewDate(rawNextReviewDate)
  const reason = rawReason.trim()
  const validGeneratedAt = Number.isFinite(generatedTimestamp)
  const validReviewDate = reviewTimestamp !== null
    && validGeneratedAt
    && reviewTimestamp > generatedTimestamp + dayMs
    && reviewTimestamp <= generatedTimestamp + maximumAiReviewDays * dayMs

  if (!validReviewDate || !reason) {
    return {
      nextReviewAt: addDays(generatedAt, fallbackDays),
      reviewReason: '模型未返回有效的近期复核安排，按季度复核周期设置。',
      reviewSource: 'fallback',
    }
  }

  return {
    nextReviewAt: new Date(reviewTimestamp).toISOString(),
    reviewReason: reason,
    reviewSource: 'ai',
  }
}

export const createMigrationReviewSchedule = (analyzedAt: string): ReviewSchedule => ({
  nextReviewAt: addDays(analyzedAt, fallbackDays),
  reviewReason: '历史分析迁移：按季度复核周期设置。',
  reviewSource: 'migration',
})

export const isValidReviewAt = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))

export const isReviewDue = (nextReviewAt: string | null, now = Date.now()) =>
  isValidReviewAt(nextReviewAt) && Date.parse(nextReviewAt) <= now
