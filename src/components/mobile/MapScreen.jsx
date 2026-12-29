import React, { useState, useEffect, useRef, useCallback } from 'react'
import { STAGE_BY_ID } from '../../constants/stages'
import Icon from '../shared/Icon'
import { Card, Pill, Empty, Bone } from '../ui'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { RESULTADO_POR_ID, RESULTADO_DE_ETAPA, pinHtml } from '../../lib/resultados'
import { separarEncimados } from '../../lib/geo'
import { siguientePaso, porFecha } from '../../lib/siguiente'

const DEFAULT_CENTER = [21.8818, -102.2916]

// ─── MapView ──────────────────────────────────────────────────────────────────

function MapView({ prospects, routeProspects }) {
  const containerRef = useRef(null)
  const mapRef       = useRef(null)
  const LfRef        = useRef(null)
  const encuadreRef = useRef('')
  const layersRef    = useRef([])   // all added layers (markers + polyline)
  const [mapReady,   setMapReady]   = useState(false)

  // Init Leaflet once
  useEffect(() => {
    if (mapRef.current || !containerRef.current) return
    import('leaflet').then(L => {
      const Lf = L.default || L
      LfRef.current = Lf

      const map = Lf.map(containerRef.current, {
        center: DEFAULT_CENTER, zoom: 12, maxZoom: 21,
        zoomControl: true, attributionControl: true,
      })
      mapRef.current = map

      Lf.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxNativeZoom: 19, maxZoom: 21,   // más allá de 19 se estira el último mosaico
      }).addTo(map)

      // Re-measure after layout settles (fixes blank map in scroll containers)
      setTimeout(() => map.invalidateSize(), 150)
      setTimeout(() => map.invalidateSize(), 500)

      setMapReady(true)
    }).catch(err => console.error('Leaflet:', err))

    return () => {
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null }
    }
  }, [])

  // Redraw pins whenever data or map readiness changes
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    const Lf  = LfRef.current

    // Remove all previous layers
    layersRef.current.forEach(l => l.remove())
    layersRef.current = []

    if (!prospects.length) return

    // Route polyline
    if (routeProspects?.length > 1) {
      const line = Lf.polyline(
        routeProspects.map(p => [p.lat, p.lng]),
        { color: '#0E0E0E', weight: 3, opacity: 0.7, dashArray: '6 6' }
      ).addTo(map)
      layersRef.current.push(line)
    }

    // Prospect pins
    separarEncimados(prospects).forEach(({ p: pin, pos }) => {
      const s = STAGE_BY_ID[pin.stage_id] ?? STAGE_BY_ID['prospeccion']
      const icon = Lf.divIcon({
        className: '',
        html: pinHtml(RESULTADO_DE_ETAPA[pin.stage_id], { fondo: s.color, size: 32 }),
        iconSize: [32, 32], iconAnchor: [16, 16], popupAnchor: [0, -18],
      })
      const marker = Lf.marker(pos, { icon }).addTo(map)
      const popup = document.createElement('div')
      popup.style.cssText = 'font-family:Inter,sans-serif;min-width:170px'
      const pName = document.createElement('div')
      pName.textContent = pin.name
      pName.style.cssText = 'font-size:15px;font-weight:600;color:#0E0E0E;margin-bottom:4px'
      const pAddr = document.createElement('div')
      pAddr.textContent = pin.address || ''
      pAddr.style.cssText = 'font-size:13px;color:#4A4A47;margin-bottom:8px'
      const pStage = document.createElement('span')
      pStage.textContent = siguientePaso(pin)?.texto || s.label
      pStage.style.cssText = `font-size:12px;font-weight:600;color:#0E0E0E;background:${s.color}33;padding:4px 10px;border-radius:99px`
      popup.append(pName, pAddr, pStage)
      marker.bindPopup(popup, { maxWidth: 240 })
      layersRef.current.push(marker)
    })

    // Fit all pins in view
    // Solo si cambió la lista: al actualizarse no debe perder el zoom
    const cual = prospects.map(p => p.id).join()
    if (encuadreRef.current === cual) return
    encuadreRef.current = cual
    const bounds = Lf.latLngBounds(prospects.map(p => [p.lat, p.lng]))
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 })

  }, [mapReady, prospects, routeProspects])

  return <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function SkeletonRoute() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '6px 0' }}>
      {[1, 2, 3].map(i => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Bone w={32} h={32} r="50%" style={{ flexShrink: 0 }} />
          <Bone h={16} style={{ flex: 1 }} />
          <Bone w={72} h={24} r={99} />
        </div>
      ))}
    </div>
  )
}

// ─── MapScreen (main export) ──────────────────────────────────────────────────

