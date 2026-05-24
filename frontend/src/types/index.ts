// Represents a single physical window servo in a room.
export interface Window {
  id: string
  name: string
  degrees: number
  isOnline: boolean
  isOverridden: boolean
}

// A time-based rule for restricting automatic window opening during certain hours.
export interface ScheduleRule {
  id: string
  label: string
  startHour: number
  endHour: number
  applyToAllRooms: boolean
  excludedRoomIds: string[]
}

// A room with its current sensor readings and associated window(s).
export interface Room {
  id: string
  name: string
  windows: Window[]
  currentTemp: number
  currentHumidity: number
  currentCO2: number
  batteryLevel: number
  status: 'good' | 'moderate' | 'poor'
  automationEnabled: boolean
}

// Tracks whether a global manual override is active and what angle all windows are set to.
export interface OverrideSession {
  active: boolean
  targetDegrees: number
}

// User preferences persisted to localStorage.
export interface AppSettings {
  theme: 'light' | 'dark'
  scheduleRules: ScheduleRule[]
  override: OverrideSession
}
