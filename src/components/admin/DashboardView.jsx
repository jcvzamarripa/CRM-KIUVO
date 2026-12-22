import React, { useState, useEffect, useCallback } from 'react'
import Icon from '../shared/Icon'
import { Card, Pill, Button, IconButton, Avatar, ProgressBar, Bone, Empty } from '../ui'
import { supabase, isSupabaseConfigured } from '../../lib/supabase'
import { localDateStr, addDays, dayStartISO, monthStartISO } from '../../lib/dates'
import FunnelChart from './FunnelChart'
import ActivityFeed from './ActivityFeed'

const REFRESH_MS = 60000
const META_PUERTAS = 40          // puertas por persona al día
const PAUSA_MIN = 45             // sin registrar más de esto ya no es "en ruta"
const DIAS_GRAFICA = 14

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const INTERES = ['venta', 'cotizacion', 'cita']
const ACCION = { cita: 'Cita', volver: 'Regresar', seguimiento: 'Seguimiento de cotización' }

const pesos = n => '$' + Math.round(Number(n) || 0).toLocaleString('es-MX')
const hora = iso => new Date(iso).toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })
const plural = (n, s, p = s + 's') => `${n} ${Number(n) === 1 ? s : p}`
const primerNombre = n => (n || '').split(' ')[0]

/** "hace 8 min", "hoy 12:07 p.m.", "ayer 5:10 p.m.", "vie 18 dic" */
function cuando(iso) {
  if (!iso) return 'nunca'
  const d = new Date(iso)
  const min = Math.floor((Date.now() - d) / 60000)
  if (min < 1) return 'hace un momento'
  if (min < 60) return `hace ${min} min`
  const dia = localDateStr(d)
  if (dia === localDateStr()) return `hoy ${hora(iso)}`
  if (dia === localDateStr(addDays(-1))) return `ayer ${hora(iso)}`
  return `${DIAS[d.getDay()]} ${d.getDate()} ${MESES[d.getMonth()]}`
}

