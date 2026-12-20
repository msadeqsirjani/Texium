// Adapted from Overleaf (utils.ts). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { ABSOLUTE_SIZE_REGEX, RELATIVE_SIZE_REGEX, TableData, type AbsoluteWidthUnits, type CellData, type ColumnDefinition, type RelativeWidthCommand, type WidthSelection } from './model'
import { environmentEnd, group, tabularTokens } from './tokens'

const COMMIT_CHARACTERS = ['c', 'l', 'r', 'p', 'm', 'b', '>']

export type CellPosition = { from: number; to: number }
export type RowPosition = {
  from: number
  to: number
  hlines: { from: number; to: number }[]
}

function parseArgument(spec: string, startIndex: number): number {
  if (spec.charAt(startIndex) !== '{') {
    throw new Error('Missing opening brace')
  }
  let depth = 0
  for (let i = startIndex; i < spec.length; i++) {
    if (spec.charAt(i) === '{') {
      depth++
    } else if (spec.charAt(i) === '}') {
      depth--
    }
    if (depth === 0) {
      return i
    }
  }
  throw new Error('Missing closing brace')
}

export function parseColumnSpecifications(
  specification: string
): ColumnDefinition[] {
  const columns: ColumnDefinition[] = []
  let currentAlignment: ColumnDefinition['alignment'] | undefined
  let currentBorderLeft = 0
  let currentBorderRight = 0
  let currentContent = ''
  let currentCellSpacingLeft = ''
  let currentCellSpacingRight = ''
  let currentCustomCellDefinition = ''
  let currentIsParagraphColumn = false
  let currentSize: WidthSelection | undefined
  function maybeCommit() {
    if (currentAlignment !== undefined) {
      columns.push({
        alignment: currentAlignment,
        borderLeft: currentBorderLeft,
        borderRight: currentBorderRight,
        content: currentContent,
        cellSpacingLeft: currentCellSpacingLeft,
        cellSpacingRight: currentCellSpacingRight,
        customCellDefinition: currentCustomCellDefinition,
        isParagraphColumn: currentIsParagraphColumn,
        size: currentSize,
      })
      currentAlignment = undefined
      currentBorderLeft = 0
      currentBorderRight = 0
      currentContent = ''
      currentCellSpacingLeft = ''
      currentCellSpacingRight = ''
      currentCustomCellDefinition = ''
      currentIsParagraphColumn = false
      currentSize = undefined
    }
  }
  for (let i = 0; i < specification.length; i++) {
    if (COMMIT_CHARACTERS.includes(specification.charAt(i))) {
      maybeCommit()
    }
    const hasAlignment = currentAlignment !== undefined
    const char = specification.charAt(i)
    switch (char) {
      case '|': {
        if (hasAlignment) {
          currentBorderRight++
        } else {
          currentBorderLeft++
        }
        break
      }
      case 'c':
        currentAlignment = 'center'
        currentContent += 'c'
        break
      case 'l':
        currentAlignment = 'left'
        currentContent += 'l'
        break
      case 'r':
        currentAlignment = 'right'
        currentContent += 'r'
        break
      case 'p':
      case 'm':
      case 'b': {
        currentIsParagraphColumn = true
        currentAlignment = 'paragraph'
        if (currentCustomCellDefinition !== '') {
          // Maybe we have another alignment hidden in here
          const match = currentCustomCellDefinition.match(
            />\{\s*\\(raggedleft|raggedright|centering)\s*\\arraybackslash\s*\}/
          )
          if (match) {
            switch (match[1]) {
              case 'raggedleft':
                currentAlignment = 'right'
                break
              case 'raggedright':
                currentAlignment = 'left'
                break
              case 'centering':
                currentAlignment = 'center'
                break
            }
          }
        }
        currentContent += char
        const argumentEnd = parseArgument(specification, i + 1)
        const columnDefinition = specification.slice(i, argumentEnd + 1)
        const absoluteSizeMatch = columnDefinition.match(ABSOLUTE_SIZE_REGEX)
        const relativeSizeMatch = columnDefinition.match(RELATIVE_SIZE_REGEX)
        if (absoluteSizeMatch) {
          currentSize = {
            unit: absoluteSizeMatch[2] as AbsoluteWidthUnits,
            width: parseFloat(absoluteSizeMatch[1]),
          }
        } else if (relativeSizeMatch) {
          const widthAsFraction = parseFloat(relativeSizeMatch[1]) || 0
          currentSize = {
            unit: '%',
            width: widthAsFraction * 100,
            command: relativeSizeMatch[2] as RelativeWidthCommand,
          }
        } else {
          currentSize = {
            unit: 'custom',
            width: columnDefinition.slice(2, -1),
          }
        }
        // Don't include the p twice
        currentContent += columnDefinition.slice(1)
        i = argumentEnd
        break
      }
      case '@':
      case '!': {
        const argumentEnd = parseArgument(specification, i + 1)
        // Include the @/!
        const argument = specification.slice(i, argumentEnd + 1)
        i = argumentEnd
        if (currentAlignment) {
          // We have a cell, so this is right cell spacing
          currentCellSpacingRight = argument
        } else {
          currentCellSpacingLeft = argument
        }
        break
      }
      case '>': {
        const argumentEnd = parseArgument(specification, i + 1)
        // Include the >
        const argument = specification.slice(i, argumentEnd + 1)
        i = argumentEnd
        currentCustomCellDefinition = argument
        break
      }
      case ' ':
      case '\n':
      case '\t':
        currentContent += char
        break
    }
  }
  maybeCommit()
  return columns
}

