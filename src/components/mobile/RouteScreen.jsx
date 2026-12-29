import React, { useState, useRef, useEffect } from 'react'
import Icon from '../shared/Icon'
import Flotante from '../shared/Flotante'
import { Card, Pill, Button, Chip, Empty, Bone, Segmented, ProgressBar } from '../ui'
import RegistroVisita from './RegistroVisita'
import { useMiRuta } from '../../hooks/useMiRuta'
import { RESULTADOS, RESULTADO_POR_ID, pinHtml } from '../../lib/resultados'
import { separarEncimados } from '../../lib/geo'

// ─── Constantes ───────────────────────────────────────────────────────────────
const TURNOS = {
  manana: { label: 'Mañana', tone: 'warning' },
  tarde:  { label: 'Tarde',  tone: 'sky' },
  noche:  { label: 'Noche',  tone: 'lilac' },
}

/** Metros en línea recta entre dos puntos (fórmula del semiverseno). */
function metrosEntre(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null
  const R = 6371000, rad = x => x * Math.PI / 180
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 +
            Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)))
}

const distanciaCorta = m =>
  m == null ? null : m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`

/**
 * Abre la navegación a pie del teléfono desde donde esté el vendedor.
 *
 * dir_action=navigate arranca la guía por voz de una vez, en lugar de
 * solo mostrar el lugar: el vendedor va caminando con el teléfono en la
 * mano y no puede andar tocando botones.
 */
const urlComoLlegar = (lat, lng) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}` +
  `&travelmode=walking&dir_action=navigate`

