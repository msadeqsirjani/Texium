// Adapted from Overleaf (table-inserter-dropdown-legacy.tsx). Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
import { useEffect, useRef, useState } from 'react'

const range = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, k) => k + start)

// Pick a table size with the mouse, or with the arrow keys and Enter.
export function SizeGrid({ sizeX = 10, sizeY = 10, onSizeSelected }: {
  sizeX?: number
  sizeY?: number
  onSizeSelected: (sizeX: number, sizeY: number) => void
}) {
  const [currentSize, setCurrentSize] = useState({ sizeX: 0, sizeY: 0 })
  const grid = useRef<HTMLTableElement>(null)
  useEffect(() => grid.current?.focus({ preventScroll: true }), [])
  const picked = currentSize.sizeX > 0 && currentSize.sizeY > 0
  const label = picked ? `Insert ${currentSize.sizeY}×${currentSize.sizeX} table` : 'Insert table'
  return (
    <div className="ol-cm-toolbar-table-grid-popover">
      <div className="ol-cm-toolbar-table-size-label" role="status">{label}</div>
      <table className="ol-cm-toolbar-table-grid" ref={grid} tabIndex={0} aria-label="Table size"
        onMouseLeave={() => setCurrentSize({ sizeX: 0, sizeY: 0 })}
        onKeyDown={event => {
          const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key]
          if (step) {
            event.preventDefault()
            event.stopPropagation()
            setCurrentSize(({ sizeX: x, sizeY: y }) => ({
              sizeX: Math.max(1, Math.min(sizeX, x + (x ? step[0] : 1))),
              sizeY: Math.max(1, Math.min(sizeY, y + (y ? step[1] : 1))),
            }))
          } else if (event.key === 'Enter' && picked) {
            event.preventDefault()
            event.stopPropagation()
            onSizeSelected(currentSize.sizeX, currentSize.sizeY)
          }
        }}>
        <tbody>
          {range(1, sizeY).map(y => (
            <tr key={y}>
              {range(1, sizeX).map(x => (
                <td key={x} data-size={y + 'x' + x}
                  className={currentSize.sizeX >= x && currentSize.sizeY >= y ? 'active' : undefined}
                  onMouseEnter={() => setCurrentSize({ sizeX: x, sizeY: y })}
                  onMouseUp={() => onSizeSelected(x, y)} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
