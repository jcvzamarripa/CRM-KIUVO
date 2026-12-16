import React from 'react'
import { pdf } from '@react-pdf/renderer'
import { supabase } from './supabase'
import { QuotePDFDoc } from './quotePDF'
import { telefono10 } from './siguiente'

// `q` es siempre una cotización con la forma que da useQuoteHistory.

const DIAS_ENLACE = 30
const pesos = n => '$' + Number(n || 0).toLocaleString('es-MX')

async function logo() {
  try {
    const r = await fetch(window.location.origin + '/kiuvo-logo.png')
    if (!r.ok) return null
    let binario = ''
    new Uint8Array(await r.arrayBuffer()).forEach(b => { binario += String.fromCharCode(b) })
    return `data:image/png;base64,${btoa(binario)}`
  } catch { return null }   // el PDF trae un logo de repuesto
}

/** Arma el PDF con lo que está guardado en la base. */
export async function generarPDF(q) {
  const { data, error } = await supabase.from('quote_items')
    .select('product_name, sku, unit, quantity, unit_price, discount_pct').eq('quote_id', q.id)
  if (error) throw error
  const items = data.map((i, idx) => {
    const isSpecialPrice = i.discount_pct === -1
    const discountPct = isSpecialPrice ? 0 : i.discount_pct ?? 0
    return {
      id: idx, name: i.product_name, sku: i.sku || '', unit: i.unit || 'u.', qty: i.quantity,
      price: discountPct > 0 ? i.unit_price / (1 - discountPct / 100) : i.unit_price,
      discountPct, isSpecialPrice,
    }
  })
  return pdf(
    <QuotePDFDoc
      quoteId={q.id} prospectName={q.prospectName} contactName={q.contacto} sellerName={q.sellerName}
      items={items} date={q.createdAt ? new Date(q.createdAt) : new Date()}
      conIva={q.conIva ?? true} paymentTerms={q.pago} logoUrl={await logo()}
    />
  ).toBlob()
}

/** Enlace que el cliente abre sin cuenta. Si el PDF aún no está en la nube, lo sube. */
export async function enlacePDF(q) {
  let ruta = q.pdfPath
  if (!ruta) {
    ruta = `${q.sellerId}/${q.id}.pdf`
    const { error } = await supabase.storage.from('cotizaciones')
      .upload(ruta, await generarPDF(q), { contentType: 'application/pdf', upsert: false })
    if (error && !/exist|duplicate/i.test(error.message || '')) throw error
    const { error: e2 } = await supabase.from('quotes').update({ pdf_path: ruta }).eq('id', q.id)
    if (e2) throw e2
  }
  const { data, error } = await supabase.storage.from('cotizaciones').createSignedUrl(ruta, DIAS_ENLACE * 86400)
  if (error) throw error
  return data.signedUrl
}

/** Enlaces de varias de una vez: { id: url }. Tenerlos listos deja abrir WhatsApp en el mismo toque. */
export async function enlacesListos(quotes) {
  const con = quotes.filter(q => q.pdfPath)
  if (!con.length) return {}
  const { data } = await supabase.storage.from('cotizaciones')
    .createSignedUrls(con.map(q => q.pdfPath), DIAS_ENLACE * 86400)
  const porRuta = Object.fromEntries((data || []).filter(d => d.signedUrl).map(d => [d.path, d.signedUrl]))
  return Object.fromEntries(con.filter(q => porRuta[q.pdfPath]).map(q => [q.id, porRuta[q.pdfPath]]))
}

/**
 * WhatsApp directo al cliente con el mensaje y el PDF como enlace. Sin número
 * guardado, WhatsApp deja escoger el chat. deVendedor: lo manda el propio vendedor.
 */
export function urlWhatsApp(q, enlace, { deVendedor = false } = {}) {
  const tel = telefono10(q.telefono)
  const contacto = q.contacto && q.contacto !== q.prospectName ? ` ${q.contacto}` : ''
  const texto = [
    deVendedor ? `Hola${contacto}, soy ${q.sellerName} de KIUVO.` : `Hola${contacto}, le escribimos de KIUVO.`,
    q.status === 'approved' ? 'Gracias por su compra. Este es el resumen:' : 'Le compartimos su cotización:',
    '',
    ...(q.productos || []).map(i => `• ${i.qty} × ${i.name}`),
    '',
    `*Total: ${pesos(q.total)}*${q.conIva ? ' (IVA incluido)' : ''}`,
    '',
    `Aquí la puede ver: ${enlace}`,
    ...(deVendedor ? [] : ['', `Le atiende ${q.sellerName}.`]),
  ].join('\n')
  return `https://wa.me/${tel ? `52${tel}` : ''}?text=${encodeURIComponent(texto)}`
}
