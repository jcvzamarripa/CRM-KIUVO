import { supabase } from './supabase'

const DUPLICADO = '23505'

/**
 * Guarda la cotización completa: encabezado y productos. Los ids los pone el
 * teléfono, así que repetirla (otro toque, la cola sin señal) ni la duplica ni
 * la deja sin productos. Devuelve su número.
 */
export async function guardarCotizacion(cabecera, partidas) {
  const { data: ultima, error: e1 } = await supabase
    .from('quotes').select('quote_number')
    .eq('seller_id', cabecera.seller_id).not('quote_number', 'is', null)
    .order('quote_number', { ascending: false }).limit(1).maybeSingle()
  if (e1) throw e1
  let numero = (ultima?.quote_number ?? 0) + 1

  const { error: e2 } = await supabase.from('quotes').insert({ ...cabecera, quote_number: numero })
  if (e2 && e2.code !== DUPLICADO) throw e2
  if (e2) {
    const { data, error } = await supabase.from('quotes').select('quote_number').eq('id', cabecera.id).single()
    if (error) throw error
    numero = data.quote_number
  }

  const { count, error: e3 } = await supabase
    .from('quote_items').select('id', { count: 'exact', head: true }).eq('quote_id', cabecera.id)
  if (e3) throw e3
  if (count) return numero

  // Si el primer intento se quedó a medias, el vendedor pudo cambiar algo antes de repetir
  if (e2) {
    const { total, iva, payment_method } = cabecera
    const { error } = await supabase.from('quotes').update({ total, iva, payment_method }).eq('id', cabecera.id)
    if (error) throw error
  }

  const { error: e4 } = await supabase.from('quote_items').insert(partidas.map(i => ({
    ...(i.id && { id: i.id }),
    quote_id:     cabecera.id,
    product_name: i.name,
    sku:          i.sku  ?? null,
    unit:         i.unit ?? null,
    quantity:     i.qty,
    unit_price:   i.unitPrice,
    discount_pct: i.discountPct ?? 0,
  })))
  if (e4 && e4.code !== DUPLICADO) throw e4
  return numero
}
