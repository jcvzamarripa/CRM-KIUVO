import React, { useState, useEffect, useRef } from 'react'
import { Sheet, Button, Chip, Pill, Label } from '../ui'
import { GpsTile, PhotoTile, ResultView } from './CheckInModal'
import { useAuth } from '../../contexts/AuthContext'
import { isSupabaseConfigured } from '../../lib/supabase'
import { getPosition, distanceM, fmtDistance } from '../../lib/geo'
import { pickPhoto, compressImage } from '../../lib/photo'
import { sendParada, queueParada, esFallaDeRed } from '../../lib/checkin'
import { localDateStr, addDays, relativeDay } from '../../lib/dates'
import { RESULTADOS, RESULTADO_POR_ID, MOTIVOS } from '../../lib/resultados'

const NEAR_M = 200

const CUANDO = [
  { label: 'Hoy',         days: 0 },
  { label: 'Mañana',      days: 1 },
  { label: 'En 3 días',   days: 3 },
  { label: 'En 1 semana', days: 7 },
]

const TURNOS = [
  { id: 'manana', label: 'Mañana' },
  { id: 'tarde',  label: 'Tarde' },
  { id: 'noche',  label: 'Noche' },
]

/** Todo lo que pasa en una puerta: foto, resultado y seguimiento. */
export default function RegistroParada({
  parada, miPos, siguiente, comoLlegar,
  onCerrar, onRegistrada, onCotizar, onSiguiente, onCorregirTurno,
}) {
  const { user } = useAuth()
  // Fijo al abrir: al registrar, la parada ya trae visita y no debe
  // convertirse en "corrección" con la hoja todavía abierta.
  const [corrige] = useState(!!parada.visit_id)

  const [editando, setEditando] = useState(!corrige)
  const [gpsLeido, setGpsLeido] = useState({ status: 'loading' })
  const [photo,    setPhoto]    = useState(null)
  const [outcome,  setOutcome]  = useState(parada.outcome || null)
  const [motivo,   setMotivo]   = useState(parada.loss_reason || null)
  const [fecha,    setFecha]    = useState('')
  const [hora,     setHora]     = useState('10:00')
  const [contacto, setContacto] = useState('')
  const [telefono, setTelefono] = useState(parada.telefono || '')
  const [nota,     setNota]     = useState(parada.notas || '')
  const [enviando, setEnviando] = useState(false)
  const [error,    setError]    = useState('')
  const [result,   setResult]   = useState(null)
  const [turnos,   setTurnos]   = useState([])
  const [avisoTurno, setAvisoTurno] = useState('')
  const urlRef = useRef(null)
  const [visitId] = useState(() => parada.visit_id || crypto.randomUUID())

  function ubicar() {
    setGpsLeido({ status: 'loading' })
    getPosition()
      .then(pos => setGpsLeido({ status: 'ok', ...pos }))
      .catch(err => setGpsLeido({ status: err.code === 1 ? 'denied' : 'error' }))
  }
  useEffect(() => { if (!corrige) ubicar() }, [corrige])
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current) }, [])

  // Mientras afina la lectura propia, sirve la del seguimiento de la ruta
  const gps = gpsLeido.status === 'ok' ? gpsLeido
    : miPos ? { status: 'ok', lat: miPos.lat, lng: miPos.lng, accuracy: miPos.precision || 0 }
    : gpsLeido
  const here = gps.status === 'ok' ? gps : null
  const dist = here && parada.lat != null
    ? distanceM(here, { lat: Number(parada.lat), lng: Number(parada.lng) }) : null

  async function tomarFoto() {
    const file = await pickPhoto()
    if (!file) return
    const blob = await compressImage(file)
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    urlRef.current = URL.createObjectURL(blob)
    setPhoto({ blob, url: urlRef.current })
  }

  const pideFecha   = outcome === 'cita' || outcome === 'volver'
  const dejaFecha   = pideFecha || outcome === 'no_estaba'
  const entraEmbudo = !!RESULTADO_POR_ID[outcome]?.etapa

  const falta = []
  if (!corrige && !photo) falta.push('toma la foto')
  if (!outcome) falta.push('marca cómo te fue')
  if (outcome === 'no_interesa' && !motivo) falta.push('indica el motivo')
  if (pideFecha && !fecha) falta.push(outcome === 'cita' ? 'fecha de la cita' : 'cuándo vuelves')
  if (outcome === 'cita' && !hora) falta.push('hora de la cita')
  if (!corrige && gps.status === 'loading') falta.push('espera la ubicación')
  const listo = falta.length === 0 && !enviando

  async function guardar() {
    if (!listo) return
    setEnviando(true); setError('')
    const payload = {
      stop_id:     parada.id,
      visit_id:    visitId,
      outcome,
      loss_reason: outcome === 'no_interesa' ? motivo : null,
      notes:       nota.trim() || null,
      date:        dejaFecha && fecha ? fecha : null,
      time:        outcome === 'cita' ? hora : null,
      contact:     entraEmbudo ? contacto.trim() || null : null,
      phone:       entraEmbudo ? telefono.trim() || null : null,
      lat:         here?.lat ?? null,
      lng:         here?.lng ?? null,
      accuracy_m:  here?.accuracy ?? null,
      created_at:  new Date().toISOString(),
    }
    const envio = { payload, sellerId: user.id, photoBlob: photo?.blob ?? null }
    const local = !here ? 'no_gps' : dist == null ? 'no_reference'
      : dist > NEAR_M + (here.accuracy || 0) ? 'far' : 'verified'

    let res
    try {
      if (!isSupabaseConfigured || !navigator.onLine) throw new Error('sin señal')
      res = { offline: false, ...(await sendParada(envio)) }
    } catch (e) {
      if (!esFallaDeRed(e)) {
        setError(e.message || 'No se pudo guardar')
        setEnviando(false)
        return
      }
      await queueParada(envio)
      res = { offline: true, verification: local, distance_m: dist }
    }
    setEnviando(false)
    setResult(res)
    onRegistrada(parada.id, {
      status: 'hecha', outcome, notas: payload.notes, loss_reason: payload.loss_reason,
      visit_id: res.visit_id || visitId,
      photo_path: res.photo_path || parada.photo_path || null,
      prospect_id: res.prospect_id || parada.prospect_id || null,
    })
  }

  async function guardarTurno() {
    const { error: err } = await onCorregirTurno(parada.business_id, turnos)
    setAvisoTurno(err || 'Horario corregido. Gracias.')
    if (!err) setTurnos([])
  }

  const cotizar = prospectId => onCotizar({
    id: prospectId, name: parada.nombre, contact: contacto.trim(),
  })

  if (result) {
    const r = RESULTADO_POR_ID[outcome]
    const cotiza = (outcome === 'cotizacion' || outcome === 'venta') && result.prospect_id
    const cuando = fecha && relativeDay(fecha).toLowerCase()
    const loQuePaso = [
      r.etapa && !result.offline && `Ya está en tu embudo, en ${r.etapa}.`,
      outcome === 'cita' && `La cita queda en tu agenda: ${cuando} a las ${hora}.`,
      outcome !== 'cita' && dejaFecha && fecha && `Te lo recordamos en tus pendientes: ${cuando}.`,
      outcome === 'cotizacion' && !cotiza && 'La cotización queda en tus pendientes.',
    ].filter(Boolean)
    return (
      <Sheet title="Listo" onClose={onCerrar} footer={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {cotiza && (
            <Button block size="lg" variant="accent" icon="file-invoice" onClick={() => cotizar(result.prospect_id)}>
              {outcome === 'venta' ? 'Capturar lo que vendiste' : 'Hacer la cotización'}
            </Button>
          )}
          <Button block size="lg" variant={cotiza ? 'soft' : 'primary'} onClick={siguiente ? onSiguiente : onCerrar}>
            {siguiente ? 'Siguiente puerta' : 'Volver a la ruta'}
          </Button>
        </div>
      }>
        <ResultView result={result} isVisit prospect={{ name: parada.nombre }} />
        {loQuePaso.map(t => (
          <div key={t} style={{ textAlign: 'center', fontSize: 15, marginTop: 6 }}>{t}</div>
        ))}
      </Sheet>
    )
  }

  const direccion = [parada.calle, parada.numero].filter(Boolean).join(' ')
  const hecho = RESULTADO_POR_ID[parada.outcome]

  return (
    <Sheet full title={`${parada.orden}. ${parada.nombre}`} onClose={onCerrar} footer={editando ? (
      <>
        {error && <div style={{ fontSize: 14, color: 'var(--coral-fg)', textAlign: 'center', marginBottom: 10 }}>{error}</div>}
        {falta.length > 0 && (
          <div style={{ fontSize: 13, color: 'var(--fg-secondary)', textAlign: 'center', marginBottom: 10 }}>
            Falta: {falta.join(' · ')}
          </div>
        )}
        <Button block size="lg" icon="map-pin-check" loading={enviando} disabled={!listo} onClick={guardar}>
          {corrige ? 'Guardar corrección' : 'Registrar visita'}
        </Button>
      </>
    ) : null}>

      <div style={{ fontSize: 15, color: 'var(--fg-secondary)' }}>
        {[direccion || 'Sin dirección', parada.colonia].filter(Boolean).join(', ')}
      </div>
      {parada.giro && <div style={{ fontSize: 13, color: 'var(--fg-tertiary)', marginTop: 4 }}>{parada.giro}</div>}
      <div style={{ display: 'flex', gap: 8, margin: '12px 0 22px', flexWrap: 'wrap' }}>
        {comoLlegar && (
          <Button variant="soft" size="sm" icon="navigation" onClick={() => window.open(comoLlegar, '_blank', 'noopener')}>
            Cómo llegar{dist != null ? ` · ${fmtDistance(dist)}` : ''}
          </Button>
        )}
        {parada.telefono && (
          <Button variant="soft" size="sm" icon="phone" onClick={() => { window.location.href = `tel:${parada.telefono}` }}>Llamar</Button>
        )}
      </div>

      {!editando ? (
        <>
          <Label>Cómo te fue</Label>
          {hecho && <Pill tone={hecho.tone} icon={hecho.icon}>{hecho.label}{parada.loss_reason ? ` · ${parada.loss_reason}` : ''}</Pill>}
          {parada.notas && <div style={{ fontSize: 15, marginTop: 12 }}>{parada.notas}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 20 }}>
            {parada.prospect_id && hecho?.etapa && (
              <Button block icon="file-invoice" onClick={() => cotizar(parada.prospect_id)}>Hacer cotización</Button>
            )}
            <Button block variant="soft" icon="pencil" onClick={() => setEditando(true)}>Corregir resultado</Button>
          </div>
        </>
      ) : (
        <>
          {!corrige && (
            <>
              <Label>Prueba de visita</Label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 22 }}>
                <PhotoTile photo={photo} onTake={tomarFoto} />
                <GpsTile gps={gps} selected={{ dist }} onRetry={ubicar} />
              </div>
            </>
          )}

          <Label>¿Cómo te fue?</Label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 22 }}>
            {RESULTADOS.map(r => (
              <Chip key={r.id} tall icon={r.icon} selected={outcome === r.id} onClick={() => setOutcome(r.id)}>{r.label}</Chip>
            ))}
          </div>

          {outcome === 'no_interesa' && (
            <>
              <Label>Motivo</Label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 22 }}>
                {MOTIVOS.map(m => <Chip key={m} selected={motivo === m} onClick={() => setMotivo(m)}>{m}</Chip>)}
              </div>
            </>
          )}

          {dejaFecha && (
            <>
              <Label>{outcome === 'cita' ? '¿Cuándo es la cita?' : `¿Cuándo vuelves?${pideFecha ? '' : ' (opcional)'}`}</Label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                {CUANDO.map(c => {
                  const f = localDateStr(addDays(c.days))
                  return (
                    <Chip key={c.days} selected={fecha === f} onClick={() => setFecha(v => (v === f && !pideFecha ? '' : f))}>
                      {c.label}
                    </Chip>
                  )
                })}
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 22 }}>
                <input type="date" className="k-input" aria-label="Fecha" min={localDateStr()} value={fecha}
                  onChange={e => setFecha(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                {outcome === 'cita' && (
                  <input type="time" className="k-input" aria-label="Hora" value={hora}
                    onChange={e => setHora(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                )}
              </div>
            </>
          )}

          {entraEmbudo && (
            <>
              <Label>¿Con quién hablaste? (opcional)</Label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 22 }}>
                <input className="k-input" value={contacto} onChange={e => setContacto(e.target.value)} placeholder="Nombre del encargado" />
                <input className="k-input" type="tel" value={telefono} onChange={e => setTelefono(e.target.value)} placeholder="Teléfono o WhatsApp" />
              </div>
            </>
          )}

          <Label>Nota (opcional)</Label>
          <textarea className="k-input" rows={2} value={nota} onChange={e => setNota(e.target.value)} placeholder="¿Algo que recordar?" />
        </>
      )}

      <details style={{ marginTop: 20 }}>
        <summary style={{ fontSize: 14, fontWeight: 600, color: 'var(--fg-secondary)', padding: '10px 0', cursor: 'pointer' }}>
          ¿Está cerrado a esta hora?
        </summary>
        <div style={{ fontSize: 14, color: 'var(--fg-secondary)', margin: '4px 0 10px' }}>
          Dinos cuándo abre para no mandarte a la hora equivocada.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {TURNOS.map(t => (
            <Chip key={t.id} selected={turnos.includes(t.id)}
              onClick={() => setTurnos(v => v.includes(t.id) ? v.filter(x => x !== t.id) : [...v, t.id])}>{t.label}</Chip>
          ))}
        </div>
        {turnos.length > 0 && <Button variant="soft" block style={{ marginTop: 12 }} onClick={guardarTurno}>Guardar horario</Button>}
        {avisoTurno && <div style={{ marginTop: 10, fontSize: 14 }}>{avisoTurno}</div>}
      </details>
    </Sheet>
  )
}
