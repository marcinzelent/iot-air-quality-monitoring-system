import { useState } from 'react'
import { Wrench, X } from 'lucide-react'
import { useApp } from '../../context/AppContext'
import { postWindowControl } from '../../api'

// Banner for activating or cancelling a global manual override across all rooms and windows.
export default function OverrideBanner() {
  const { settings, setOverride, rooms, setAllWindowsInRoom, setAllWindowsOverride } = useApp()
  const [showModal, setShowModal] = useState(false)
  const [degrees, setDegrees] = useState(45)

  const { override } = settings

  // Set all windows to the chosen angle and mark them as manually overridden.
  async function activateOverride() {
    setOverride({ active: true, targetDegrees: degrees })
    setShowModal(false)
    rooms.forEach(room => setAllWindowsInRoom(room.id, degrees))
    setAllWindowsOverride(true)
    await Promise.all(
      rooms.flatMap(room =>
        room.windows.map(win =>
          postWindowControl(room.id, win.id, degrees, true).catch(console.error)
        )
      )
    )
  }

  // Clear the global override and release manual control on all windows.
  async function cancelOverride() {
    setOverride({ active: false, targetDegrees: 0 })
    setAllWindowsOverride(false)
    await Promise.all(
      rooms.flatMap(room =>
        room.windows.map(win =>
          postWindowControl(room.id, win.id, win.degrees, false).catch(console.error)
        )
      )
    )
  }

  return (
    <>
      {override.active ? (
        <div className="mx-4 mb-4 rounded-2xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-4 flex items-center gap-3">
          <Wrench size={18} className="text-amber-600 dark:text-amber-400 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Manual Override Active</p>
            <p className="text-xs text-amber-600 dark:text-amber-400">All windows set to {override.targetDegrees}°</p>
          </div>
          <button
            onClick={cancelOverride}
            className="p-1.5 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-800 text-amber-600 dark:text-amber-400"
          >
            <X size={16} />
          </button>
        </div>
      ) : (
        <div className="mx-4 mb-4">
          <button
            onClick={() => setShowModal(true)}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-2xl border-2 border-dashed border-gray-300 dark:border-gray-700 text-sm text-gray-500 dark:text-gray-400 hover:border-brand-400 hover:text-brand-600 dark:hover:border-brand-600 dark:hover:text-brand-400 transition-colors"
          >
            <Wrench size={16} />
            Set Manual Override
          </button>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/50">
          <div className="w-full max-w-sm bg-white dark:bg-gray-900 rounded-3xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Manual Override</h2>
              <button onClick={() => setShowModal(false)} className="p-1.5 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-800">
                <X size={18} className="text-gray-500" />
              </button>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Target position: {degrees}°
              </label>
              <input
                type="range"
                min={0}
                max={90}
                step={1}
                value={degrees}
                onChange={e => setDegrees(Number(e.target.value))}
                className="w-full accent-brand-500"
              />
              <div className="flex justify-between text-xs text-gray-400 mt-1">
                <span>Closed (0°)</span>
                <span>Full open (90°)</span>
              </div>
            </div>

            <button
              onClick={activateOverride}
              className="w-full py-3.5 rounded-2xl bg-brand-600 text-white font-semibold text-sm active:scale-95 transition-transform"
            >
              Activate Override
            </button>
          </div>
        </div>
      )}
    </>
  )
}
