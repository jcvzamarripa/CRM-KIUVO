import { useState, useEffect, useCallback } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { saveFile } from '../lib/saveFile'

/**
 * Fetches quote history from Supabase.
 * - Pass sellerId to scope to a single seller (seller view).
 * - Omit sellerId to get all quotes (admin view).
 */
export function useQuoteHistory({ sellerId = null, limit = 200, desde = null } = {}) {
  const [quotes,  setQuotes]  = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState(null)

  const fetch = useCallback(async () => {
    if (!isSupabaseConfigured) { setLoading(false); return }
    setError(null)

    // Con "desde" se trae el periodo completo, por páginas
    const tope = desde ? 5000 : limit
    const armar = () => {
    let q = supabase
      .from('quotes')
      .select(`
        id, seller_id, status, total, notes, created_at, pdf_path, quote_number, iva, payment_method,
        prospect:prospects ( name, contact, phone ),
        seller:profiles ( full_name, initials, avatar_color ),
        items:quote_items ( id, product_name, quantity )
      `)
      .order('created_at', { ascending: false })

    if (sellerId) q = q.eq('seller_id', sellerId)
    if (desde) q = q.gte('created_at', desde)
    return q
    }
    let data = [], qErr = null
    for (let i = 0; i < tope; i += 1000) {
      const r = await armar().range(i, Math.min(i + 999, tope - 1))
      if (r.error) { qErr = r.error; break }
      data.push(...(r.data || []))
      if (!r.data || r.data.length < 1000) break
    }
    if (qErr) {
      console.error('[useQuoteHistory]', qErr)
      setError(qErr.message)
      setLoading(false)
      return
    }

    setQuotes((data ?? []).map(r => ({
      id:           r.id,
      shortId:      r.id.slice(0, 8).toUpperCase(),
      sellerId:     r.seller_id,
      quoteNumber:  r.quote_number || null,
      conIva:       r.iva == null || Number(r.iva) > 0,
      pago:         r.payment_method || '',
      status:       r.status || 'draft',
      total:        r.total  || 0,
      pdfPath:      r.pdf_path || null,
      createdAt:    r.created_at,
      dateStr:      new Date(r.created_at).toLocaleDateString('es-MX'),
      prospectName: r.prospect?.name || r.notes || 'Sin prospecto',
      contacto:     r.prospect?.contact || '',
      telefono:     r.prospect?.phone || '',
      sellerName:   r.seller?.full_name   || '—',
      sellerInit:   r.seller?.initials    || '?',
      sellerColor:  r.seller?.avatar_color || '#888',
      itemCount:    r.items?.length || 0,
      productos:    (r.items || []).map(i => ({ name: i.product_name, qty: i.quantity })),
    })))
    setLoading(false)
  }, [sellerId, limit, desde])

  useEffect(() => { setLoading(true); fetch() }, [fetch])

  // Se pone al día al volver a la pestaña y cada 2 minutos
  useEffect(() => {
    if (!isSupabaseConfigured) return
    const t = setInterval(() => { if (!document.hidden) fetch() }, 120000)
    const alVolver = () => { if (!document.hidden) fetch() }
    document.addEventListener('visibilitychange', alVolver)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', alVolver) }
  }, [fetch])

  return { quotes, loading, error, reload: fetch }
}

/** Update a quote's status (sent → approved / rejected / etc.) */
export async function updateQuoteStatus(quoteId, status) {
  const { error } = await supabase
    .from('quotes')
    .update({ status })
    .eq('id', quoteId)
  if (error) console.warn('[updateQuoteStatus]', error.message)
  return !error
}

/** Download a stored PDF via a signed URL (60 min expiry).
 *  @param {string} pdfPath   - Storage path (e.g. "seller_id/quote_id.pdf")
 *  @param {string} filename  - Download filename WITHOUT .pdf extension
 */
export async function downloadStoredPDF(pdfPath, filename) {
  if (!pdfPath) return
  // Se descarga el archivo en vez de enlazar la URL firmada: un <a download>
  // a otro dominio se ignora y saca la pestaña del CRM hacia Supabase.
  const { data: blob, error } = await supabase.storage
    .from('cotizaciones')
    .download(pdfPath)
  if (error || !blob) {
    console.warn('[downloadStoredPDF]', error?.message)
    return
  }
  const pdfBlob = blob.type ? blob : new Blob([blob], { type: 'application/pdf' })
  await saveFile(pdfBlob, `${filename || 'cotizacion'}.pdf`)
}