// ─── El mapa de la ruta ──────────────────────────────────────────────────────
// Leaflet a mano, igual que en MapScreen: la versión para React 18 choca
// con el montaje doble del modo estricto.
function MapaDeRuta({ paradas, onTocar, alto = '300px', miPos, destino }) {
  const contRef  = useRef(null)
  const mapRef   = useRef(null)
  const LfRef    = useRef(null)
  const capasRef = useRef([])
  const yoRef    = useRef([])
  const encuadreRef = useRef('')     // la ruta que ya se encuadró
  const [listo, setListo] = useState(false)

  useEffect(() => {
    if (mapRef.current || !contRef.current) return

    // React 18 monta, desmonta y vuelve a montar en desarrollo. Como
    // import('leaflet') es asíncrono, los dos montajes alcanzan a
    // lanzarlo antes de que mapRef tenga valor, y el segundo tronaba con
    // "Map container is already initialized". Esta bandera sí es
    // síncrona, así que el montaje abortado se da por enterado.
    let cancelado = false

    import('leaflet').then(mod => {
      if (cancelado || mapRef.current || !contRef.current) return
      const Lf = mod.default || mod
      LfRef.current = Lf
      const map = Lf.map(contRef.current, {
        center: [21.88, -102.29], zoom: 15,
        maxZoom: 21,
        zoomControl: false, attributionControl: false,
      })
      mapRef.current = map
      // OpenStreetMap solo dibuja hasta el nivel 19. maxNativeZoom le dice
      // "no pidas mosaicos más allá de 19", y maxZoom deja seguir
      // acercando hasta 21 estirando el último mosaico. Se ve más borroso,
      // pero separa negocios que a 19 quedaban uno encima de otro.
      Lf.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxNativeZoom: 19,
        maxZoom: 21,
      }).addTo(map)
      // El contenedor acaba de nacer dentro de un flex; hay que remedir
      setTimeout(() => map.invalidateSize(), 150)
      setTimeout(() => map.invalidateSize(), 600)
      setListo(true)
    }).catch(err => console.error('No cargó Leaflet:', err))

    return () => {
      cancelado = true
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null }
    }
  }, [])

  // Dibuja el recorrido y las paradas numeradas
  useEffect(() => {
    const Lf = LfRef.current, map = mapRef.current
    if (!listo || !Lf || !map) return

    capasRef.current.forEach(c => map.removeLayer(c))
    capasRef.current = []

    const puntos = paradas.filter(p => p.lat != null && p.lng != null)
    if (puntos.length === 0) return

    const linea = Lf.polyline(puntos.map(p => [p.lat, p.lng]), {
      color: '#185FA5', weight: 3, opacity: 0.8, dashArray: '6 5',
    }).addTo(map)
    capasRef.current.push(linea)

    separarEncimados(puntos).forEach(({ p, pos }) => {
      const m = Lf.marker(pos, {
        icon: Lf.divIcon({
          className: '',
          html: p.status === 'hecha'
            ? pinHtml(p.outcome, { texto: '✓', fondo: '#1D9E75', tinta: '#fff' })
            : pinHtml(null, { texto: p.orden }),
          iconSize: [28, 28], iconAnchor: [14, 14],
        }),
      })
      m.on('click', () => onTocar?.(p))
      m.addTo(map)
      capasRef.current.push(m)
    })

    // Solo al abrir otra ruta: al registrar una puerta se queda el zoom que traía
    const cual = puntos.map(p => p.id).join()
    if (encuadreRef.current === cual) return
    encuadreRef.current = cual
    map.fitBounds(linea.getBounds(), { padding: [34, 34], maxZoom: 17 })
  }, [paradas, listo, onTocar])

  // Al agrandar o achicar el mapa, Leaflet sigue creyendo que mide lo de
  // antes y deja franjas grises donde no cargó los mosaicos.
  useEffect(() => {
    if (!listo || !mapRef.current) return
    const t = setTimeout(() => mapRef.current?.invalidateSize(), 220)
    return () => clearTimeout(t)
  }, [alto, listo])

  // Dónde está el vendedor, y la línea de él al negocio al que va.
  // Esto es lo que convierte el mapa en algo para orientarse y no solo
  // para ver dónde queda el lugar.
  useEffect(() => {
    const Lf = LfRef.current, map = mapRef.current
    if (!listo || !Lf || !map) return

    yoRef.current.forEach(c => map.removeLayer(c))
    yoRef.current = []
    if (!miPos) return

    const aqui = [miPos.lat, miPos.lng]

    // Círculo de precisión: honesto sobre qué tanto sabe el GPS
    if (miPos.precision && miPos.precision > 15) {
      const halo = Lf.circle(aqui, {
        radius: miPos.precision, color: '#185FA5', weight: 1,
        fillColor: '#185FA5', fillOpacity: 0.09,
      }).addTo(map)
      yoRef.current.push(halo)
    }

    const yo = Lf.circleMarker(aqui, {
      radius: 8, color: '#fff', weight: 3,
      fillColor: '#185FA5', fillOpacity: 1,
    }).addTo(map)
    yo.bindTooltip('Aquí estás')
    yoRef.current.push(yo)

    if (destino && destino.lat != null) {
      const rumbo = Lf.polyline([aqui, [destino.lat, destino.lng]], {
        color: '#185FA5', weight: 2.5, opacity: 0.9, dashArray: '2 6',
      }).addTo(map)
      yoRef.current.push(rumbo)
    }
  }, [miPos, destino, listo])

  function centrarEnMi() {
    const map = mapRef.current
    if (!map || !miPos) return
    map.setView([miPos.lat, miPos.lng], Math.max(map.getZoom(), 17))
  }

  return (
    <div style={{
      position: 'relative', height: alto, borderRadius: 'var(--r-xl)',
      overflow: 'hidden', background: 'var(--surface)', zIndex: 0,
    }}>
      <div ref={contRef} style={{ width: '100%', height: '100%' }} />
      <button
        onClick={centrarEnMi}
        aria-label="Centrar donde estoy"
        disabled={!miPos}
        style={{
          position: 'absolute', right: 10, bottom: 10, zIndex: 500,
          width: 42, height: 42, borderRadius: '50%', border: 'none',
          background: 'var(--surface)', boxShadow: 'var(--shadow-float)',
          display: 'grid', placeItems: 'center',
          cursor: miPos ? 'pointer' : 'default', opacity: miPos ? 1 : 0.45,
        }}
      >
        <Icon name="navigation" size={20} />
      </button>
    </div>
  )
}

