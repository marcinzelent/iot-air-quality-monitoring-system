import type { ScheduleRule } from '../types'

export const defaultScheduleRules: ScheduleRule[] = [
  {
    id: 'rule-1',
    label: 'Night quiet hours',
    startHour: 22,
    endHour: 7,
    applyToAllRooms: true,
    excludedRoomIds: [],
  },
]