function tiempo(min) {
  const m = Math.round(min)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

// PostgREST corta en 1000 filas: un mes de puertas de dos personas pasa de eso
async function todas(armar) {
  const filas = []
  for (let i = 0; i < 8; i++) {
    const { data, error } = await armar().range(i * 1000, i * 1000 + 999)
    if (error) throw error
    filas.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return filas
}

async function cargar() {
  const ahora = new Date()
  const hoy = localDateStr(ahora)
  const inicioHoy = dayStartISO(ahora)
  const inicioMes = monthStartISO(ahora)
  const inicioMesPasado = new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1).toISOString()
  const inicioGrafica = dayStartISO(addDays(1 - DIAS_GRAFICA, ahora))
  const desdeVisitas = inicioMes < inicioGrafica ? inicioMes : inicioGrafica

  const [perfiles, visitas, aprobadas, delMes, abiertas, rutas, vencidos, citas] = await Promise.all([
    supabase.from('profiles').select('id, full_name, initials, avatar_color, role, en_campo, goal_amount').order('full_name'),
    todas(() => supabase.from('visits').select('seller_id, outcome, created_at')
      .eq('kind', 'visit').gte('created_at', desdeVisitas).order('created_at', { ascending: true })),
    supabase.from('quotes').select('seller_id, total, approved_at').eq('status', 'approved').gte('approved_at', inicioMesPasado),
    supabase.from('quotes').select('seller_id, status, total, created_at').gte('created_at', inicioMes),
    supabase.from('quotes').select('seller_id, total, created_at').eq('status', 'sent')
      .gte('created_at', dayStartISO(addDays(-30, ahora))),
    supabase.from('v_rutas').select('id, seller_id, titulo, fecha, status, paradas, hechas, reserva')
      .in('status', ['pendiente', 'en_curso']).not('seller_id', 'is', null),
    supabase.from('prospects').select('id, name, owner_id, next_action, next_at, stage_id')
      .is('archived_at', null).not('next_at', 'is', null).lt('next_at', inicioHoy)
      .order('next_at', { ascending: true }).limit(200),
    supabase.from('agenda_events').select('id, date, start_time, name, seller_id')
      .gte('date', hoy).lte('date', localDateStr(addDays(7, ahora))).order('date').order('start_time').limit(50),
  ])
  if (perfiles.error) throw perfiles.error

  const gente = (perfiles.data || []).filter(p => p.role !== 'admin')
  const campo = gente.filter(p => p.en_campo !== false)
  const idsCampo = new Set(campo.map(p => p.id))
  const nombre = Object.fromEntries((perfiles.data || []).map(p => [p.id, p.full_name]))

  // Último registro de cada quien, aunque sea de hace semanas
  const ultimos = Object.fromEntries(await Promise.all(campo.map(p =>
    supabase.from('visits').select('created_at').eq('seller_id', p.id).eq('kind', 'visit')
      .order('created_at', { ascending: false }).limit(1)
      .then(({ data }) => [p.id, data?.[0]?.created_at || null]))))

  const vDeCampo = visitas.filter(v => idsCampo.has(v.seller_id))
  const delDia = v => localDateStr(new Date(v.created_at))
  const ventasMes = (aprobadas.data || []).filter(q => q.approved_at >= inicioMes)
  const ventasPasado = (aprobadas.data || []).filter(q => q.approved_at < inicioMes)
  const suma = filas => filas.reduce((s, q) => s + Number(q.total || 0), 0)

  const vendedores = campo.map(p => {
    const mias = vDeCampo.filter(v => v.seller_id === p.id)
    const hoyMias = mias.filter(v => delDia(v) === hoy)
    const mes = mias.filter(v => v.created_at >= inicioMes)
    const activas = (rutas.data || []).filter(r => r.seller_id === p.id && !r.reserva)
      .sort((a, b) => (a.status === 'en_curso' ? 0 : 1) - (b.status === 'en_curso' ? 0 : 1) || a.fecha.localeCompare(b.fecha))
    const cuenta = (filas, o) => filas.filter(v => v.outcome === o).length
    const vendido = suma(ventasMes.filter(q => q.seller_id === p.id))
    return {
      id: p.id, nombre: p.full_name, iniciales: p.initials, color: p.avatar_color || '#185FA5',
      meta: Number(p.goal_amount) || 0, vendido,
      hoy: hoyMias.length,
      primera: hoyMias[0]?.created_at || null,
      ultimaHoy: hoyMias[hoyMias.length - 1]?.created_at || null,
      ultima: ultimos[p.id],
      ventasHoy: cuenta(hoyMias, 'venta'), cotizHoy: cuenta(hoyMias, 'cotizacion'),
      citasHoy: cuenta(hoyMias, 'cita'), cerradosHoy: cuenta(hoyMias, 'cerrado'),
      ruta: activas[0] || null, otrasRutas: Math.max(0, activas.length - 1),
      vencidos: (vencidos.data || []).filter(x => x.owner_id === p.id).length,
      puertasMes: mes.length,
      diasMes: new Set(mes.map(delDia)).size,
      interesMes: mes.filter(v => INTERES.includes(v.outcome)).length,
      cerradosMes: cuenta(mes, 'cerrado'),
      cotizMes: (delMes.data || []).filter(q => q.seller_id === p.id).length,
    }
  })

  const dias = Array.from({ length: DIAS_GRAFICA }, (_, i) => {
    const d = addDays(i + 1 - DIAS_GRAFICA, ahora)
    const clave = localDateStr(d)
    const delDiaTodas = vDeCampo.filter(v => delDia(v) === clave)
    return {
      clave, etiqueta: DIAS[d.getDay()], numero: d.getDate(), esHoy: clave === hoy,
      total: delDiaTodas.length,
      interes: delDiaTodas.filter(v => INTERES.includes(v.outcome)).length,
      partes: campo.map(p => ({ id: p.id, n: delDiaTodas.filter(v => v.seller_id === p.id).length })),
    }
  })

  const mesCampo = vDeCampo.filter(v => v.created_at >= inicioMes)
  const inicioSemana = dayStartISO(addDays(-((ahora.getDay() + 6) % 7), ahora))
  return {
    vendedores, dias, hoy,
    equipo: {
      vendido: suma(ventasMes), ventas: ventasMes.length,
      vendidoPasado: suma(ventasPasado),
      meta: campo.reduce((s, p) => s + (Number(p.goal_amount) || 0), 0),
      otros: suma(ventasMes.filter(q => !idsCampo.has(q.seller_id))),
      puertasHoy: vDeCampo.filter(v => delDia(v) === hoy).length,
      puertasSemana: vDeCampo.filter(v => v.created_at >= inicioSemana).length,
      puertasMes: mesCampo.length,
      interesMes: mesCampo.filter(v => INTERES.includes(v.outcome)).length,
      cerradosMes: mesCampo.filter(v => v.outcome === 'cerrado').length,
      abiertas: (abiertas.data || []).length, abiertasMonto: suma(abiertas.data || []),
    },
    vencidos: (vencidos.data || []).map(x => ({ ...x, vendedor: nombre[x.owner_id] || 'Sin vendedor' })),
    citas: (citas.data || []).map(c => ({ ...c, vendedor: nombre[c.seller_id] || '' })),
    cargado: Date.now(),
  }
}

function useResumen() {
  const [estado, setEstado] = useState({ datos: null, cargando: true, error: null })
  const recargar = useCallback(() => {
    if (!isSupabaseConfigured) { setEstado({ datos: null, cargando: false, error: null }); return }
    cargar()
      .then(datos => setEstado({ datos, cargando: false, error: null }))
      .catch(e => setEstado(s => ({ ...s, cargando: false, error: e.message || 'Sin conexión' })))
  }, [])

  useEffect(() => {
    recargar()
    const t = setInterval(() => { if (!document.hidden) recargar() }, REFRESH_MS)
    const alVolver = () => { if (!document.hidden) recargar() }
    document.addEventListener('visibilitychange', alVolver)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', alVolver) }
  }, [recargar])

  return { ...estado, recargar }
}

// ── Cómo va cada quien hoy ──────────────────────────────────────────
function estadoDe(s) {
  const ahora = new Date()
  if (s.ultimaHoy) {
    const min = (ahora - new Date(s.ultimaHoy)) / 60000
    return min <= PAUSA_MIN
      ? { tono: 'accent', icono: 'navigation', texto: 'En ruta', detalle: `Último registro ${cuando(s.ultimaHoy)}` }
      : { tono: 'warning', icono: 'clock', texto: `Sin registrar hace ${tiempo(min)}`, detalle: `Último registro a las ${hora(s.ultimaHoy)}` }
  }
  const temprano = ahora.getHours() < 10
  const ultimo = s.ultima ? `Último registro: ${cuando(s.ultima)}` : 'Nunca ha registrado una puerta'
  if (ahora.getDay() === 0) return { tono: undefined, icono: 'clock', texto: 'Domingo', detalle: ultimo }
  return temprano
    ? { tono: 'sky', icono: 'clock', texto: 'Aún no empieza', detalle: ultimo }
    : { tono: 'coral', icono: 'alert-triangle', texto: 'No ha registrado nada hoy', detalle: ultimo }
}

function TarjetaVendedor({ s, onVer, onRutas }) {
  const e = estadoDe(s)
  const resultados = [
    s.ventasHoy && plural(s.ventasHoy, 'venta'),
    s.cotizHoy && plural(s.cotizHoy, 'cotización', 'cotizaciones'),
    s.citasHoy && plural(s.citasHoy, 'cita'),
    s.cerradosHoy && plural(s.cerradosHoy, 'cerrado'),
  ].filter(Boolean)
  return (
    <Card style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <Avatar name={s.nombre} initials={s.iniciales} color={s.color} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.nombre}</div>
          <div className="k-muted" style={{ fontSize: 13, marginTop: 1 }}>{e.detalle}</div>
        </div>
        <Pill tone={e.tono} icon={e.icono}>{e.texto}</Pill>
      </div>

      <div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
          <span className="k-num" style={{ fontSize: 40, lineHeight: 1 }}>{s.hoy}</span>
          <span className="k-muted" style={{ fontSize: 15 }}>de {META_PUERTAS} puertas hoy</span>
          {s.primera && <span className="k-dim" style={{ fontSize: 13, marginLeft: 'auto' }}>desde las {hora(s.primera)}</span>}
        </div>
        <div style={{ marginTop: 10 }}><ProgressBar value={s.hoy} max={META_PUERTAS} color={s.hoy >= META_PUERTAS ? 'var(--accent)' : 'var(--primary-bg)'} /></div>
        {resultados.length > 0 && <div style={{ fontSize: 14, marginTop: 10 }}>{resultados.join(' · ')}</div>}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        {s.ruta ? (
          <Pill tone="sky" icon="navigation">{s.ruta.titulo} · {s.ruta.hechas} de {s.ruta.paradas}</Pill>
        ) : (
          <button type="button" onClick={onRutas}><Pill tone="coral" icon="alert-triangle">Sin ruta asignada · asignar</Pill></button>
        )}
        {s.ruta && Number(s.ruta.paradas) - Number(s.ruta.hechas) < 10 && !s.otrasRutas && (
          <button type="button" onClick={onRutas}><Pill tone="warning">Le quedan {Number(s.ruta.paradas) - Number(s.ruta.hechas)} puertas · asignar la siguiente</Pill></button>
        )}
        {s.vencidos > 0 && <Pill tone="coral">{plural(s.vencidos, 'seguimiento vencido', 'seguimientos vencidos')}</Pill>}
        <div style={{ flex: 1 }} />
        <Button variant="soft" size="sm" onClick={onVer}>Ver recorrido</Button>
      </div>
    </Card>
  )
}

