import React from 'react'
import { pdf } from '@react-pdf/renderer'
import { supabase } from './supabase'
import { QuotePDFDoc } from './quotePDF'
import { telefono10 } from './siguiente'

// `q` es siempre una cotización con la forma que da useQuoteHistory.

const pesos = n => '$' + Number(n || 0).toLocaleString('es-MX', { maximumFractionDigits: 2 })

export async function logo() {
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
      quoteId={q.id} quoteNumber={q.quoteNumber} prospectName={q.prospectName} contactName={q.contacto} sellerName={q.sellerName}
      items={items} date={q.createdAt ? new Date(q.createdAt) : new Date()}
      conIva={q.conIva ?? true} paymentTerms={q.pago} logoUrl={await logo()}
    />
  ).toBlob()
}

/** Deja el PDF en la carpeta del vendedor, para que lo descargue desde su embudo. */
export async function guardarPDF(q, blob) {
  if (q.pdfPath) return
  const ruta = `${q.sellerId}/${q.id}.pdf`
  const { error } = await supabase.storage.from('cotizaciones')
    .upload(ruta, blob, { contentType: 'application/pdf', upsert: false })
  if (error && !/exist|duplicate/i.test(error.message || '')) throw error
  const { error: e2 } = await supabase.from('quotes').update({ pdf_path: ruta }).eq('id', q.id)
  if (e2) throw e2
}

export function nombrePDF(q) {
  const cliente = (q.prospectName || 'cotizacion').replace(/[/\\:*?"<>|]/g, '').trim()
  return `${cliente} - ${q.quoteNumber || q.id.slice(0, 8).toUpperCase()}.pdf`
}

/** El mensaje que acompaña al PDF. deVendedor: lo manda el propio vendedor. */
export function mensajeWhatsApp(q, { deVendedor = false } = {}) {
  const contacto = q.contacto && q.contacto !== q.prospectName ? ` ${q.contacto}` : ''
  return [
    deVendedor ? `Hola${contacto}, soy ${q.sellerName} de KIUVO.` : `Hola${contacto}, le escribimos de KIUVO.`,
    q.status === 'approved' ? 'Gracias por su compra. Este es el resumen:' : 'Le compartimos su cotización:',
    '',
    ...(q.productos || []).map(i => `• ${i.qty} × ${i.name}`),
    '',
    `*Total: ${pesos(q.total)}*${q.conIva ? ' (IVA incluido)' : ''}`,
    ...(deVendedor ? [] : ['', `Le atiende ${q.sellerName}.`]),
  ].join('\n')
}

/** Abre el chat del cliente; sin número guardado, WhatsApp deja escogerlo. */
export function urlWhatsApp(q, opciones) {
  const tel = telefono10(q.telefono)
  return `https://wa.me/${tel ? `52${tel}` : ''}?text=${encodeURIComponent(mensajeWhatsApp(q, opciones))}`
}