type Position = {
  from: number
  to: number
}

type HLineData = {
  position: Position
  atBottom: boolean
}

type ParsedCell = {
  content: string
  position: Position
  multiColumn?: {
    columnSpecification: {
      position: Position
      specification: ColumnDefinition[]
    }
    span: number
    position: Position
    preamble: Position
    postamble: Position
  }
}

export type CellSeparator = Position
export type RowSeparator = Position

type ParsedRow = {
  position: Position
  cells: ParsedCell[]
  cellSeparators: CellSeparator[]
  hlines: HLineData[]
}

type ParsedTableBody = {
  rows: ParsedRow[]
  rowSeparators: RowSeparator[]
}

function parseTabularBody(source: Source, node: Position): ParsedTableBody {
  const body: ParsedTableBody = {
    rows: [
      {
        cells: [],
        hlines: [],
        cellSeparators: [],
        position: { from: node.from, to: node.from },
      },
    ],
    rowSeparators: [],
  }
  getLastRow().cells.push({
    content: '',
    position: { from: node.from, to: node.from },
  })
  function getLastRow() {
    return body.rows[body.rows.length - 1]
  }
  function getLastCell(): ParsedCell | undefined {
    return getLastRow().cells[getLastRow().cells.length - 1]
  }
  for (const currentChild of tabularTokens(
    source.slice(node.from, node.to),
    node.from
  )) {
    if (currentChild.type === 'row') {
      const lastRow = getLastRow()
      body.rows.push({
        cells: [],
        hlines: [],
        cellSeparators: [],
        position: { from: currentChild.to, to: currentChild.to },
      })
      lastRow.position.to = currentChild.to
      body.rowSeparators.push({ from: currentChild.from, to: currentChild.to })
      getLastRow().cells.push({
        content: '',
        position: { from: currentChild.to, to: currentChild.to },
      })
      continue
    } else if (currentChild.type === 'cell') {
      // Add another cell
      getLastRow().cells.push({
        content: '',
        position: { from: currentChild.to, to: currentChild.to },
      })
      getLastRow().cellSeparators.push({
        from: currentChild.from,
        to: currentChild.to,
      })
    } else if (currentChild.type === 'multicolumn') {
      const columnArgument = currentChild.columns!
      const spanArgument = currentChild.span!
      const tabularArgument = currentChild.body!
      if (getLastCell()?.content.trim()) {
        throw new Error(
          'Invalid multicolumn definition: multicolumn must be at the start of a cell'
        )
      }
      const columnSpecification = parseColumnSpecifications(
        source.slice(columnArgument.from, columnArgument.to)
      )
      const span = parseInt(source.slice(spanArgument.from, spanArgument.to))
      const cellContent = source.slice(
        tabularArgument.from,
        tabularArgument.to
      )
      if (!getLastCell()) {
        getLastRow().cells.push({
          content: '',
          position: { from: currentChild.from, to: currentChild.from },
        })
      }
      const lastCell = getLastCell()!
      lastCell.multiColumn = {
        columnSpecification: {
          position: { from: columnArgument.from, to: columnArgument.to },
          specification: columnSpecification,
        },
        span,
        preamble: {
          from: currentChild.from,
          to: tabularArgument.from,
        },
        postamble: {
          from: tabularArgument.to,
          to: currentChild.to,
        },
        position: { from: currentChild.from, to: currentChild.to },
      }
      lastCell.content = cellContent
      lastCell.position.from = tabularArgument.from
      lastCell.position.to = tabularArgument.to
      // Don't update position at the end of the loop
      continue
    } else if (
      currentChild.type === 'space'
    ) {
      const lastCell = getLastCell()
      if (!lastCell?.multiColumn) {
        if (lastCell) {
          if (lastCell.content.trim() === '') {
            lastCell.position.from = currentChild.to
            lastCell.position.to = currentChild.to
          } else {
            lastCell.content += source.slice(
              currentChild.from,
              currentChild.to
            )
            lastCell.position.to = currentChild.to
          }
        }
      }
      // Try to preserve whitespace by skipping past it when locating cells
    } else if (currentChild.type === 'line') {
      const lastCell = getLastCell()
      if (lastCell?.content.trim()) {
        throw new Error('\\hline must be at the start of a row')
      }
      // push start of cell past the hline
      if (lastCell) {
        lastCell.position.from = currentChild.to
        lastCell.position.to = currentChild.to
      }
      const lastRow = getLastRow()
      lastRow.hlines.push({
        position: { from: currentChild.from, to: currentChild.to },
        // They will always be at the top, we patch the bottom border later.
        atBottom: false,
      })
    } else {
      // Add to the last cell
      if (!getLastCell()) {
        getLastRow().cells.push({
          content: '',
          position: { from: currentChild.from, to: currentChild.from },
        })
      }
      const lastCell = getLastCell()!
      lastCell.content += source.slice(currentChild.from, currentChild.to)
      lastCell.position.to = currentChild.to
    }
    getLastRow().position.to = currentChild.to
  }
  const lastRow = getLastRow()
  if (
    body.rows.length > 1 &&
    lastRow.cells.length === 1 &&
    lastRow.cells[0].content.trim() === ''
  ) {
    // Remove the last row if it's empty, but move hlines up to previous row
    const hlines = lastRow.hlines.map(hline => ({ ...hline, atBottom: true }))
    body.rows.pop()
    getLastRow().hlines.push(...hlines)
    const lastLineContents = source.slice(
      lastRow.position.from,
      lastRow.position.to
    )
    const lastLineOffset =
      lastLineContents.length - lastLineContents.trimEnd().length
    getLastRow().position.to = lastRow.position.to - lastLineOffset
  }
  return body
}

