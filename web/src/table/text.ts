import { formulas, typeset } from '../editor/equation'
import { formattedGroups } from '../editor/format'

export const classNames = (
  ...names: (string | undefined | Record<string, unknown>)[]
) =>
  names
    .flatMap(name =>
      typeof name === 'object'
        ? Object.keys(name).filter(key => name[key])
        : (name ?? [])
    )
    .join(' ')

const symbols: Record<string, string> = {
  '\\textbackslash': '\\',
  '\\textasciitilde': '~',
  '\\textasciicircum': '^',
  '\\ldots': '…',
  '\\dots': '…',
  '\\copyright': '©',
  '\\S': '§',
  '\\,': '\u2009',
  '\\ ': ' ',
  '~': '\u00a0',
  '---': '—',
  '--': '–',
}
const plain = (source: string) =>
  source.replace(
    /\\([%&$#_{}])|\\(?:textbackslash|textasciitilde|textasciicircum|ldots|dots|copyright|S)(?![A-Za-z])(?:\{\}|[ \t]+)?|\\[, ]|~|---?/g,
    (match, escaped) =>
      escaped ?? symbols[match] ?? symbols[match.replace(/(\{\}|\s+)$/, '')]
  )

// Typeset the content of one cell: text formatting, symbols and math.
// Other commands stay visible as source.
export function renderText(source: string) {
  // Comments stay in the source but are not part of the cell
  const text = source
    .replace(/(\\[\\%])|%.*/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .trimEnd()
  const math = formulas(text)
  const items = [
    ...math.map(formula => ({ ...formula, end: formula.to, style: undefined })),
    ...formattedGroups(text)
      .filter(g => !math.some(f => g.start >= f.from && g.start < f.to))
      .map(g => ({ ...g, from: g.start, inner: g.from, end: g.to + 1 })),
  ].sort((a, b) => a.from - b.from || b.end - a.end)
  function append(parent: Node, from: number, to: number) {
    let position = from
    for (const item of items) {
      if (item.from < position || item.end > to) {
        continue
      }
      parent.appendChild(document.createTextNode(plain(text.slice(position, item.from))))
      const element = document.createElement('span')
      if (item.style === undefined) {
        if (!typeset(element, item.body, false)) {
          element.textContent = text.slice(item.from, item.end)
        }
      } else {
        element.className = 'tex-' + item.style
        append(element, item.inner, item.to)
      }
      parent.appendChild(element)
      position = item.end
    }
    parent.appendChild(document.createTextNode(plain(text.slice(position, to))))
  }
  const fragment = document.createDocumentFragment()
  append(fragment, 0, text.length)
  return fragment
}
