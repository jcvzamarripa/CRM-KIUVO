import React, { useState, useEffect, useRef } from 'react'
import Icon from './Icon'
import useOnlineStatus from '../../hooks/useOnlineStatus'
import { getQueue, getQueueCount, dequeue, anotarFalla } from '../../lib/offlineQueue'
import { supabase, isSupabaseConfigured } from '../../lib/supabase'
import { replayCheckIn, replayVisita, replayProspecto, conLimite, esFallaDeRed } from '../../lib/checkin'
import { guardarCotizacion } from '../../lib/guardarCotizacion'
import { resolverCliente } from '../../lib/clientes'

// El PDF parte del precio de lista y descuenta: se rehace desde el precio que de verdad se cobró
function precioParaPDF(i) {
  if (i.isSpecialPrice) return { price: i.unitPrice, discountPct: 0 }
  const pct = i.discountPct > 0 ? i.discountPct : 0
  return { price: pct < 100 ? i.unitPrice / (1 - pct / 100) : i.price, discountPct: pct }
}

// ── Sync de cotizaciones offline ──────────────────────────────────────────────
async function syncQuote(item) {
  const { tempId, _sync, ...quoteHeader } = item.payload
  const { prospectName, contactName, sellerName, paymentTerms, deliveryTime, items, visitId, negocio, phone, conIva } = _sync || {}

  quoteHeader.prospect_id = await resolverCliente({
    prospectId: quoteHeader.prospect_id, visitId, nombre: prospectName, contacto: contactName,
    telefono: phone, negocio, sellerId: quoteHeader.seller_id, nuevoId: tempId,
  })
  if (quoteHeader.prospect_id) quoteHeader.notes = null

  // Cuenta el día en que se hizo, no el día en que hubo señal
  quoteHeader.created_at ||= item.timestamp
  if (quoteHeader.status === 'approved') quoteHeader.approved_at ||= item.timestamp
  const numero = await guardarCotizacion({ ...quoteHeader, id: tempId }, items || [])

  // Regenerar PDF y subir al storage (carga react-pdf solo cuando se necesita)
  try {
    const [{ pdf }, { QuotePDFDoc }] = await Promise.all([
      import('@react-pdf/renderer'),
      import('../../lib/quotePDF'),
    ])
    const blob = await pdf(
      <QuotePDFDoc
        quoteId={tempId}
        quoteNumber={numero}
        prospectName={prospectName || ''}
        contactName={contactName  || ''}
        sellerName={sellerName    || ''}
        items={(items || []).map((i, n) => ({ ...i, id: n, ...precioParaPDF(i) }))}
        date={new Date(item.timestamp)}
        paymentTerms={paymentTerms || ''}
        conIva={conIva ?? true}
        deliveryTime={deliveryTime || ''}
        logoUrl={null}
      />
    ).toBlob()

    const pdfPath = `${quoteHeader.seller_id}/${tempId}.pdf`
    const { error: upErr } = await supabase.storage
      .from('cotizaciones')
      .upload(pdfPath, blob, { contentType: 'application/pdf', upsert: true })
    if (!upErr) {
      await supabase.from('quotes').update({ pdf_path: pdfPath }).eq('id', tempId)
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

async function enviar(item) {
  if (item.type === 'INSERT_QUOTE') return syncQuote(item)
  if (item.type === 'CHECKIN')      return replayCheckIn(item)
  if (item.type === 'PARADA')       return replayVisita(item)
  if (item.type === 'PROSPECTO')    return replayProspecto(item)
  const { error } = await supabase.from(item.table).insert(item.payload)
  if (error && error.code !== '23505') throw error
}

/** Lo que el servidor rechazó: no es falta de señal y alguien tiene que verlo. */
const rechazados = () => getQueue().filter(i => i.error)

async function enviarCola() {
  const queue = getQueue()
  if (!queue.length) return 0
  let synced = 0
  for (const item of queue) {
    try {
      // Ids puestos por el teléfono: si se pasa del límite, repetir es seguro
      if (isSupabaseConfigured) await conLimite(enviar(item), 45000)
      dequeue(item.id); synced++
    } catch (e) {
      anotarFalla(item.id, {
        intentos: (item.intentos || 0) + 1,
        error: esFallaDeRed(e) ? null : e.message,
      })
    }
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
  const [atorado,    setAtorado]    = useState(rechazados)
  const oculta = useRef(null)

  function ocultarEn(ms) {
    clearTimeout(oculta.current)
    oculta.current = setTimeout(() => { setState('hidden'); setAtorado(rechazados()) }, ms)
  }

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
        ocultarEn(3500)
      })
    })
    return () => { cancelled = true }
  }, [])

  // Señal intermitente: el teléfono dice "en línea" pero el envío falló
  useEffect(() => {
    const t = setInterval(() => {
      if (navigator.onLine && getQueueCount() > 0) replayQueue().then(() => setAtorado(rechazados()))
    }, 45000)
    return () => clearInterval(t)
  }, [])

  // React to online ↔ offline transitions
  useEffect(() => {
    const wasOnline = prevOnline.current
    prevOnline.current = isOnline

    if (!isOnline) {
      // Just went offline
      clearTimeout(oculta.current)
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
          setState(synced > 0 ? 'synced' : 'hidden')
          ocultarEn(3500)
        })
      } else {
        setState('synced')
        setSyncedCount(0)
        ocultarEn(2500)
      }
    }
  }, [isOnline])

  if (state === 'hidden' && !atorado.length) return null

  // ── Styles per state ──────────────────────────────────────────────────────
  const cfg = {
    offline: { bg: 'var(--coral)',   fg: 'var(--ink)',       icon: 'wifi-off', text: pending > 0 ? `Sin señal · ${pending} guardado${pending !== 1 ? 's' : ''}` : 'Sin señal' },
    syncing: { bg: 'var(--ink)',     fg: 'var(--on-ink)',    icon: 'loader',   text: `Reconectado · sincronizando ${pending} cambio${pending !== 1 ? 's' : ''}…` },
    synced:  { bg: 'var(--accent)',  fg: 'var(--accent-fg)', icon: 'check',    text: syncedCount > 0
        ? `Conexión restaurada · ${syncedCount} cambio${syncedCount !== 1 ? 's' : ''} sincronizado${syncedCount !== 1 ? 's' : ''}`
        : 'Conexión restaurada' },
    hidden:  { bg: 'var(--coral)',   fg: 'var(--ink)',       icon: 'alert-triangle', text: `${atorado.length} sin enviar · ${atorado[0]?.error}` },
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
      maxWidth: 'calc(100vw - 24px)',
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

      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cfg.text}</span>

      <style>{`
        @keyframes kiuvo-banner-spin { to { transform: rotate(360deg); } }
      `}</style>
    </div>
  )
}