function Dato({ etiqueta, valor, sub, tono, children }) {
  return (
    <Card tone={tono} style={{ padding: 18, minWidth: 0 }}>
      <div style={{ fontSize: 13, fontWeight: 500, opacity: tono ? 0.8 : 1 }} className={tono ? undefined : 'k-muted'}>{etiqueta}</div>
      <div className="k-num" style={{ fontSize: 30, marginTop: 6 }}>{valor}</div>
      {children}
      {sub && <div style={{ fontSize: 13, marginTop: 6, opacity: tono ? 0.8 : 1 }} className={tono ? undefined : 'k-dim'}>{sub}</div>}
    </Card>
  )
}

// ── Puertas por día ─────────────────────────────────────────────────
function PuertasPorDia({ dias, vendedores }) {
  const max = Math.max(...dias.map(d => d.total), vendedores.length * META_PUERTAS, 1)
  const hay = dias.some(d => d.total > 0)
  const ALTO = 170
  return (
    <Card style={{ padding: 20, height: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12, marginBottom: 16 }}>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div className="k-h2">Puertas tocadas por día</div>
          <div className="k-muted" style={{ fontSize: 13, marginTop: 2 }}>Últimas dos semanas · la línea es la meta del equipo ({vendedores.length * META_PUERTAS})</div>
        </div>
        <div className="k-muted" style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13 }}>
          {vendedores.map(s => (
            <span key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} />{primerNombre(s.nombre)}
            </span>
          ))}
        </div>
      </div>
      {!hay ? (
        <div style={{ height: ALTO + 40, display: 'flex', justifyContent: 'center' }}>
          <Empty icon="chart-bar">Nadie ha registrado puertas en dos semanas.</Empty>
        </div>
      ) : (
        <div style={{ position: 'relative', display: 'flex', alignItems: 'flex-end', gap: 6, height: ALTO + 44 }}>
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: 44 + (vendedores.length * META_PUERTAS / max) * ALTO, borderTop: '2px dashed var(--border-strong)' }} />
          {dias.map(d => (
            <div key={d.clave} title={`${d.total} puertas · ${d.interes} con interés`} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <div className="k-muted" style={{ fontSize: 12, fontWeight: 600, marginBottom: 4, fontVariantNumeric: 'tabular-nums' }}>{d.total || ''}</div>
              <div style={{ width: '100%', maxWidth: 40, display: 'flex', flexDirection: 'column-reverse', borderRadius: '8px 8px 3px 3px', overflow: 'hidden', background: d.total ? 'transparent' : 'var(--bg-tertiary)', height: d.total ? (d.total / max) * ALTO : 4 }}>
                {d.partes.map(p => p.n > 0 && (
                  <div key={p.id} style={{ flex: p.n, background: vendedores.find(s => s.id === p.id)?.color }} />
                ))}
              </div>
              <div style={{ height: 40, paddingTop: 6, textAlign: 'center', fontSize: 12, lineHeight: 1.3, fontWeight: d.esHoy ? 700 : 400 }} className={d.esHoy ? undefined : 'k-muted'}>
                {d.etiqueta}<br />{d.numero}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

// ── El mes, por vendedor ────────────────────────────────────────────
function TablaMes({ vendedores, mes }) {
  return (
    <Card flush style={{ height: '100%' }}>
      <div style={{ padding: '20px 20px 8px' }}>
        <div className="k-h2">Cómo va cada quien en {mes}</div>
        <div className="k-muted" style={{ fontSize: 13, marginTop: 2 }}>Interés = puertas que terminaron en venta, cotización o cita</div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="k-table">
          <thead>
            <tr>{['Vendedor', 'Días en calle', 'Puertas', 'Por día', 'Interés', 'Cotizaciones', 'Vendido', 'Meta'].map((h, i) => (
              <th key={h} style={{ textAlign: i ? 'right' : 'left' }}>{h}</th>
            ))}</tr>
          </thead>
          <tbody>
            {vendedores.map(s => {
              const abiertas = s.puertasMes - s.cerradosMes
              const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
              return (
                <tr key={s.id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <Avatar name={s.nombre} initials={s.iniciales} color={s.color} size="sm" />
                      <span style={{ fontWeight: 600 }}>{s.nombre}</span>
                    </div>
                  </td>
                  <td style={num}>{s.diasMes}</td>
                  <td style={num}>{s.puertasMes}</td>
                  <td style={num}>{s.diasMes ? Math.round(s.puertasMes / s.diasMes) : '—'}</td>
                  <td style={num}>{abiertas > 0 ? `${s.interesMes} · ${Math.round(s.interesMes / abiertas * 100)}%` : '—'}</td>
                  <td style={num}>{s.cotizMes}</td>
                  <td style={{ ...num, fontWeight: 600 }}>{pesos(s.vendido)}</td>
                  <td style={{ minWidth: 130 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                      <div style={{ flex: 1, maxWidth: 70 }}><ProgressBar value={s.vendido} max={s.meta || 1} /></div>
                      <span style={{ ...num, fontWeight: 600, minWidth: 38 }}>{s.meta ? Math.round(s.vendido / s.meta * 100) : 0}%</span>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// ── Lo que nadie atendió ────────────────────────────────────────────
function PorAtender({ vencidos, citas, hoy, onNav }) {
  const dias = iso => Math.max(1, Math.round((new Date(hoy + 'T00:00') - new Date(localDateStr(new Date(iso)) + 'T00:00')) / 86400000))
  const citasHoy = citas.filter(c => c.date === hoy)
  const proximas = citas.filter(c => c.date > hoy)
  const fila = { padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }
  return (
    <Card flush style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: '20px 20px 12px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div className="k-h2">Por atender</div>
          <div className="k-muted" style={{ fontSize: 13, marginTop: 2 }}>Seguimientos que ya pasaron de fecha y citas que vienen</div>
        </div>
        {vencidos.length > 0 && <Pill tone="coral">{plural(vencidos.length, 'vencido')}</Pill>}
      </div>
      {!vencidos.length && !citas.length && <Empty icon="circle-check">Todo al corriente.</Empty>}
      {citasHoy.map(c => (
        <div key={c.id} style={fila}>
          <Pill tone="accent" icon="calendar">Hoy {String(c.start_time).slice(0, 5)}</Pill>
          <div style={{ flex: 1, minWidth: 0, fontSize: 14 }}><b style={{ fontWeight: 600 }}>{c.name}</b><span className="k-muted"> · {primerNombre(c.vendedor)}</span></div>
        </div>
      ))}
      {vencidos.slice(0, 7).map(p => (
        <div key={p.id} style={fila}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</div>
            <div className="k-muted" style={{ fontSize: 13, marginTop: 1 }}>{ACCION[p.next_action] || 'Seguimiento'} · {primerNombre(p.vendedor)}</div>
          </div>
          <Pill tone="coral">hace {plural(dias(p.next_at), 'día')}</Pill>
        </div>
      ))}
      {vencidos.length > 7 && (
        <button type="button" onClick={() => onNav('pipeline')} style={{ ...fila, width: '100%', fontSize: 14, fontWeight: 600 }}>
          Ver los otros {vencidos.length - 7} en el embudo <Icon name="arrow-right" size={16} />
        </button>
      )}
      {proximas.length > 0 && (
        <button type="button" onClick={() => onNav('agenda')} style={{ ...fila, width: '100%', textAlign: 'left' }}>
          <Icon name="calendar" size={18} />
          <span style={{ flex: 1, fontSize: 14 }}>{plural(proximas.length, 'cita')} en los próximos 7 días</span>
          <Icon name="arrow-right" size={16} />
        </button>
      )}
    </Card>
  )
}

export default function DashboardView({ onNav }) {
  const { datos, cargando, error, recargar } = useResumen()
  const [, setTic] = useState(0)
  // Los "hace 8 min" avanzan solos
  useEffect(() => { const t = setInterval(() => setTic(n => n + 1), 30000); return () => clearInterval(t) }, [])

  if (cargando && !datos) {
    return (
      <div className="admin-dashboard-scroll">
        <div className="adm-hoy" style={{ marginBottom: 12 }}>{[0, 1].map(i => <Card key={i} style={{ padding: 18 }}><Bone w="50%" h={18} /><Bone h={40} style={{ marginTop: 16 }} /><Bone h={12} style={{ marginTop: 16 }} /></Card>)}</div>
        <div className="admin-kpi-grid adm-kpi4">{[0, 1, 2, 3].map(i => <Card key={i} style={{ padding: 18 }}><Bone w="55%" h={12} /><Bone w="70%" h={30} style={{ marginTop: 10 }} /></Card>)}</div>
      </div>
    )
  }
  if (!datos) {
    return <div className="admin-dashboard-scroll"><Card>No se pudo cargar el resumen{error ? `: ${error}` : ''}. <Button size="sm" variant="soft" onClick={recargar}>Reintentar</Button></Card></div>
  }

  const { vendedores, equipo, dias, vencidos, citas, hoy } = datos
  const ahora = new Date()
  const mes = NOMBRE_MES[ahora.getMonth()]
  const diasDelMes = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0).getDate()
  const restan = diasDelMes - ahora.getDate()
  const falta = Math.max(0, equipo.meta - equipo.vendido)
  const abiertasMes = equipo.puertasMes - equipo.cerradosMes
  const nadieHoy = vendedores.length > 0 && equipo.puertasHoy === 0 && ahora.getHours() >= 10 && ahora.getDay() !== 0
  const ultimoDelEquipo = vendedores.map(s => s.ultima).filter(Boolean).sort().pop()

  return (
    <div className="admin-dashboard-scroll">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <div className="k-display" style={{ fontSize: 20, fontWeight: 700, flex: 1, minWidth: 160 }}>Hoy en la calle</div>
        <span className="k-dim" style={{ fontSize: 13 }}>
          {error ? 'Sin conexión · ' : ''}Actualizado {cuando(new Date(datos.cargado).toISOString())} · se actualiza solo cada minuto
        </span>
        <IconButton icon="refresh" label="Actualizar" onClick={recargar} />
      </div>

      {nadieHoy && (
        <Card style={{ background: 'var(--coral-soft)', color: 'var(--coral-fg)', marginBottom: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <Icon name="alert-triangle" size={22} />
          <div style={{ flex: 1, minWidth: 220 }}>
            <b>Hoy nadie ha registrado una sola puerta.</b>
            <div style={{ fontSize: 14, marginTop: 2 }}>
              {ultimoDelEquipo ? `El último registro del equipo fue ${cuando(ultimoDelEquipo)}. ` : ''}
              Si andan en la calle, que abran la app con internet: lo que guardaron sin señal se envía solo.
            </div>
          </div>
        </Card>
      )}

      <div className="adm-hoy">
        {vendedores.map(s => <TarjetaVendedor key={s.id} s={s} onVer={() => onNav('field')} onRutas={() => onNav('territory')} />)}
        {!vendedores.length && <Card className="k-muted">No hay vendedores marcados "en campo". Márcalos en Equipo.</Card>}
      </div>

      <div className="k-display" style={{ fontSize: 20, fontWeight: 700, margin: '20px 0 12px' }}>El mes · {mes}</div>
      <div className="admin-kpi-grid adm-kpi4">
        <Dato tono="ink" etiqueta={`Vendido en ${mes}`} valor={pesos(equipo.vendido)}
          sub={equipo.meta ? (falta ? `Faltan ${pesos(falta)} · ${restan > 0 ? `${pesos(falta / restan)} al día en ${plural(restan, 'día')}` : 'hoy cierra el mes'}` : 'Meta del equipo cumplida') : plural(equipo.ventas, 'venta')}>
          {equipo.meta > 0 && (
            <div style={{ marginTop: 10 }}>
              <ProgressBar value={equipo.vendido} max={equipo.meta} color="var(--accent)" track="rgba(255,255,255,0.16)" />
              <div style={{ fontSize: 13, opacity: 0.8, marginTop: 6 }}>{Math.round(equipo.vendido / equipo.meta * 100)}% de {pesos(equipo.meta)} · {plural(equipo.ventas, 'venta')}</div>
            </div>
          )}
        </Dato>
        <Dato etiqueta="Puertas tocadas" valor={equipo.puertasMes}
          sub={`${equipo.puertasSemana} esta semana · ${equipo.puertasHoy} hoy`} />
        <Dato etiqueta="Puertas con interés" valor={abiertasMes > 0 ? `${Math.round(equipo.interesMes / abiertasMes * 100)}%` : '—'}
          sub={abiertasMes > 0 ? `${equipo.interesMes} de ${abiertasMes} negocios abiertos · ${equipo.cerradosMes} estaban cerrados` : 'Venta, cotización o cita'} />
        <Dato etiqueta="Cotizaciones sin respuesta" valor={equipo.abiertas}
          sub={equipo.abiertas ? `${pesos(equipo.abiertasMonto)} en juego · últimos 30 días` : 'Ninguna en los últimos 30 días'} />
      </div>

      <div className="admin-chart-grid">
        <div className="admin-col-8"><PuertasPorDia dias={dias} vendedores={vendedores} /></div>
        <div className="admin-col-4"><PorAtender vencidos={vencidos} citas={citas} hoy={hoy} onNav={onNav} /></div>
      </div>

      <div className="admin-chart-grid">
        <div className="admin-col-8"><TablaMes vendedores={vendedores} mes={mes} /></div>
        <div className="admin-col-4"><FunnelChart /></div>
      </div>

      <div className="admin-chart-grid" style={{ marginBottom: 0 }}>
        <div className="admin-col-12"><ActivityFeed /></div>
      </div>
    </div>
  )
}
