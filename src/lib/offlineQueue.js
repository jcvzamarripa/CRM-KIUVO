// ── Offline queue — localStorage-backed operation log ─────────────────────────
// Each item: { id, timestamp, type, table, payload, intentos?, error? }
// Consumers enqueue when Supabase is unreachable; OfflineBanner replays on reconnect.

const KEY = 'kiuvo_offline_queue'

export function getQueue() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] }
}

export function enqueue({ type, table, payload }) {
  const item = {
    id:        `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    type,
    table,
    payload,
  }
  try {
    localStorage.setItem(KEY, JSON.stringify([...getQueue(), item]))
  } catch {
    throw new Error('No se guardó: el teléfono no tiene espacio. No cierres esta pantalla, libera espacio e intenta de nuevo.')
  }
  return item
}

/** Anota por qué no salió, para poder decirlo en pantalla. */
export function anotarFalla(id, cambios) {
  try {
    localStorage.setItem(KEY, JSON.stringify(getQueue().map(i => (i.id === id ? { ...i, ...cambios } : i))))
  } catch { /* sin espacio: se reintenta igual */ }
}

export function dequeue(id) {
  try {
    const next = getQueue().filter(i => i.id !== id)
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch (e) {
    console.warn('[offlineQueue] dequeue failed (storage unavailable):', e?.message)
  }
}

export function clearQueue() {
  try { localStorage.removeItem(KEY) } catch {}
}

export function getQueueCount() {
  return getQueue().length
}
