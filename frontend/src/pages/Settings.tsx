import { useState } from 'react'
import { Plus, Trash2, Clock } from 'lucide-react'
import { useApp } from '../context/AppContext'
import Header from '../components/layout/Header'
import type { ScheduleRule } from '../types'

// Format an hour number to "HH:00" for use in select dropdowns.
function hourLabel(h: number) {
  return `${String(h).padStart(2, '0')}:00`
}

const HOURS = Array.from({ length: 24 }, (_, i) => i)

// Schedule configuration page. Rules are stored locally only and not synced to the backend.
export default function Settings() {
  const { settings, rooms, setScheduleRules } = useApp()
  const [rules, setRules] = useState<ScheduleRule[]>(settings.scheduleRules)

  // Add a new default schedule rule to local state.
  function addRule() {
    const newRule: ScheduleRule = {
      id: `rule-${Date.now()}`,
      label: 'New rule',
      startHour: 22,
      endHour: 7,
      applyToAllRooms: true,
      excludedRoomIds: [],
    }
    setRules(prev => [...prev, newRule])
  }

  // Apply a partial update to a specific rule by ID.
  function updateRule(id: string, patch: Partial<ScheduleRule>) {
    setRules(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r))
  }

  // Remove a rule from local state.
  function removeRule(id: string) {
    setRules(prev => prev.filter(r => r.id !== id))
  }

  // Add or remove a room from a rule's exclusion list.
  function toggleExcludeRoom(rule: ScheduleRule, roomId: string) {
    const excluded = rule.excludedRoomIds.includes(roomId)
      ? rule.excludedRoomIds.filter(id => id !== roomId)
      : [...rule.excludedRoomIds, roomId]
    updateRule(rule.id, { excludedRoomIds: excluded })
  }

  // Persist the current rules to global context (and thereby localStorage).
  function save() {
    setScheduleRules(rules)
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 pb-24">
      <Header title="Settings" />
      <div className="max-w-lg mx-auto px-4 pt-4 space-y-6">

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Schedule</h2>
              <p className="text-xs text-gray-400 mt-0.5 italic">Stored locally · not synced to backend</p>
            </div>
            <button
              onClick={addRule}
              className="flex items-center gap-1.5 text-xs text-brand-600 dark:text-brand-400 font-medium py-1.5 px-3 rounded-xl hover:bg-brand-50 dark:hover:bg-brand-900/30"
            >
              <Plus size={14} /> Add Rule
            </button>
          </div>

          {rules.length === 0 && (
            <div className="text-center py-8 text-sm text-gray-400">No schedule rules. Windows open freely.</div>
          )}

          {rules.map(rule => (
            <div key={rule.id} className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 p-4 space-y-4">
              <div className="flex items-center gap-2">
                <input
                  value={rule.label}
                  onChange={e => updateRule(rule.id, { label: e.target.value })}
                  className="flex-1 text-sm font-semibold bg-transparent text-gray-900 dark:text-white border-b border-gray-200 dark:border-gray-700 pb-1 focus:outline-none focus:border-brand-500"
                />
                <button onClick={() => removeRule(rule.id)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 text-red-400">
                  <Trash2 size={15} />
                </button>
              </div>

              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 mb-1">
                    <Clock size={11} /> Start (no-open from)
                  </label>
                  <select
                    value={rule.startHour}
                    onChange={e => updateRule(rule.id, { startHour: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    {HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}
                  </select>
                </div>
                <div className="flex-1">
                  <label className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 mb-1">
                    <Clock size={11} /> End (resume at)
                  </label>
                  <select
                    value={rule.endHour}
                    onChange={e => updateRule(rule.id, { endHour: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-sm rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    {HOURS.map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}
                  </select>
                </div>
              </div>

              <div>
                <label className="text-xs text-gray-500 dark:text-gray-400 mb-2 block">Apply to</label>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => updateRule(rule.id, { applyToAllRooms: true, excludedRoomIds: [] })}
                    className={`text-xs px-3 py-1.5 rounded-xl font-medium transition-colors ${
                      rule.applyToAllRooms && rule.excludedRoomIds.length === 0
                        ? 'bg-brand-600 text-white'
                        : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                    }`}
                  >
                    All rooms
                  </button>
                  {rooms.map(r => {
                    const excluded = rule.excludedRoomIds.includes(r.id)
                    return (
                      <button
                        key={r.id}
                        onClick={() => {
                          updateRule(rule.id, { applyToAllRooms: true })
                          toggleExcludeRoom(rule, r.id)
                        }}
                        className={`text-xs px-3 py-1.5 rounded-xl font-medium transition-colors ${
                          excluded
                            ? 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 line-through'
                            : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                        }`}
                        title={excluded ? `${r.name} excluded` : `Click to exclude ${r.name}`}
                      >
                        {r.name}
                      </button>
                    )
                  })}
                </div>
                {rule.excludedRoomIds.length > 0 && (
                  <p className="text-xs text-gray-400 mt-1.5">
                    Excluded: {rule.excludedRoomIds.map(id => rooms.find(r => r.id === id)?.name).join(', ')}
                  </p>
                )}
              </div>
            </div>
          ))}

          <button
            onClick={save}
            className="w-full py-3.5 rounded-2xl bg-brand-600 text-white font-semibold text-sm active:scale-95 transition-transform"
          >
            Save Settings
          </button>
        </section>
      </div>
    </div>
  )
}
