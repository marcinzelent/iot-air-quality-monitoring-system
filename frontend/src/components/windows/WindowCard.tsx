import { Wrench, X } from 'lucide-react'
import type { Window } from '../../types'

interface Props {
  window: Window
  onChange: (degrees: number) => void
  onCommit?: (degrees: number) => void
  onReleaseOverride?: () => void
  disabled?: boolean
}

// Returns a background color class reflecting how open the window is.
function degreeColor(degrees: number) {
  if (degrees === 0) return 'bg-gray-200 dark:bg-gray-700'
  if (degrees < 30) return 'bg-brand-200 dark:bg-brand-900'
  if (degrees < 60) return 'bg-brand-400 dark:bg-brand-700'
  return 'bg-brand-500 dark:bg-brand-600'
}

// Displays a window's angle with a progress bar and drag slider. Fires onCommit on pointer release, triggering the backend call.
export default function WindowCard({ window: win, onChange, onCommit, onReleaseOverride, disabled }: Props) {
  const pct = Math.round((win.degrees / 90) * 100)

  return (
    <div className="rounded-2xl p-4 border bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 transition-all">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="font-medium text-sm text-gray-900 dark:text-white">{win.name}</span>
          {win.isOverridden && (
            <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
              <Wrench size={11} />
              manual
              {onReleaseOverride && (
                <button
                  onClick={onReleaseOverride}
                  title="Release manual override"
                  className="ml-0.5 hover:text-red-500 dark:hover:text-red-400 transition-colors"
                >
                  <X size={11} />
                </button>
              )}
            </span>
          )}
        </div>
        <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">{win.degrees}°</span>
      </div>

      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 mb-3 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${degreeColor(win.degrees)}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <input
        type="range"
        min={0}
        max={90}
        step={1}
        value={win.degrees}
        disabled={disabled}
        onChange={e => onChange(Number(e.target.value))}
        onMouseUp={e => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onTouchEnd={e => onCommit?.(Number((e.target as HTMLInputElement).value))}
        className="w-full accent-brand-500 disabled:opacity-40 cursor-pointer"
      />
      <div className="flex justify-between text-xs text-gray-400 mt-1">
        <span>Closed</span>
        <span>{pct}% open</span>
        <span>90°</span>
      </div>
    </div>
  )
}
