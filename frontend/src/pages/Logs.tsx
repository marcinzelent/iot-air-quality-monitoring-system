import { useState, useEffect, useCallback } from 'react'
import { getLogs } from '../api'
import Header from '../components/layout/Header'

const EVENT_TYPES = ['measurement', 'command', 'error', 'override'] as const

// Returns a Tailwind color class for a given event type badge.
function eventBadgeClass(type: string) {
  switch (type) {
    case 'measurement': return 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
    case 'command': return 'bg-brand-100 dark:bg-brand-900/40 text-brand-700 dark:text-brand-400'
    case 'error': return 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-400'
    case 'override': return 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400'
    default: return 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
  }
}

// Format a timestamp to a short date/time string for log entries.
function fmtTime(ts: string) {
  return new Date(ts).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

const LIMIT = 50

// Event log viewer with event type filtering and "load more" pagination.
export default function Logs() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [logs, setLogs] = useState<any[]>([])
  const [eventType, setEventType] = useState('')
  const [offset, setOffset] = useState(0)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)

  // Load a page of logs; if reset is true, replace the list instead of appending.
  const fetchLogs = useCallback(async (reset: boolean) => {
    setLoading(true)
    try {
      const currentOffset = reset ? 0 : offset
      const data = await getLogs({
        eventType: eventType || undefined,
        limit: LIMIT,
        offset: currentOffset,
      })
      setTotal(data.total)
      setLogs(prev => reset ? data.logs : [...prev, ...data.logs])
      setOffset(currentOffset + data.logs.length)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventType, offset])

  useEffect(() => {
    setOffset(0)
    setLogs([])
    getLogs({ eventType: eventType || undefined, limit: LIMIT, offset: 0 })
      .then(data => { setTotal(data.total); setLogs(data.logs); setOffset(data.logs.length) })
      .catch(console.error)
  }, [eventType])

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title="Logs" />
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-3">

        <select
          value={eventType}
          onChange={e => setEventType(e.target.value)}
          className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm text-gray-900 dark:text-white"
        >
          <option value="">All events</option>
          {EVENT_TYPES.map(t => (
            <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
          ))}
        </select>

        <div className="space-y-2">
          {logs.map(log => (
            <div key={log.logId} className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4">
              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${eventBadgeClass(log.eventType)}`}>
                  {log.eventType}
                </span>
                {log.roomId && (
                  <span className="text-xs text-gray-400">Room {log.roomId}</span>
                )}
                <span className="text-xs text-gray-400 ml-auto">{fmtTime(log.timestamp)}</span>
              </div>
              <p className="text-sm text-gray-700 dark:text-gray-300">{log.description}</p>
            </div>
          ))}

          {logs.length === 0 && !loading && (
            <p className="text-center text-sm text-gray-400 py-12">No logs found</p>
          )}
        </div>

        {loading && (
          <p className="text-center text-sm text-gray-400 py-4">Loading...</p>
        )}

        {!loading && logs.length < total && (
          <button
            onClick={() => fetchLogs(false)}
            className="w-full py-3 rounded-2xl border border-gray-200 dark:border-gray-700 text-sm text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            Load more ({total - logs.length} remaining)
          </button>
        )}
      </div>
    </div>
  )
}
