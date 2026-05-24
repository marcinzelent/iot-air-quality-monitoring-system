import { useNavigate } from 'react-router-dom'
import { Thermometer, Droplets, Wind as CO2Icon } from 'lucide-react'
import { useApp } from '../context/AppContext'
import Header from '../components/layout/Header'
import OverrideBanner from '../components/override/OverrideBanner'
import RoomStatusBadge from '../components/rooms/RoomStatusBadge'

// Clickable card showing a room's current sensor readings and window position.
function RoomCard({ room }: { room: ReturnType<typeof useApp>['rooms'][0] }) {
  const navigate = useNavigate()
  const win = room.windows[0]

  return (
    <button
      onClick={() => navigate(`/rooms/${room.id}`)}
      className="w-full text-left rounded-2xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 p-4 space-y-3 active:scale-[0.98] transition-transform"
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold text-gray-900 dark:text-white">{room.name}</span>
        <RoomStatusBadge room={room} />
      </div>

      <div className="flex gap-4">
        <div className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
          <Thermometer size={15} />
          <span className="font-medium">{room.currentTemp}°C</span>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
          <Droplets size={15} />
          <span className="font-medium">{room.currentHumidity}%</span>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-400">
          <CO2Icon size={15} />
          <span className="font-medium">{room.currentCO2} ppm</span>
        </div>
      </div>

      {win && (
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-500 dark:text-gray-400 shrink-0">
            {win.degrees === 0 ? 'Closed' : `${win.degrees}° open`}
          </span>
          <div className="flex-1 h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
            <div
              className="h-full rounded-full bg-brand-400 dark:bg-brand-500 transition-all"
              style={{ width: `${(win.degrees / 90) * 100}%` }}
            />
          </div>
        </div>
      )}
    </button>
  )
}

// Overview page with summary stats (open windows, average temperature) and a list of room cards.
export default function Dashboard() {
  const { rooms, settings } = useApp()

  const openRooms = rooms.filter(r => (r.windows[0]?.degrees ?? 0) > 0).length
  const avgTemp = rooms.length
    ? (rooms.reduce((s, r) => s + r.currentTemp, 0) / rooms.length).toFixed(1)
    : '—'

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title="Window Control" />

      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          {[
            { label: 'Windows open', value: `${openRooms}/${rooms.length}`, color: 'text-brand-600 dark:text-brand-400' },
            { label: 'Avg Temp', value: `${avgTemp}°C`, color: 'text-orange-600 dark:text-orange-400' },
          ].map(({ label, value, color }) => (
            <div key={label} className="bg-white dark:bg-gray-800 rounded-2xl p-3 text-center border border-gray-200 dark:border-gray-700">
              <p className={`text-xl font-bold ${color}`}>{value}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{label}</p>
            </div>
          ))}
        </div>

        {settings.override.active && <OverrideBanner />}
        {!settings.override.active && <OverrideBanner />}

        {rooms.length === 0 ? (
          <p className="text-center text-sm text-gray-400 py-12">Loading rooms...</p>
        ) : (
          <div className="space-y-3">
            <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Rooms</h2>
            {rooms.map(room => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
