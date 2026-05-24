import type { Room } from '../../types'

interface Props {
  room: Room
}

const statusStyles: Record<string, string> = {
  poor: 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-400',
  moderate: 'bg-yellow-100 dark:bg-yellow-900/40 text-yellow-700 dark:text-yellow-400',
  good: 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400',
}

// Colored pill displaying the room's air quality status string from the backend.
export default function RoomStatusBadge({ room }: Props) {
  const style = statusStyles[room.status] ?? statusStyles.good
  const label = room.status
    ? room.status.charAt(0).toUpperCase() + room.status.slice(1)
    : 'Good'

  return (
    <span className={`text-xs px-2 py-0.5 rounded-full ${style}`}>
      {label}
    </span>
  )
}
