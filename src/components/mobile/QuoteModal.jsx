import React, { useState, useMemo, useEffect, useRef } from 'react'
import { pdf } from '@react-pdf/renderer'
import Icon from '../shared/Icon'
import { Sheet, Button, Card, Pill, Label, Segmented, SearchInput, Field, Empty } from '../ui'
import { getDiscount } from '../../lib/productsStore'
import { useProducts } from '../../hooks/useProducts'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import MandarPDF from '../shared/MandarPDF'
import { resolverCliente } from '../../lib/clientes'
import { esFallaDeRed, haySenal, conLimite } from '../../lib/checkin'
import { guardarCotizacion } from '../../lib/guardarCotizacion'
import { logo } from '../../lib/enviarCotizacion'
import { dayStartISO } from '../../lib/dates'
import { useToast } from '../../contexts/ToastContext'
import { paradasGuardadas } from '../../hooks/useMiRuta'
import { QuotePDFDoc } from '../../lib/quotePDF'
import useOnlineStatus from '../../hooks/useOnlineStatus'
import { enqueue } from '../../lib/offlineQueue'
import SchoolPackageModal from './SchoolPackageModal'
import { saveFile, isIOS } from '../../lib/saveFile'

const fmt  = n => '$' + n.toLocaleString('es-MX', { minimumFractionDigits: Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2, maximumFractionDigits: 2 })
// Se enciende cuando el envío por correo esté configurado en el servidor
const CORREO_LISTO = false
const fmtPct = n => `${n}%`

function effectivePrice(item) {
  let base
  if (item.specialPrice != null) {
    base = item.specialPrice
  } else {
    base = item.discountPct > 0 ? item.price * (1 - item.discountPct / 100) : item.price
  }
  if (item.extraDiscount?.value > 0) {
    if (item.extraDiscount.type === 'pct') {
      base = base * (1 - item.extraDiscount.value / 100)
    } else {
      base = Math.max(0, base - item.extraDiscount.value)
    }
  }
  return base
}

/** Compute discount % for a product at a given qty. */
function computeDiscount(product, qty) {
  return getDiscount(product, qty)
}

