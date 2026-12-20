// Adapted from Overleaf (cell.tsx, cell-input.tsx, row.tsx, selectors.tsx, column-size-indicator.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type FC, type FormEvent, type MouseEventHandler, type Ref, type TextareaHTMLAttributes } from 'react'
import { TextWrap } from '../ui/icons'
import { useEditingContext, useTableContext, useView } from './contexts'
import type { CellData, ColumnDefinition, RowData, WidthSelection } from './model'
import { TableSelection, useSelectionContext } from './selection'
import { classNames, renderText } from './text'

interface CellInputProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  value: string
}

export type CellInputRef = {
  focus: (options?: FocusOptions) => void
}

export const CellInput = function CellInput({ value, ref, ...props }: CellInputProps & { ref: Ref<CellInputRef> }) {
    const inputRef = useRef<HTMLTextAreaElement>(null)
    useImperativeHandle(ref, () => {
      return {
        focus(options) {
          inputRef.current?.setSelectionRange(value.length, value.length)
          inputRef.current?.focus(options)
        },
      }
    })

    useLayoutEffect(() => {
      if (inputRef?.current) {
        inputRef.current.style.height = '1px'
        inputRef.current.style.height = `${inputRef.current.scrollHeight}px`
      }
    }, [value])

    return <textarea {...props} value={value} ref={inputRef} />
  }

export const Cell: FC<{
  cellData: CellData
  columnSpecification: ColumnDefinition
  rowIndex: number
  columnIndex: number
  row: RowData
}> = ({
  cellData,
  columnSpecification: columnSpecificationFromTabular,
  rowIndex,
  columnIndex,
  row,
}) => {
  const columnSpecification = cellData.multiColumn
    ? cellData.multiColumn.columns.specification[0]
    : columnSpecificationFromTabular
  const { selection, setSelection, dragging, setDragging } =
    useSelectionContext()
  const { table } = useTableContext()
  const renderDiv = useRef<HTMLDivElement>(null)
  const cellRef = useRef<HTMLTableCellElement>(null)
  const {
    cellData: editingCellData,
    updateCellData: update,
    startEditing,
    commitCellData,
  } = useEditingContext()
  const inputRef = useRef<CellInputRef>(null)
  const view = useView()

  const editing =
    editingCellData?.rowIndex === rowIndex &&
    editingCellData?.cellIndex >= columnIndex &&
    editingCellData?.cellIndex <
      columnIndex + (cellData.multiColumn?.columnSpan ?? 1)

  const onMouseDown: MouseEventHandler = useCallback(
    event => {
      if (editing) {
        return
      }
      if (event.button !== 0) {
        return
      }
      setDragging(true)
      document.getSelection()?.empty()
      setSelection(current => {
        if (event.shiftKey && current) {
          return new TableSelection(current.from, {
            cell: columnIndex,
            row: rowIndex,
          }).explode(table)
        }
        return new TableSelection({ cell: columnIndex, row: rowIndex }).explode(
          table
        )
      })
    },
    [setDragging, columnIndex, rowIndex, setSelection, table, editing]
  )

  const onMouseUp = useCallback(() => {
    if (dragging) {
      setDragging(false)
    }
  }, [setDragging, dragging])

  const onMouseMove: MouseEventHandler = useCallback(
    event => {
      if (dragging) {
        if (event.buttons !== 1) {
          setDragging(false)
          return
        }
        document.getSelection()?.empty()
        if (
          selection?.to.cell === columnIndex &&
          selection?.to.row === rowIndex
        ) {
          // Do nothing if selection has remained the same
          return
        }
        event.stopPropagation()
        setSelection(current => {
          if (current) {
            return new TableSelection(current.from, {
              row: rowIndex,
              cell: columnIndex,
            }).explode(table)
          } else {
            return new TableSelection({
              row: rowIndex,
              cell: columnIndex,
            }).explode(table)
          }
        })
      }
    },
    [
      dragging,
      columnIndex,
      rowIndex,
      setSelection,
      selection,
      setDragging,
      table,
    ]
  )

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
    }
  }, [editing, cellData.content.length])

  const filterInput = useCallback((input: string) => {
    // TODO: Are there situations where we don't want to filter the input?
    return input
      .replaceAll(/(^&|[^\\]&)/g, match =>
        match.length === 1 ? '\\&' : `${match[0]}\\&`
      )
      .replaceAll(/(^%|[^\\]%)/g, match =>
        match.length === 1 ? '\\%' : `${match[0]}\\%`
      )
      .replaceAll('\\\\', '')
  }, [])

  const isFocused =
    selection?.to.row === rowIndex &&
    selection?.to.cell >= columnIndex &&
    selection?.to.cell < columnIndex + (cellData.multiColumn?.columnSpan ?? 1)

  useEffect(() => {
    if (isFocused && !editing && cellRef.current) {
      cellRef.current.focus({ preventScroll: true })
    }
  }, [isFocused, editing])

  useEffect(() => {
    const toDisplay = cellData.content.trim()
    if (renderDiv.current && !editing) {
      renderDiv.current.replaceChildren(renderText(toDisplay))
      view.requestMeasure()
    }
  }, [cellData.content, editing, view])

  const onInput = useCallback(
    (e: FormEvent<HTMLTextAreaElement>) => {
      update(filterInput((e.target as HTMLTextAreaElement).value))
    },
    [update, filterInput]
  )

  let body = <div ref={renderDiv} className="table-generator-cell-render" />
  if (editing) {
    body = (
      <CellInput
        className="table-generator-cell-input"
        value={editingCellData.content}
        onBlur={commitCellData}
        onInput={onInput}
        ref={inputRef}
      />
    )
  }

  const inSelection = selection?.contains(
    {
      row: rowIndex,
      cell: columnIndex,
    },
    table
  )

  const onDoubleClick = useCallback(() => {
    if (!view.state.readOnly) {
      startEditing(rowIndex, columnIndex, cellData.content)
    }
  }, [columnIndex, rowIndex, startEditing, cellData.content, view])

  return (
    <td
      onDoubleClick={onDoubleClick}
      tabIndex={row.cells.length * rowIndex + columnIndex + 1}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
      onMouseMove={onMouseMove}
      colSpan={cellData.multiColumn?.columnSpan}
      ref={cellRef}
      className={classNames('table-generator-cell', {
        'table-generator-cell-border-left': columnSpecification.borderLeft > 0,
        'table-generator-cell-border-right':
          columnSpecification.borderRight > 0,
        'table-generator-row-border-top': row.borderTop > 0,
        'table-generator-row-border-bottom': row.borderBottom > 0,
        'alignment-left': columnSpecification.alignment === 'left',
        'alignment-center': columnSpecification.alignment === 'center',
        'alignment-right': columnSpecification.alignment === 'right',
        'alignment-paragraph': columnSpecification.alignment === 'paragraph',
        selected: inSelection,
        'selection-edge-top': inSelection && selection?.bordersTop(rowIndex),
        'selection-edge-bottom':
          inSelection && selection?.bordersBottom(rowIndex),
        'selection-edge-left':
          inSelection && selection?.bordersLeft(rowIndex, columnIndex, table),
        'selection-edge-right':
          inSelection && selection?.bordersRight(rowIndex, columnIndex, table),
        editing,
      })}
    >
      {body}
    </td>
  )
}

