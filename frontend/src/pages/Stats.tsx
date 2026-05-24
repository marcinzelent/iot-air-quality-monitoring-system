import { useState, useEffect, useMemo } from 'react'
import {
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  AreaChart,
  Area,
} from 'recharts'
import { useApp } from '../context/AppContext'
import { getMeasurements } from '../api'
import Header from '../components/layout/Header'

const DAYS_OPTIONS = [
  { label: '24h', days: 1 },
  { label: '3d', days: 3 },
  { label: '7d', days: 7 },
]

const ROOM_COLORS = ['#f97316', '#3b82f6', '#a855f7', '#22c55e']

// Format a timestamp to a short human-readable string for chart axis labels.
function fmtShort(ts: string) {
  return new Date(ts).toLocaleString('en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

// Calculate the average of a numeric field across a dataset.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function avg(data: any[], key: string) {
  if (!data.length) return '—'
  return (data.reduce((s, p) => s + (p[key] ?? 0), 0) / data.length).toFixed(1)
}

// Statistics page — fetches historical measurements and renders either an all-rooms or single-room chart view.
export default function Stats() {
  const { rooms, settings } = useApp()
  const [selectedRoom, setSelectedRoom] = useState('all')
  const [days, setDays] = useState(3)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [histories, setHistories] = useState<Record<string, any[]>>({})
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!rooms.length) return
    setLoading(true)

    const roomsToFetch = selectedRoom === 'all' ? rooms : rooms.filter(r => r.id === selectedRoom)

    Promise.all(
      roomsToFetch.map(r =>
        getMeasurements(r.id, days)
          .then(data => ({ id: r.id, data: data.data ?? [] }))
          .catch(() => ({ id: r.id, data: [] }))
      )
    ).then(results => {
      const next: Record<string, any[]> = {}
      results.forEach(({ id, data }) => { next[id] = data })
      setHistories(next)
    }).finally(() => setLoading(false))
  }, [selectedRoom, days, rooms])

  const isDark = settings.theme === 'dark'
  const gridColor = isDark ? '#374151' : '#e5e7eb'
  const textColor = isDark ? '#9ca3af' : '#6b7280'
  const tooltipStyle = { background: isDark ? '#1f2937' : '#fff', border: 'none', borderRadius: 12, fontSize: 12 }

  // Chart-ready data for the selected room with a formatted time field for the X-axis.
  const singleChartData = useMemo(() => {
    if (selectedRoom === 'all') return []
    return (histories[selectedRoom] ?? []).map(p => ({ ...p, time: fmtShort(p.timestamp) }))
  }, [selectedRoom, histories])

  // Merges data from all rooms into one flat array keyed by timestamp, with per-room fields (e.g. temp_{roomId}).
  const allChartData = useMemo(() => {
    if (selectedRoom !== 'all') return []
    const byTime: Record<string, Record<string, number | string>> = {}
    rooms.forEach(room => {
      (histories[room.id] ?? []).forEach((p: any) => {
        const time = fmtShort(p.timestamp)
        if (!byTime[time]) byTime[time] = { time }
        byTime[time][`temp_${room.id}`] = p.temperature
        byTime[time][`hum_${room.id}`] = p.humidity
        byTime[time][`co2_${room.id}`] = p.co2
      })
    })
    return Object.values(byTime).sort((a, b) => String(a.time).localeCompare(String(b.time)))
  }, [selectedRoom, histories, rooms])

  // Render three AreaCharts (temp, humidity, CO₂), each with one series per room and a color legend.
  function renderAllCharts() {
    return (
      <>
        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Temperature (°C)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={allChartData}>
              <defs>
                {rooms.map((r, i) => (
                  <linearGradient key={r.id} id={`tempGrad_${r.id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={['auto', 'auto']} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number, name: string) => {
                const roomId = name.replace('temp_', '')
                const room = rooms.find(r => r.id === roomId)
                return [`${v}°C`, room?.name ?? roomId]
              }} />
              {rooms.map((r, i) => (
                <Area key={r.id} type="monotone" dataKey={`temp_${r.id}`} stroke={ROOM_COLORS[i % ROOM_COLORS.length]} fill={`url(#tempGrad_${r.id})`} strokeWidth={2} dot={false} connectNulls />
              ))}
            </AreaChart>
          </ResponsiveContainer>
          <div className="flex flex-wrap gap-3 mt-2">
            {rooms.map((r, i) => (
              <span key={r.id} className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: ROOM_COLORS[i % ROOM_COLORS.length] }} />
                {r.name}
              </span>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Humidity (%)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={allChartData}>
              <defs>
                {rooms.map((r, i) => (
                  <linearGradient key={r.id} id={`humGrad_${r.id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={[0, 100]} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number, name: string) => {
                const roomId = name.replace('hum_', '')
                const room = rooms.find(r => r.id === roomId)
                return [`${v}%`, room?.name ?? roomId]
              }} />
              {rooms.map((r, i) => (
                <Area key={r.id} type="monotone" dataKey={`hum_${r.id}`} stroke={ROOM_COLORS[i % ROOM_COLORS.length]} fill={`url(#humGrad_${r.id})`} strokeWidth={2} dot={false} connectNulls />
              ))}
            </AreaChart>
          </ResponsiveContainer>
          <div className="flex flex-wrap gap-3 mt-2">
            {rooms.map((r, i) => (
              <span key={r.id} className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: ROOM_COLORS[i % ROOM_COLORS.length] }} />
                {r.name}
              </span>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">CO₂ (ppm)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={allChartData}>
              <defs>
                {rooms.map((r, i) => (
                  <linearGradient key={r.id} id={`co2Grad_${r.id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={ROOM_COLORS[i % ROOM_COLORS.length]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={[400, 'auto']} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number, name: string) => {
                const roomId = name.replace('co2_', '')
                const room = rooms.find(r => r.id === roomId)
                return [`${v} ppm`, room?.name ?? roomId]
              }} />
              {rooms.map((r, i) => (
                <Area key={r.id} type="monotone" dataKey={`co2_${r.id}`} stroke={ROOM_COLORS[i % ROOM_COLORS.length]} fill={`url(#co2Grad_${r.id})`} strokeWidth={2} dot={false} connectNulls />
              ))}
            </AreaChart>
          </ResponsiveContainer>
          <div className="flex flex-wrap gap-3 mt-2">
            {rooms.map((r, i) => (
              <span key={r.id} className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: ROOM_COLORS[i % ROOM_COLORS.length] }} />
                {r.name}
              </span>
            ))}
          </div>
        </div>
      </>
    )
  }

  // Render three charts for the selected room alongside average stat cards.
  function renderSingleCharts() {
    return (
      <>
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: 'Avg Temp', value: `${avg(singleChartData, 'temperature')}°C` },
            { label: 'Avg Humidity', value: `${avg(singleChartData, 'humidity')}%` },
            { label: 'Avg CO₂', value: `${avg(singleChartData, 'co2')} ppm` },
          ].map(({ label, value }) => (
            <div key={label} className="bg-white dark:bg-gray-800 rounded-2xl p-3 text-center border border-gray-200 dark:border-gray-700">
              <p className="text-lg font-bold text-gray-900 dark:text-white">{value}</p>
              <p className="text-xs text-gray-400 mt-0.5">{label}</p>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Temperature (°C)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={singleChartData}>
              <defs>
                <linearGradient id="tempGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f97316" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={['auto', 'auto']} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`${v}°C`, 'Temp']} />
              <Area type="monotone" dataKey="temperature" stroke="#f97316" fill="url(#tempGrad)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Humidity (%)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={singleChartData}>
              <defs>
                <linearGradient id="humGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={[0, 100]} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`${v}%`, 'Humidity']} />
              <Area type="monotone" dataKey="humidity" stroke="#3b82f6" fill="url(#humGrad)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-4">CO₂ (ppm)</p>
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={singleChartData}>
              <defs>
                <linearGradient id="co2Grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#a855f7" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#a855f7" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 10, fill: textColor }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 10, fill: textColor }} domain={[400, 'auto']} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`${v} ppm`, 'CO₂']} />
              <Area type="monotone" dataKey="co2" stroke="#a855f7" fill="url(#co2Grad)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title="Statistics" />
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">

        <div className="flex gap-2">
          <div className="flex-1 flex gap-1 bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-1 overflow-x-auto">
            <button
              onClick={() => setSelectedRoom('all')}
              className={`shrink-0 text-xs px-3 py-2 rounded-xl font-medium transition-colors ${
                selectedRoom === 'all' ? 'bg-brand-600 text-white' : 'text-gray-500 dark:text-gray-400'
              }`}
            >
              All
            </button>
            {rooms.map(r => (
              <button
                key={r.id}
                onClick={() => setSelectedRoom(r.id)}
                className={`shrink-0 flex-1 text-xs py-2 rounded-xl font-medium transition-colors ${
                  selectedRoom === r.id ? 'bg-brand-600 text-white' : 'text-gray-500 dark:text-gray-400'
                }`}
              >
                {r.name}
              </button>
            ))}
          </div>
          <div className="flex gap-1 bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-1">
            {DAYS_OPTIONS.map(opt => (
              <button
                key={opt.days}
                onClick={() => setDays(opt.days)}
                className={`px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
                  days === opt.days ? 'bg-brand-600 text-white' : 'text-gray-500 dark:text-gray-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <p className="text-center text-sm text-gray-400 py-8">Loading...</p>
        ) : selectedRoom === 'all' ? renderAllCharts() : renderSingleCharts()}

      </div>
    </div>
  )
}