// ── SuccessView ───────────────────────────────────────────────────
function SuccessView({ items, prospectId, prospectName, contactName, prospectEmail, prospectPhone, sellerName, pdfFile, pdfFallo, onReintentarPDF, enCola, siguiente, onSiguiente, venta, total, iva, onClose }) {
  const savings = items.reduce((s, i) => s + (i.price - effectivePrice(i)) * i.qty, 0)

  // Email states
  const [emailStep, setEmailStep]   = useState('idle') // idle | input | sending | sent | error
  const [emailTo, setEmailTo]       = useState(prospectEmail ?? '')
  const [emailError, setEmailError] = useState('')

  const pdfFilename = pdfFile?.name ?? 'cotizacion-kiuvo.pdf'
  const waMessage   = [
    `Hola${contactName ? ` ${contactName}` : ''}, soy ${sellerName || 'su asesor'} de KIUVO.`,
    venta ? 'Gracias por su compra. Este es el resumen:' : 'Le comparto la cotización que me pidió:',
    '',
    ...items.map(i => `• ${i.qty} × ${i.name}`),
    '',
    `*Total: ${fmt(total)}*${iva > 0 ? ' (IVA incluido)' : ''}`,
  ].join('\n')

  const handleDownload = () => {
    if (!pdfFile) return
    saveFile(pdfFile.blob, pdfFilename)
  }

  const handleSendEmail = async () => {
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!EMAIL_RE.test(emailTo.trim())) {
      setEmailError('Ingresa un correo válido')
      return
    }
    setEmailStep('sending')
    setEmailError('')

    try {
      // PDF → base64
      let pdfBase64 = null
      if (pdfFile) {
        const buffer   = await pdfFile.blob.arrayBuffer()
        const bytes    = new Uint8Array(buffer)
        let binary = ''
        bytes.forEach(b => { binary += String.fromCharCode(b) })
        pdfBase64 = btoa(binary)
      }

      const subject = `Cotización KIUVO CRM${prospectName ? ` — ${prospectName}` : ''}`
      const { error } = await supabase.functions.invoke('send-quote-email', {
        body: {
          to: emailTo.trim(),
          subject,
          items,
          total,
          prospectName,
          sellerName,
          pdfBase64,
          filename: pdfFilename,
        },
      })

      if (error) throw error
      setEmailStep('sent')
    } catch (err) {
      setEmailError('No se pudo enviar. Verifica el correo e intenta de nuevo.')
      setEmailStep('error')
    }
  }


  return (
    <div style={{ padding: '4px 0 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      <div style={{
        width: 84, height: 84, borderRadius: '50%', background: 'var(--accent)', color: 'var(--accent-fg)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name="file-invoice" size={40} />
      </div>
      <div className="k-display" style={{ fontSize: 24, fontWeight: 700, textAlign: 'center' }}>{venta ? '¡Venta registrada!' : 'Cotización lista'}</div>
      <div style={{ fontSize: 15, color: 'var(--fg-secondary)', textAlign: 'center', lineHeight: 1.5 }}>
        {prospectName && <><b style={{ color: 'var(--fg)' }}>{prospectName}</b> · </>}
        {items.length} producto{items.length !== 1 ? 's' : ''}
      </div>
      {enCola && <Pill tone="warning" icon="cloud-off">Guardada en el teléfono · se envía sola al volver la señal</Pill>}

      {/* Items summary */}
      <Card style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {items.map(i => {
          const disc = i.specialPrice != null ? 0 : (i.discountPct || 0)
          const effP = effectivePrice(i)
          return (
            <div key={i.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, alignItems: 'flex-start', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ lineHeight: 1.35 }}>{i.qty}× {i.name}</div>
                {(i.specialPrice != null || disc > 0 || i.extraDiscount?.value > 0) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 5 }}>
                    {i.specialPrice != null
                      ? <Pill tone="lilac">Precio esp.</Pill>
                      : disc > 0 ? <Pill tone="success">−{disc}%</Pill> : null}
                    {i.extraDiscount?.value > 0 && (
                      <Pill tone="warning">
                        {i.extraDiscount.type === 'pct' ? `−${i.extraDiscount.value}%` : `−${fmt(i.extraDiscount.value)}`} esp.
                      </Pill>
                    )}
                  </div>
                )}
              </div>
              <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                {fmt(effP * i.qty)}
              </span>
            </div>
          )
        })}
        {savings > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: 'var(--success-fg)', fontWeight: 600 }}>
            <span>Descuentos aplicados</span>
            <span>−{fmt(savings)}</span>
          </div>
        )}
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span style={{ fontSize: 15, fontWeight: 600 }}>{iva > 0 ? `Total, con ${fmt(iva)} de IVA` : 'Total'}</span>
          <span className="k-num" style={{ fontSize: 28 }}>{fmt(total)}</span>
        </div>
      </Card>

      {/* Actions */}
      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>

        <MandarPDF archivo={pdfFile} telefono={prospectPhone} mensaje={waMessage} onReintentar={pdfFallo ? onReintentarPDF : undefined}
          onTelefono={tel => { if (prospectId) supabase?.from('prospects').update({ phone: tel }).eq('id', prospectId).then(() => {}) }} />

        {/* Email */}
        {!CORREO_LISTO ? null : emailStep === 'sent' ? (
          <div style={{
            width: '100%', padding: '12px 14px', borderRadius: 'var(--r-md)', fontSize: 15,
            background: 'var(--success-bg)', color: 'var(--success-fg)',
            display: 'flex', alignItems: 'center', gap: 8,
          }}>
            <Icon name="check" size={18} />
            <span>Correo enviado a <b>{emailTo}</b></span>
          </div>
        ) : emailStep === 'input' || emailStep === 'sending' || emailStep === 'error' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="email"
                className="k-input"
                value={emailTo}
                onChange={e => { setEmailTo(e.target.value); setEmailError('') }}
                placeholder="correo@cliente.com"
                autoFocus
                style={{ flex: 1, minWidth: 0, ...(emailError && { boxShadow: 'inset 0 0 0 2px var(--coral)' }) }}
              />
              <Button icon="mail" loading={emailStep === 'sending'} onClick={handleSendEmail}>
                {emailStep === 'sending' ? 'Enviando…' : 'Enviar'}
              </Button>
            </div>
            {emailError && (
              <div style={{ fontSize: 13, color: 'var(--coral-fg)', paddingLeft: 4 }}>{emailError}</div>
            )}
          </div>
        ) : (
          <Button variant="outline" block icon="mail" onClick={() => setEmailStep('input')}>
            Enviar por correo
          </Button>
        )}

        {pdfFile && (
          <Button variant="outline" block icon="download" onClick={handleDownload}>
            Descargar PDF
          </Button>
        )}

        {siguiente
          ? <Button size="lg" block onClick={onSiguiente}>Siguiente: {siguiente.nombre}</Button>
          : <Button variant="soft" block onClick={onClose}>Listo, seguir</Button>}
      </div>
    </div>
  )
}

// ── QtyInput: allows free typing; commits on blur ─────────────────
function QtyInput({ qty, onChange, style }) {
  const [raw, setRaw] = useState(String(qty))
  const prev = useRef(qty)
  // Sync if qty changes from outside (+ / − buttons)
  useEffect(() => {
    if (qty !== prev.current) { prev.current = qty; setRaw(String(qty)) }
  }, [qty])

  function handleChange(e) {
    setRaw(e.target.value)
    const n = parseInt(e.target.value, 10)
    if (!isNaN(n) && n >= 1) { prev.current = n; onChange(n) }
  }

  function handleBlur() {
    const n = parseInt(raw, 10)
    if (isNaN(n) || n < 1) setRaw(String(qty)) // revert to last valid value
  }

  return (
    <input
      type="number" min="1"
      value={raw}
      onChange={handleChange}
      onBlur={handleBlur}
      style={style}
    />
  )
}

// ── Payment options ───────────────────────────────────────────────
const PAYMENT_OPTIONS = [
  'Efectivo',
  'Transferencia',
  'Tarjeta / terminal',
  '3 MSI',
  '6 MSI',
  '50% anticipo / 50% contra entrega',
  'Otro',
]
const CON_TARJETA = new Set(['Tarjeta / terminal', '3 MSI', '6 MSI'])
const IVA = 0.16
const centavos = n => Math.round(n * 100) / 100