export type ParsedTableData = {
  table: TableData
  cellPositions: CellPosition[][]
  specification: { from: number; to: number }
  rowPositions: RowPosition[]
  rowSeparators: RowSeparator[]
  cellSeparators: CellSeparator[][]
}

// The document text. Positions stay absolute, so edits can use them directly.
export type Source = { slice: (from: number, to: number) => string }

export function generateTable(
  source: Source,
  specification: Position,
  body: Position
): ParsedTableData {
  const columns = parseColumnSpecifications(
    source.slice(specification.from, specification.to)
  )
  const tableData = parseTabularBody(source, body)
  const cellPositions = tableData.rows.map(row =>
    row.cells.map(cell => cell.multiColumn?.position ?? cell.position)
  )
  const cellSeparators = tableData.rows.map(row => row.cellSeparators)
  const rowPositions = tableData.rows.map(row => ({
    ...row.position,
    hlines: row.hlines.map(hline => hline.position),
  }))
  const rows = tableData.rows.map(row => ({
    cells: row.cells.map(cell => {
      const cellData: CellData = {
        content: cell.content,
        from: cell.position.from,
        to: cell.position.to,
      }
      if (cell.multiColumn) {
        cellData.multiColumn = {
          columns: {
            specification: cell.multiColumn.columnSpecification.specification,
            from: cell.multiColumn.columnSpecification.position.from,
            to: cell.multiColumn.columnSpecification.position.to,
          },
          columnSpan: cell.multiColumn.span,
          from: cell.multiColumn.position.from,
          to: cell.multiColumn.position.to,
          preamble: {
            from: cell.multiColumn.preamble.from,
            to: cell.multiColumn.preamble.to,
          },
          postamble: {
            from: cell.multiColumn.postamble.from,
            to: cell.multiColumn.postamble.to,
          },
        }
      }
      return cellData
    }),
    borderTop: row.hlines.filter(hline => !hline.atBottom).length,
    borderBottom: row.hlines.filter(hline => hline.atBottom).length,
  }))
  const table = new TableData(rows, columns)
  return {
    table,
    cellPositions,
    specification,
    rowPositions,
    rowSeparators: tableData.rowSeparators,
    cellSeparators,
  }
}

