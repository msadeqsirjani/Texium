// Adapted from Overleaf (tabular-context.tsx, table-context.tsx, editing-context.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { createContext, useCallback, useContext, useRef, useState, type FC, type PropsWithChildren, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import type { Positions, TableData } from './model'
import type { CellPosition, CellSeparator, ParsedTable, RowPosition, RowSeparator, TableEnvironmentData } from './parse'
import type { TableSelection } from './selection'

export const ViewContext = createContext<EditorView | undefined>(undefined)
export const useView = () => {
  const view = useContext(ViewContext)
  if (!view) throw new Error('useView is only available inside ViewContext')
  return view
}

const TabularContext = createContext<
  | {
      ref: RefObject<HTMLDivElement | null>
      showHelp: () => void
      hideHelp: () => void
      helpShown: boolean
      columnWidthModalShown: boolean
      openColumnWidthModal: () => void
      closeColumnWidthModal: () => void
    }
  | undefined
>(undefined)

export const TabularProvider: FC<PropsWithChildren> = ({ children }) => {
  const ref = useRef<HTMLDivElement>(null)
  const [helpShown, setHelpShown] = useState(false)
  const [columnWidthModalShown, setColumnWidthModalShown] = useState(false)
  const showHelp = useCallback(() => setHelpShown(true), [])
  const hideHelp = useCallback(() => setHelpShown(false), [])
  const openColumnWidthModal = useCallback(
    () => setColumnWidthModalShown(true),
    []
  )
  const closeColumnWidthModal = useCallback(
    () => setColumnWidthModalShown(false),
    []
  )
  return (
    <TabularContext.Provider
      value={{
        ref,
        helpShown,
        showHelp,
        hideHelp,
        columnWidthModalShown,
        openColumnWidthModal,
        closeColumnWidthModal,
      }}
    >
      {children}
    </TabularContext.Provider>
  )
}

export const useTabularContext = () => {
  const tabularContext = useContext(TabularContext)
  if (!tabularContext) {
    throw new Error('TabularContext must be used within TabularProvider')
  }
  return tabularContext
}

const TableContext = createContext<
  | {
      table: TableData
      cellPositions: CellPosition[][]
      specification: { from: number; to: number }
      rowPositions: RowPosition[]
      rowSeparators: RowSeparator[]
      cellSeparators: CellSeparator[][]
      positions: Positions
      tableEnvironment?: TableEnvironmentData
      rows: number
      columns: number
      directTableChild?: boolean
    }
  | undefined
>(undefined)

export const TableProvider: FC<PropsWithChildren<{ source: ParsedTable }>> = ({
  source,
  children,
}) => {
  const positions: Positions = {
    cells: source.cellPositions,
    columnDeclarations: source.specification,
    rowPositions: source.rowPositions,
    tabular: source.tabular,
  }
  return (
    <TableContext.Provider
      value={{
        ...source,
        positions,
        rows: source.table.rows.length,
        columns: source.table.columns.length,
      }}
    >
      {children}
    </TableContext.Provider>
  )
}

export const useTableContext = () => {
  const context = useContext(TableContext)
  if (context === undefined) {
    throw new Error('useTableContext must be used within a TableProvider')
  }
  return context
}

type EditingContextData = {
  rowIndex: number
  cellIndex: number
  content: string
  dirty: boolean
}

const EditingContext = createContext<
  | {
      cellData: EditingContextData | null
      updateCellData: (content: string) => void
      cancelEditing: () => void
      commitCellData: () => void
      clearCells: (selection: TableSelection) => void
      startEditing: (
        rowIndex: number,
        cellIndex: number,
        initialContent?: string
      ) => void
    }
  | undefined
>(undefined)

export const useEditingContext = () => {
  const context = useContext(EditingContext)
  if (context === undefined) {
    throw new Error(
      'useEditingContext is only available inside EditingContext.Provider'
    )
  }

  return context
}

export const EditingContextProvider: FC<PropsWithChildren> = ({
  children,
}) => {
  const { table } = useTableContext()
  const [cellData, setCellData] = useState<EditingContextData | null>(null)
  const [initialContent, setInitialContent] = useState<string | undefined>(
    undefined
  )
  const view = useView()
  const write = useCallback(
    (rowIndex: number, cellIndex: number, content: string) => {
      const { from, to } = table.getCell(rowIndex, cellIndex)
      const currentText = view.state.sliceDoc(from, to)
      if (currentText !== initialContent && initialContent !== undefined) {
        // The cell has changed since we started editing, so we don't want to overwrite it
        console.error(
          'Cell has changed since editing started, not overwriting'
        )
        return
      }
      setInitialContent(undefined)
      view.dispatch({
        changes: { from, to, insert: content },
      })
      view.requestMeasure()
      setCellData(null)
    },
    [view, table, initialContent]
  )

  const commitCellData = useCallback(() => {
    if (!cellData) {
      return
    }
    if (!cellData.dirty) {
      setCellData(null)
      setInitialContent(undefined)
      return
    }
    const { rowIndex, cellIndex, content } = cellData
    write(rowIndex, cellIndex, content)
    setCellData(null)
  }, [setCellData, cellData, write])

  const cancelEditing = useCallback(() => {
    setCellData(null)
  }, [setCellData])

  const startEditing = useCallback(
    (rowIndex: number, cellIndex: number, initialContent?: string) => {
      if (cellData?.dirty) {
        // We're already editing something else
        commitCellData()
      }
      setInitialContent(initialContent)
      const content = table.getCell(rowIndex, cellIndex).content.trim()
      setCellData({
        cellIndex,
        rowIndex,
        content,
        dirty: false,
      })
    },
    [setCellData, cellData, commitCellData, table]
  )

  const updateCellData = useCallback(
    (content: string) => {
      setCellData(prev => prev && { ...prev, content, dirty: true })
    },
    [setCellData]
  )

  const clearCells = useCallback(
    (selection: TableSelection) => {
      const changes: { from: number; to: number; insert: '' }[] = []
      const { minX, minY, maxX, maxY } = selection.normalized()
      for (let row = minY; row <= maxY; row++) {
        for (let cell = minX; cell <= maxX; cell++) {
          const { from, to } = table.getCell(row, cell)
          changes.push({ from, to, insert: '' })
        }
      }
      view.dispatch({ changes })
    },
    [view, table]
  )

  return (
    <EditingContext.Provider
      value={{
        cellData,
        updateCellData,
        cancelEditing,
        commitCellData,
        startEditing,
        clearCells,
      }}
    >
      {children}
    </EditingContext.Provider>
  )
}
