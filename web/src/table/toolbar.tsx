// Adapted from Overleaf (toolbar.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { memo, useMemo } from 'react'
import { insertColumn, insertRow, mergeCells, moveCaption, removeCaption, removeColumnWidths, removeNodes, removeRowOrColumns, setAlignment, setBorders, unmergeCells } from './commands'
import { ToolbarButton, ToolbarButtonMenu, ToolbarDropdown, ToolbarDropdownItem } from './controls'
import { useTableContext, useTabularContext, useView } from './contexts'
import { BorderTheme } from './model'
import { useSelectionContext } from './selection'
import { classNames } from './text'

type CaptionPosition = 'no_caption' | 'above' | 'below'

export const Toolbar = memo(function Toolbar() {
  const { selection, setSelection } = useSelectionContext()
  const view = useView()
  const {
    positions,
    rowSeparators,
    cellSeparators,
    tableEnvironment,
    table,
    directTableChild,
  } = useTableContext()
  const { showHelp, openColumnWidthModal } = useTabularContext()

  const borderDropdownLabel = useMemo(() => {
    switch (table.getBorderTheme()) {
      case BorderTheme.FULLY_BORDERED:
        return "All borders"
      case BorderTheme.NO_BORDERS:
        return "No borders"
      case BorderTheme.BOOKTABS:
        return "Booktabs"
      default:
        return "Custom borders"
    }
  }, [table])

  const captionPosition: CaptionPosition = useMemo(() => {
    if (!tableEnvironment?.caption) {
      return 'no_caption'
    }
    if (tableEnvironment.caption.from < positions.tabular.from) {
      return 'above'
    }
    return 'below'
  }, [tableEnvironment, positions])

  const captionLabel = useMemo(() => {
    switch (captionPosition) {
      case 'no_caption':
        return "No caption"
      case 'above':
        return "Caption above"
      case 'below':
        return "Caption below"
    }
  }, [captionPosition])

  const currentAlignment = useMemo(() => {
    if (!selection) {
      return undefined
    }
    if (selection.isMergedCellSelected(table)) {
      const cell = table.getCell(selection.from.row, selection.from.cell)
      if (cell.multiColumn) {
        // NOTE: Assumes merged columns can only have one internal column
        return cell.multiColumn.columns.specification[0].alignment
      }
    }
    const { minX, maxX } = selection.normalized()
    const alignment = table.columns[minX].alignment
    for (let x = minX + 1; x <= maxX; x++) {
      if (table.columns[x].alignment !== alignment) {
        return undefined
      }
    }
    return alignment
  }, [selection, table])

  const alignmentIcon = useMemo(() => {
    switch (currentAlignment) {
      case 'left':
        return 'format_align_left'
      case 'center':
        return 'format_align_center'
      case 'right':
        return 'format_align_right'
      case 'paragraph':
        return 'format_align_justify'
      default:
        return 'format_align_left'
    }
  }, [currentAlignment])

  const hasCustomSizes = useMemo(
    () => table.columns.some(x => x.size),
    [table.columns]
  )

  if (!selection) {
    return null
  }
  const columnsToInsert = selection.maximumCellWidth(table)
  const rowsToInsert = selection.height()

  const onlyFixedWidthColumnsSelected = selection.isOnlyFixedWidthColumns(table)
  const onlyNonFixedWidthColumnsSelected =
    selection.isOnlyNonFixedWidthColumns(table)

  return (
    <div
      className={classNames('table-generator-floating-toolbar', {
        'table-generator-toolbar-floating-custom-sizes': hasCustomSizes,
      })}
    >
      <div className="table-generator-button-group">
        <ToolbarDropdown
          id="table-generator-caption-dropdown"
          label={captionLabel}
          disabled={!tableEnvironment || !directTableChild}
          disabledTooltip={"To insert or move a caption, make sure \\begin{tabular} is directly within a table environment"}
        >
          <ToolbarDropdownItem
            id="table-generator-caption-none"
            command={() => {
              removeCaption(view, tableEnvironment)
            }}
            active={captionPosition === 'no_caption'}
          >
            {"No caption"}
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-caption-above"
            command={() => {
              moveCaption(view, positions, 'above', tableEnvironment)
            }}
            active={captionPosition === 'above'}
          >
            {"Caption above"}
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-caption-below"
            command={() => {
              moveCaption(view, positions, 'below', tableEnvironment)
            }}
            active={captionPosition === 'below'}
          >
            {"Caption below"}
          </ToolbarDropdownItem>
        </ToolbarDropdown>
        <ToolbarDropdown
          id="table-generator-borders-dropdown"
          label={borderDropdownLabel}
        >
          <ToolbarDropdownItem
            id="table-generator-borders-fully-bordered"
            command={() => {
              setBorders(
                view,
                BorderTheme.FULLY_BORDERED,
                positions,
                rowSeparators,
                table
              )
            }}
            active={table.getBorderTheme() === BorderTheme.FULLY_BORDERED}
            icon="border_all"
          >
            {"All borders"}
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-borders-no-borders"
            command={() => {
              setBorders(
                view,
                BorderTheme.NO_BORDERS,
                positions,
                rowSeparators,
                table
              )
            }}
            active={table.getBorderTheme() === BorderTheme.NO_BORDERS}
            icon="border_clear"
          >
            {"No borders"}
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-borders-booktabs"
            command={() => {
              setBorders(
                view,
                BorderTheme.BOOKTABS,
                positions,
                rowSeparators,
                table
              )
            }}
            active={table.getBorderTheme() === BorderTheme.BOOKTABS}
            icon="border_top"
          >
            {"Booktabs"}
          </ToolbarDropdownItem>
        </ToolbarDropdown>
      </div>
      <div className="table-generator-button-group">
        <ToolbarButtonMenu
          label={"Alignment"}
          icon={alignmentIcon}
          id="table-generator-align-dropdown"
          disabledLabel={"Select a column or a merged cell to align"}
          disabled={
            !selection.isColumnSelected(selection.from.cell, table) &&
            !selection.isMergedCellSelected(table)
          }
        >
          <ToolbarButton
            icon="format_align_left"
            id="table-generator-align-left"
            label={"Left"}
            command={() => {
              setAlignment(view, selection, 'left', positions, table)
            }}
            active={currentAlignment === 'left'}
          />
          <ToolbarButton
            icon="format_align_center"
            id="table-generator-align-center"
            label={"Center"}
            command={() => {
              setAlignment(view, selection, 'center', positions, table)
            }}
            active={currentAlignment === 'center'}
          />
          <ToolbarButton
            icon="format_align_right"
            id="table-generator-align-right"
            label={"Right"}
            command={() => {
              setAlignment(view, selection, 'right', positions, table)
            }}
            active={currentAlignment === 'right'}
          />
          {onlyFixedWidthColumnsSelected &&
            !selection.isMergedCellSelected(table) && (
              <ToolbarButton
                icon="format_align_justify"
                id="table-generator-align-justify"
                label={"Justify"}
                command={() => {
                  setAlignment(view, selection, 'paragraph', positions, table)
                }}
                active={currentAlignment === 'paragraph'}
              />
            )}
        </ToolbarButtonMenu>
        <ToolbarDropdown
          id="format_text_wrap"
          btnClassName="table-generator-toolbar-button"
          icon={
            selection.isOnlyParagraphCells(table) ? 'format_text_wrap' : 'width'
          }
          tooltip={"Adjust column width"}
          disabled={!selection.isAnyColumnSelected(table)}
          disabledTooltip={"Select a column to adjust column width"}
          showCaret
        >
          <ToolbarDropdownItem
            id="table-generator-unwrap-text"
            icon="width"
            active={onlyNonFixedWidthColumnsSelected}
            command={() =>
              removeColumnWidths(view, selection, positions, table)
            }
            disabled={!selection.isAnyColumnSelected(table)}
          >
            {"Stretch width to text"}
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-wrap-text"
            icon="format_text_wrap"
            active={onlyFixedWidthColumnsSelected}
            command={openColumnWidthModal}
            disabled={!selection.isAnyColumnSelected(table)}
          >
            {onlyFixedWidthColumnsSelected
              ? "Fixed width"
              : "Fixed width, wrap text"}
          </ToolbarDropdownItem>
          {onlyFixedWidthColumnsSelected && (
            <>
              <hr />
              <ToolbarDropdownItem
                id="table-generator-resize"
                command={openColumnWidthModal}
              >
                {"Set column width"}
              </ToolbarDropdownItem>
            </>
          )}
        </ToolbarDropdown>
        <ToolbarButton
          icon="cell_merge"
          id="table-generator-merge-cells"
          label={
            selection.isMergedCellSelected(table)
              ? "Unmerge cells"
              : "Merge cells"
          }
          active={selection.isMergedCellSelected(table)}
          disabled={
            !selection.isMergedCellSelected(table) &&
            !selection.isMergeableCells(table)
          }
          disabledLabel={"Select cells in a single row to merge"}
          command={() => {
            if (selection.isMergedCellSelected(table)) {
              unmergeCells(view, selection, table)
            } else {
              mergeCells(view, selection, table)
            }
          }}
        />
        <ToolbarButton
          icon="delete"
          id="table-generator-remove-column-row"
          label={"Delete row or column"}
          disabledLabel={"Select a row or a column to delete"}
          disabled={
            (!selection.isAnyRowSelected(table) &&
              !selection.isAnyColumnSelected(table)) ||
            !selection.eq(selection.explode(table))
          }
          command={() =>
            setSelection(
              removeRowOrColumns(
                view,
                selection,
                positions,
                cellSeparators,
                table
              )
            )
          }
        />
        <ToolbarDropdown
          id="table-generator-add-dropdown"
          btnClassName="table-generator-toolbar-button"
          icon="add"
          tooltip={"Insert"}
          disabled={!selection}
        >
          <ToolbarDropdownItem
            id="table-generator-insert-column-left"
            command={() => {
              setSelection(
                insertColumn(view, selection, positions, false, table)
              )
            }}
          >
            <span className="table-generator-button-label">
              {columnsToInsert === 1
                ? "Insert column left"
                : `Insert ${columnsToInsert} columns left`}
            </span>
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-insert-column-right"
            command={() => {
              setSelection(
                insertColumn(view, selection, positions, true, table)
              )
            }}
          >
            <span className="table-generator-button-label">
              {columnsToInsert === 1
                ? "Insert column right"
                : `Insert ${columnsToInsert} columns right`}
            </span>
          </ToolbarDropdownItem>
          <hr />
          <ToolbarDropdownItem
            id="table-generator-insert-row-above"
            command={() => {
              setSelection(
                insertRow(
                  view,
                  selection,
                  positions,
                  false,
                  rowSeparators,
                  table
                )
              )
            }}
          >
            <span className="table-generator-button-label">
              {rowsToInsert === 1
                ? "Insert row above"
                : `Insert ${rowsToInsert} rows above`}
            </span>
          </ToolbarDropdownItem>
          <ToolbarDropdownItem
            id="table-generator-insert-row-below"
            command={() => {
              setSelection(
                insertRow(
                  view,
                  selection,
                  positions,
                  true,
                  rowSeparators,
                  table
                )
              )
            }}
          >
            <span className="table-generator-button-label">
              {rowsToInsert === 1
                ? "Insert row below"
                : `Insert ${rowsToInsert} rows below`}
            </span>
          </ToolbarDropdownItem>
        </ToolbarDropdown>
      </div>
      <div className="table-generator-button-group">
        <ToolbarButton
          icon="delete_forever"
          id="table-generator-remove-table"
          label={"Delete table"}
          command={() => {
            removeNodes(view, tableEnvironment?.table ?? positions.tabular)
            view.focus()
          }}
        />
        <ToolbarButton
          icon="help"
          id="table-generator-show-help"
          label={"Help"}
          command={showHelp}
        />
      </div>
    </div>
  )
})
