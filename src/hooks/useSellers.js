import { useState, useEffect } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { monthStartISO } from '../lib/dates'

// Paleta de colores para asignar automáticamente
const COLORS = ['#185FA5', '#378ADD', '#D85A30', '#1D9E75', '#EF9F27', '#9B59B6', '#E74C3C', '#2ECC71']

/**
 * Hook para obtener la lista de vendedores desde Supabase.
 */
export function useSellers() {
  const [sellers,  setSellers]  = useState([])
  const [loading,  setLoading]  = useState(true)

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setSellers([])
      setLoading(false)
      return
    }
    fetchSellers()
  }, [])

  async function fetchSellers() {
    setLoading(true)

    // Perfiles de vendedores: traer todos y luego filtrar los que no son admin
    // (el rol puede estar en user_metadata o en profiles.role — acepta ambos)
    const { data: profiles, error } = await supabase
      .from('profiles')
      .select('id, full_name, initials, avatar_color, goal_amount, position, role, en_campo')
      .not('initials', 'is', null)
      .order('full_name')

    if (error || !profiles) {
      console.warn('[useSellers] profiles error:', error?.message)
      setSellers([])
      setLoading(false)
      return
    }

    // Excluir perfiles con role explícitamente 'admin'
    const sellerProfiles = profiles.filter(p => !p.role || p.role !== 'admin')

    // Mes calendario, igual que la meta que ve el vendedor
    const monthStart = new Date(monthStartISO())

    // Cotizaciones aprobadas (reemplaza tabla sales)
    const [
      { data: allQuotes },
      { data: prospectCounts },
      { data: lastVisits },
      { data: lastQuotes },
    ] = await Promise.all([
      supabase
        .from('quotes')
        .select('seller_id, total, approved_at')
        .eq('status', 'approved'),
      // Se cuentan en la base: traer las filas se corta en 1000
      Promise.all(sellerProfiles.map(p => supabase
        .from('prospects')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', p.id).is('archived_at', null)
        .then(({ count }) => [p.id, count || 0]))).then(data => ({ data })),
      supabase
        .from('visits')
        .select('seller_id, created_at')
        .order('created_at', { ascending: false })
        .limit(500),
      supabase
        .from('quotes')
        .select('seller_id, created_at')
        .order('created_at', { ascending: false })
        .limit(500),
    ])

    // Mapa: prospectos por vendedor
    const prospectMap = Object.fromEntries(prospectCounts)

    // Mapa: ganado total y del mes actual
    const wonMap     = {}
    const currentMap = {}
    ;(allQuotes || []).forEach(q => {
      const amt = Number(q.total || 0)
      wonMap[q.seller_id] = (wonMap[q.seller_id] || 0) + amt
      if (new Date(q.approved_at) >= monthStart) {
        currentMap[q.seller_id] = (currentMap[q.seller_id] || 0) + amt
      }
    })

    // Mapa: último acceso = max(última visita, última cotización)
    const lastSeenMap = {}
    const trackDate = (id, iso) => {
      if (!iso) return
      if (!lastSeenMap[id] || iso > lastSeenMap[id]) lastSeenMap[id] = iso
    }
    ;(lastVisits || []).forEach(v => trackDate(v.seller_id, v.created_at))
    ;(lastQuotes || []).forEach(q => trackDate(q.seller_id, q.created_at))

    function fmtLastSeen(iso) {
      if (!iso) return '—'
      const d    = new Date(iso)
      const dia  = x => new Date(x.getFullYear(), x.getMonth(), x.getDate())
      const diff = Math.round((dia(new Date()) - dia(d)) / 86400000)
      if (diff === 0) return 'Hoy'
      if (diff === 1) return 'Ayer'
      if (diff < 7)  return `Hace ${diff} días`
      return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })
    }

    const mapped = sellerProfiles.map((p, i) => {
      const goal    = p.goal_amount || 100000
      const current = currentMap[p.id] || 0
      return {
        id:         p.id,
        name:       p.full_name,
        init:       p.initials,
        color:      p.avatar_color || COLORS[i % COLORS.length],
        goal,
        current,
        compliance: goal > 0 ? Math.round((current / goal) * 100) : 0,
        prospects:  prospectMap[p.id] || 0,
        stuck:      0,
        won:        wonMap[p.id] || 0,
        position:   p.position || 'Vendedor',
        enCampo:    p.en_campo !== false,
        lastSeen:   fmtLastSeen(lastSeenMap[p.id]),
      }
    })

    setSellers(mapped)
    setLoading(false)
  }

  return { sellers, loading, reload: fetchSellers }
}
