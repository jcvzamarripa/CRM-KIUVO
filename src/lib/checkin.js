import { supabase } from './supabase'
import { enqueue } from './offlineQueue'
import { putPhoto, getPhoto, deletePhoto } from './photoStore'

const DUPLICATE = '23505'

/**
 * Sube la foto, inserta la visita y la tarea de seguimiento.
 * Los ids los genera el teléfono, así que reintentar es seguro: lo que ya
 * existe en el servidor se toma como hecho.
 * Devuelve { verification, distance_m } calculados por el servidor (o null en un reintento).
 */
export async function sendCheckIn({ visit, task, photoBlob }) {
  let photo_path = null
  if (photoBlob) {
    const path = `${visit.seller_id}/${visit.id}.jpg`
    const { error } = await supabase.storage
      .from('visit-photos')
      .upload(path, photoBlob, { contentType: 'image/jpeg', upsert: false })
    if (error && !/exist|duplicate/i.test(error.message || '')) throw error
    photo_path = path
  }

  const { data, error } = await supabase
    .from('visits')
    .insert({ ...visit, photo_path })
    .select('verification, distance_m')
    .single()
  if (error && error.code !== DUPLICATE) throw error

  if (task) {
    const { error: taskErr } = await supabase.from('tasks').insert(task)
    if (taskErr && taskErr.code !== DUPLICATE) throw taskErr
  }

  return data || null
}

export async function queueCheckIn({ visit, task, photoBlob }) {
  let hasPhoto = false
  if (photoBlob) {
    try { await putPhoto(visit.id, photoBlob); hasPhoto = true } catch { /* sin IndexedDB: se envía sin foto */ }
  }
  enqueue({ type: 'CHECKIN', table: 'visits', payload: { visit, task, hasPhoto } })
}

export async function replayCheckIn(item) {
  const { visit, task, hasPhoto } = item.payload
  const photoBlob = hasPhoto ? await fotoPendiente(visit.id, item) : null
  await sendCheckIn({ visit, task, photoBlob })
  if (hasPhoto) deletePhoto(visit.id).catch(() => {})
}

/** La foto guardada. Si no se deja leer se reintenta antes de mandar la visita sin ella. */
async function fotoPendiente(id, item) {
  try { return await getPhoto(id) || null }
  catch (e) { if ((item.intentos || 0) < 5) throw e; return null }
}

// ── Prospecto nuevo ───────────────────────────────────────────────────────────

/** El id lo pone el teléfono: repetirlo no duplica. Devuelve si la foto quedó. */
export async function sendProspecto({ prospecto, foto }) {
  const { error } = await supabase.from('prospects').insert(prospecto)
  if (error && error.code !== DUPLICATE) throw error
  if (!error) supabase.from('activities').insert({ prospect_id: prospecto.id, seller_id: prospecto.owner_id, kind: 'new' }).then(() => {})
  if (!foto) return false
  const path = `${prospecto.id}/fachada.jpg`
  const { error: upErr } = await supabase.storage.from('prospect-images')
    .upload(path, foto, { contentType: 'image/jpeg', upsert: false })
  if (upErr) return false
  const { data: { publicUrl } } = supabase.storage.from('prospect-images').getPublicUrl(path)
  const { error: rowErr } = await supabase.from('prospect_images').insert({ prospect_id: prospecto.id, url: publicUrl, path })
  return !rowErr
}

export async function queueProspecto({ prospecto, foto }) {
  let hasPhoto = false
  if (foto) {
    try { await putPhoto(prospecto.id, foto); hasPhoto = true } catch { /* sin IndexedDB: se envía sin foto */ }
  }
  enqueue({ type: 'PROSPECTO', table: 'prospects', payload: { prospecto, hasPhoto } })
}

export async function replayProspecto(item) {
  const { prospecto, hasPhoto } = item.payload
  const foto = hasPhoto ? await fotoPendiente(prospecto.id, item) : null
  await sendProspecto({ prospecto, foto })
  if (hasPhoto) deletePhoto(prospecto.id).catch(() => {})
}

// ── Visitas (ruta, embudo o check-in rápido) ───────────────────────────────────────────────────────

/**
 * ¿Falló la señal, o el servidor lo rechazó? Sin código no hubo respuesta; y
 * sin red el service worker contesta 503 en nombre de Supabase.
 */
export function esFallaDeRed(e) {
  const estado = Number(e?.status || e?.statusCode || 0)
  return estado >= 500 || (!e?.code && !estado)
}

/** ¿Contesta el servidor? Respuesta en 2.5 s o se trabaja sin señal. */
export async function haySenal() {
  if (!navigator.onLine) return false
  try {
    const r = await conLimite(
      fetch(`${import.meta.env.VITE_SUPABASE_URL}/auth/v1/health`, { cache: 'no-store' }), 2500)
    return r.status < 500
  } catch { return false }
}

/**
 * Con señal mala una petición puede quedarse colgada medio minuto. Pasado el
 * límite se trata como sin señal; repetir después es seguro porque los ids
 * los pone el teléfono.
 */
export function conLimite(promesa, ms) {
  return Promise.race([
    promesa,
    new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('sin señal')), ms)),
  ])
}

/**
 * Sube la foto y registra la visita. La base crea en una sola operación la
 * visita, el prospecto en el embudo y la cita o tarea. Repetirla es seguro.
 */
export async function sendVisita({ payload, sellerId, photoBlob }) {
  let photo_path = null
  if (photoBlob) {
    photo_path = `${sellerId}/${payload.visit_id}.jpg`
    const { error } = await supabase.storage
      .from('visit-photos')
      .upload(photo_path, photoBlob, { contentType: 'image/jpeg', upsert: false })
    if (error && !/exist|duplicate/i.test(error.message || '')) throw error
  }
  let { data, error } = await supabase.rpc('registrar_visita', { p: { ...payload, photo_path } })
  // La ruta cambió de manos con la visita en camino: se registra por negocio, no se pierde
  if (error && payload.stop_id && payload.business_id && /ruta no es tuya|No existe esa parada/.test(error.message)) {
    ({ data, error } = await supabase.rpc('registrar_visita', { p: { ...payload, stop_id: null, prospect_id: null, photo_path } }))
  }
  if (error) throw error
  return data
}

export async function queueVisita({ payload, sellerId, photoBlob }) {
  let hasPhoto = false
  if (photoBlob) {
    try { await putPhoto(payload.visit_id, photoBlob); hasPhoto = true } catch { /* sin IndexedDB: se envía sin foto */ }
  }
  enqueue({ type: 'PARADA', table: 'visits', payload: { payload, sellerId, hasPhoto } })
}

export async function replayVisita(item) {
  const { payload, sellerId, hasPhoto } = item.payload
  const photoBlob = hasPhoto ? await fotoPendiente(payload.visit_id, item) : null
  await sendVisita({ payload, sellerId, photoBlob })
  if (hasPhoto) deletePhoto(payload.visit_id).catch(() => {})
}