// ── Main ──────────────────────────────────────────────────────────
/** venta: lo que se captura ya se vendió; se guarda como aprobado y cuenta para la meta. */
export default function QuoteModal({ onClose, onGenerated, venta = false, visitId = null, initialProspectId = null, initialProspectName = '', initialContactName = '', initialPhone = '', siguiente = null, onSiguiente }) {
  const { user, profile } = useAuth()
  const { products: allProducts } = useProducts()
  const isOnline = useOnlineStatus()
  const { addToast } = useToast()

  const [step, setStep]               = useState('form')
  const [search, setSearch]           = useState('')
  const [cat, setCat]                 = useState('Todos')
  const [items, setItems]             = useState([])
  const [prospectName, setProspectName]   = useState(initialProspectName)
  const [prospectId, setProspectId]       = useState(initialProspectId)
  const [prospectEmail, setProspectEmail] = useState('')
  // Abierto de entrada: los negocios de la ruta a la vista
  const [showProspects, setShowProspects] = useState(!initialProspectName)
  const [prospects, setProspects]         = useState([])
  const [submitting, setSubmitting]       = useState(false)
  const [serverError, setServerError]     = useState('')
  const [pdfFile, setPdfFile]             = useState(null)   // { blob, name }
  const [pdfFallo, setPdfFallo]           = useState(false)
  const [enCola, setEnCola]               = useState(false)  // quedó en el teléfono, sin señal
  const [previa, setPrevia]               = useState(null)   // cotización por cerrar o venta de hoy
  const numeroRef = useRef(null)
  const partidaIds = useRef({})
  const [specialPriceEditing, setSpecialPriceEditing] = useState(null)
  const [specialPriceInput, setSpecialPriceInput]     = useState('')
  const [showSchoolPkg, setShowSchoolPkg]             = useState(false)
  const [extraDiscEditing, setExtraDiscEditing]       = useState(null)  // item.id
  const [extraDiscType, setExtraDiscType]             = useState('pct') // 'pct' | 'mxn'
  const [extraDiscInput, setExtraDiscInput]           = useState('')
  const [nameEditing, setNameEditing]   = useState(null)
  const [nameEditData, setNameEditData] = useState({ name: '', sku: '' })
  // Extra quote fields
  const [contactName, setContactName]     = useState(initialContactName)
  const [paymentSel, setPaymentSel]       = useState('Efectivo')
  const [conIva, setConIva]               = useState(false)       // solo con tarjeta o terminal
  const [negocio, setNegocio]             = useState(null)        // puerta de la ruta elegida como cliente
  const [quoteId]                         = useState(() => crypto.randomUUID())
  const [paymentOther, setPaymentOther]   = useState('')          // free text when "Otro"
  const paymentTerms = paymentSel === 'Otro' ? paymentOther : paymentSel
  const [deliveryTime, setDeliveryTime]   = useState('7 días hábiles')

  // Antes de anotar una venta: si ya se cotizó o ya se anotó, que no se cuente dos veces
  useEffect(() => {
    if (!venta || !prospectId || !supabase) return
    let vigente = true
    supabase.from('quotes')
      .select('id, total, status, approved_at, items:quote_items ( product_name, quantity )')
      .eq('prospect_id', prospectId).in('status', ['sent', 'approved'])
      .order('created_at', { ascending: false }).limit(10)
      .then(({ data }) => {
        if (!vigente || !data) return
        const hoy = new Date(dayStartISO())
        setPrevia(data.find(q => q.status === 'approved' && new Date(q.approved_at) >= hoy)
          || data.find(q => q.status === 'sent') || null)
      })
    return () => { vigente = false }
  }, [venta, prospectId])

  async function cerrarPrevia() {
    setSubmitting(true); setServerError('')
    try {
      const { error } = await conLimite(
        supabase.from('quotes').update({ status: 'approved' }).eq('id', previa.id), 12000)
      if (error) throw error
      addToast({ message: `¡Venta cerrada por ${fmt(Number(previa.total))}!`, kind: 'success' })
      onGenerated?.(prospectName, previa.total)
      onClose()
    } catch {
      setServerError('No se pudo cerrar la venta. Revisa tu señal e intenta otra vez.')
      setSubmitting(false)
    }
  }

  // Load seller's prospects — con caché offline
  useEffect(() => {
    const CACHE_KEY = `kiuvo_prospects_${user.id}`

    // Mostrar caché inmediatamente
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
      if (cached?.length) setProspects(cached)
    } catch {}

    // Intentar Supabase; si falla (sin red) se queda con el caché
    if (!supabase) return
    supabase
      .from('prospects')
      .select('id, name, email, contact, notes, phone')
      .eq('owner_id', user.id)
      .is('archived_at', null)
      .order('name')
      .then(({ data, error }) => {
        if (data && !error) {
          setProspects(data)
          try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)) } catch {}
        }
        // Si hay error (offline), el caché ya fue cargado arriba
      })
  }, [user.id])

  // Categorías derivadas del catálogo
  const cats = useMemo(() =>
    ['Todos', ...Array.from(new Set(allProducts.map(p => p.category))).sort()],
    [allProducts]
  )

  // Filtered catalog
  const catalog = useMemo(() => allProducts.filter(p => {
    const matchCat  = cat === 'Todos' || p.category === cat
    const matchText = p.name.toLowerCase().includes(search.toLowerCase()) ||
                      p.sku.toLowerCase().includes(search.toLowerCase())
    return matchCat && matchText
  }), [allProducts, search, cat])

  const addItem = product => {
    setItems(prev => {
      const exists = prev.find(i => i.id === product.id)
      if (exists) {
        const newQty = exists.qty + 1
        const disc = computeDiscount(product, newQty)
        return prev.map(i => i.id === product.id ? { ...i, qty: newQty, discountPct: disc } : i)
      }
      const disc = computeDiscount(product, 1)
      return [...prev, { ...product, qty: 1, discountPct: disc, specialPrice: null, extraDiscount: null }]
    })
  }
  const setQty = (id, qty) => {
    // − button at qty=1 → remove. Typing 0 or empty → handled by QtyInput (reverts on blur)
    if (qty < 1) { removeItem(id); return }
    setItems(prev => prev.map(i => {
      if (i.id !== id) return i
      // El paquete escolar ya trae su propio descuento
      const disc = i._school ? i.discountPct : computeDiscount(i, qty)
      return { ...i, qty, discountPct: disc }
    }))
  }
  const removeItem = id => setItems(prev => prev.filter(i => i.id !== id))

  function openNameEdit(item) {
    setNameEditing(item.id)
    setNameEditData({ name: item.name, sku: item.sku || '' })
  }
  function confirmNameEdit(id) {
    setItems(prev => prev.map(i => {
      if (i.id !== id) return i
      const trimmed = nameEditData.name.trim()
      return trimmed ? { ...i, name: trimmed, sku: nameEditData.sku.trim() } : i
    }))
    setNameEditing(null)
  }

  function openSpecialPrice(item) {
    setSpecialPriceEditing(item.id)
    // Sin el descuento adicional: ese se aplica después, sobre este precio
    setSpecialPriceInput(String(centavos(effectivePrice({ ...item, extraDiscount: null }))))
  }
  function confirmSpecialPrice(id) {
    const val = parseFloat(specialPriceInput)
    if (!isNaN(val) && val > 0) {
      setItems(prev => prev.map(i => i.id === id ? { ...i, specialPrice: val } : i))
    }
    setSpecialPriceEditing(null)
  }
  function removeSpecialPrice(id) {
    setItems(prev => prev.map(i => i.id === id ? { ...i, specialPrice: null } : i))
  }

  function openExtraDisc(item) {
    setExtraDiscEditing(item.id)
    setExtraDiscType(item.extraDiscount?.type ?? 'pct')
    setExtraDiscInput(item.extraDiscount?.value != null ? String(item.extraDiscount.value) : '')
  }
  function confirmExtraDisc(id) {
    const escrito = parseFloat(extraDiscInput)
    const val = extraDiscType === 'pct' ? Math.min(escrito, 100) : escrito
    if (!isNaN(val) && val > 0) {
      setItems(prev => prev.map(i => i.id === id
        ? { ...i, extraDiscount: { type: extraDiscType, value: val } }
        : i
      ))
    }
    setExtraDiscEditing(null)
  }
  function removeExtraDisc(id) {
    setItems(prev => prev.map(i => i.id === id ? { ...i, extraDiscount: null } : i))
  }

  const subtotal   = centavos(items.reduce((s, i) => s + effectivePrice(i) * i.qty, 0))
  const iva        = conIva ? centavos(subtotal * IVA) : 0
  const total      = centavos(subtotal + iva)
  const savings    = items.reduce((s, i) => s + (i.price - effectivePrice(i)) * i.qty, 0)
  const hasExtraDisc = items.some(i => i.extraDiscount?.value > 0)
  const sinCliente = !prospectId && !prospectName.trim()
  const canSubmit  = items.length > 0 && !submitting

  function elegirPago(v) {
    setPaymentSel(v)
    if (CON_TARJETA.has(v)) setConIva(true)
    else if (v === 'Efectivo' || v === 'Transferencia') setConIva(false)
  }
  function elegirIva(on) {
    setConIva(on)
    if (on && (paymentSel === 'Efectivo' || paymentSel === 'Transferencia')) setPaymentSel('Tarjeta / terminal')
    if (!on && CON_TARJETA.has(paymentSel)) setPaymentSel('Efectivo')
  }

  async function prepararPDF() {
    setPdfFallo(false)
    try {
      const numero = numeroRef.current
      const blob = await pdf(
        <QuotePDFDoc
          quoteId={quoteId}
          quoteNumber={numero}
          prospectName={prospectName}
          contactName={contactName}
          sellerName={profile?.full_name}
          items={items.map(i => ({
            ...i,
            price:          i.specialPrice != null ? i.specialPrice : i.price,
            discountPct:    i.specialPrice != null ? 0 : i.discountPct,
            isSpecialPrice: i.specialPrice != null,
          }))}
          date={new Date()}
          paymentTerms={paymentTerms}
          conIva={conIva}
          deliveryTime={deliveryTime}
          logoUrl={await logo()}
        />
      ).toBlob()

      const limpio = (prospectName || 'cotizacion').replace(/[/\\:*?"<>|]/g, '').trim()
      const name = numero ? `${limpio} - ${numero}.pdf` : `${limpio}.pdf`
      setPdfFile({ blob, name })
      // En iPhone no se descarga solo: la pantalla de éxito ofrece el botón
      if (!isIOS()) saveFile(blob, name)

      // La copia de la oficina sube aparte; si falla, el PDF se rehace con lo guardado
      if (numero) {
        const ruta = `${user.id}/${quoteId}.pdf`
        const { error } = await supabase.storage.from('cotizaciones')
          .upload(ruta, blob, { contentType: 'application/pdf', upsert: true })
        if (!error) await supabase.from('quotes').update({ pdf_path: ruta }).eq('id', quoteId)
      }
    } catch (e) {
      console.error('PDF error:', e)
      setPdfFallo(true)
    }
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setServerError('')

    const ahora = new Date().toISOString()
    const cabecera = {
      id:             quoteId,
      prospect_id:    prospectId ?? null,
      seller_id:      user.id,
      status:         venta ? 'approved' : 'sent',
      total,
      iva,
      payment_method: paymentTerms || null,
      created_at:     ahora,
      ...(venta && { approved_at: ahora }),
    }
    const partidas = items.map(i => ({
      id:             (partidaIds.current[i.id] ||= crypto.randomUUID()),
      name:           i.name,
      sku:            i.sku  ?? null,
      unit:           i.unit ?? null,
      qty:            i.qty,
      price:          i.price,
      discountPct:    i.specialPrice != null ? -1 : (i.discountPct ?? 0),
      unitPrice:      effectivePrice(i),
      isSpecialPrice: i.specialPrice != null,
    }))

    let guardadaAqui = false
    try {
      if (!isOnline || !(await haySenal())) throw new Error('sin señal')
      const [clienteId, numero] = await conLimite((async () => {
        // Toda cotización lleva a alguien en el embudo: si no, nadie le da seguimiento
        const cliente = await resolverCliente({
          prospectId, visitId, nombre: prospectName, contacto: contactName,
          telefono: initialPhone, negocio, sellerId: user.id, nuevoId: quoteId,
        })
        return [cliente, await guardarCotizacion({ ...cabecera, prospect_id: cliente }, partidas)]
      })(), 12000)
      setProspectId(clienteId)
      numeroRef.current = numero
    } catch (e) {
      // Sin señal (o la visita aún no sube): se queda en el teléfono y la cola la manda
      try {
        if (!esFallaDeRed(e)) throw e
        const { id, ...resto } = cabecera
        enqueue({
          type: 'INSERT_QUOTE', table: 'quotes',
          payload: {
            tempId: id, ...resto,
            _sync: {
              visitId, negocio, phone: initialPhone || null, conIva, prospectName, contactName,
              sellerName: profile?.full_name || '', paymentTerms, deliveryTime, items: partidas,
            },
          },
        })
        guardadaAqui = true
      } catch (grave) {
        console.error('[cotización]', grave)
        setServerError(`No se pudo guardar: ${grave.message}`)
        setSubmitting(false)
        return
      }
    }

    setEnCola(guardadaAqui)
    setSubmitting(false)
    setStep('success')
    onGenerated?.(prospectName, total)
    prepararPDF()
  }

  // Filtered prospect dropdown
  const busca = prospectName.trim().toLowerCase()
  const puertas = initialProspectName ? [] : paradasGuardadas(user.id)
  const yaProspecto = new Set(puertas.map(p => p.prospect_id).filter(Boolean))
  const opciones = [
    ...puertas.map(p => ({
      key: p.id, name: p.nombre, sub: [p.calle, p.numero].filter(Boolean).join(' '), enRuta: true,
      prospectId: p.prospect_id || null, negocio: p, contact: p.contacto || '',
    })),
    ...prospects.filter(p => !yaProspecto.has(p.id)).map(p => ({
      key: p.id, name: p.name, sub: 'En tu embudo', prospectId: p.id, negocio: null, email: p.email,
      contact: p.contact || p.notes?.match(/^Contacto:\s*(.+?)(\n|$)/m)?.[1]?.trim() || '',
    })),
  ].filter(o => !busca || o.name.toLowerCase().includes(busca)).slice(0, 40)

  if (step === 'success') {
    return (
      <Sheet title={venta ? 'Venta' : 'Cotización'} onClose={onClose}>
        <SuccessView
          items={items}
          venta={venta}
          total={total}
          iva={iva}
          prospectId={prospectId}
          contactName={contactName}
          prospectName={prospectName}
          prospectEmail={prospectEmail}
          prospectPhone={initialPhone || negocio?.telefono || prospects.find(p => p.id === prospectId)?.phone || ''}
          sellerName={profile?.full_name}
          pdfFile={pdfFile}
          pdfFallo={pdfFallo}
          onReintentarPDF={prepararPDF}
          enCola={enCola}
          siguiente={siguiente}
          onSiguiente={onSiguiente}
          onClose={onClose}
        />
      </Sheet>
    )
  }

  const stepBtn = { width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--fg)' }
  const closeEditBtn = {
    width: 44, height: 44, borderRadius: '50%', flexShrink: 0,
    background: 'var(--bg-secondary)', color: 'var(--fg-secondary)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  }

  return (
    <>
      <Sheet
        full
        title={venta ? '¿Qué se vendió?' : 'Cotizar'}
        onClose={submitting ? () => {} : onClose}
        footer={
          <>
            {items.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <Segmented
                  size="lg" style={{ display: 'flex', marginBottom: 10 }}
                  options={[{ id: 'no', label: 'Efectivo, sin IVA' }, { id: 'si', label: 'Tarjeta, +16% IVA' }]}
                  value={conIva ? 'si' : 'no'} onChange={v => elegirIva(v === 'si')}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 14, color: 'var(--fg-secondary)' }}>
                    {conIva ? `${fmt(subtotal)} + ${fmt(iva)} de IVA` : `${items.length} producto${items.length !== 1 ? 's' : ''}`}
                  </span>
                  <span className="k-num" style={{ fontSize: 30 }}>{fmt(total)}</span>
                </div>
                {savings > 0 && (
                  <div style={{
                    marginTop: 6, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 5,
                    fontSize: 14, color: 'var(--success-fg)', fontWeight: 600,
                  }}>
                    <Icon name="discount" size={16} />
                    {hasExtraDisc ? 'Descuentos aplicados' : 'Ahorro por volumen'}: {fmt(savings)}
                  </div>
                )}
              </div>
            )}
            {serverError && (
              <div style={{
                marginBottom: 12, padding: '12px 14px', borderRadius: 'var(--r-md)',
                background: 'var(--coral-soft)', color: 'var(--coral-fg)', fontSize: 14,
              }}>
                {serverError}
              </div>
            )}
            {items.length > 0 && sinCliente && (
              <div style={{ fontSize: 14, color: 'var(--fg-secondary)', textAlign: 'center', marginBottom: 10 }}>Sin cliente no entra a tu embudo</div>
            )}
            <Button variant="accent" size="lg" block icon="file-invoice" loading={submitting} disabled={!canSubmit} onClick={handleSubmit}>
              {submitting ? 'Guardando…' : venta ? 'Registrar venta' : 'Generar cotización'}
            </Button>
          </>
        }
      >
        {/* Si viene de una visita o del embudo, el cliente ya se sabe */}
        {initialProspectName ? (
          <div style={{ fontSize: 15, color: 'var(--fg-secondary)', marginBottom: 16 }}>
            Para <b style={{ color: 'var(--fg)' }}>{prospectName}</b>
          </div>
        ) : (
          <>
        <Label>¿Para qué negocio?</Label>
        <div style={{ position: 'relative', marginBottom: 22 }}>
          <SearchInput
            value={prospectName}
            onChange={v => {
              setProspectName(v)
              setProspectId(null)
              setNegocio(null)
              setShowProspects(true)
            }}
            onFocus={() => setShowProspects(true)}
            placeholder="Busca o escribe el nombre"
          />
          {(prospectId || negocio) && (
            <span style={{
              position: 'absolute', right: 10, top: 10,
              width: 28, height: 28, borderRadius: '50%', background: 'var(--primary-bg)', color: 'var(--primary-fg)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none',
            }}>
              <Icon name="check" size={16} />
            </span>
          )}
          {showProspects && opciones.length > 0 && (
            <div style={{
              background: 'var(--surface)', borderRadius: 'var(--r-lg)', marginTop: 8,
              maxHeight: 260, overflowY: 'auto',
            }}>
              {opciones.map(o => (
                <button
                  key={o.key} type="button" className="k-row"
                  onClick={() => {
                    setProspectName(o.name)
                    setProspectId(o.prospectId)
                    setNegocio(o.negocio)
                    setProspectEmail(o.email ?? '')
                    if (o.contact) setContactName(o.contact)
                    setShowProspects(false)
                  }}
                >
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>{o.name}</span>
                    {o.sub && <span style={{ display: 'block', fontSize: 13, color: 'var(--fg-secondary)' }}>{o.sub}</span>}
                  </span>
                  {o.enRuta && <Pill tone="accent">En tu ruta</Pill>}
                </button>
              ))}
            </div>
          )}
        </div>
          </>
        )}

        {previa && items.length === 0 && (
          <Card style={{ marginBottom: 22, background: previa.status === 'sent' ? 'var(--surface)' : 'var(--warning-bg)' }}>
            <div style={{ fontSize: 16, fontWeight: 600 }}>
              {previa.status === 'sent' ? `¿Compró lo que le cotizaste? ${fmt(Number(previa.total))}` : `Hoy ya anotaste una venta de ${fmt(Number(previa.total))}`}
            </div>
            <div style={{ fontSize: 14, color: 'var(--fg-secondary)', margin: '4px 0 0', lineHeight: 1.4 }}>
              {(previa.items || []).map(i => `${i.quantity} × ${i.product_name}`).join(', ')}
            </div>
            {previa.status === 'sent'
              ? <>
                  <Button variant="accent" size="lg" block icon="star" loading={submitting} onClick={cerrarPrevia} style={{ margin: '14px 0 8px' }}>Sí, compró eso</Button>
                  <div style={{ fontSize: 14, color: 'var(--fg-secondary)', textAlign: 'center' }}>Si se llevó otra cosa, escógela aquí abajo</div>
                </>
              : <div style={{ fontSize: 14, marginTop: 8 }}>Sigue solo si es otra venta.</div>}
          </Card>
        )}

        {/* Items added */}
        {items.length > 0 && (
          <div style={{ marginBottom: 22 }}>
            <Label>{venta ? 'Vendido' : 'En la cotización'} ({items.length})</Label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map(item => {
                const disc = item.specialPrice != null ? 0 : (item.discountPct || 0)
                const effP = effectivePrice(item)
                const lineTotal = effP * item.qty
                return (
                <Card key={item.id} style={{ padding: 14 }}>
                  {/* Nombre */}
                  {nameEditing === item.id ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
                      <input
                        className="k-input"
                        value={nameEditData.name}
                        onChange={e => setNameEditData(d => ({ ...d, name: e.target.value }))}
                        onKeyDown={e => { if (e.key === 'Enter') confirmNameEdit(item.id) }}
                        autoFocus
                        placeholder="Nombre del producto"
                      />
                      <input
                        className="k-input"
                        value={nameEditData.sku}
                        onChange={e => setNameEditData(d => ({ ...d, sku: e.target.value }))}
                        onKeyDown={e => { if (e.key === 'Enter') confirmNameEdit(item.id) }}
                        placeholder="Descripción o SKU (opcional)"
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <Button onClick={() => confirmNameEdit(item.id)} style={{ flex: 1 }}>Listo</Button>
                        <Button variant="soft" onClick={() => setNameEditing(null)}>Cancelar</Button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <div style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.name}
                      </div>
                      <button onClick={() => openNameEdit(item)} aria-label="Editar nombre" title="Editar nombre"
                        style={{ flexShrink: 0, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--fg-secondary)' }}>
                        <Icon name="pencil" size={18} />
                      </button>
                      <button onClick={() => removeItem(item.id)} aria-label="Quitar producto" title="Quitar producto"
                        style={{ flexShrink: 0, width: 44, height: 44, borderRadius: '50%', background: 'var(--coral-soft)', color: 'var(--coral-fg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="trash" size={18} />
                      </button>
                    </div>
                  )}

                  {/* Etiquetas de precio */}
                  {(item.specialPrice != null || disc > 0 || item.extraDiscount?.value > 0) && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                      {item.specialPrice != null
                        ? <Pill tone="lilac">Precio esp.</Pill>
                        : disc > 0 ? <Pill tone="success">−{disc}%</Pill> : null}
                      {item.extraDiscount?.value > 0 && (
                        <Pill tone="warning">
                          {item.extraDiscount.type === 'pct' ? `−${item.extraDiscount.value}%` : `−${fmt(item.extraDiscount.value)}`} esp.
                        </Pill>
                      )}
                    </div>
                  )}

                  {/* Precio + cantidad */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="k-num" style={{ fontSize: 20 }}>{fmt(lineTotal)}</div>
                      <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 4, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                        {item.specialPrice != null ? (
                          <span style={{ color: 'var(--accent-2-fg)', fontWeight: 600 }}>{fmt(item.specialPrice)}/{item.unit}</span>
                        ) : disc > 0 ? (
                          <>
                            <span style={{ textDecoration: 'line-through', color: 'var(--fg-tertiary)' }}>{fmt(item.price)}</span>
                            <span style={{ color: 'var(--success-fg)', fontWeight: 600 }}>{fmt(effP)}</span>
                            <span>/{item.unit}</span>
                          </>
                        ) : (
                          <span>{fmt(item.price)}/{item.unit}</span>
                        )}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', background: 'var(--bg-secondary)', borderRadius: 'var(--r-full)', flexShrink: 0 }}>
                      <button aria-label="Menos" onClick={() => setQty(item.id, item.qty - 1)} style={stepBtn}>
                        <Icon name="minus" size={18} />
                      </button>
                      <QtyInput
                        qty={item.qty}
                        onChange={n => setQty(item.id, n)}
                        style={{ width: 48, textAlign: 'center', fontSize: 16, fontWeight: 600, color: 'var(--fg)', background: 'transparent', border: 'none', outline: 'none', fontFamily: 'inherit', padding: 0 }}
                      />
                      <button aria-label="Más" onClick={() => setQty(item.id, item.qty + 1)} style={stepBtn}>
                        <Icon name="plus" size={18} />
                      </button>
                    </div>
                  </div>

                  {/* Control de precio especial */}
                  {specialPriceEditing === item.id ? (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
                      <span style={{ fontSize: 16, fontWeight: 600, flexShrink: 0 }}>$</span>
                      <input
                        type="number" min="0" step="0.01" inputMode="decimal"
                        className="k-input"
                        value={specialPriceInput}
                        onChange={e => setSpecialPriceInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') confirmSpecialPrice(item.id) }}
                        autoFocus
                        placeholder="Precio especial…"
                        style={{ flex: 1, minWidth: 0 }}
                      />
                      <Button onClick={() => confirmSpecialPrice(item.id)}>Listo</Button>
                      <button aria-label="Cancelar" onClick={() => setSpecialPriceEditing(null)} style={closeEditBtn}>
                        <Icon name="x" size={18} />
                      </button>
                    </div>
                  ) : item.specialPrice != null ? (
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <Button variant="outline" size="sm" onClick={() => openSpecialPrice(item)} style={{ flex: 1, minHeight: 44, minWidth: 0, whiteSpace: 'normal' }}>
                        Precio especial · {fmt(item.specialPrice)}
                      </Button>
                      <Button variant="soft" size="sm" onClick={() => removeSpecialPrice(item.id)} style={{ minHeight: 44 }}>Quitar</Button>
                    </div>
                  ) : (
                    <Button variant="outline" size="sm" block onClick={() => openSpecialPrice(item)} style={{ marginTop: 12, minHeight: 44 }}>
                      $ Precio especial
                    </Button>
                  )}

                  {/* ── Descuento adicional (% o $) ── */}
                  {extraDiscEditing === item.id ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
                      <Segmented
                        size="lg"
                        options={[{ id: 'pct', label: '%' }, { id: 'mxn', label: '$' }]}
                        value={extraDiscType} onChange={setExtraDiscType}
                        style={{ flexShrink: 0 }}
                      />
                      <input
                        type="number" min="0" step="0.01" inputMode="decimal"
                        className="k-input"
                        value={extraDiscInput}
                        onChange={e => setExtraDiscInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') confirmExtraDisc(item.id) }}
                        autoFocus
                        placeholder={extraDiscType === 'pct' ? 'Ej. 10' : '$ por pieza'}
                        style={{ flex: '1 1 90px', minWidth: 0 }}
                      />
                      <Button onClick={() => confirmExtraDisc(item.id)}>Listo</Button>
                      <button aria-label="Cancelar" onClick={() => setExtraDiscEditing(null)} style={closeEditBtn}>
                        <Icon name="x" size={18} />
                      </button>
                    </div>
                  ) : item.extraDiscount?.value > 0 ? (
                    <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                      <Button variant="outline" size="sm" onClick={() => openExtraDisc(item)} style={{ flex: 1, minHeight: 44, minWidth: 0, whiteSpace: 'normal' }}>
                        Dto. adicional: {item.extraDiscount.type === 'pct' ? `−${item.extraDiscount.value}%` : `−${fmt(item.extraDiscount.value)}`} por pieza · Queda en {fmt(effectivePrice(item))}
                      </Button>
                      <Button variant="soft" size="sm" onClick={() => removeExtraDisc(item.id)} style={{ minHeight: 44 }}>Quitar</Button>
                    </div>
                  ) : (
                    <Button variant="outline" size="sm" block onClick={() => openExtraDisc(item)} style={{ marginTop: 8, minHeight: 44 }}>
                      % / $ Descuento por pieza
                    </Button>
                  )}
                </Card>
                )
              })}
            </div>
          </div>
        )}

        {/* Catalog */}
        <Label>{venta ? 'Toca lo que se llevó' : 'Toca lo que quiere'}</Label>
        <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre o SKU…" style={{ marginBottom: 10 }} />
        <Segmented
          size="lg" surface
          options={cats.map(c => ({ id: c, label: c }))}
          value={cat} onChange={setCat}
          style={{ display: 'flex', marginBottom: 12 }}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {catalog.length === 0 ? (
            <Empty icon="package">Sin resultados</Empty>
          ) : catalog.map(p => {
            const inCart = items.find(i => i.id === p.id)
            return (
              <button
                key={p.id} onClick={() => addItem(p)}
                className="k-card"
                style={{
                  display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', minHeight: 64,
                  textAlign: 'left', width: '100%',
                  boxShadow: inCart ? 'inset 0 0 0 2px var(--fg)' : 'none',
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.name}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--fg-tertiary)', marginTop: 2 }}>{p.sku} · {p.category}</div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="k-num" style={{ fontSize: 16 }}>{fmt(p.price)}</div>
                  <div style={{ fontSize: 13, color: 'var(--fg-tertiary)', marginTop: 3 }}>/{p.unit}</div>
                </div>
                <span style={{
                  width: 36, height: 36, borderRadius: '50%', flexShrink: 0,
                  background: inCart ? 'var(--primary-bg)' : 'var(--bg-secondary)',
                  color: inCart ? 'var(--primary-fg)' : 'var(--fg-secondary)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <Icon name={inCart ? 'check' : 'plus'} size={18} />
                </span>
              </button>
            )
          })}
        </div>

        {/* Extra quote fields */}
        <Label style={{ marginTop: 26 }}>Pago y entrega</Label>
        <div style={{ marginBottom: 6 }}>
          <Field label="Nombre del encargado">
            <input
              className="k-input"
              value={contactName}
              onChange={e => setContactName(e.target.value)}
              placeholder="Ej. Juan Pérez"
            />
          </Field>

          <Field label="Forma de pago">
            <select
              className="k-input"
              value={paymentSel}
              onChange={e => elegirPago(e.target.value)}
            >
              {PAYMENT_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
            {paymentSel === 'Otro' && (
              <input
                className="k-input"
                value={paymentOther}
                onChange={e => setPaymentOther(e.target.value)}
                placeholder="Especificar forma de pago…"
                autoFocus
              />
            )}
          </Field>

          <Field label="Tiempo de entrega">
            <input
              className="k-input"
              value={deliveryTime}
              onChange={e => setDeliveryTime(e.target.value)}
              placeholder="7 días hábiles"
            />
          </Field>
        </div>

        {/* Paquete escolar */}
        <button
          onClick={() => setShowSchoolPkg(true)}
          className="k-card k-card--lilac"
          style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 12, minHeight: 72, marginBottom: 22 }}
        >
          <span className="k-iconbtn k-iconbtn--ink" aria-hidden="true">
            <Icon name="school" size={22} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 600 }}>Paquete escolar de credenciales</div>
            <div style={{ fontSize: 13, marginTop: 2, opacity: 0.8 }}>
              Captura los alumnos y calcula todo automático
            </div>
          </div>
          <Icon name="chevron-right" size={20} />
        </button>
      </Sheet>

      {showSchoolPkg && (
        <SchoolPackageModal
          onClose={() => setShowSchoolPkg(false)}
          onAdd={newItems => setItems(prev => [...prev, ...newItems])}
        />
      )}
    </>
  )
}
