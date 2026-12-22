import React, { useState } from 'react'
import { Card, Pill, Segmented } from '../ui'
import { localDateStr, relativeDay } from '../../lib/dates'

const hora = iso => new Date(iso).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })

/** 134 → "2 h 14 min" */
export function duracion(min) {
  const m = Math.round(Number(min) || 0)
  if (m < 1) return 'menos de 1 min'
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

const enCurso = t => t.status !== 'terminada' && localDateStr(new Date(t.fin)) === localDateStr()
// En curso el reloj sigue: lo acumulado más lo que va desde el último registro
const lleva = t => Number(t.minutos) + (enCurso(t) ? Math.max(0, (Date.now() - new Date(t.fin)) / 60000) : 0)

const pesos = n => '$' + Math.round(Number(n) || 0).toLocaleString('es-MX')
const plural = (n, s, p = s + 's') => `${n} ${Number(n) === 1 ? s : p}`

function Fila({ t, seller, conDia, onVer }) {
  const activa = enCurso(t)
  const completa = t.status === 'terminada'
  return (
    <button type="button" onClick={() => onVer(t)} title="Ver el recorrido en el mapa"
      style={{ width: '100%', textAlign: 'left', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 0', borderTop: '1px solid var(--border)' }}>
      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{seller?.name || 'Vendedor'} · {t.titulo}</div>
        <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2 }}>
          {conDia ? `${relativeDay(localDateStr(new Date(t.inicio)))} · ` : ''}
          {activa ? `Empezó ${hora(t.inicio)} · último registro ${hora(t.fin)}` : `${hora(t.inicio)} – ${hora(t.fin)}`}
          {Number(t.dias) > 1 ? ` · en ${t.dias} días` : ''}
        </div>
        <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2 }}>
          {t.hechas} de {t.puertas} puertas · {duracion(t.minutos / t.hechas)} por puerta
          {Number(t.pausa_min) >= 1 ? ` · pausa más larga ${duracion(t.pausa_min)}` : ''}
        </div>
        <div style={{ fontSize: 13, marginTop: 4 }}>
          <b>{plural(t.ventas, 'venta')}{Number(t.vendido) > 0 ? ` · ${pesos(t.vendido)}` : ''}</b>
          {` · ${plural(t.cotizaciones, 'cotización', 'cotizaciones')} · ${plural(t.citas, 'cita')} · ${plural(t.cerrados, 'cerrado')}`}
        </div>
      </div>
      <Pill tone={completa ? 'success' : activa ? 'accent' : 'warning'} icon={completa ? 'circle-check' : 'clock'}>
        {completa ? 'Completa' : activa ? 'En ruta' : 'Sin terminar'}
      </Pill>
      <div className="k-display" style={{ fontSize: 24, fontWeight: 700, minWidth: 120, textAlign: 'right' }}>{duracion(lleva(t))}</div>
    </button>
  )
}

/**
 * Cuánto tarda cada ruta: de la foto del primer negocio a que se guarda el último.
 * tiempos: filas de v_kpis_ruta, de los últimos 30 días.
 */
