import { useNavigate } from 'react-router-dom'
import { ChevronRight, Thermometer, Droplets } from 'lucide-react'
import { useApp } from '../context/AppContext'
import Header from '../components/layout/Header'
import RoomStatusBadge from '../components/rooms/RoomStatusBadge'

export default function RoomList() {
  const { rooms } = useApp()
  const navigate = useNavigate()

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title="Rooms" />
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-3">
        {rooms.map(room => {
          const win = room.windows[0]
          return (
            <button
              key={room.id}
              onClick={() => navigate(`/rooms/${room.id}`)}
              className="w-full text-left bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4 flex items-center gap-4 active:scale-[0.98] transition-transform"
            >
              <div className="flex-1 space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-gray-900 dark:text-white">{room.name}</span>
                  <RoomStatusBadge room={room} />
                </div>
                <div className="flex gap-4 text-sm text-gray-500 dark:text-gray-400">
                  <span className="flex items-center gap-1">
                    <Thermometer size={13} /> {room.currentTemp}°C
                  </span>
                  <span className="flex items-center gap-1">
                    <Droplets size={13} /> {room.currentHumidity}%
                  </span>
                  {win && (
                    <span>{win.degrees === 0 ? 'Window closed' : `Window ${win.degrees}° open`}</span>
                  )}
                </div>
              </div>
              <ChevronRight size={18} className="text-gray-400" />
            </button>
          )
        })}
      </div>
    </div>
  )
}
