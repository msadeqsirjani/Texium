// Adapted from Overleaf (tabular.tsx, column-width.ts). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import type { CellPosition, RowPosition } from './parse'
import type { TableSelection } from './selection'

export const ABSOLUTE_SIZE_REGEX = /[pbm]\{\s*(\d*[.]?\d+)\s*(mm|cm|pt|in)\s*\}/

export const RELATIVE_SIZE_REGEX =
  /[pbm]\{\s*(\d*[.]?\d+)\s*\\(linewidth|textwidth|columnwidth)\s*\}/

export type AbsoluteWidthUnits = 'mm' | 'cm' | 'in' | 'pt'
export type RelativeWidthCommand = 'linewidth' | 'textwidth' | 'columnwidth'
export type WidthUnit = AbsoluteWidthUnits | '%' | 'custom'

const ABSOLUTE_UNITS = ['mm', 'cm', 'in', 'pt'] as const
export const UNITS: WidthUnit[] = ['%', ...ABSOLUTE_UNITS, 'custom']

type PercentageWidth = {
  unit: '%'
  width: number
  command?: RelativeWidthCommand
}

type CustomWidth = {
  unit: 'custom'
  width: string
}

type AbsoluteWidth = {
  unit: Exclude<WidthUnit, '%' | 'custom'>
  width: number
}

export type WidthSelection = PercentageWidth | CustomWidth | AbsoluteWidth

export const BorderTheme = {
  NO_BORDERS: 0,
  FULLY_BORDERED: 1,
  BOOKTABS: 2,
} as const
export type BorderTheme = (typeof BorderTheme)[keyof typeof BorderTheme]

export type ColumnDefinition = {
  alignment: 'left' | 'center' | 'right' | 'paragraph'
  borderLeft: number
  borderRight: number
  content: string
  cellSpacingLeft: string
  cellSpacingRight: string
  customCellDefinition: string
  isParagraphColumn: boolean
  size?: WidthSelection
}

export type CellData = {
  content: string
  from: number
  to: number
  multiColumn?: {
    columnSpan: number
    columns: {
      specification: ColumnDefinition[]
      from: number
      to: number
    }
    from: number
    to: number
    preamble: {
      from: number
      to: number
    }
    postamble: {
      from: number
      to: number
    }
  }
}

export type RowData = {
  cells: CellData[]
  borderTop: number
  borderBottom: number
}

export class TableData {
  readonly rows: RowData[]
  readonly columns: ColumnDefinition[]

  constructor(rows: RowData[], columns: ColumnDefinition[]) {
    this.rows = rows
    this.columns = columns
  }

  getCellIndex(row: number, column: number): number {
    let cellIndex = 0
    for (let i = 0; i < this.rows[row].cells.length; i++) {
      cellIndex += this.rows[row].cells[i].multiColumn?.columnSpan ?? 1
      if (column < cellIndex) {
        return i
      }
    }
    return this.rows[row].cells.length - 1
  }

  iterateCells(
    minRow: number,
    maxRow: number,
    minColumn: number,
    maxColumn: number,
    callback: (cell: CellData, row: number, column: number) => void
  ) {
    for (let row = minRow; row <= maxRow; ++row) {
      let currentCellOffset = this.getCellBoundaries(row, minColumn).from
      const minX = this.getCellIndex(row, minColumn)
      const maxX = this.getCellIndex(row, maxColumn)
      for (let column = minX; column <= maxX; ++column) {
        const currentCell = this.rows[row].cells[column]
        const skip = currentCell.multiColumn?.columnSpan ?? 1
        callback(currentCell, row, currentCellOffset)
        currentCellOffset += skip
      }
    }
  }

  iterateSelection(
    selection: TableSelection,
    callback: (cell: CellData, row: number, column: number) => void
  ) {
    const { minX, maxX, minY, maxY } = selection.normalized()
    this.iterateCells(minY, maxY, minX, maxX, callback)
  }

  getCell(row: number, column: number): CellData {
    return this.rows[row].cells[this.getCellIndex(row, column)]
  }

  getCellBoundaries(row: number, cell: number) {
    let currentCellOffset = 0
    for (let index = 0; index < this.rows[row].cells.length; ++index) {
      const currentCell = this.rows[row].cells[index]
      const skip = currentCell.multiColumn?.columnSpan ?? 1
      if (currentCellOffset + skip > cell) {
        return { from: currentCellOffset, to: currentCellOffset + skip - 1 }
      }
      currentCellOffset += skip
    }
    throw new Error("Couldn't find cell boundaries")
  }

  getBorderTheme(): BorderTheme | null {
    if (this.rows.length === 0 || this.columns.length === 0) {
      return null
    }
    const hasTopRule = this.rows[0].borderTop === 1
    const hasMidRule =
      this.rows[1]?.borderTop === 1 &&
      (this.rows.length === 2 || this.rows[1]?.borderBottom === 0)
    const hasBottomRule =
      this.rows[this.rows.length - 1].borderBottom === 1 &&
      (this.rows.length === 2 ||
        this.rows[this.rows.length - 1].borderTop === 0)

    if (hasTopRule && hasMidRule && hasBottomRule) {
      let isBooktabs = true
      // Check for no other borders
      for (const row of this.rows.slice(2, -1)) {
        if (row.borderTop > 0 || row.borderBottom > 0) {
          isBooktabs = false
        }
      }
      for (const column of this.columns) {
        if (column.borderLeft > 0 || column.borderRight > 0) {
          isBooktabs = false
        }
      }
      if (isBooktabs) {
        return BorderTheme.BOOKTABS
      }
    }

    const lastRow = this.rows[this.rows.length - 1]
    const hasBottomBorder = lastRow.borderBottom > 0
    const firstColumn = this.columns[0]
    const hasLeftBorder = firstColumn.borderLeft > 0
    for (const row of this.rows) {
      if (hasBottomBorder === (row.borderTop === 0)) {
        return null
      }
    }
    // If we had the first, we have verified that we have the rest
    const hasAllRowBorders = hasBottomBorder

    for (const column of this.columns) {
      if (hasLeftBorder === (column.borderRight === 0)) {
        return null
      }
    }

    for (const row of this.rows) {
      for (const cell of row.cells) {
        if (cell.multiColumn) {
          if (cell.multiColumn.columns.specification.length === 0) {
            return null
          }
          const firstCell = cell.multiColumn.columns.specification[0]
          if (hasLeftBorder === (firstCell.borderLeft === 0)) {
            return null
          }
          for (const column of cell.multiColumn.columns.specification) {
            if (hasLeftBorder === (column.borderRight === 0)) {
              return null
            }
          }
        }
      }
    }
    // If we had the first, we have verified that we have the rest
    const hasAllColumnBorders = hasLeftBorder

    if (hasAllRowBorders && hasAllColumnBorders) {
      return BorderTheme.FULLY_BORDERED
    } else if (!hasAllRowBorders && !hasAllColumnBorders) {
      return BorderTheme.NO_BORDERS
    } else {
      return null
    }
  }
}

export type Positions = {
  cells: CellPosition[][]
  columnDeclarations: { from: number; to: number }
  rowPositions: RowPosition[]
  tabular: { from: number; to: number }
}
