import React, { useState, useEffect } from 'react'
import Icon from '../shared/Icon'
import { useSellers } from '../../hooks/useSellers'
import { supabase, isSupabaseConfigured } from '../../lib/supabase'
import { monthStartISO } from '../../lib/dates'
import { Card, Button, IconButton, Pill, Label, Avatar, Segmented, SearchInput, Modal, Empty, ProgressBar } from '../ui'

const fmt = n => '$' + Math.round(n || 0).toLocaleString('es-MX')
const pctDe = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0)

const RESULTADO = {
  venta: 'Venta', cotizacion: 'Pidió cotización', cita: 'Agendó cita', volver: 'Pidió que regrese',
  no_estaba: 'No estaba el encargado', no_interesa: 'No le interesa', cerrado: 'Estaba cerrado',
}
const cuando = iso => new Date(iso).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

// ─── Alta de vendedores ───────────────────────────────────────────────────────
function InviteModal({ onClose }) {
  return (
    <Modal title="Agregar vendedor" onClose={onClose} footer={<Button block onClick={onClose}>Entendido</Button>}>
      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', padding: '4px 0 8px' }}>
        <span className="k-avatar" style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}>
          <Icon name="user-plus" size={20} />
        </span>
        <div style={{ fontSize: 15, lineHeight: 1.5 }}>
          Las cuentas nuevas se crean desde Supabase (Authentication → Users). Al crearse, el vendedor aparece aquí automáticamente.
          <div className="k-muted" style={{ fontSize: 13, marginTop: 10 }}>
            Toda cuenta nueva entra como vendedor. Aquí le pones su meta y decides si sale a campo.
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ─── Detalle ──────────────────────────────────────────────────────────────────
function SellerDetail({ seller, onCambio, onClose }) {
  const [enCampo, setEnCampo] = useState(seller.enCampo)
  const [meta, setMeta] = useState(seller.goal)
  const [editando, setEditando] = useState(false)
  const [borrador, setBorrador] = useState(String(seller.goal))
  const [error, setError] = useState('')
  const [mes, setMes] = useState(null)
  const [recientes, setRecientes] = useState(null)

  useEffect(() => {
    if (!isSupabaseConfigured) return
    let vigente = true
    const desde = monthStartISO()
    Promise.all([
      supabase.from('visits').select('id', { count: 'exact', head: true }).eq('seller_id', seller.id).eq('kind', 'visit').gte('created_at', desde),
      supabase.from('quotes').select('id', { count: 'exact', head: true }).eq('seller_id', seller.id).neq('status', 'draft').gte('created_at', desde),
      supabase.from('visits').select('id, outcome, created_at, prospect:prospects ( name ), business:businesses ( name )')
        .eq('seller_id', seller.id).eq('kind', 'visit').order('created_at', { ascending: false }).limit(8),
    ]).then(([puertas, cotiz, ultimas]) => {
      if (!vigente) return
      setMes({ puertas: puertas.count || 0, cotizaciones: cotiz.count || 0 })
      setRecientes(ultimas.data || [])
    })
    return () => { vigente = false }
  }, [seller.id])

  async function cambiarEnCampo() {
    const nuevo = !enCampo
    setError('')
    const { error: e } = await supabase.from('profiles').update({ en_campo: nuevo }).eq('id', seller.id)
    if (e) { setError('No se pudo guardar: ' + e.message); return }
    setEnCampo(nuevo); onCambio()
  }

  async function guardarMeta() {
    const v = parseInt(borrador.replace(/\D/g, ''), 10)
    if (!(v > 0)) { setEditando(false); return }
    setError('')
    const { error: e } = await supabase.from('profiles').update({ goal_amount: v }).eq('id', seller.id)
    if (e) { setError('No se pudo guardar: ' + e.message); return }
    // La meta del mes vive en dos lados: se mantienen iguales
    await supabase.from('seller_goals').update({ goal_ventas: v, updated_at: new Date().toISOString() }).eq('seller_id', seller.id).eq('period', 'Mes')
    setMeta(v); setEditando(false); onCambio()
  }

  const pct = pctDe(seller.current, meta)
  const datos = [
    { label: 'Vendido este mes', value: fmt(seller.current) },
    { label: 'Puertas este mes', value: mes ? mes.puertas : '…' },
    { label: 'Cotizaciones este mes', value: mes ? mes.cotizaciones : '…' },
    { label: 'Prospectos a su cargo', value: seller.prospects },
  ]

  return (
    <Modal title="Vendedor" onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 }}>
        <Avatar initials={seller.init} color={seller.color} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="k-h2">{seller.name}</div>
          <div className="k-muted" style={{ fontSize: 13, marginTop: 2 }}>Último registro: {seller.lastSeen}</div>
        </div>
        <Pill tone={enCampo ? 'success' : undefined}>{enCampo ? 'Sale a campo' : 'No sale a campo'}</Pill>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 16 }}>
        {datos.map(m => (
          <Card key={m.label} style={{ padding: 14 }}>
            <div className="k-muted" style={{ fontSize: 13 }}>{m.label}</div>
            <div className="k-num" style={{ fontSize: 22, marginTop: 8 }}>{m.value}</div>
          </Card>
        ))}
      </div>

      <Label>Meta de ventas del mes</Label>
      <Card style={{ marginBottom: 16 }}>
        {editando ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <input autoFocus className="k-input" inputMode="numeric" value={borrador}
              onChange={e => setBorrador(e.target.value.replace(/\D/g, ''))}
              onKeyDown={e => { if (e.key === 'Enter') guardarMeta(); if (e.key === 'Escape') setEditando(false) }} />
            <IconButton icon="check" label="Guardar meta" variant="ink" onClick={guardarMeta} />
            <IconButton icon="x" label="Cancelar" variant="soft" onClick={() => setEditando(false)} />
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="k-num" style={{ fontSize: 24, flex: 1 }}>{fmt(meta)}</span>
            <span className="k-num" style={{ fontSize: 18 }}>{pct}%</span>
            <IconButton icon="pencil" label="Cambiar meta" variant="soft" iconSize={18} onClick={() => { setBorrador(String(meta)); setEditando(true) }} />
          </div>
        )}
        <div style={{ marginTop: 10 }}><ProgressBar value={seller.current} max={meta || 1} color={pct >= 80 ? 'var(--success)' : 'var(--primary-bg)'} /></div>
        <div className="k-dim" style={{ fontSize: 13, marginTop: 6 }}>Es la misma meta que ve en su celular.</div>
      </Card>

      <Label>Trabajo en campo</Label>
      <Card style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Icon name={enCampo ? 'circle-check' : 'circle-dashed'} size={20} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 500 }}>{enCampo ? 'Sale a campo' : 'No está saliendo'}</div>
          <div className="k-dim" style={{ fontSize: 13 }}>
            {enCampo ? 'Cuenta en el Resumen, en Supervisión y al asignar rutas' : 'No cuenta en los números del equipo ni aparece al asignar rutas. Su cuenta sigue funcionando'}
          </div>
        </div>
        <Button variant="soft" size="sm" onClick={cambiarEnCampo}>{enCampo ? 'Quitar' : 'Activar'}</Button>
      </Card>
      {error && <div style={{ color: 'var(--coral-fg)', fontSize: 14, marginBottom: 12 }}>{error}</div>}

      <Label>Últimas puertas</Label>
      {!recientes ? (
        <div className="k-dim" style={{ fontSize: 14 }}>Cargando…</div>
      ) : recientes.length === 0 ? (
        <Empty icon="history">Todavía no registra ninguna puerta.</Empty>
      ) : (
        <Card flush>
          {recientes.map(v => (
            <div key={v.id} className="k-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {v.prospect?.name || v.business?.name || 'Negocio'}
                </div>
                <div className="k-dim" style={{ fontSize: 12, marginTop: 2 }}>{cuando(v.created_at)}</div>
              </div>
              <Pill tone={v.outcome === 'venta' ? 'accent' : undefined}>{RESULTADO[v.outcome] || 'Visita'}</Pill>
            </div>
          ))}
        </Card>
      )}
    </Modal>
  )
}

