import { useState, useEffect } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { localDateStr, dayStartISO, addDays } from '../lib/dates'

/**
 * Returns a sparkline array of daily win amounts for the last `days` days.
 * Shape: number[] — one value per day (0 if no sales that day).
 * Falls back to all-zeros (not mock) when Supabase has no data yet.
 */
export function useSalesTrend({ days = 14 } = {}) {
  const zeros   = Array(days).fill(0)
  const [trend,   setTrend]   = useState(zeros)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setTrend(zeros)
      setLoading(false)
      return
    }

    async function load() {
      setLoading(true)

      // Build date range
      const from = addDays(1 - days)

      // quotes aprobadas — fuente real de cierres (tabla 'sales' no existe)
      const { data, error } = await supabase
        .from('quotes')
        .select('approved_at, total')
        .eq('status', 'approved')
        .gte('approved_at', dayStartISO(from))

      if (error || !data) {
        setTrend(zeros)
        setLoading(false)
        return
      }

      // Build ISO-date → total map
      const byDay = {}
      for (let i = 0; i < days; i++) {
        byDay[localDateStr(addDays(i, from))] = 0
      }

      for (const s of data) {
        const d = localDateStr(new Date(s.approved_at))
        if (d in byDay) byDay[d] += Number(s.total) || 0
      }

      setTrend(Object.values(byDay))
      setLoading(false)
    }

    load()
  }, [days])

  return { trend, loading }
}
