import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import type { Room, AppSettings, ScheduleRule, OverrideSession } from '../types'
import { defaultScheduleRules } from '../data/mockData'
import { getRooms } from '../api'

// Map the backend API room shape to the app's internal Room type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRoom(r: any): Room {
  return {
    id: String(r.roomId),
    name: r.name,
    currentTemp: r.temperature,
    currentHumidity: r.humidity,
    currentCO2: r.co2,
    batteryLevel: r.batteryLevel,
    status: r.status,
    automationEnabled: true,
    windows: (r.windows ?? []).map((w: any) => ({
      id: w.windowId,
      name: w.name,
      degrees: w.angle,
      isOnline: true,
      isOverridden: w.manualOverride,
    })),
  }
}

interface AppContextValue {
  rooms: Room[]
  settings: AppSettings
  setWindowDegrees: (roomId: string, windowId: string, degrees: number) => void
  setWindowOverride: (roomId: string, windowId: string, override: boolean) => void
  setAllWindowsOverride: (override: boolean) => void
  toggleRoomAutomation: (roomId: string) => void
  setScheduleRules: (rules: ScheduleRule[]) => void
  setOverride: (override: OverrideSession) => void
  setTheme: (theme: 'light' | 'dark') => void
  setAllWindowsInRoom: (roomId: string, degrees: number) => void
}

const AppContext = createContext<AppContextValue | null>(null)

const STORAGE_KEY = 'window-app-settings'

// Load persisted user settings from localStorage.
function loadSettings(): Partial<AppSettings> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

// Persist user settings to localStorage.
function saveSettings(s: AppSettings) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
}

// Global state provider. Fetches rooms on mount, persists settings changes, and applies the theme to the document.
export function AppProvider({ children }: { children: React.ReactNode }) {
  const saved = loadSettings()

  const [rooms, setRooms] = useState<Room[]>([])
  const [settings, setSettings] = useState<AppSettings>({
    theme: saved.theme ?? 'dark',
    scheduleRules: saved.scheduleRules ?? defaultScheduleRules,
    override: saved.override ?? { active: false, targetDegrees: 0 },
  })

  useEffect(() => {
    getRooms().then(apiRooms => setRooms(apiRooms.map(mapRoom))).catch(console.error)
  }, [])

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  useEffect(() => {
    if (settings.theme === 'dark') {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
  }, [settings.theme])

  // Update a single window's angle in local state.
  const setWindowDegrees = useCallback((roomId: string, windowId: string, degrees: number) => {
    setRooms(prev =>
      prev.map(room =>
        room.id !== roomId
          ? room
          : { ...room, windows: room.windows.map(w => w.id === windowId ? { ...w, degrees } : w) }
      )
    )
  }, [])

  // Set the manual override flag for a specific window.
  const setWindowOverride = useCallback((roomId: string, windowId: string, override: boolean) => {
    setRooms(prev =>
      prev.map(room =>
        room.id !== roomId ? room : {
          ...room,
          windows: room.windows.map(w => w.id !== windowId ? w : { ...w, isOverridden: override }),
        }
      )
    )
  }, [])

  // Set manual override on all windows across all rooms.
  const setAllWindowsOverride = useCallback((override: boolean) => {
    setRooms(prev =>
      prev.map(room => ({
        ...room,
        windows: room.windows.map(w => ({ ...w, isOverridden: override })),
      }))
    )
  }, [])

  // Set all windows in a room to the same angle (used by the global override).
  const setAllWindowsInRoom = useCallback((roomId: string, degrees: number) => {
    setRooms(prev =>
      prev.map(room =>
        room.id !== roomId ? room : { ...room, windows: room.windows.map(w => ({ ...w, degrees })) }
      )
    )
  }, [])

  const toggleRoomAutomation = useCallback((roomId: string) => {
    setRooms(prev =>
      prev.map(room =>
        room.id !== roomId ? room : { ...room, automationEnabled: !room.automationEnabled }
      )
    )
  }, [])

  const setScheduleRules = useCallback((rules: ScheduleRule[]) => {
    setSettings(prev => ({ ...prev, scheduleRules: rules }))
  }, [])

  const setOverride = useCallback((override: OverrideSession) => {
    setSettings(prev => ({ ...prev, override }))
  }, [])

  const setTheme = useCallback((theme: 'light' | 'dark') => {
    setSettings(prev => ({ ...prev, theme }))
  }, [])

  return (
    <AppContext.Provider
      value={{
        rooms,
        settings,
        setWindowDegrees,
        setWindowOverride,
        setAllWindowsOverride,
        toggleRoomAutomation,
        setScheduleRules,
        setOverride,
        setTheme,
        setAllWindowsInRoom,
      }}
    >
      {children}
    </AppContext.Provider>
  )
}

// Hook to access the app context; throws if used outside AppProvider.
export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