export default function MapScreen() {
  const { user } = useAuth()
  const [prospects, setProspects] = useState([])
  const [loading,   setLoading]   = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const { data } = await supabase
      .from('prospects')
      .select('id, name, stage_id, address, lat, lng, value, next_action, next_at')
      .eq('owner_id', user.id)
      .is('archived_at', null)
      .not('lat', 'is', null)
      .not('lng', 'is', null)
    setProspects(data ?? [])
    setLoading(false)
  }, [user.id])

  useEffect(() => { load() }, [load])

  // Realtime — redraw when any prospect changes for this user
  useEffect(() => {
    if (!supabase) return
    const ch = supabase
      .channel(`map-${user.id}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'prospects',
        filter: `owner_id=eq.${user.id}`,
      }, load)
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [user.id, load])

  // Lo que toca atender primero, hasta 8 paradas
  const routeProspects = prospects
    .filter(p => p.stage_id !== 'cierre' && p.stage_id !== 'repositorio')
    .filter(p => p.next_at)
    .sort(porFecha)
    .slice(0, 8)

  const mapsUrl = routeProspects.length
    ? `https://www.google.com/maps/dir/${routeProspects.map(p => `${p.lat},${p.lng}`).join('/')}`
    : null

  return (
    <div style={{ background: 'var(--bg)', minHeight: '100%', display: 'flex', flexDirection: 'column', paddingBottom: 170 }}>

      {/* Header */}
      <div className="k-screenhead" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
        <div className="k-screenhead__title">Mi mapa</div>
        <div style={{ fontSize: 14, color: 'var(--fg-secondary)' }}>
          {loading
            ? 'Cargando…'
            : prospects.length === 0
              ? 'Sin prospectos con ubicación aún'
              : `${prospects.length} prospecto${prospects.length !== 1 ? 's' : ''} con ubicación`
          }
        </div>
      </div>

      {/* Map */}
      <div style={{ margin: '0 14px', height: 'clamp(180px, 48vh, 600px)', borderRadius: 'var(--r-xl)', overflow: 'hidden', position: 'relative', zIndex: 0, background: 'var(--surface)' }}>
        <MapView prospects={prospects} routeProspects={routeProspects} />
        {prospects.length === 0 && !loading && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 1000, background: 'var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty icon="map-2">
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--fg)' }}>Sin ubicaciones registradas</div>
              <div style={{ fontSize: 14, marginTop: 4 }}>Cada negocio que registres en la calle aparece aquí</div>
            </Empty>
          </div>
        )}
      </div>

      {/* Legend */}
      <div style={{ margin: '12px 14px 0', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {['prospeccion', 'presentacion', 'cotizacion', 'cierre', 'repositorio'].map(id => {
          const r = RESULTADO_POR_ID[RESULTADO_DE_ETAPA[id]]
          return <Pill key={id} icon={r.icon} style={{ background: r.color, color: r.tinta }}>{r.label}</Pill>
        })}
      </div>

      {/* Route card */}
      <Card style={{ margin: '14px 14px 0' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div className="k-h2">Por atender</div>
            <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2 }}>
              {loading ? '…' : `${routeProspects.length} parada${routeProspects.length !== 1 ? 's' : ''} · lo más urgente primero`}
            </div>
          </div>
          {mapsUrl && (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="k-btn k-btn--primary" style={{ flexShrink: 0 }}>
              <Icon name="navigation" size={18} />
              Abrir en Maps
            </a>
          )}
        </div>

        {loading ? (
          <SkeletonRoute />
        ) : routeProspects.length === 0 ? (
          <div style={{ padding: '12px 0', fontSize: 15, color: 'var(--fg-secondary)' }}>
            Nada pendiente por ahora
          </div>
        ) : (
          <div>
            {routeProspects.map((pin, order) => {
              const s = STAGE_BY_ID[pin.stage_id] ?? STAGE_BY_ID['prospeccion']
              return (
                <div key={pin.id} style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 56, padding: '8px 0', borderTop: order ? '1px solid var(--border)' : 'none' }}>
                  <div className="k-display" style={{
                    width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
                    background: 'var(--primary-bg)', color: 'var(--primary-fg)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 15, fontWeight: 700,
                  }}>{order + 1}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 16, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {pin.name}
                    </div>
                    {pin.address && (
                      <div style={{ fontSize: 13, color: 'var(--fg-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {pin.address}
                      </div>
                    )}
                  </div>
                  <Pill style={{ flexShrink: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: s.color }} />
                    {s.label}
                  </Pill>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {/* Note */}
      <div style={{ margin: '12px 18px 0', display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: 'var(--fg-tertiary)', lineHeight: 1.5 }}>
        <Icon name="info-circle" size={16} style={{ marginTop: 2 }} />
        <div>La ubicación se toma de la dirección del prospecto o de su primer check-in con GPS.</div>
      </div>
    </div>
  )
}