// ─── Mis rutas ────────────────────────────────────────────────────────────────
// Puede traer varias abiertas y pasar de una a otra cuando quiera. Van a la
// vista hasta arriba, con su nombre: escondidas o por fecha nadie las encontraba.
const quedan = r => Math.max(0, Number(r.paradas) - Number(r.hechas))
function MisRutas({ rutas, rutaId, onElegir }) {
  const abiertas = rutas.filter(r => r.status !== 'terminada' || r.id === rutaId)
  if (abiertas.length < 2) return null
  const normales = abiertas.filter(r => !r.reserva)
  const reservas = abiertas.filter(r => r.reserva)
  return (
    <div style={{ padding: '0 14px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 14, fontWeight: 600 }}>Tienes {abiertas.length} rutas · toca la que vas a trabajar</div>
      {normales.map(r => {
        const activa = r.id === rutaId
        return (
          <button key={r.id} type="button" aria-pressed={activa} onClick={() => onElegir(r.id)}
            className={`k-card${activa ? ' k-card--accent' : ''}`}
            style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', minHeight: 60 }}>
            <Icon name={activa ? 'circle-check' : 'navigation'} size={22} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 15.5, fontWeight: 700 }}>{r.titulo}</span>
              <span style={{ display: 'block', fontSize: 13, marginTop: 2, opacity: 0.8 }}>
                {r.status === 'terminada' ? 'Terminada' : Number(r.hechas) > 0 ? `Faltan ${quedan(r)} de ${r.paradas} puertas` : `${r.paradas} puertas · sin empezar`}
              </span>
            </span>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{activa ? 'Aquí vas' : 'Abrir'}</span>
          </button>
        )
      })}
      {reservas.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {reservas.map(r => (
            <Chip key={r.id} selected={r.id === rutaId} onClick={() => onElegir(r.id)}>{r.titulo} · {quedan(r)}</Chip>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Pantalla ─────────────────────────────────────────────────────────────────
export default function RouteScreen({ onExtra }) {
  const {
    rutas, ruta, rutaId, setRutaId, paradas,
    estadoParadas, loading, error, reload, aplicarRegistro,
  } = useMiRuta()

  const [abierta,     setAbierta]     = useState(null)   // parada abierta
  const [filtro,      setFiltro]      = useState('pendientes')
  const [mapaGrande,  setMapaGrande]  = useState(false)
  const [miPos,       setMiPos]       = useState(null)
  const [errGps,      setErrGps]      = useState(null)

  // Seguimiento continuo: el vendedor va caminando, así que la posición
  // tiene que moverse sola. Un botón de "ubícame" no sirve cuando traes
  // el teléfono en una mano y el folleto en la otra.
  useEffect(() => {
    if (!navigator.geolocation) { setErrGps('Este teléfono no da ubicación'); return }
    const id = navigator.geolocation.watchPosition(
      pos => {
        setErrGps(null)
        setMiPos({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          precision: Math.round(pos.coords.accuracy || 0),
        })
      },
      err => setErrGps(
        err.code === err.PERMISSION_DENIED
          ? 'Activa la ubicación para que te guíe'
          : 'No se pudo leer la ubicación'
      ),
      // maximumAge deja reusar una lectura de 10 s: caminando basta, y
      // no le funde la pila al vendedor en toda la jornada.
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [])

  const visibles = paradas.filter(p =>
    filtro === 'todas' ||
    (filtro === 'pendientes' && p.status !== 'hecha') ||
    (filtro === 'hechas'     && p.status === 'hecha'))

  const pendientesDe = rutas.filter(r => r.id !== rutaId && r.status !== 'terminada')
  const otraRuta = pendientesDe.find(r => !r.reserva) || pendientesDe[0]
  const elegirRuta = id => { setRutaId(id); setFiltro('pendientes'); setAbierta(null) }
  const hechas = paradas.filter(p => p.status === 'hecha').length
  const t = ruta && TURNOS[ruta.turno]

  // A dónde va ahora: la parada abierta si hay una, si no la siguiente
  // pendiente del recorrido.
  // Sigue desde la última puerta que tocó, no desde el principio de la ruta.
  // Una por ruta: al ir y venir entre dos, cada una sigue donde se quedó.
  const [ultimas, setUltimas] = useState({})
  const ultima = ultimas[rutaId] || 0
  const pendientes = paradas.filter(p => p.status !== 'hecha')
  const trasDe = (orden, menos) => {
    const quedan = pendientes.filter(p => p.id !== menos)
    return quedan.find(p => p.orden > orden) || quedan[0] || null
  }
  const siguiente = trasDe(ultima)
  const destino   = (abierta && paradas.find(p => p.id === abierta.id)) || siguiente
  const aDestino  = metrosEntre(miPos, destino)

  if (error) {
    return (
      <div style={{ padding: 14 }}>
        <Card style={{ padding: 18 }}>
          <div className="k-h3" style={{ marginBottom: 6 }}>No se pudo cargar tu ruta</div>
          <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginBottom: 14 }}>{error}</div>
          <Button onClick={reload}>Intentar de nuevo</Button>
        </Card>
      </div>
    )
  }

  return (
    <div style={{ background: 'var(--bg)', minHeight: '100%', paddingBottom: 120 }}>
      {/* Encabezado */}
      <div style={{ padding: '16px 14px 8px' }}>
        <div className="k-h1">Mi ruta</div>
      </div>

      {loading ? (
        <div style={{ padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Bone h={92} r="var(--r-lg)" />
          {[0, 1, 2, 3].map(i => <Bone key={i} h={72} r="var(--r-md)" />)}
        </div>
      ) : !ruta ? (
        <div style={{ padding: 14 }}>
          <Empty icon="navigation">
            Todavía no tienes ruta asignada. En cuanto te asignen una, aparece aquí.
          </Empty>
        </div>
      ) : (
        <>
          <MisRutas rutas={rutas} rutaId={rutaId} onElegir={elegirRuta} />

          {/* El mapa: sin esto la lista son nombres sueltos y el vendedor
              no sabe por dónde empezar ni hacia dónde seguir */}
          <div style={{ padding: '0 14px 12px' }}>
            <MapaDeRuta
              paradas={paradas}
              alto={mapaGrande ? 'clamp(180px, 62vh, 640px)' : 'clamp(160px, 31vh, 420px)'}
              onTocar={setAbierta}
              miPos={miPos}
              destino={destino}
            />
            {hechas > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                {RESULTADOS.map(r => {
                  const n = paradas.filter(p => p.status === 'hecha' && p.outcome === r.id).length
                  return n > 0 && (
                    <Pill key={r.id} icon={r.icon} style={{ background: r.color, color: r.tinta }}>{r.label} · {n}</Pill>
                  )
                })}
              </div>
            )}
            {errGps && (
              <div style={{ fontSize: 12.5, color: 'var(--fg-tertiary)', marginTop: 8, textAlign: 'center' }}>
                {errGps}
              </div>
            )}
            <button
              onClick={() => setMapaGrande(v => !v)}
              style={{
                width: '100%', marginTop: 8, padding: '8px 0', border: 'none',
                background: 'transparent', color: 'var(--fg-secondary)',
                fontSize: 13, cursor: 'pointer',
              }}
            >
              {mapaGrande ? 'Achicar el mapa' : 'Agrandar el mapa'}
            </button>
          </div>

          {/* Resumen del día */}
          <div style={{ padding: '0 14px' }}>
            <Card style={{ padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b style={{ fontSize: 16 }}>{ruta.titulo}</b>
                {t && <Pill tone={t.tone}>{t.label}</Pill>}
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 10 }}>
                <span className="k-num" style={{ fontSize: 30 }}>{hechas}</span>
                <span style={{ fontSize: 14, color: 'var(--fg-secondary)' }}>
                  de {paradas.length} puertas
                </span>
              </div>
              <div style={{ marginTop: 8 }}>
                <ProgressBar value={hechas} max={paradas.length || 1} />
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--fg-tertiary)', marginTop: 8 }}>
                {(ruta.metros / 1000).toFixed(1)} km a pie · {ruta.calles} calles · sector {ruta.sector_code}
              </div>
            </Card>
          </div>

          <div style={{ padding: '12px 14px 4px' }}>
            <Segmented
              size="lg" surface
              options={[
                { id: 'pendientes', label: `Por tocar (${paradas.length - hechas})` },
                { id: 'hechas',     label: `Hechas (${hechas})` },
                { id: 'todas',      label: 'Todas' },
              ]}
              value={filtro}
              onChange={setFiltro}
              style={{ display: 'flex' }}
            />
          </div>

          {/* Un negocio que no venía en la ruta: se registra igual, con foto y todo */}
          {onExtra && (
            <div style={{ padding: '6px 14px 0' }}>
              <Button block variant="accent" icon="plus" onClick={onExtra}>Negocio que no está en mi ruta</Button>
            </div>
          )}

          {/* Las paradas, en orden de caminata */}
          <div style={{ padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {estadoParadas === 'cargando' ? (
              [0, 1, 2].map(i => <Bone key={i} h={72} r="var(--r-md)" />)
            ) : estadoParadas === 'error' ? (
              <Empty icon="alert-triangle">
                No se pudieron bajar las puertas de esta ruta. Revisa tu señal.
                <div style={{ marginTop: 14 }}><Button onClick={reload}>Intentar de nuevo</Button></div>
              </Empty>
            ) : visibles.length === 0 ? (
              <Empty icon="circle-check">
                {filtro === 'pendientes' ? '¡Terminaste esta ruta!' : 'Nada que mostrar aquí'}
                {filtro === 'pendientes' && otraRuta && (
                  <div style={{ marginTop: 14 }}>
                    <Button onClick={() => elegirRuta(otraRuta.id)}>{otraRuta.titulo} · {quedan(otraRuta)} por tocar</Button>
                  </div>
                )}
              </Empty>
            ) : visibles.map(p => {
              const hecha = p.status === 'hecha'
              const res = hecha ? RESULTADO_POR_ID[p.outcome] : null
              return (
                <Card
                  key={p.id}
                  onClick={() => setAbierta(p)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: 13,
                    cursor: 'pointer',
                  }}
                >
                  {/* Lima con texto oscuro: --primary-bg es casi negro y no
                      existe un token de texto sobre él, así que el número
                      salía oscuro sobre oscuro y no se leía. */}
                  <span style={{
                    width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
                    background: res ? res.color : hecha ? 'var(--success)' : 'var(--accent)',
                    color: res ? res.tinta : hecha ? '#FFFFFF' : 'var(--accent-fg)',
                    fontSize: 13, fontWeight: 700,
                    display: 'grid', placeItems: 'center',
                  }}>
                    {hecha ? <Icon name={res?.icon || 'check'} size={18} /> : p.orden}
                  </span>

                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{
                      display: 'block', fontSize: 14.5, fontWeight: 600,
                    }}>{p.nombre}</span>
                    <span style={{ display: 'block', fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2 }}>
                      {[p.calle, p.numero].filter(Boolean).join(' ') || 'Sin dirección'}
                    </span>
                    {res && <span style={{ display: 'inline-block', marginTop: 6 }}>
                      <Pill tone={res.tone}>{res.label}</Pill>
                    </span>}
                  </span>

                  {p.telefono && !hecha && (
                    <a
                      href={`tel:${p.telefono}`}
                      className="k-iconbtn k-iconbtn--soft"
                      aria-label={`Llamar a ${p.nombre}`}
                      onClick={e => e.stopPropagation()}
                    >
                      <Icon name="phone" size={18} />
                    </a>
                  )}
                </Card>
              )
            })}
          </div>
        </>
      )}

      {/* Barra fija: a dónde va ahora y cómo llegar, sin tener que
          buscarlo en la lista. Va encima de la navegación de abajo. */}
      {ruta && siguiente && !abierta && (
        <Flotante>
        <div style={{
          position: 'absolute', left: 10, right: 10, zIndex: 9, maxWidth: 560, margin: '0 auto',
          bottom: 'calc(var(--piso) + var(--nav) + 10px)',
          background: 'var(--surface)', borderRadius: 'var(--r-lg)',
          boxShadow: 'var(--shadow-float)', padding: '10px 12px',
          display: 'flex', alignItems: 'center', gap: 10,
        }}>
          <span style={{
            width: 30, height: 30, borderRadius: '50%', flexShrink: 0,
            background: 'var(--accent)', color: '#16212A',
            fontSize: 13, fontWeight: 700, display: 'grid', placeItems: 'center',
          }}>{siguiente.orden}</span>

          <span style={{ flex: 1, minWidth: 0 }} onClick={() => setAbierta(siguiente)}>
            <span style={{
              display: 'block', fontSize: 13.5, fontWeight: 600,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>{siguiente.nombre}</span>
            <span style={{ display: 'block', fontSize: 12, color: 'var(--fg-secondary)' }}>
              {aDestino != null
                ? `A ${distanciaCorta(aDestino)} de aquí`
                : [siguiente.calle, siguiente.numero].filter(Boolean).join(' ')}
            </span>
          </span>

          {siguiente.lat != null && (
            <Button size="sm"
                    onClick={() => window.open(
                      urlComoLlegar(siguiente.lat, siguiente.lng), '_blank', 'noopener')}>
              <Icon name="navigation" size={16} /> Llegar
            </Button>
          )}
        </div>
        </Flotante>
      )}

      {abierta && (() => {
        const parada = paradas.find(p => p.id === abierta.id) || abierta
        const otra = trasDe(parada.orden, parada.id)
        return (
          <RegistroVisita
            key={parada.id}
            lugar={{ ...parada, miPos }}
            siguiente={otra}
            onCerrar={() => setAbierta(null)}
            onSiguiente={() => setAbierta(otra)}
            onRegistrada={(id, cambios) => { setUltimas(u => ({ ...u, [rutaId]: parada.orden })); aplicarRegistro(id, cambios) }}
          />
        )
      })()}

    </div>
  )
}
