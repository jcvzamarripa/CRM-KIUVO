import { useState, useEffect, useCallback } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { localDateStr, addDays } from '../lib/dates'

/**
 * Zonas y sectores de cambaceo, con su polígono listo para dibujar.
 *
 * Las vistas v_zonas_mapa y v_sectores_mapa ya entregan el polígono
 * convertido a GeoJSON y el avance calculado, así que esto es una sola
 * consulta por tabla en lugar de una por sector.
 */
export function useTerritory() {
  const [zonas,    setZonas]    = useState([])
  const [sectores, setSectores] = useState([])
  const [loading,  setLoading]  = useState(true)
  const [error,    setError]    = useState(null)

  const load = useCallback(async (callado) => {
    if (!isSupabaseConfigured) { setLoading(false); return }
    if (callado !== true) setLoading(true)
    setError(null)

    const [zRes, sRes, aRes] = await Promise.all([
      supabase.from('v_zonas_mapa').select('*'),
      supabase.from('v_sectores_mapa').select('*'),
      supabase.from('v_sectores_avance').select('*'),
    ])

    if (zRes.error || sRes.error) {
      setError(zRes.error?.message || sRes.error?.message)
      setLoading(false)
      return
    }

    setZonas(zRes.data || [])
    const avance = Object.fromEntries((aRes.data || []).map(a => [a.id, a]))
    setSectores((sRes.data || []).map(s => {
      const a = avance[s.id] || {}
      return {
        ...s, completed_at: a.completed_at, ultima_visita: a.ultima_visita,
        estado: a.completed_at ? 'completo'
          : Number(s.visitados) > 0 || Number(a.rutas_asignadas) > 0 ? 'en_curso' : 'nuevo',
      }
    }))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // El avance de los sectores se pone al día solo, sin parpadear
  useEffect(() => {
    if (!isSupabaseConfigured) return
    const t = setInterval(() => { if (!document.hidden) load(true) }, 120000)
    const alVolver = () => { if (!document.hidden) load(true) }
    document.addEventListener('visibilitychange', alVolver)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', alVolver) }
  }, [load])

  /** Los negocios de un sector, con nombre, dirección y teléfono. */
  const cargarNegocios = useCallback(async sectorId => {
    if (!isSupabaseConfigured || !sectorId) return []
    const { data, error: err } = await supabase
      .from('v_negocios_sector')
      .select('*')
      .eq('sector_id', sectorId)
      .order('nombre')
    if (err) { console.warn('[useTerritory] negocios:', err.message); return [] }
    return data || []
  }, [])

  /** Las rutas de día de un sector. */
  const cargarRutas = useCallback(async sectorId => {
    if (!isSupabaseConfigured || !sectorId) return []
    const { data, error: err } = await supabase
      .from('v_rutas')
      .select('*')
      .eq('sector_id', sectorId)
      .neq('status', 'cancelada')
      .order('fecha')
    if (err) { console.warn('[useTerritory] rutas:', err.message); return [] }
    return data || []
  }, [])

  /** Las paradas de una ruta, en el orden en que se caminan. */
  const cargarParadas = useCallback(async routeId => {
    if (!isSupabaseConfigured || !routeId) return []
    const { data, error: err } = await supabase
      .from('v_paradas')
      .select('*')
      .eq('route_id', routeId)
      .order('orden')
    if (err) { console.warn('[useTerritory] paradas:', err.message); return [] }
    return data || []
  }, [])

  /** Parte lo que falta del sector en jornadas parejas. Solo el admin. */
  const generarRutas = useCallback(async (sectorCode, porDia) => {
    if (!isSupabaseConfigured) return { error: 'Sin conexión a Supabase' }
    const { data, error: err } = await supabase.rpc('generar_jornadas', {
      p_code: sectorCode, p_meta: porDia, p_desde: localDateStr(),
    })
    if (err) return { error: err.message }
    return { resumen: data || [] }
  }, [])

  /** Primer día, de mañana en adelante (hoy solo si se elige a mano), en que ese vendedor no tiene ruta. Domingos no. */
  const primerDiaLibre = useCallback(async sellerId => {
    const { data } = await supabase
      .from('routes').select('date')
      .eq('seller_id', sellerId).in('status', ['pendiente', 'en_curso'])
      .gte('date', localDateStr())
    const ocupados = new Set((data || []).map(r => r.date))
    let d = addDays(1)
    while (d.getDay() === 0 || ocupados.has(localDateStr(d))) d = addDays(1, d)
    return localDateStr(d)
  }, [])

  /** Asigna (o libera, con sellerId null) una ruta a un vendedor. */
  const asignarRuta = useCallback(async (routeId, sellerId, fecha) => {
    if (!isSupabaseConfigured) return { error: 'Sin conexión a Supabase' }
    const { error: err } = await supabase
      .from('routes')
      .update({ seller_id: sellerId, ...(fecha && { date: fecha }), updated_at: new Date().toISOString() })
      .eq('id', routeId)
    if (err) return { error: err.message }
    return {}
  }, [])

  /** Da por recorrido un sector, o lo reabre. */
  const marcarCompleto = useCallback(async (sectorId, completo) => {
    const completed_at = completo ? new Date().toISOString() : null
    const { error: err } = await supabase.from('sectors').update({ completed_at }).eq('id', sectorId)
    if (err) return { error: err.message }
    setSectores(prev => prev.map(s => s.id === sectorId
      ? { ...s, completed_at, estado: completo ? 'completo' : Number(s.visitados) > 0 ? 'en_curso' : 'nuevo' } : s))
    return {}
  }, [])

  /** Asigna (o libera, con sellerId null) un sector a un vendedor. */
  const asignarSector = useCallback(async (sectorId, sellerId) => {
    if (!isSupabaseConfigured) return { error: 'Sin conexión a Supabase' }

    const { error: err } = await supabase
      .from('sectors')
      .update({ seller_id: sellerId, updated_at: new Date().toISOString() })
      .eq('id', sectorId)

    if (err) return { error: err.message }

    // Refleja el cambio de inmediato, sin esperar a recargar todo
    setSectores(prev => prev.map(s => s.id === sectorId ? { ...s, seller_id: sellerId } : s))
    return {}
  }, [])

  return {
    zonas, sectores, loading, error, reload: load, asignarSector,
    cargarNegocios, cargarRutas, cargarParadas, generarRutas, asignarRuta, primerDiaLibre, marcarCompleto,
  }
}

export default useTerritory
