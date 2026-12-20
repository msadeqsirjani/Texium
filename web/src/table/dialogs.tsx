// Adapted from Overleaf (column-width-modal/modal.tsx, help-modal.tsx).
// Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy } from '../ui/icons'
import { Modal } from '../ui/dialog'
import { Select } from '../ui/select'
import { setColumnWidth } from './commands'
import { useTableContext, useTabularContext, useView } from './contexts'
import { UNITS, type WidthSelection, type WidthUnit } from './model'
import { useSelectionContext } from './selection'

const arrayPackage = '\\usepackage{array}'

export function ColumnWidthModal() {
  const { columnWidthModalShown } = useTabularContext()
  return columnWidthModalShown ? <ColumnWidthModalBody /> : null
}

function ColumnWidthModalBody() {
  const { closeColumnWidthModal } = useTabularContext()
  const view = useView()
  const { selection } = useSelectionContext()
  const { positions, table } = useTableContext()
  const dialog = useRef<HTMLDialogElement>(null)
  // Start from the size of a single selected column
  const [initial] = useState((): { unit: WidthUnit; width: string } => {
    const column = selection?.width() === 1 ? table.columns[selection.to.cell] : undefined
    if (!column?.isParagraphColumn || !column.size) {
      return { unit: '%', width: '' }
    }
    const { size } = column
    if (size.unit === 'custom') {
      return { unit: 'custom', width: column.content.slice(2, -1) }
    }
    return { unit: size.unit, width: String(size.unit === '%' ? Math.round(size.width * 100) / 100 : size.width) }
  })
  const [unit, setUnit] = useState(initial.unit)
  const [width, setWidth] = useState(initial.width)
  function submit() {
    if (selection) {
      const newWidth: WidthSelection = unit === 'custom' ? { unit, width } : { unit, width: parseFloat(width) }
      setColumnWidth(view, selection, newWidth, positions, table)
    }
    dialog.current?.close()
  }
  return createPortal(
    <div className="table-generator-width-modal">
      <Modal id="tableWidthDialog" title="Set column width" closeLabel="Close column width" dialogRef={dialog} dismiss={closeColumnWidthModal}>
        <form onSubmit={event => { event.preventDefault(); submit() }}>
          <div className="table-generator-width-fields">
            <label>Column width
              <input data-initial-focus required value={width} type={unit === 'custom' ? 'text' : 'number'} step="any" min={unit === 'custom' ? undefined : 0}
                onChange={event => setWidth(event.target.value)} />
            </label>
            <label>Length unit
              <Select aria-label="Length unit" value={unit} onChange={event => setUnit(event.target.value as WidthUnit)}>
                {UNITS.map(name => <option key={name} value={name}>{name === 'custom' ? 'Custom' : name}</option>)}
              </Select>
            </label>
          </div>
          {unit === '%' && <p>% is the percentage of the line width</p>}
          {unit === 'custom' && <p>Enter any size (including units) or valid LaTeX command</p>}
          <p><b>Please note:</b> To use text wrapping in your table, make sure you include the <code>array</code> package in your document preamble:</p>
          <div className="table-generator-usepackage-copy"><code>{arrayPackage}</code>
            <button type="button" title="Copy" aria-label="Copy" onClick={() => { void navigator.clipboard.writeText(arrayPackage + ' % required for text wrapping in tables') }}><Copy /></button></div>
          <footer>
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit">OK</button>
          </footer>
        </form>
      </Modal>
    </div>,
    document.body
  )
}

export function TableGeneratorHelpModal() {
  const { helpShown, hideHelp } = useTabularContext()
  const dialog = useRef<HTMLDialogElement>(null)
  if (!helpShown) {
    return null
  }
  return createPortal(
    <div className="table-generator-help-modal">
      <Modal id="tableHelpDialog" title="Help" closeLabel="Close table help" dialogRef={dialog} dismiss={hideHelp}>
        <form onSubmit={event => { event.preventDefault(); dialog.current?.close() }}>
          <p>This tool helps you insert simple tables into your project without writing LaTeX code.</p>
          <b>How it works</b>
          <p>You’ll get the best results from using this tool in the <b>Visual Editor</b>, although you can still use it to insert tables in the <b>Code Editor</b>. Once you’ve selected the number of rows and columns you need, the table will appear in your document and you can double click in a cell to add contents to it.</p>
          <b>Customizing tables</b>
          <p>If you need to customize your table further, you can. Using LaTeX code, you can change anything from table styles and border styles to colors and column widths.</p>
          <b>Changing the position of your table</b>
          <p>LaTeX places tables according to a special algorithm. You can use “placement parameters” to influence the position of the table.</p>
          <b>Understanding labels</b>
          <p>Labels help you to reference your tables throughout your document easily. To reference a table within the text, reference the label using the <code>{'\\ref{...}'}</code> command.</p>
          <footer><button type="submit">Close</button></footer>
        </form>
      </Modal>
    </div>,
    document.body
  )
}
