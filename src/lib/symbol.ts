const symbolPattern = /^(?=.{1,24}$)[A-Z0-9]+(?:[._:-][A-Z0-9]+)*$/

export const normalizeSymbol = (value: string) => value.trim().toUpperCase()

export const isValidSymbol = (value: string) => symbolPattern.test(normalizeSymbol(value))

export const requireValidSymbol = (value: string) => {
  const symbol = normalizeSymbol(value)
  if (!symbolPattern.test(symbol)) {
    throw new Error('请输入有效证券代码，例如 AAPL、0700.HK 或 600519.SH。')
  }
  return symbol
}
