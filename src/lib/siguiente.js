import { localDateStr, relativeDay } from './dates'

const PASO = {
  volver:      { texto: 'Volver',      icon: 'alert-triangle' },
  cita:        { texto: 'Cita',        icon: 'calendar-time' },
  seguimiento: { texto: 'Seguimiento', icon: 'file-invoice' },
}

/** El próximo paso de un prospecto, listo para mostrarse; null si no tiene. */
export function siguientePaso(p) {
  const paso = PASO[p?.next_action]
  if (!paso || !p.next_at) return null
  const cuando = new Date(p.next_at)
  const dia = localDateStr(cuando)
  const hoy = localDateStr()
  const hora = p.next_action === 'cita'
    ? ` ${cuando.toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })}` : ''
  const vencido = dia < hoy
  return {
    icon: paso.icon,
    texto: `${paso.texto} · ${vencido ? 'era ' : ''}${relativeDay(dia).toLowerCase()}${hora}`,
    vencido,
    paraHoy: dia <= hoy,
    tone: vencido ? 'coral' : dia === hoy ? 'accent' : undefined,
  }
}

/** Ordena: lo más urgente primero, lo que no tiene fecha al final. */
export function porFecha(a, b) {
  const x = a.next_at ? +new Date(a.next_at) : Number.MAX_SAFE_INTEGER
  const y = b.next_at ? +new Date(b.next_at) : Number.MAX_SAFE_INTEGER
  return x - y
}

/** Un prospecto con la forma que pide el registro de visita. */
export const lugarDeProspecto = p => ({
  prospect_id: p.id, business_id: p.business_id || null,
  nombre: p.name, calle: p.address || '', contacto: p.contact || '', telefono: p.phone || '',
  lat: p.lat, lng: p.lng, next_action: p.next_action, next_at: p.next_at,
})

/** Últimos 10 dígitos, o '' si no alcanza para un número mexicano. */
export function telefono10(t) {
  const d = String(t || '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : ''
}