export const validateParsedTable = (parseResult: ParsedTableData) => {
  for (const row of parseResult.table.rows) {
    const rowLength = row.cells.reduce(
      (acc, cell) => acc + (cell.multiColumn?.columnSpan ?? 1),
      0
    )
    for (const cell of row.cells) {
      if (
        cell.multiColumn?.columns.specification &&
        cell.multiColumn.columns.specification.length !== 1
      ) {
        return false
      }
    }
    if (rowLength !== parseResult.table.columns.length) {
      return false
    }
  }
  return true
}

export type TableEnvironmentData = {
  table: { from: number; to: number }
  caption?: { from: number; to: number }
  label?: { from: number; to: number }
}

export type ParsedTable = ParsedTableData & {
  tabular: Position
  // Source of the table environment, or of the tabular outside one
  content: string
  tableEnvironment?: TableEnvironmentData
  directTableChild: boolean
}

function parseTableEnvironment(source: Source, table: Position, tabular: Position) {
  const tableEnvironment: TableEnvironmentData = { table }
  const text = source.slice(table.from, table.to)
  for (const match of text.matchAll(/(\\[\\%])|%.*|\\(caption\*?|label)(?![A-Za-z@])/g)) {
    const from = table.from + match.index
    if (!match[2] || (from >= tabular.from && from < tabular.to)) {
      continue
    }
    const name = match[2].startsWith('caption') ? 'caption' : 'label'
    let end = match.index + match[0].length
    end = group(text, end, '[', ']')?.end ?? end
    const argument = group(text, end)
    if (argument) {
      tableEnvironment[name] ??= { from, to: table.from + argument.end }
    }
  }
  return tableEnvironment
}

// Read the tabular that starts at `from`, or throw when the editor cannot show it.
// `tableFrom` is the start of the table environment around it.
export function readTable(
  document: string,
  from: number,
  tableFrom?: number
): ParsedTable {
  const source: Source = { slice: (a, b) => document.slice(a, b) }
  const begin = /^\\begin\s*\{([^}]*)\}/.exec(document.slice(from, from + 64))
  if (begin?.[1] !== 'tabular') {
    throw new Error('Unsupported table environment')
  }
  const tabular = { from, to: environmentEnd(document, from, 'tabular') }
  let start = from + begin[0].length
  start = group(document, start, '[', ']')?.end ?? start
  const specification = group(document, start)
  if (!specification) {
    throw new Error('Missing column specification')
  }
  const body = {
    from: specification.end,
    to: document.lastIndexOf('\\end', tabular.to - 1),
  }
  const parsed = generateTable(source, specification, body)
  if (!validateParsedTable(parsed)) {
    throw new Error('Rows and columns do not match')
  }
  let tableEnvironment: TableEnvironmentData | undefined
  let directTableChild = false
  if (tableFrom !== undefined) {
    const name = /^\\begin\{(table\*?)\}/.exec(document.slice(tableFrom, tableFrom + 16))![1]
    const table = { from: tableFrom, to: environmentEnd(document, tableFrom, name) }
    tableEnvironment = parseTableEnvironment(source, table, tabular)
    // Nothing between the table and the tabular may still be open.
    const before = document.slice(tableFrom + name.length + 8, from).replace(/(\\[\\%{}])|%.*/g, '')
    directTableChild =
      before.split('{').length === before.split('}').length &&
      before.split('\\begin').length === before.split('\\end').length
  }
  const { table } = tableEnvironment ?? { table: tabular }
  return {
    ...parsed,
    tabular,
    content: document.slice(table.from, table.to),
    tableEnvironment,
    directTableChild,
  }
}
