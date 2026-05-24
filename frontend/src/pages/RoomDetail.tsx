import { useParams } from 'react-router-dom'
import { Thermometer, Droplets, Wind, Battery, ToggleLeft, ToggleRight } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { postWindowControl } from '../api'
import Header from '../components/layout/Header'
import WindowCard from '../components/windows/WindowCard'

// Returns a Tailwind color class based on battery percentage.
function batteryColor(level: number) {
  if (level > 60) return 'text-green-500 dark:text-green-400'
  if (level > 20) return 'text-amber-500 dark:text-amber-400'
  return 'text-red-500 dark:text-red-400'
}

// Detail view for an individual room with sensor readings, battery level, manual/auto toggle, and window slider.
export default function RoomDetail() {
  const { roomId } = useParams<{ roomId: string }>()
  const { rooms, setWindowDegrees, setWindowOverride } = useApp()
  const room = rooms.find(r => r.id === roomId)

  if (!room) return <div className="p-8 text-center text-gray-400">Room not found</div>

  const win = room.windows[0]
  const isManual = win?.isOverridden ?? false

  // Toggle the window between backend-controlled (auto) and manual mode.
  function toggleManual() {
    if (!win) return
    const next = !isManual
    setWindowOverride(room!.id, win.id, next)
    postWindowControl(room!.id, win.id, win.degrees, next).catch(console.error)
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title={room.name} showBack />
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">

        {/* sensor cards */}
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-2xl p-4 border bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-1 text-gray-500 dark:text-gray-400 text-xs mb-1">
              <Thermometer size={13} /> Temp
            </div>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{room.currentTemp}°C</p>
          </div>
          <div className="rounded-2xl p-4 border bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-1 text-gray-500 dark:text-gray-400 text-xs mb-1">
              <Droplets size={13} /> Humidity
            </div>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{room.currentHumidity}%</p>
          </div>
          <div className="rounded-2xl p-4 border bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-1 text-gray-500 dark:text-gray-400 text-xs mb-1">
              <Wind size={13} /> CO₂
            </div>
            <p className="text-xl font-bold text-gray-900 dark:text-white">{room.currentCO2}</p>
            <p className="text-xs text-gray-400 mt-0.5">ppm</p>
          </div>
        </div>

        {/* battery */}
        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 px-4 py-3 flex items-center gap-2">
          <Battery size={15} className={batteryColor(room.batteryLevel)} />
          <span className="text-sm text-gray-600 dark:text-gray-400">Battery</span>
          <span className={`ml-auto text-sm font-semibold ${batteryColor(room.batteryLevel)}`}>
            {room.batteryLevel}%
          </span>
        </div>

        {/* manual / auto toggle */}
        {win && (
          <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4 flex items-center justify-between">
            <div>
              <p className="font-medium text-gray-900 dark:text-white text-sm">
                {isManual ? 'Manual' : 'Auto'}
              </p>
              <p className="text-xs text-gray-400">
                {isManual ? 'You control the window angle' : 'Backend controls the window angle'}
              </p>
            </div>
            <button onClick={toggleManual}>
              {isManual
                ? <ToggleRight size={32} className="text-brand-500" />
                : <ToggleLeft size={32} className="text-gray-400" />}
            </button>
          </div>
        )}

        {/* window */}
        {win ? (
          <div>
            <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-3">Window</h2>
            <WindowCard
              window={win}
              onChange={deg => setWindowDegrees(room.id, win.id, deg)}
              onCommit={deg => {
                setWindowOverride(room.id, win.id, true)
                postWindowControl(room.id, win.id, deg, true).catch(console.error)
              }}
              onReleaseOverride={() => {
                setWindowOverride(room.id, win.id, false)
                postWindowControl(room.id, win.id, win.degrees, false).catch(console.error)
              }}
            />
          </div>
        ) : (
          <p className="text-center text-sm text-gray-400 py-6">No window data yet</p>
        )}
      </div>
    </div>
  )
}
