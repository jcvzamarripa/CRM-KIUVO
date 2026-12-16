import { supabase } from './supabase'

/**
 * El prospecto al que pertenece una cotización. Si aún no existe lo crea, para
 * que toda cotización con cliente tenga quien le dé seguimiento.
 * nuevoId: el id que tendrá si hay que crearlo; fijo, para que reintentar no lo duplique.
 * Devuelve null solo cuando de verdad no se dijo para quién es.
 */
export async function resolverCliente({ prospectId, visitId, nombre, contacto, telefono, negocio, sellerId, nuevoId }) {
  if (prospectId) return prospectId

  if (visitId) {
    const { data, error } = await supabase.from('visits').select('prospect_id').eq('id', visitId).maybeSingle()
    if (error) throw error
    if (!data) throw new Error('La visita aún no se sincroniza')
    if (data.prospect_id) return data.prospect_id
  }

  const limpio = (nombre || '').trim()
  if (!limpio) return null

  if (negocio?.business_id) {
    const { data, error } = await supabase.from('prospects').select('id')
      .eq('business_id', negocio.business_id).eq('owner_id', sellerId).is('archived_at', null)
      .limit(1).maybeSingle()
    if (error) throw error
    if (data) return data.id
  }

  const { error } = await supabase.from('prospects').insert({
    id: nuevoId,
    name: limpio, company: limpio,
    contact: (contacto || '').trim() || null,
    phone: telefono || negocio?.telefono || null,
    business_id: negocio?.business_id || null,
    address: negocio ? [negocio.calle, negocio.numero].filter(Boolean).join(' ') || null : null,
    lat: negocio?.lat ?? null, lng: negocio?.lng ?? null,
    owner_id: sellerId, stage_id: 'cotizacion', stage_entered_at: new Date().toISOString(),
    health: 'green', value: 0,
  })
  if (error && error.code !== '23505') throw error
  return nuevoId
}
