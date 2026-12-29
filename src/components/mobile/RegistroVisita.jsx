import React, { useState, useEffect, useRef, Suspense, lazy } from 'react'
import { Sheet, Button, Chip, Pill, Label } from '../ui'
import { GpsTile, PhotoTile, ResultView } from './CheckInModal'
import { useAuth } from '../../contexts/AuthContext'
import { supabase, isSupabaseConfigured } from '../../lib/supabase'
import { getPosition, distanceM, fmtDistance } from '../../lib/geo'
import { pickPhoto, compressImage } from '../../lib/photo'
import { sendVisita, queueVisita, esFallaDeRed, conLimite, haySenal } from '../../lib/checkin'
import { getQueue } from '../../lib/offlineQueue'
import { localDateStr, addDays, relativeDay } from '../../lib/dates'
import { siguientePaso, telefono10 } from '../../lib/siguiente'
import { RESULTADOS, RESULTADO_POR_ID, MOTIVOS, ABRE } from '../../lib/resultados'

const QuoteModal = lazy(() => import('./QuoteModal'))

const NEAR_M = 200
const CUANDO = [
  { label: 'Hoy', days: 0 }, { label: 'Mañana', days: 1 },
  { label: 'En 3 días', days: 3 }, { label: 'En 1 semana', days: 7 },
]
const HORAS = [['10:00', '10 am'], ['12:00', '12 pm'], ['16:00', '4 pm'], ['18:00', '6 pm']]

// Fecha propuesta, para no pedir un toque que casi siempre es el mismo
const DIAS = { volver: 1, no_estaba: 1, cotizacion: 3 }

const BOTON = { venta: 'Guardar y anotar la venta', cotizacion: 'Guardar y cotizar', cita: 'Agendar cita' }

const comoLlegar = l => l.lat == null ? null
  : `https://www.google.com/maps/dir/?api=1&destination=${l.lat},${l.lng}&travelmode=walking&dir_action=navigate`

// La ficha del negocio en Google Maps: si sigue abierto, sus fotos y su horario
const verEnGoogle = (l, nombre) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(
  [nombre, [l.calle, l.numero].filter(Boolean).join(' '), l.colonia, 'Aguascalientes'].filter(Boolean).join(', '))

// Lo capturado en una puerta se queda aunque se cierre la hoja sin guardar
// (un jalón de más, una llamada): al volver a abrirla sigue donde iba.
const borradores = new Map()
const DURA_MS = 3 * 60 * 60 * 1000
const claveDe = l => l.id || l.business_id || l.prospect_id || (l.nuevo ? 'nuevo' : l.nombre)
function borradorDe(lugar) {
  if (lugar.visit_id || lugar.otra) return null
  const b = borradores.get(claveDe(lugar))
  if (b && Date.now() - b.hora0 < DURA_MS) return b
  borradores.delete(claveDe(lugar))
  return null
}

/**
 * Registro de visita + cotización o venta, en una sola secuencia.
 * `lugar` puede ser una parada de la ruta, un prospecto, un negocio del
 * directorio o uno nuevo (solo nombre).
 */
export default function RegistroVisita({ lugar: inicial, siguiente, onCerrar, onRegistrada, onSiguiente }) {
  const [lugar, setLugar] = useState(inicial)
  const [cotiza, setCotiza] = useState(null)

  if (cotiza) {
    return (
      <Suspense fallback={null}>
        <QuoteModal
          venta={cotiza.venta}
          visitId={cotiza.visitId}
          initialProspectId={cotiza.prospectId}
          initialProspectName={lugar.nombre}
          initialContactName={cotiza.contacto}
          initialPhone={cotiza.telefono}
          onClose={onCerrar}
          siguiente={siguiente}
          onSiguiente={onSiguiente}
        />
      </Suspense>
    )
  }
  return (
    <Formulario
      key={lugar.otra ? 'otra' : 'primera'}
      lugar={lugar} siguiente={siguiente}
      onCerrar={onCerrar} onRegistrada={onRegistrada} onSiguiente={onSiguiente}
      onCotizar={setCotiza}
      onNombre={nombre => setLugar(l => ({ ...l, nombre }))}
      onEsEste={n => setLugar(l => ({ ...n, id: n.stop_id || null, miPos: l.miPos }))}
      onOtraVisita={() => setLugar(l => ({
        ...l, otra: true, id: null, visit_id: null, outcome: null, notas: null, loss_reason: null,
      }))}
    />
  )
}

