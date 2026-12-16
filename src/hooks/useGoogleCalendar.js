import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { sincronizarGoogle, terminarConexion, irAGoogle, desconectarGoogle } from '../lib/googleCalendar'

/** Vive en MobileApp: sincroniza al abrir, al volver a la app y cuando cambia la agenda. */
export function useGoogleCalendar() {
  const { user } = useAuth()
  const userId = user?.id
  const [estado, setEstado] = useState({ disponible: false, conectado: false, eventos: [] })
  const [aviso, setAviso] = useState('')
  const espera = useRef(null)

  const sincronizar = useCallback(async () => {
    if (!supabase || !navigator.onLine) return
    try { setEstado(await sincronizarGoogle()) }
    catch (e) { console.warn('[google]', e.message) } // se reintenta solo la próxima vez
  }, [])

  useEffect(() => {
    if (!supabase || !userId) return
    let vigente = true
    terminarConexion().then(r => {
      if (!vigente) return
      if (r) setAviso(r.error || 'Listo, tu Google Calendar quedó conectado.')
      sincronizar()
    })
    const pronto = () => { clearTimeout(espera.current); espera.current = setTimeout(sincronizar, 2500) }
    const alVolver = () => { if (!document.hidden) pronto() }
    document.addEventListener('visibilitychange', alVolver)
    window.addEventListener('kiuvo:sincronizado', pronto)
    const canal = supabase.channel(`google-agenda-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'agenda_events' }, pronto)
      .subscribe()
    return () => {
      vigente = false
      clearTimeout(espera.current)
      document.removeEventListener('visibilitychange', alVolver)
      window.removeEventListener('kiuvo:sincronizado', pronto)
      supabase.removeChannel(canal)
    }
  }, [userId, sincronizar])

  const desconectar = useCallback(async () => {
    try { setEstado({ eventos: [], ...(await desconectarGoogle()) }); setAviso('Se desconectó tu Google Calendar.') }
    catch (e) { setAviso(e.message) }
  }, [])

  return {
    ...estado, aviso, quitarAviso: () => setAviso(''),
    conectar: () => irAGoogle(estado.clientId), desconectar,
  }
}

export default useGoogleCalendar
