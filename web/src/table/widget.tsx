// Adapted from Overleaf (tabular.tsx, visual-widgets/tabular.tsx, table-rendering-error.ts).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView, WidgetType } from '@codemirror/view'
import { EditingContextProvider, TableProvider, TabularProvider, useEditingContext, useTabularContext, useView, ViewContext } from './contexts'
import { ColumnWidthModal, TableGeneratorHelpModal } from './dialogs'
import type { ParsedTable } from './parse'
import { SelectionContextProvider, useSelectionContext } from './selection'
import { Table } from './table'
import { Toolbar } from './toolbar'
import { Notification } from '../ui/notification'

function TabularWrapper() {
  const { setSelection, selection } = useSelectionContext()
  const { commitCellData, cellData } = useEditingContext()
  const { ref } = useTabularContext()
  const view = useView()
  useEffect(() => {
    const listener = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (!ref.current?.contains(target) && !target.closest('.table-generator-help-modal, .table-generator-width-modal, .table-generator-popover, .choiceList')) {
        if (selection) {
          setSelection(null)
        }
        if (cellData) {
          commitCellData()
        }
      } else {
        view.dispatch() // trigger a state update when clicking inside the table
      }
    }
    window.addEventListener('mousedown', listener)
    return () => window.removeEventListener('mousedown', listener)
  }, [cellData, commitCellData, selection, setSelection, ref, view])
  // React renders after the editor measured the empty widget
  useEffect(() => view.requestMeasure())
  return (
    <div className="table-generator" ref={ref}>
      {!view.state.readOnly && <Toolbar />}
      <Table />
    </div>
  )
}

const roots = new WeakMap<HTMLElement, Root>()

export class TabularWidget extends WidgetType {
  readonly table: ParsedTable

  constructor(table: ParsedTable) {
    super()
    this.table = table
  }

  private render(element: HTMLElement, view: EditorView) {
    let root = roots.get(element)
    if (!root) {
      root = createRoot(element)
      roots.set(element, root)
    }
    root.render(
      <ViewContext.Provider value={view}>
        <TabularProvider>
          <TableProvider source={this.table}>
            <SelectionContextProvider>
              <EditingContextProvider>
                <TabularWrapper />
              </EditingContextProvider>
              <ColumnWidthModal />
            </SelectionContextProvider>
          </TableProvider>
          <TableGeneratorHelpModal />
        </TabularProvider>
      </ViewContext.Provider>
    )
  }

  toDOM(view: EditorView) {
    const element = document.createElement('div')
    element.className = 'ol-cm-tabular'
    this.render(element, view)
    return element
  }

  eq(widget: TabularWidget) {
    const { table } = this
    return table.tabular.from === widget.table.tabular.from &&
      table.tableEnvironment?.table.from === widget.table.tableEnvironment?.table.from &&
      table.content === widget.table.content
  }

  updateDOM(element: HTMLElement, view: EditorView) {
    if (!roots.has(element)) {
      return false
    }
    this.render(element, view)
    return true
  }

  coordsAt(element: HTMLElement) {
    return element.getBoundingClientRect()
  }

  get estimatedHeight() {
    return this.table.table.rows.length * 50
  }

  destroy(element: HTMLElement) {
    const root = roots.get(element)
    roots.delete(element)
    // The editor can drop the widget while React handles one of its events
    queueMicrotask(() => root?.unmount())
  }
}

// Shown above tables that the visual editor cannot display
export class TableErrorWidget extends WidgetType {
  eq() {
    return true
  }

  toDOM(view: EditorView) {
    const element = document.createElement('div')
    element.className = 'table-generator-error-container'
    const root = createRoot(element)
    roots.set(element, root)
    root.render(
      <Notification type="info" content={<>
        <p><strong>Sorry, your table can’t be displayed at the moment.</strong></p>
        <p>This could be because we can’t yet support some elements of the table in the table preview. Or there may be an error in the table’s LaTeX code.</p>
      </>} />
    )
    setTimeout(() => view.requestMeasure())
    return element
  }

  destroy(element: HTMLElement) {
    const root = roots.get(element)
    roots.delete(element)
    queueMicrotask(() => root?.unmount())
  }
}