export const ColumnSelector = ({ index }: { index: number }) => {
  const { selection, setSelection } = useSelectionContext()
  const { table } = useTableContext()
  const onColumnSelect: MouseEventHandler = useCallback(
    event => {
      event.preventDefault()
      if (!selection) {
        setSelection(
          new TableSelection(
            { row: 0, cell: index },
            { row: table.rows.length - 1, cell: index }
          )
        )
        return
      }
      setSelection(selection.selectColumn(index, event.shiftKey, table))
    },
    [index, setSelection, selection, table]
  )
  const fullySelected = selection?.isColumnSelected(index, table)
  return (
    <td
      onMouseDown={onColumnSelect}
      className={classNames('table-generator-selector-cell column-selector', {
        'fully-selected': fullySelected,
      })}
    />
  )
}

export const RowSelector = ({ index }: { index: number }) => {
  const { table } = useTableContext()
  const { selection, setSelection } = useSelectionContext()
  const onSelect: MouseEventHandler = useCallback(
    event => {
      event.preventDefault()
      if (!selection) {
        setSelection(
          new TableSelection(
            { row: index, cell: 0 },
            { row: index, cell: table.columns.length - 1 }
          )
        )
        return
      }
      setSelection(selection.selectRow(index, event.shiftKey, table))
    },
    [index, setSelection, table, selection]
  )
  const fullySelected = selection?.isRowSelected(index, table)
  return (
    <td
      onMouseDown={onSelect}
      className={classNames('table-generator-selector-cell row-selector', {
        'fully-selected': fullySelected,
      })}
    />
  )
}

const normalizedCellIndex = (row: RowData, index: number) => {
  let normalized = 0
  for (let i = 0; i < index; ++i) {
    normalized += row.cells[i].multiColumn?.columnSpan ?? 1
  }
  return normalized
}

export const Row: FC<{
  rowIndex: number
  row: RowData
  columnSpecifications: ColumnDefinition[]
}> = ({ columnSpecifications, row, rowIndex }) => {
  return (
    <tr>
      <RowSelector index={rowIndex} />
      {row.cells.map((cell, cellIndex) => (
        <Cell
          key={cellIndex}
          cellData={cell}
          rowIndex={rowIndex}
          row={row}
          columnIndex={normalizedCellIndex(row, cellIndex)}
          columnSpecification={
            columnSpecifications[normalizedCellIndex(row, cellIndex)]
          }
        />
      ))}
    </tr>
  )
}

function roundIfNeeded(width: number) {
  return width.toFixed(2).replace(/\.0+$/, '')
}

export const ColumnSizeIndicator = ({
  size,
  onClick,
}: {
  size: WidthSelection
  onClick: () => void
}) => {
  const { selection } = useSelectionContext()
  const { unit, width } = size
  const formattedWidth = useMemo(() => {
    if (unit === 'custom') {
      return width
    }
    return `${roundIfNeeded(width)}${unit}`
  }, [unit, width])

  if (!selection) {
    return null
  }

  return (
    <button
        className="table-generator-column-indicator-button"
        title={unit === 'custom' ? "Column width is custom. Click to resize" : `Column width is ${formattedWidth}. Click to resize`}
        onClick={onClick}
      >
        <TextWrap className="table-generator-column-indicator-icon" />
        <span className="table-generator-column-indicator-label">
          {formattedWidth}
        </span>
      </button>
  )
}
