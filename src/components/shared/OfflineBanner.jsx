import React, { useState, useEffect, useRef } from 'react'
import Icon from './Icon'
import useOnlineStatus from '../../hooks/useOnlineStatus'
import { getQueue, getQueueCount, dequeue } from '../../lib/offlineQueue'
import { supabase, isSupabaseConfigured } from '../../lib/supabase'
import { replayCheckIn, replayVisita } from '../../lib/checkin'
import { resolverCliente } from '../../lib/clientes'

// ── Sync de cotizaciones offline ──────────────────────────────────────────────
async function syncQuote(item) {
  const { tempId, _sync, ...quoteHeader } = item.payload
  const { prospectName, contactName, sellerName, paymentTerms, deliveryTime, items, visitId, negocio, phone, conIva } = _sync || {}

  quoteHeader.prospect_id = await resolverCliente({
    prospectId: quoteHeader.prospect_id, visitId, nombre: prospectName, contacto: contactName,
    telefono: phone, negocio, sellerId: quoteHeader.seller_id,
  })
  if (quoteHeader.prospect_id) quoteHeader.notes = null

  // 1. Número secuencial real
  const { data: lastNum } = await supabase
    .from('quotes')
    .select('quote_number')
    .eq('seller_id', quoteHeader.seller_id)
    .not('quote_number', 'is', null)
    .order('quote_number', { ascending: false })
    .limit(1)
    .maybeSingle()
  const quoteNumber = (lastNum?.quote_number ?? 0) + 1

  // 2. Insertar cotización
  // El id lo puso el teléfono: si ya había llegado, no se duplica
  const { error: qErr } = await supabase
    .from('quotes')
    .insert({ ...quoteHeader, id: tempId, quote_number: quoteNumber })
  if (qErr && qErr.code !== '23505') throw new Error(qErr.message || 'sin señal')
  const quote = { id: tempId }
  const { count: yaTiene } = await supabase
    .from('quote_items').select('id', { count: 'exact', head: true }).eq('quote_id', tempId)

  // 3. Insertar partidas
  if (items?.length && !yaTiene) {
    await supabase.from('quote_items').insert(
      items.map(i => ({
        quote_id:     quote.id,
        product_name: i.name,
        sku:          i.sku  ?? null,
        unit:         i.unit ?? null,
        quantity:     i.qty,
        unit_price:   i.unitPrice,
        discount_pct: i.discountPct ?? 0,
      }))
    )
  }

  // 4. Regenerar PDF y subir al storage (carga react-pdf solo cuando se necesita)
  try {
    const [{ pdf }, { QuotePDFDoc }] = await Promise.all([
      import('@react-pdf/renderer'),
      import('../../lib/quotePDF'),
    ])
    const blob = await pdf(
      <QuotePDFDoc
        quoteId={quote.id}
        prospectName={prospectName || ''}
        contactName={contactName  || ''}
        sellerName={sellerName    || ''}
        items={items?.map(i => ({ ...i, discountPct: i.discountPct ?? 0 })) || []}
        date={new Date(item.timestamp)}
        paymentTerms={paymentTerms || ''}
        conIva={conIva ?? true}
        deliveryTime={deliveryTime || ''}
        logoUrl={null}
      />
    ).toBlob()

    const pdfPath = `${quoteHeader.seller_id}/${quote.id}.pdf`
    const { error: upErr } = await supabase.storage
      .from('cotizaciones')
      .upload(pdfPath, blob, { contentType: 'application/pdf', upsert: true })
    if (!upErr) {
      await supabase.from('quotes').update({ pdf_path: pdfPath }).eq('id', quote.id)
    }
  } catch (pdfErr) {
    console.warn('[sync] PDF offline upload failed:', pdfErr)
    // La cotización ya quedó guardada, solo falta el PDF
  }
}

// ── Sync the queue against Supabase ──────────────────────────────────────────
// Un solo envío a la vez: dos en paralelo duplicarían cotizaciones
let enviando = false
async function replayQueue() {
  if (enviando) return 0
  enviando = true
  try {
    const n = await enviarCola()
    if (n > 0) window.dispatchEvent(new Event('kiuvo:sincronizado'))
    return n
  } finally { enviando = false }
}

async function enviarCola() {
  const queue = getQueue()
  if (!queue.length) return 0
  let synced = 0
  for (const item of queue) {
    try {
      if (isSupabaseConfigured) {
        if (item.type === 'INSERT_QUOTE') {
          await syncQuote(item)
          dequeue(item.id); synced++
        } else if (item.type === 'CHECKIN') {
          await replayCheckIn(item)
          dequeue(item.id); synced++
        } else if (item.type === 'PARADA') {
          await replayVisita(item)
          dequeue(item.id); synced++
        } else {
          // La visita se fecha con la hora en que ocurrió, no con la de sincronización
          const payload = item.type === 'INSERT_VISIT' && !item.payload.created_at
            ? { ...item.payload, created_at: item.timestamp }
            : item.payload
          const { error } = await supabase.from(item.table).insert(payload)
          if (!error) { dequeue(item.id); synced++ }
        }
      } else {
        dequeue(item.id); synced++
      }
    } catch { /* dejar en cola, reintentar la próxima vez */ }
  }
  return synced
}

