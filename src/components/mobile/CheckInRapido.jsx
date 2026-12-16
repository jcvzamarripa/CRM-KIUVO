import React, { useState, useEffect, useMemo } from 'react'
import Icon from '../shared/Icon'
import { Sheet, Button, Pill, SearchInput, Bone } from '../ui'
import { supabase } from '../../lib/supabase'
import { useMiRuta } from '../../hooks/useMiRuta'
import { getPosition, distanceM, fmtDistance } from '../../lib/geo'
import { siguientePaso } from '../../lib/siguiente'

/** "¿En qué negocio estás?": los que tiene enfrente, a un toque de registrar. */
export default function CheckInRapido({ onClose, onElegir }) {
  const { paradas } = useMiRuta()
  const [pos,    setPos]    = useState(null)
  const [gps,    setGps]    = useState('loading')   // loading | ok | error
  const [texto,  setTexto]  = useState('')
  const [cerca,  setCerca]  = useState(null)        // null = aún no responde

  function ubicar() {
    setGps('loading')
    // Para saber qué local tiene enfrente basta una lectura rápida
    getPosition({ settleMs: 3500 })
      .then(p => { setPos({ lat: p.lat, lng: p.lng, precision: p.accuracy }); setGps('ok') })
      .catch(() => setGps('error'))
  }
  useEffect(() => { ubicar() }, [])

  const q = texto.trim()
  useEffect(() => {
    if (!pos || !supabase || (q && q.length < 3)) return
    let vigente = true
    const t = setTimeout(() => {
      supabase.rpc('negocios_cerca', { p_lat: pos.lat, p_lng: pos.lng, p_texto: q || null })
        .then(({ data }) => { if (vigente) setCerca(data || []) })
    }, q ? 350 : 0)
    return () => { vigente = false; clearTimeout(t) }
  }, [pos, q])

  // Las puertas de la ruta salen del teléfono: aparecen aunque no haya señal
  const lista = useMemo(() => {
    const coincide = n => !q || n.toLowerCase().includes(q.toLowerCase())
    const deRuta = paradas
      .filter(p => p.status !== 'hecha' && coincide(p.nombre))
      .map(p => ({ ...p, enRuta: true, d: pos && p.lat != null ? distanceM(pos, { lat: +p.lat, lng: +p.lng }) : null }))
      .sort((a, b) => (a.d ?? a.orden) - (b.d ?? b.orden))
      .slice(0, q ? 10 : 5)
    const ya = new Set(deRuta.map(p => p.business_id))
    const otros = (cerca || [])
      .filter(n => !ya.has(n.business_id) && coincide(n.nombre))
      .map(n => ({ ...n, id: n.stop_id, enRuta: !!n.stop_id, d: n.distancia }))
    return [...deRuta, ...otros].sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity))
  }, [paradas, cerca, pos, q])

  const elegir = l => onElegir({ ...l, miPos: pos })

  return (
    <Sheet full title="¿En qué negocio estás?" onClose={onClose} footer={
      <Button block size="lg" variant={q && lista.length === 0 ? 'primary' : 'soft'} icon="plus" disabled={!q}
        onClick={() => elegir({ nombre: q })}>
        {q ? `Registrar "${q}" como nuevo` : 'Si no aparece, escribe su nombre'}
      </Button>
    }>
      <SearchInput type="search" value={texto} onChange={setTexto} placeholder="Nombre del negocio" />

      <button type="button" onClick={ubicar} style={{
        display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, color: 'var(--fg-secondary)', padding: '12px 4px',
      }}>
        <Icon name={gps === 'error' ? 'alert-triangle' : 'current-location'} size={16} />
        {gps === 'loading' ? 'Ubicándote…'
          : gps === 'error' ? 'Sin ubicación. Toca para reintentar o busca por nombre.'
          : 'Los más cercanos a ti'}
      </button>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {lista.length === 0 && (gps === 'loading' || (gps === 'ok' && cerca === null && navigator.onLine))
          ? [0, 1, 2].map(i => <Bone key={i} h={66} r="var(--r-md)" />)
          : lista.map(l => {
            const paso = siguientePaso(l)
            return (
              <button key={l.business_id || l.id} type="button" onClick={() => elegir(l)} className="k-card" style={{
                display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left', padding: 14, minHeight: 66, width: '100%',
              }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>{l.nombre}</span>
                  <span style={{ display: 'block', fontSize: 14, color: 'var(--fg-secondary)', marginTop: 2 }}>
                    {[l.calle, l.numero].filter(Boolean).join(' ') || 'Sin dirección'}
                  </span>
                  {(l.enRuta || paso) && (
                    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                      {l.enRuta && <Pill tone="accent">En tu ruta</Pill>}
                      {paso && <Pill tone={paso.tone} icon={paso.icon}>{paso.texto}</Pill>}
                    </span>
                  )}
                </span>
                {l.d != null && <span style={{ fontSize: 14, fontWeight: 600, flexShrink: 0 }}>{fmtDistance(l.d)}</span>}
              </button>
            )
          })}
        {lista.length === 0 && cerca !== null && (
          <div style={{ padding: 20, textAlign: 'center', fontSize: 15, color: 'var(--fg-secondary)' }}>
            {q ? 'No lo encontré. Regístralo como nuevo abajo.' : 'No hay negocios del directorio aquí. Escribe el nombre.'}
          </div>
        )}
      </div>
    </Sheet>
  )
}
