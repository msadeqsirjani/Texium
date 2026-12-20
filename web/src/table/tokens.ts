// Split a tabular body into the pieces the table parser needs. Overleaf reads
// them from its LaTeX syntax tree; Texium scans the source text instead.
export type Token = {
  type: 'row' | 'cell' | 'line' | 'multicolumn' | 'space' | 'content'
  from: number
  to: number
  // Arguments of \multicolumn, without their braces
  span?: { from: number; to: number }
  columns?: { from: number; to: number }
  body?: { from: number; to: number }
}

// The contents and end of a balanced group that opens at `from`
export function group(text: string, from: number, open = '{', close = '}') {
  if (text[from] !== open) {
    return undefined
  }
  let depth = 0
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') {
      i++
    } else if (text[i] === '%') {
      const end = text.indexOf('\n', i)
      if (end < 0) {
        return undefined
      }
      i = end
    } else if (text[i] === '{' && open !== '{') {
      const inner = group(text, i)
      if (!inner) {
        return undefined
      }
      i = inner.end - 1
    } else if (text[i] === open) {
      depth++
    } else if (text[i] === close && --depth === 0) {
      return { from: from + 1, to: i, end: i + 1 }
    }
  }
  return undefined
}

const skipSpace = (text: string, from: number) =>
  from + text.slice(from).match(/^[ \t]*/)![0].length

// Positions in the result include `offset`, the place of `text` in the document
export function tabularTokens(text: string, offset: number): Token[] {
  const tokens: Token[] = []
  const shift = (range: { from: number; to: number }) => ({
    from: range.from + offset,
    to: range.to + offset,
  })
  const push = (type: Token['type'], from: number, to: number, rest = {}) =>
    tokens.push({ type, ...shift({ from, to }), ...rest })
  const need = <T>(found: T | undefined): T => {
    if (found === undefined) {
      throw new Error('Unbalanced braces in table')
    }
    return found
  }
  for (let i = 0; i < text.length; ) {
    const rest = text.slice(i, i + 64)
    const space = /^\s+/.exec(rest)
    if (space) {
      push('space', i, (i += space[0].length))
      continue
    }
    if (text[i] === '%') {
      const end = text.indexOf('\n', i)
      push('space', i, (i = end < 0 ? text.length : end + 1))
      continue
    }
    if (text[i] === '&') {
      push('cell', i, ++i)
      continue
    }
    if (text[i] === '{') {
      push('content', i, (i = need(group(text, i)).end))
      continue
    }
    if (text[i] === '$') {
      const mark = text.startsWith('$$', i) ? '$$' : '$'
      let end = i + mark.length
      while (end < text.length && !text.startsWith(mark, end)) {
        end += text[end] === '\\' ? 2 : 1
      }
      if (end >= text.length) {
        throw new Error('Unbalanced math in table')
      }
      push('content', i, (i = end + mark.length))
      continue
    }
    if (text.startsWith('\\\\', i)) {
      const start = i
      i += text[i + 2] === '*' ? 3 : 2
      const spacing = /^\s*\[[^\][]*\]/.exec(text.slice(i, i + 64))
      push('row', start, (i += spacing ? spacing[0].length : 0))
      continue
    }
    const line = /^\\(?:hline|toprule|midrule|bottomrule)(?![A-Za-z@])[ \t]*/.exec(rest)
    if (line) {
      push('line', i, (i += line[0].length))
      continue
    }
    if (/^\\multicolumn(?![A-Za-z@])/.test(rest)) {
      const span = need(group(text, skipSpace(text, i + 12)))
      const columns = need(group(text, skipSpace(text, span.end)))
      const body = need(group(text, skipSpace(text, columns.end)))
      push('multicolumn', i, body.end, {
        span: shift(span),
        columns: shift(columns),
        body: shift(body),
      })
      i = body.end
      continue
    }
    const nested = /^\\begin\s*\{([^}]*)\}/.exec(rest)
    if (nested) {
      push('content', i, (i = environmentEnd(text, i, nested[1])))
      continue
    }
    const command = /^\\(?:[A-Za-z@]+|[\s\S])/.exec(rest)
    push('content', i, (i += command ? command[0].length : 1))
  }
  return tokens
}

// The position after the \end that matches a \begin at `from`
export function environmentEnd(text: string, from: number, name: string) {
  const escaped = name.replace(/[*]/g, '\\*')
  const pattern = new RegExp(`(\\\\[\\\\%])|%.*|\\\\(begin|end)\\s*\\{${escaped}\\}`, 'g')
  pattern.lastIndex = from
  let depth = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match[2] === 'begin') {
      depth++
    } else if (match[2] === 'end' && --depth === 0) {
      return match.index + match[0].length
    }
  }
  throw new Error(`Missing \\end{${name}}`)
}