// ─── Vista ────────────────────────────────────────────────────────────────────
export default function TeamView() {
  const { sellers, loading, reload } = useSellers()
  const [search, setSearch] = useState('')
  const [filtro, setFiltro] = useState('campo')
  const [abierto, setAbierto] = useState(null)
  const [showInvite, setShowInvite] = useState(false)

  const q = search.trim().toLowerCase()
  const visibles = sellers
    .filter(s => (filtro === 'todos' || s.enCampo) && (!q || s.name.toLowerCase().includes(q)))
    .sort((a, b) => (b.enCampo - a.enCampo) || (b.current - a.current) || a.name.localeCompare(b.name))
  const fuera = sellers.filter(s => !s.enCampo).length

  return (
    <div className="sv-scroll" style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <SearchInput small value={search} onChange={setSearch} placeholder="Buscar vendedor…" style={{ flex: '1 1 220px', maxWidth: 320 }} />
        <Segmented value={filtro} onChange={setFiltro}
          options={[{ id: 'campo', label: 'En campo' }, { id: 'todos', label: `Todos${fuera ? ` (${sellers.length})` : ''}` }]} />
        <div style={{ flex: 1 }} />
        <Button variant="accent" icon="user-plus" onClick={() => setShowInvite(true)}>Agregar vendedor</Button>
      </div>

      <Card flush>
        {loading && !sellers.length ? (
          <div className="k-dim" style={{ padding: 20 }}>Cargando equipo…</div>
        ) : visibles.length === 0 ? (
          <Empty icon="users-group">{filtro === 'campo' ? 'Nadie está marcado "en campo". Cámbialo en Todos.' : 'Sin vendedores.'}</Empty>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="k-table k-table--click" style={{ minWidth: 720 }}>
              <thead>
                <tr>
                  {['Vendedor', 'Meta del mes', 'Prospectos', 'Vendido en total', 'Último registro', ''].map((h, i) => (
                    <th key={i} style={{ textAlign: i < 2 ? 'left' : 'center' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibles.map(s => {
                  const pct = pctDe(s.current, s.goal)
                  return (
                    <tr key={s.id} onClick={() => setAbierto(s)} style={{ opacity: s.enCampo ? 1 : 0.6 }}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <Avatar initials={s.init} color={s.color} />
                          <div>
                            <div style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{s.name}</div>
                            <div className="k-dim" style={{ fontSize: 12, marginTop: 1 }}>{s.enCampo ? 'Sale a campo' : 'No sale a campo'}</div>
                          </div>
                        </div>
                      </td>
                      <td style={{ minWidth: 210 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                          <span className="k-num" style={{ fontSize: 16 }}>{pct}%</span>
                          <span className="k-dim" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{fmt(s.current)} / {fmt(s.goal)}</span>
                        </div>
                        <ProgressBar value={s.current} max={s.goal || 1} color={pct >= 80 ? 'var(--success)' : 'var(--primary-bg)'} height={6} />
                      </td>
                      <td style={{ textAlign: 'center' }}><span className="k-num" style={{ fontSize: 16 }}>{s.prospects}</span></td>
                      <td style={{ textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{fmt(s.won)}</td>
                      <td className="k-dim" style={{ textAlign: 'center', fontSize: 13, whiteSpace: 'nowrap' }}>{s.lastSeen}</td>
                      <td style={{ textAlign: 'center', width: 40 }}><Icon name="chevron-right" size={18} color="var(--fg-tertiary)" /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {abierto && <SellerDetail key={abierto.id} seller={abierto} onCambio={reload} onClose={() => setAbierto(null)} />}
      {showInvite && <InviteModal onClose={() => setShowInvite(false)} />}
    </div>
  )
}
