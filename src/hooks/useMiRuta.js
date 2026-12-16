import { useState, useEffect, useCallback } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { getQueue } from '../lib/offlineQueue'

const hoy = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Última ruta vista, para poder trabajarla sin señal
const CACHE = 'kiuvo_mi_ruta'
function leerCache(userId) {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE))
    if (c?.userId === userId) return c
  } catch { /* ilegible: se ignora */ }
  return { userId, rutas: [], paradas: {} }
}
function guardarCache(userId, cambio) {
  try {
    const base = leerCache(userId)
    localStorage.setItem(CACHE, JSON.stringify({ ...base, ...cambio(base) }))
  } catch { /* sin espacio */ }
}

/**
 * La ruta del vendedor que está usando la app.
 *
 * No filtra por vendedor: las reglas de la base ya hacen que cada quien
 * vea solo las suyas. Si el día de hoy no tiene ruta, agarra la pendiente
 * más próxima — el vendedor que se atrasó un día sigue teniendo trabajo
 * en lugar de una pantalla vacía.
 */
export function useMiRuta() {
  const { user } = useAuth()
  const userId = user?.id
  const [rutas,    setRutas]    = useState([])
  const [rutaId,   setRutaId]   = useState(null)
  const [paradas,  setParadas]  = useState([])
  const [loading,  setLoading]  = useState(true)
  const [error,    setError]    = useState(null)

  const cargarRutas = useCallback(async () => {
    if (!isSupabaseConfigured) { setLoading(false); return }
    setLoading(true); setError(null)

    const { data, error: err } = await supabase
      .from('v_mi_ruta')
      .select('*')
      .neq('status', 'cancelada')
      .order('fecha')

    const guardadas = leerCache(userId).rutas
    if (err && !guardadas.length) { setError(err.message); setLoading(false); return }

    const lista = err ? guardadas : data || []
    if (!err) guardarCache(userId, () => ({ rutas: lista }))
    setRutas(lista)

    // La de hoy; si no hay, la primera que siga pendiente
    const d = hoy()
    const elegida =
      lista.find(r => r.fecha === d && r.status !== 'terminada') ||
      lista.find(r => r.status !== 'terminada') ||
      lista[0]
    setRutaId(prev => prev || elegida?.id || null)
    setLoading(false)
  }, [userId])

  useEffect(() => { cargarRutas() }, [cargarRutas])

  // Las paradas de la ruta elegida, en orden de caminata
  useEffect(() => {
    if (!rutaId || !isSupabaseConfigured) { setParadas([]); return }
    let vigente = true
    supabase
      .from('v_paradas')
      .select('*')
      .eq('route_id', rutaId)
      .order('orden')
      .then(({ data, error: err }) => {
        if (!vigente) return
        const guardadas = leerCache(userId).paradas[rutaId]
        if (err && !guardadas) { setError(err.message); return }
        // Lo registrado sin señal aún no está en la base: no debe verse pendiente
        const enCola = Object.fromEntries(getQueue()
          .filter(i => i.type === 'PARADA')
          .map(i => [i.payload.payload.stop_id, i.payload.payload]))
        const lista = (err ? guardadas : data || []).map(p => enCola[p.id]
          ? { ...p, status: 'hecha', outcome: enCola[p.id].outcome, visit_id: enCola[p.id].visit_id }
          : p)
        setParadas(lista)
        if (!err) guardarCache(userId, b => ({ paradas: { ...b.paradas, [rutaId]: lista } }))
      })
    return () => { vigente = false }
  }, [rutaId, userId])

  /** Refleja en pantalla una parada que RegistroParada ya guardó. */
  const aplicarRegistro = useCallback((stopId, cambios) => {
    const aplicar = lista => lista.map(p => (p.id === stopId ? { ...p, ...cambios } : p))
    setParadas(aplicar)
    guardarCache(userId, b => ({
      paradas: { ...b.paradas, [rutaId]: aplicar(b.paradas[rutaId] || []) },
    }))
  }, [rutaId, userId])

  /** Corrige el turno de un negocio. Lo que se marca en campo ya no se pisa. */
  const corregirTurno = useCallback(async (businessId, turnos) => {
    if (!isSupabaseConfigured) return { error: 'Sin conexión' }
    const { error: err } = await supabase.rpc('corregir_turno', {
      p_business_id: businessId, p_turnos: turnos,
    })
    if (err) return { error: err.message }
    return {}
  }, [])

  const ruta = rutas.find(r => r.id === rutaId) || null

  return {
    rutas, ruta, rutaId, setRutaId, paradas,
    loading, error, reload: cargarRutas,
    aplicarRegistro, corregirTurno,
  }
}

export default useMiRuta
