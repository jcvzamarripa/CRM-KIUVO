import { useState, useEffect, useCallback, useRef } from 'react'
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
/** Puertas de la ruta ya descargadas: sirven sin señal. */
export function paradasGuardadas(userId) {
  return Object.values(leerCache(userId).paradas).flat()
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
  const [rutaId,   ponerRuta]   = useState(null)
  const escogida = useRef(null)     // la que el vendedor abrió a mano
  const setRutaId = useCallback(id => { escogida.current = id; ponerRuta(id) }, [])
  const [paradas,  setParadas]  = useState([])
  const [loading,  setLoading]  = useState(true)
  const [error,    setError]    = useState(null)

  // La de hoy; si no hay, la primera que siga pendiente
  const mostrar = useCallback(lista => {
    setRutas(lista)
    const d = hoy()
    const elegida =
      lista.find(r => r.fecha === d && r.status !== 'terminada' && !r.reserva) ||
      lista.find(r => r.fecha === d && r.status !== 'terminada') ||
      lista.find(r => r.status !== 'terminada') ||
      lista[0]
    // Se queda en la que está solo si es la de hoy o la abrió a mano: con el
    // teléfono abierto desde ayer, en la mañana debe cambiar sola.
    ponerRuta(prev => {
      const actual = lista.find(r => r.id === prev)
      return actual && (actual.fecha === d || actual.id === escogida.current) ? prev : elegida?.id || null
    })
  }, [])

  const cargarRutas = useCallback(async () => {
    if (!isSupabaseConfigured) { setLoading(false); return }
    setError(null)
    // Primero lo del teléfono: sin señal, la red tarda en decir que no
    const deAntes = leerCache(userId).rutas
    if (deAntes.length) { mostrar(deAntes); setLoading(false) } else setLoading(true)

    const { data, error: err } = await supabase
      .from('v_mi_ruta')
      .select('*')
      .neq('status', 'cancelada')
      .order('fecha')

    const guardadas = leerCache(userId).rutas
    if (err && !guardadas.length) { setError(err.message); setLoading(false); return }

    // Una sesión vencida contesta "sin rutas" en vez de error: no borrar la guardada
    const vacia = !err && !data?.length && guardadas.length > 0
    const sinSesion = vacia && !(await supabase.auth.getSession()).data.session
    const lista = err || sinSesion ? guardadas : data || []
    if (!err && !sinSesion) {
      // Se olvidan las rutas que ya no le tocan
      const vigentes = new Set(lista.map(r => r.id))
      guardarCache(userId, b => ({
        rutas: lista,
        paradas: Object.fromEntries(Object.entries(b.paradas).filter(([id]) => vigentes.has(id))),
      }))
    }
    mostrar(lista)
    setLoading(false)
  }, [userId, mostrar])

  useEffect(() => { cargarRutas() }, [cargarRutas])

  const [vuelta, setVuelta] = useState(0)
  useEffect(() => {
    const alSincronizar = () => { cargarRutas(); setVuelta(v => v + 1) }
    window.addEventListener('kiuvo:sincronizado', alSincronizar)
    return () => window.removeEventListener('kiuvo:sincronizado', alSincronizar)
  }, [cargarRutas])

  // Las paradas de la ruta elegida, en orden de caminata
  useEffect(() => {
    if (!rutaId || !isSupabaseConfigured) { setParadas([]); return }
    let vigente = true
    const guardadasYa = leerCache(userId).paradas[rutaId]
    if (guardadasYa) setParadas(guardadasYa)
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
  }, [rutaId, userId, vuelta])

  /** Refleja en pantalla una parada que RegistroVisita ya guardó. */
  const aplicarRegistro = useCallback((stopId, cambios) => {
    if (!stopId) return
    const aplicar = lista => lista.map(p => (p.id === stopId ? { ...p, ...cambios } : p))
    setParadas(aplicar)
    setRutas(lista => lista.map(r => (r.id === rutaId && cambios.status === 'hecha'
      && paradas.some(p => p.id === stopId && p.status !== 'hecha') ? { ...r, hechas: Number(r.hechas) + 1 } : r)))
    // Un cerrado abre (o alarga) la ruta de la tarde o la noche
    if (cambios.outcome === 'cerrado') cargarRutas()
    guardarCache(userId, b => ({
      paradas: { ...b.paradas, [rutaId]: aplicar(b.paradas[rutaId] || []) },
    }))
  }, [rutaId, userId, cargarRutas, paradas])

  const ruta = rutas.find(r => r.id === rutaId) || null

  return {
    rutas, ruta, rutaId, setRutaId, paradas,
    loading, error, reload: cargarRutas,
    aplicarRegistro,
  }
}

export default useMiRuta
