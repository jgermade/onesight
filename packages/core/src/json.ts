const WIDTH = 100

/** Prints JSON with short values on one line, the way fixtures are written by hand. */
export function printJson(value: unknown): string {
  return `${print(value, 0, 0)}\n`
}

function print(value: unknown, indent: number, column: number): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const line = printLine(value)
  // The outermost object always takes several lines, one per case.
  if (indent > 0 && column + line.length < WIDTH) return line
  const isList = Array.isArray(value)
  const entries = isList
    ? value.map((item) => print(item, indent + 1, 2 * (indent + 1)))
    : Object.entries(value).map(([key, item]) => {
        const name = `${JSON.stringify(key)}: `
        return name + print(item, indent + 1, 2 * (indent + 1) + name.length)
      })
  if (entries.length === 0) return isList ? '[]' : '{}'
  const pad = '  '.repeat(indent + 1)
  const [open, close] = isList ? '[]' : '{}'
  return `${open}\n${entries.map((entry) => pad + entry).join(',\n')}\n${pad.slice(2)}${close}`
}

function printLine(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(printLine).join(', ')}]`
  const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${printLine(item)}`)
  return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`
}