// ── Banner ────────────────────────────────────────────────────────────────────
export default function OfflineBanner() {
  const isOnline       = useOnlineStatus()
  const prevOnline     = useRef(isOnline)

  // 'hidden' | 'offline' | 'syncing' | 'synced'
  const [state,      setState]      = useState('hidden')
  const [pending,    setPending]    = useState(0)
  const [syncedCount,setSyncedCount]= useState(0)

  // Poll queue count while offline
  useEffect(() => {
    if (isOnline) return
    const t = setInterval(() => setPending(getQueueCount()), 1500)
    setPending(getQueueCount())
    return () => clearInterval(t)
  }, [isOnline])

  // Al abrir la app con conexión: enviar lo que quedó en cola de sesiones anteriores
  useEffect(() => {
    if (!navigator.onLine || getQueueCount() === 0) return
    let cancelled = false
    supabase?.auth.getSession().then(({ data }) => {
      if (cancelled || !data?.session) return
      setPending(getQueueCount())
      setState('syncing')
      replayQueue().then(synced => {
        if (cancelled) return
        setSyncedCount(synced)
        setState(synced > 0 ? 'synced' : 'hidden')
        setTimeout(() => setState('hidden'), 3500)
      })
    })
    return () => { cancelled = true }
  }, [])

  // Señal intermitente: el teléfono dice "en línea" pero el envío falló
  useEffect(() => {
    const t = setInterval(() => {
      if (navigator.onLine && getQueueCount() > 0) replayQueue()
    }, 45000)
    return () => clearInterval(t)
  }, [])

  // React to online ↔ offline transitions
  useEffect(() => {
    const wasOnline = prevOnline.current
    prevOnline.current = isOnline

    if (!isOnline) {
      // Just went offline
      setState('offline')
      setPending(getQueueCount())
      return
    }

    if (!wasOnline && isOnline) {
      // Just came back online — sync then flash success
      const count = getQueueCount()
      if (count > 0) {
        setState('syncing')
        replayQueue().then(synced => {
          setSyncedCount(synced)
          setState('synced')
          setTimeout(() => setState('hidden'), 3500)
        })
      } else {
        setState('synced')
        setSyncedCount(0)
        setTimeout(() => setState('hidden'), 2500)
      }
    }
  }, [isOnline])

  if (state === 'hidden') return null

  // ── Styles per state ──────────────────────────────────────────────────────
  const cfg = {
    offline: { bg: 'var(--coral)',   fg: 'var(--ink)',       icon: 'wifi-off', text: pending > 0 ? `Sin señal · ${pending} guardado${pending !== 1 ? 's' : ''}` : 'Sin señal' },
    syncing: { bg: 'var(--ink)',     fg: 'var(--on-ink)',    icon: 'loader',   text: `Reconectado · sincronizando ${pending} cambio${pending !== 1 ? 's' : ''}…` },
    synced:  { bg: 'var(--accent)',  fg: 'var(--accent-fg)', icon: 'check',    text: syncedCount > 0
        ? `Conexión restaurada · ${syncedCount} cambio${syncedCount !== 1 ? 's' : ''} sincronizado${syncedCount !== 1 ? 's' : ''}`
        : 'Conexión restaurada' },
  }[state]

  // Estilos inline: el banner se monta fuera del contenedor .kiuvo
  return (
    <div role="status" style={{
      // Etiqueta que no estorba: a lo ancho tapaba el botón de cerrar de las
      // hojas, justo cuando el vendedor está sin señal.
      position: 'fixed', top: 'calc(4px + env(safe-area-inset-top, 0px))', left: '50%',
      transform: 'translateX(-50%)', zIndex: 99999, pointerEvents: 'none',
      background: cfg.bg,
      color: cfg.fg,
      padding: '4px 12px', borderRadius: 'var(--r-full)', whiteSpace: 'nowrap',
      display: 'flex', alignItems: 'center', gap: 6,
      fontFamily: 'var(--font-sans)',
      fontSize: 13, fontWeight: 600, lineHeight: 1.3,
      boxShadow: 'var(--shadow-float)',
      transition: 'background 0.3s',
      userSelect: 'none',
    }}>
      <span style={{
        display: 'inline-flex',
        animation: state === 'syncing' ? 'kiuvo-banner-spin 1s linear infinite' : 'none',
      }}>
        <Icon name={cfg.icon} size={15} />
      </span>

      <span style={{ flex: 1 }}>{cfg.text}</span>

      <style>{`
        @keyframes kiuvo-banner-spin { to { transform: rotate(360deg); } }
      `}</style>
    </div>
  )
}