function Formulario({ lugar, siguiente, onCerrar, onRegistrada, onSiguiente, onCotizar, onOtraVisita, onNombre, onEsEste }) {
  const { user } = useAuth()
  // Fijo al abrir: al guardar, la parada ya trae visita y no debe volverse
  // "corrección" con la hoja abierta.
  const [corrige] = useState(!!lugar.visit_id)
  const [previo] = useState(() => borradorDe(lugar))
  const [visitId] = useState(() => lugar.visit_id || previo?.visitId || crypto.randomUUID())
  const [negocioId] = useState(() => previo?.negocioId || crypto.randomUUID())

  const [editando, setEditando] = useState(!corrige)
  const [gpsLeido, setGpsLeido] = useState({ status: 'loading' })
  const [photo,    setPhoto]    = useState(null)
  const [outcome,  setOutcome]  = useState(previo?.outcome || lugar.outcome || null)
  const [motivo,   setMotivo]   = useState(previo?.motivo || lugar.loss_reason || null)
  const [fecha,    setFecha]    = useState(previo?.fecha || '')
  const [hora,     setHora]     = useState(previo?.hora || '')
  const [contacto, setContacto] = useState(previo?.contacto ?? (lugar.contacto || ''))
  const [telefono, setTelefono] = useState(previo?.telefono ?? (lugar.telefono || ''))
  const [nota,     setNota]     = useState(previo?.nota ?? (lugar.notas || ''))
  const [enviando, setEnviando] = useState(false)
  const [error,    setError]    = useState('')
  const [result,   setResult]   = useState(null)
  const [abre,     setAbre]     = useState(previo?.abre || null)
  // El local cambió de negocio: null = no; texto = cómo se llama ahora
  const [otro, setOtro] = useState(previo?.otro ?? null)
  const puedeCambiar = !!lugar.business_id && !lugar.prospect_id && !lugar.nuevo && !corrige
  const nombre = otro?.trim() || lugar.nombre
  function esOtro() {
    setOtro('')
    // Teléfono y contacto eran del negocio anterior
    setTelefono(''); setContacto('')
    if (abre === 'no_existe') { setAbre(null); setOutcome(null) }
  }
  function noEsOtro() { setOtro(null); setTelefono(lugar.telefono || ''); setContacto(lugar.contacto || '') }
  const urlRef = useRef(null)
  const llegadaRef = useRef(previo?.llegada || null)   // la primera foto marca la llegada: de ahí sale el tiempo de ruta
  const detalleRef = useRef(null)
  const lecturaRef = useRef(null)   // lectura del GPS en curso
  const posRef = useRef(null)       // la más reciente

  // aMedias: ya hay una posición en pantalla; se cambia solo si llega una mejor
  function ubicar({ aMedias = false } = {}) {
    if (!aMedias) setGpsLeido({ status: 'loading' })
    lecturaRef.current = getPosition(aMedias ? { settleMs: 4000 } : undefined)
      .then(pos => { posRef.current = pos; setGpsLeido({ status: 'ok', ...pos }) })
      .catch(err => { if (!aMedias) setGpsLeido({ status: err.code === 1 ? 'denied' : 'error' }) })
  }
  useEffect(() => { if (!corrige) ubicar() }, [corrige])
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current) }, [])

  // La foto del borrador vuelve a mostrarse
  useEffect(() => {
    if (!previo?.blob) return
    urlRef.current = URL.createObjectURL(previo.blob)
    setPhoto({ blob: previo.blob, url: urlRef.current })
  }, [previo])
  // Se guarda el avance a cada cambio; se borra al registrar
  const guardadaRef = useRef(false)

  // Negocio que no venía en la ruta: el nombre se escribe aquí mismo. Si ya
  // está en el directorio se ofrece, para no darlo de alta dos veces.
  const [parecidos, setParecidos] = useState([])
  useEffect(() => { if (lugar.nuevo && previo?.nombre) onNombre(previo.nombre) }, [])
  const nombreQ = lugar.nuevo ? lugar.nombre.trim() : ''
  const lat = gpsLeido.lat, lng = gpsLeido.lng
  useEffect(() => {
    if (nombreQ.length < 3 || lat == null || !supabase) { setParecidos([]); return }
    let vigente = true
    const t = setTimeout(() => {
      supabase.rpc('negocios_cerca', { p_lat: lat, p_lng: lng, p_texto: nombreQ })
        .then(({ data }) => { if (vigente) setParecidos((data || []).slice(0, 3)) })
    }, 400)
    return () => { vigente = false; clearTimeout(t) }
  }, [nombreQ, lat, lng])
  useEffect(() => {
    if (corrige || lugar.otra || guardadaRef.current) return
    if (!photo && !outcome && !nota.trim() && otro == null && !(lugar.nuevo && lugar.nombre.trim())) {
      if (!previo?.blob) borradores.delete(claveDe(lugar))   // canceló el cambio de nombre: no queda nada que guardar
      return
    }
    borradores.set(claveDe(lugar), {
      hora0: previo?.hora0 || Date.now(), visitId, negocioId, nombre: lugar.nuevo ? lugar.nombre : null, blob: photo?.blob || previo?.blob || null,
      llegada: llegadaRef.current, outcome, motivo, fecha, hora, contacto, telefono, nota, abre, otro,
    })
  }, [photo, outcome, motivo, fecha, hora, contacto, telefono, nota, abre, otro, lugar.nombre])

  // Mientras afina la lectura propia sirve la que ya traía la pantalla anterior
  const gps = gpsLeido.status !== 'ok' && lugar.miPos
    ? { status: 'ok', lat: lugar.miPos.lat, lng: lugar.miPos.lng, accuracy: lugar.miPos.precision || 0 }
    : gpsLeido
  const here = gps.status === 'ok' ? gps : null
  const dist = here && lugar.lat != null
    ? distanceM(here, { lat: Number(lugar.lat), lng: Number(lugar.lng) }) : null

  async function tomarFoto() {
    const file = await pickPhoto()
    if (!file) return
    llegadaRef.current ||= new Date().toISOString()
    // La hoja pudo abrirse lejos: la ubicación que cuenta es la de la puerta
    ubicar({ aMedias: gps.status === 'ok' })
    const blob = await compressImage(file)
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    urlRef.current = URL.createObjectURL(blob)
    setPhoto({ blob, url: urlRef.current })
  }

  function elegir(id) {
    setOutcome(id)
    // Al corregir una nota o un teléfono, la fecha ya acordada se respeta
    if (corrige && id === lugar.outcome && lugar.next_at) {
      const antes = new Date(lugar.next_at)
      setFecha(localDateStr(antes))
      if (id === 'cita') setHora(antes.toTimeString().slice(0, 5))
      return
    }
    setFecha(DIAS[id] != null ? localDateStr(addDays(DIAS[id])) : '')
    setTimeout(() => detalleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }

  const llevaFecha  = outcome === 'cita' || DIAS[outcome] != null
  const pideDatos   = outcome && outcome !== 'no_interesa' && outcome !== 'cerrado'
  const abreCotizar = outcome === 'cotizacion' || outcome === 'venta'

  const falta = []
  if (lugar.nuevo && lugar.nombre.trim().length < 2) falta.push('escribe el nombre')
  if (otro != null && otro.trim().length < 2) falta.push('escribe el nombre nuevo')
  if (!corrige && !photo) falta.push('toma la foto')
  if (!outcome) falta.push('elige qué sigue')
  if (outcome === 'no_interesa' && !motivo) falta.push('indica el motivo')
  if (outcome === 'cerrado' && !abre) falta.push('di cuándo abre')
  if (llevaFecha && !fecha) falta.push('elige el día')
  if (outcome === 'cita' && !hora) falta.push('elige la hora')
  if (!corrige && gps.status === 'loading') falta.push('espera la ubicación')
  const listo = falta.length === 0 && !enviando

  async function guardar() {
    if (!listo) return
    setEnviando(true); setError('')
    if (!corrige && lecturaRef.current) await conLimite(lecturaRef.current, 3000).catch(() => {})
    const aqui = posRef.current || here
    const payload = {
      stop_id:     lugar.id || null,
      prospect_id: lugar.prospect_id || null,
      business_id: lugar.business_id || null,
      nombre:      (lugar.nombre || '').trim(),
      nombre_nuevo: otro?.trim() || null,
      negocio_id:  negocioId,
      visit_id:    visitId,
      outcome,
      loss_reason: outcome === 'no_interesa' ? motivo : null,
      abre:        outcome === 'cerrado' ? abre : null,
      notes:       nota.trim() || null,
      date:        llevaFecha ? fecha : null,
      time:        outcome === 'cita' ? hora : null,
      contact:     pideDatos ? contacto.trim() || null : null,
      phone:       pideDatos ? telefono.trim() || null : null,
      lat:         aqui?.lat ?? null,
      lng:         aqui?.lng ?? null,
      accuracy_m:  aqui?.accuracy ?? null,
      arrived_at:  llegadaRef.current,
      created_at:  new Date().toISOString(),
    }
    const envio = { payload, sellerId: user.id, photoBlob: photo?.blob ?? null }

    let res
    try {
      // Si la visita original sigue en el teléfono, la corrección se forma detrás de ella
      const enFila = getQueue().some(i => i.type === 'PARADA' && i.payload.payload.visit_id === visitId)
      if (enFila || !isSupabaseConfigured || !(await haySenal())) throw new Error('sin señal')
      res = { offline: false, ...(await conLimite(sendVisita(envio), 10000)) }
    } catch (e) {
      if (!esFallaDeRed(e)) {
        setError(e.message || 'No se pudo guardar')
        setEnviando(false)
        return
      }
      try { await queueVisita(envio) }
      catch (grave) { setError(grave.message); setEnviando(false); return }
      const d = aqui && lugar.lat != null ? distanceM(aqui, { lat: Number(lugar.lat), lng: Number(lugar.lng) }) : null
      res = {
        offline: true, distance_m: d,
        verification: !aqui ? 'no_gps' : d == null ? 'no_reference'
          : d > NEAR_M + (aqui.accuracy || 0) ? 'far' : 'verified',
      }
    }
    guardadaRef.current = true
    borradores.delete(claveDe(lugar))
    onRegistrada?.(res.stop_id || lugar.id || null, {
      status: 'hecha', outcome, notas: payload.notes, loss_reason: payload.loss_reason,
      visit_id: res.visit_id || visitId,
      photo_path: res.photo_path || lugar.photo_path || null,
      prospect_id: res.prospect_id || lugar.prospect_id || null,
      contacto: contacto.trim(), telefono: telefono.trim() || (otro ? null : lugar.telefono),
      ...(otro && { nombre, giro: null }),
    })
    if (otro) onNombre(nombre)
    setEnviando(false)
    if (abreCotizar && !corrige) { irACotizar(res.prospect_id || null, outcome === 'venta'); return }
    setResult(res)
  }

  function irACotizar(prospectId, venta) {
    onCotizar({ prospectId, venta, visitId, contacto: contacto.trim(), telefono: telefono.trim() })
  }

  if (result) {
    const r = RESULTADO_POR_ID[outcome]
    const dia = fecha && relativeDay(fecha).toLowerCase()
    const texto = outcome === 'cita' ? `Cita agendada: ${dia} a las ${hora}.`
      : outcome === 'no_interesa' ? 'Listo, no te lo volvemos a poner.'
      : outcome === 'cerrado' ? (abre === 'no_existe' ? 'Lo quitamos del directorio.' : 'Reservado: te aparece en otra ruta a la hora que abre.')
      : llevaFecha ? `Te lo recordamos: ${dia}.` : ''
    return (
      <Sheet title="Listo" onClose={onCerrar} footer={
        <Button block size="lg" onClick={siguiente ? onSiguiente : onCerrar}>
          {siguiente ? `Siguiente: ${siguiente.nombre}` : 'Continuar'}
        </Button>
      }>
        <ResultView result={corrige ? { offline: result.offline, titulo: 'Corrección guardada' } : result} isVisit={!corrige} prospect={{ name: nombre }} />
        <div style={{ textAlign: 'center', fontSize: 16, marginTop: 6 }}>
          {texto}
          {r.etapa && <><br /><span style={{ color: 'var(--fg-secondary)' }}>En tu embudo: {r.etapa}</span></>}
        </div>
      </Sheet>
    )
  }

  const direccion = [lugar.calle, lugar.numero].filter(Boolean).join(' ')
  const hecho = RESULTADO_POR_ID[lugar.outcome]
  const paso = siguientePaso(lugar)
  const mapa = comoLlegar(lugar)

  return (
    <Sheet full title={lugar.nuevo ? 'Negocio fuera de ruta' : lugar.orden ? `${lugar.orden}. ${nombre}` : nombre} onClose={onCerrar} footer={editando ? (
      <>
        {error && <div style={{ fontSize: 14, color: 'var(--coral-fg)', textAlign: 'center', marginBottom: 10 }}>{error}</div>}
        {falta.length > 0 && (
          <div style={{ fontSize: 14, color: 'var(--fg-secondary)', textAlign: 'center', marginBottom: 10 }}>
            Falta: {falta.join(' · ')}
          </div>
        )}
        <Button block size="lg" variant={abreCotizar ? 'accent' : 'primary'} loading={enviando} disabled={!listo} onClick={guardar}>
          {corrige ? 'Guardar corrección' : BOTON[outcome] || 'Guardar'}
        </Button>
      </>
    ) : null}>

      {lugar.nuevo && (
        <div style={{ marginBottom: 12 }}>
          <input
            className="k-input" autoFocus enterKeyHint="done" autoCapitalize="words"
            placeholder="Nombre del negocio" value={lugar.nombre}
            onChange={e => onNombre(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
            style={{ fontSize: 18, fontWeight: 600 }}
          />
          {parecidos.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 13, color: 'var(--fg-secondary)' }}>¿Es alguno de estos? Tócalo para no duplicarlo</div>
              {parecidos.map(n => (
                <button key={n.business_id} type="button" onClick={() => onEsEste(n)} className="k-card" style={{
                  display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', padding: '10px 12px', width: '100%',
                }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 15, fontWeight: 600 }}>{n.nombre}</span>
                    <span style={{ display: 'block', fontSize: 13, color: 'var(--fg-secondary)' }}>
                      {[n.calle, n.numero].filter(Boolean).join(' ') || 'Sin dirección'}
                    </span>
                  </span>
                  {n.distancia != null && <span style={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>{fmtDistance(n.distancia)}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div style={{ fontSize: 15, color: 'var(--fg-secondary)' }}>
        {[direccion, lugar.colonia].filter(Boolean).join(', ') || 'Se guarda con tu ubicación actual'}
      </div>
      {lugar.giro && otro == null && <div style={{ fontSize: 13, color: 'var(--fg-tertiary)', marginTop: 4 }}>{lugar.giro}</div>}
      {/^(51|101|251)/.test(lugar.tamano || '') && (
        <div style={{ marginTop: 10 }}><Pill tone="lilac" icon="building-store">Empresa grande · {lugar.tamano}</Pill></div>
      )}
      {paso && <div style={{ marginTop: 10 }}><Pill tone={paso.tone} icon={paso.icon}>{paso.texto}</Pill></div>}
      <div style={{ display: 'flex', gap: 8, margin: '12px 0 20px', flexWrap: 'wrap' }}>
        {mapa && (
          <Button variant="soft" size="sm" icon="navigation" onClick={() => window.open(mapa, '_blank', 'noopener')}>
            Cómo llegar{dist != null ? ` · ${fmtDistance(dist)}` : ''}
          </Button>
        )}
        {!lugar.nuevo && (
          <Button variant="soft" size="sm" icon="map-pin" onClick={() => window.open(verEnGoogle(lugar, nombre), '_blank', 'noopener')}>Ver en Google</Button>
        )}
        {puedeCambiar && otro == null && (
          <Button variant="soft" size="sm" icon="building-store" onClick={esOtro}>Ahora es otro negocio</Button>
        )}
        {lugar.telefono && otro == null && (
          <Button variant="soft" size="sm" icon="phone" onClick={() => { window.location.href = `tel:${lugar.telefono}` }}>Llamar</Button>
        )}
        {telefono10(lugar.telefono) && lugar.prospect_id && (
          <Button variant="soft" size="sm" icon="brand-whatsapp"
            onClick={() => window.open(`https://wa.me/52${telefono10(lugar.telefono)}`, '_blank')}>WhatsApp</Button>
        )}
      </div>

      {otro != null && (
        <div style={{ marginBottom: 20 }}>
          <Label>¿Cómo se llama ahora?</Label>
          <input className="k-input" autoFocus={!otro} enterKeyHint="done" autoCapitalize="words"
            placeholder="Nombre del negocio nuevo" value={otro} onChange={e => setOtro(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }} style={{ fontSize: 18, fontWeight: 600 }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
            <span style={{ flex: 1, fontSize: 13, color: 'var(--fg-secondary)' }}>Antes: {lugar.nombre}. Regístralo como cualquier puerta.</span>
            <Button variant="soft" size="sm" onClick={noEsOtro}>Cancelar</Button>
          </div>
        </div>
      )}

      {!editando ? (
        <>
          <Label>Ya registrado</Label>
          {hecho && <Pill tone={hecho.tone} icon={hecho.icon}>{hecho.label}{lugar.loss_reason ? ` · ${lugar.loss_reason}` : ''}</Pill>}
          {lugar.notas && <div style={{ fontSize: 15, marginTop: 12 }}>{lugar.notas}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 20 }}>
            {lugar.prospect_id && lugar.outcome !== 'no_interesa' && (
              <>
                <Button block variant="accent" icon="star" onClick={() => irACotizar(lugar.prospect_id, true)}>Anotar venta</Button>
                <Button block icon="file-invoice" onClick={() => irACotizar(lugar.prospect_id, false)}>Cotizar</Button>
              </>
            )}
            <Button block variant="soft" icon="rotate-clockwise" onClick={onOtraVisita}>Regresé: registrar otra visita</Button>
            <Button block variant="soft" icon="pencil" onClick={() => { setEditando(true); if (lugar.outcome) elegir(lugar.outcome) }}>Me equivoqué, corregir</Button>
          </div>
        </>
      ) : (
        <>
          {!corrige && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10, marginBottom: 22 }}>
              <PhotoTile photo={photo} onTake={tomarFoto} />
              <GpsTile gps={gps} selected={{ dist }} onRetry={ubicar} />
            </div>
          )}

          <Label>¿Qué sigue?</Label>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8, marginBottom: 22 }}>
            {RESULTADOS.map(r => (
              <Chip key={r.id} tall icon={r.icon} selected={outcome === r.id} onClick={() => elegir(r.id)}
                style={{ fontSize: 15, fontWeight: 600 }}>{r.accion}</Chip>
            ))}
          </div>

          <div ref={detalleRef} style={{ scrollMarginTop: 8 }}>
            {outcome === 'no_interesa' && (
              <>
                <Label>¿Por qué?</Label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 22 }}>
                  {MOTIVOS.map(m => <Chip key={m} selected={motivo === m} onClick={() => setMotivo(m)}>{m}</Chip>)}
                </div>
              </>
            )}

            {llevaFecha && (
              <>
                <Label>
                  {outcome === 'cita' ? '¿Cuándo es la cita?'
                    : outcome === 'cotizacion' ? '¿Cuándo le das seguimiento?' : '¿Cuándo vuelves?'}
                </Label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                  {CUANDO.map(c => {
                    const f = localDateStr(addDays(c.days))
                    return <Chip key={c.days} selected={fecha === f} onClick={() => setFecha(f)}>{c.label}</Chip>
                  })}
                  <input type="date" className="k-input" aria-label="Otro día" min={localDateStr()} value={fecha}
                    onChange={e => setFecha(e.target.value)} style={{ width: 'auto', flex: '1 1 150px' }} />
                </div>
                {outcome === 'cita' && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                    {HORAS.map(([h, t]) => <Chip key={h} selected={hora === h} onClick={() => setHora(h)}>{t}</Chip>)}
                    <input type="time" className="k-input" aria-label="Otra hora" value={hora}
                      onChange={e => setHora(e.target.value)} style={{ width: 'auto', flex: '1 1 130px' }} />
                  </div>
                )}
                <div style={{ height: 12 }} />
              </>
            )}

            {outcome === 'cerrado' && (
              <>
                <Label>¿Cuándo abre?</Label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 22 }}>
                  {ABRE.filter(a => otro == null || a.id !== 'no_existe').map(a => <Chip key={a.id} selected={abre === a.id} onClick={() => setAbre(a.id)}>{a.label}</Chip>)}
                </div>
                {abre === 'no_existe' && puedeCambiar && (
                  <div style={{ marginBottom: 22 }}>
                    <Button block variant="accent" icon="building-store" onClick={esOtro}>Hay otro negocio en ese local</Button>
                  </div>
                )}
              </>
            )}

            {pideDatos && (
              <>
                <Label>{outcome === 'cotizacion' ? '¿A quién se la mandas?' : outcome === 'no_estaba' ? '¿Por quién preguntas?' : '¿Con quién hablaste?'}</Label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 22 }}>
                  <input className="k-input" type="tel" inputMode="tel" value={telefono} onChange={e => setTelefono(e.target.value)}
                    placeholder={outcome === 'cotizacion' ? 'Su WhatsApp, para mandársela ya' : 'WhatsApp o teléfono'} />
                  <input className="k-input" value={contacto} onChange={e => setContacto(e.target.value)} placeholder="Nombre (opcional)" />
                </div>
              </>
            )}
          </div>

          {outcome && (
            <>
              <Label>Nota (opcional)</Label>
              <textarea className="k-input" rows={2} value={nota} onChange={e => setNota(e.target.value)} placeholder="¿Algo que recordar?" />
            </>
          )}
        </>
      )}

    </Sheet>
  )
}