export default function TiemposRuta({ tiempos, rutas, sellersById, dateStr, sellerId, onVer }) {
  const [vista, setVista] = useState('dia')
  const [horas, setHoras] = useState(() => localStorage.getItem('kiuvo_horas_jornada') || '8')
  const cambiarHoras = v => { setHoras(v); localStorage.setItem('kiuvo_horas_jornada', v) }
  const mios = tiempos.filter(t => !sellerId || t.seller_id === sellerId)
  const delDia = mios.filter(t => localDateStr(new Date(t.inicio)) <= dateStr && localDateStr(new Date(t.fin)) >= dateStr)
  const completas = mios.filter(t => t.status === 'terminada').sort((a, b) => new Date(b.fin) - new Date(a.fin))
  // Rutas abiertas que ese día no tuvieron registros: empezadas otro día o sin empezar
  const conRegistros = new Set(delDia.map(t => t.route_id))
  const porEmpezar = rutas.filter(r => (!sellerId || r.seller_id === sellerId) && !r.reserva && !conRegistros.has(r.id))
  const lista = vista === 'dia' ? delDia : completas.slice(0, 20)

  // El promedio solo cuenta rutas normales completas: las de "Abren en la tarde" son de pocas puertas
  const promedios = Object.values(completas.filter(t => !t.reserva).reduce((m, t) => {
    const p = (m[t.seller_id] ||= { id: t.seller_id, n: 0, min: 0, hechas: 0, ventas: 0, vendido: 0, interes: 0 })
    p.ventas += Number(t.ventas); p.vendido += Number(t.vendido)
    p.interes += Number(t.ventas) + Number(t.cotizaciones) + Number(t.citas)
    p.n++; p.min += Number(t.minutos); p.hechas += Number(t.hechas)
    return m
  }, {}))

  return (
    <Card style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="k-display" style={{ fontSize: 20, fontWeight: 700 }}>Tiempos de ruta</div>
          <div style={{ fontSize: 13, color: 'var(--fg-secondary)' }}>De la foto del primer negocio hasta guardar el último</div>
        </div>
        <Segmented value={vista} onChange={setVista}
          options={[{ id: 'dia', label: dateStr === localDateStr() ? 'Hoy' : 'Este día' }, { id: 'completas', label: 'Rutas completas' }]} />
      </div>

      <div style={{ background: 'var(--bg-secondary)', borderRadius: 'var(--r-md)', padding: 14, marginBottom: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <b style={{ fontSize: 15, flex: 1, minWidth: 180 }}>Rendimiento de las rutas completas</b>
          <label style={{ fontSize: 13, color: 'var(--fg-secondary)', display: 'flex', alignItems: 'center', gap: 8 }}>
            Horas de trabajo al día
            <input type="number" min="1" max="14" step="0.5" className="k-input k-input--sm" value={horas}
              onChange={e => cambiarHoras(e.target.value)} style={{ width: 76 }} />
          </label>
        </div>
        {!promedios.length && (
          <div style={{ fontSize: 14, color: 'var(--fg-secondary)', marginTop: 6 }}>
            Con la primera ruta completa verás aquí si les caben más puertas o si son demasiadas, y cuánto rinde cada hora en la calle.
          </div>
        )}
        {promedios.map(p => {
          const porPuerta = p.min / p.hechas
          const asignadas = Math.round(p.hechas / p.n)
          const caben = Math.floor(Number(horas) * 60 / porPuerta)
          const dif = caben - asignadas
          const hrs = p.min / 60
          const kpis = [
            [pesos(p.vendido / hrs), 'vendido por hora'],
            [(p.hechas / hrs).toFixed(1), 'puertas por hora'],
            [p.ventas ? `1 de cada ${Math.round(p.hechas / p.ventas)}` : '0', 'puertas termina en venta'],
            [`${Math.round(p.interes / p.hechas * 100)}%`, 'venta, cotización o cita'],
          ]
          return (
            <div key={p.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <div style={{ flex: '1 1 240px', fontSize: 14 }}>
                <b>{sellersById[p.id]?.name || 'Vendedor'}</b>
                <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2 }}>
                  {duracion(p.min / p.n)} por ruta de {asignadas} puertas · {duracion(porPuerta)} por puerta · {p.n} ruta{p.n > 1 ? 's' : ''}
                </div>
              </div>
              {Number(horas) > 0 && (
                <Pill tone={dif < 0 ? 'coral' : dif >= 3 ? 'success' : 'sky'}>
                  {dif < 0 ? `No le alcanza: caben ${caben}` : dif >= 3 ? `Le caben unas ${dif} puertas más` : 'Va justo con lo asignado'}
                </Pill>
              )}
              <div style={{ flexBasis: '100%', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                {kpis.map(([valor, texto]) => (
                  <div key={texto} style={{ background: 'var(--surface)', borderRadius: 'var(--r-md)', padding: '10px 12px' }}>
                    <div className="k-display" style={{ fontSize: 20, fontWeight: 700 }}>{valor}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--fg-secondary)' }}>{texto}</div>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      {lista.map(t => <Fila key={t.route_id} t={t} seller={sellersById[t.seller_id]} conDia={vista === 'completas'} onVer={onVer} />)}
      {vista === 'dia' && porEmpezar.map(r => (
        <div key={r.id} style={{ padding: '12px 0', borderTop: '1px solid var(--border)', fontSize: 14, color: 'var(--fg-secondary)' }}>
          <b style={{ color: 'var(--fg)' }}>{sellersById[r.seller_id]?.name} · {r.titulo}</b>
          {Number(r.hechas) > 0
            ? ` · lleva ${r.hechas} de ${r.paradas} puertas · sin registros ${dateStr === localDateStr() ? 'hoy' : 'este día'}`
            : ` · aún no empieza (${r.paradas} puertas)`}
        </div>
      ))}
      {!lista.length && (vista === 'completas' || !porEmpezar.length) && (
        <div style={{ padding: '12px 0', borderTop: '1px solid var(--border)', fontSize: 14, color: 'var(--fg-secondary)' }}>
          {vista === 'completas' ? 'Todavía no hay rutas completas en los últimos 30 días.' : 'Nadie tiene ruta asignada este día. Asígnalas en Rutas y sectores.'}
        </div>
      )}
    </Card>
  )
}
