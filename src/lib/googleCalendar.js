import { supabase } from './supabase'

/**
 * Google Calendar conectado una sola vez: el permiso vive en el servidor
 * (función google-calendar) y la agenda se pasa sola.
 */
const ESTADO = 'kiuvo_google_estado'
const redirect = () => `${window.location.origin}/app`

async function llamar(body) {
  const { data, error } = await supabase.functions.invoke('google-calendar', { body })
  if (error) {
    const detalle = await error.context?.json?.().catch(() => null)
    throw new Error(detalle?.error || 'No se pudo hablar con Google. Revisa tu señal.')
  }
  return data
}

const aEvento = g => {
  const date = new Date(g.inicio)
  return {
    id: 'gc-' + g.id, title: g.titulo, type: 'other', date,
    duration: Math.max(15, Math.round((new Date(g.fin) - date) / 60000) || 60),
    activity: '', address: g.lugar, notes: g.notas, stage: null, source: 'google', notified: false,
  }
}

let enCurso = null
/** Pasa la agenda a Google y trae lo que haya allá. { disponible, conectado, clientId, eventos } */
export function sincronizarGoogle() {
  enCurso ??= llamar({ accion: 'sincronizar' })
    .then(r => ({ ...r, eventos: (r.eventos || []).map(aEvento) }))
    .finally(() => { enCurso = null })
  return enCurso
}

export const desconectarGoogle = () => llamar({ accion: 'desconectar' })

/** Lleva a la pantalla de permiso de Google; regresa a /app con un código. */
export function irAGoogle(clientId) {
  const state = crypto.randomUUID()
  localStorage.setItem(ESTADO, state)
  window.location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId, redirect_uri: redirect(), response_type: 'code',
    scope: 'https://www.googleapis.com/auth/calendar.events',
    access_type: 'offline', prompt: 'consent', state,
  }))
}

/** ¿Viene regresando de Google? Guarda el permiso. null si no era eso. */
export async function terminarConexion() {
  const q = new URLSearchParams(window.location.search)
  const state = q.get('state')
  if (!state || !(q.get('code') || q.get('error'))) return null
  const esperado = localStorage.getItem(ESTADO)
  localStorage.removeItem(ESTADO)
  window.history.replaceState(null, '', '/app')
  if (state !== esperado) return { error: 'La conexión con Google se interrumpió. Intenta otra vez.' }
  if (q.get('error')) return { error: 'No se dio el permiso de Google.' }
  try { await llamar({ accion: 'conectar', code: q.get('code'), redirect: redirect() }); return { ok: true } }
  catch (e) { return { error: e.message } }
}

/** Sin conexión: abre Google Calendar con el evento ya escrito. */
export function urlGoogleCalendar(ev, tipo) {
  const utc = d => d.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const fin = new Date(ev.date.getTime() + (ev.duration || 60) * 60000)
  return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
    action: 'TEMPLATE', text: `${tipo} · ${ev.title}`, dates: `${utc(ev.date)}/${utc(fin)}`,
    details: [ev.activity, ev.notes].filter(Boolean).join('\n'), location: ev.address || '',
  })
}
