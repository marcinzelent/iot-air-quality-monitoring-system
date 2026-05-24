const BASE_URL = 'https://iot-backend.retroth97.workers.dev'

let accessToken: string | null = null
let refreshToken: string | null = null

// Authenticate with the backend and store the returned JWT tokens.
async function login() {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  })
  if (!res.ok) throw new Error('Login failed')
  const data = await res.json()
  accessToken = data.accessToken
  refreshToken = data.refreshToken
}

// Attempt to get a new access token using the stored refresh token. Returns false if unavailable or expired.
async function tryRefresh(): Promise<boolean> {
  if (!refreshToken) return false
  try {
    const res = await fetch(`${BASE_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (!res.ok) return false
    const data = await res.json()
    accessToken = data.accessToken
    return true
  } catch {
    return false
  }
}

// Central fetch wrapper that attaches the Bearer token and handles auth automatically.
// On a 401 it tries to refresh the token; if that fails it re-logs in and retries the request once.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function apiFetch(path: string, options: RequestInit = {}): Promise<any> {
  if (!accessToken) await login()

  const makeRequest = () =>
    fetch(`${BASE_URL}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    })

  let res = await makeRequest()

  if (res.status === 401) {
    accessToken = null
    const refreshed = await tryRefresh()
    if (!refreshed) await login()
    res = await makeRequest()
  }

  if (!res.ok) throw new Error(`API ${res.status}: ${path}`)
  return res.json()
}

// Fetch all rooms with their current sensor readings and window state.
export async function getRooms() {
  const { rooms } = await apiFetch('/api/rooms')
  return rooms
}

// Fetch historical sensor data for a room. Uses hourly intervals for ≤3 days, daily otherwise.
export async function getMeasurements(roomId: string, days: number) {
  const to = new Date().toISOString()
  const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const interval = days <= 3 ? 'hour' : 'day'
  const params = new URLSearchParams({ from, to, interval })
  return apiFetch(`/api/measurements/${roomId}?${params}`)
}

// Send a window angle and optional manual override flag to the backend, which forwards it to the device.
export async function postWindowControl(roomId: string, windowId: string, angle: number, manualOverride?: boolean) {
  const body: Record<string, unknown> = { angle }
  if (manualOverride !== undefined) body.manualOverride = manualOverride
  return apiFetch(`/api/rooms/${roomId}/windows/${windowId}/control`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

// Fetch paginated system event logs with optional filtering by event type or room.
export async function getLogs(params: {
  eventType?: string
  roomId?: string
  limit?: number
  offset?: number
} = {}) {
  const qs = new URLSearchParams()
  if (params.eventType) qs.set('eventType', params.eventType)
  if (params.roomId) qs.set('roomId', params.roomId)
  if (params.limit != null) qs.set('limit', String(params.limit))
  if (params.offset != null) qs.set('offset', String(params.offset))
  const query = qs.toString()
  return apiFetch(`/api/logs${query ? `?${query}` : ''}`)
}
