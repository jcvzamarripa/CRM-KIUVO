import React, { useState } from 'react'
import Icon from '../shared/Icon'
import { Sheet, Button, Chip, Card, Label, SearchInput, Empty } from '../ui'
import { useAuth } from '../../contexts/AuthContext'
import { telefono10 } from '../../lib/siguiente'
import { useAdminProspects } from '../../hooks/useAdminProspects'
import { STAGE_BY_ID } from '../../constants/stages'

// ── Plantillas ────────────────────────────────────────────────────
// El contacto a veces es el nombre del negocio: entonces se saluda sin nombre
const hola = p => (p.contact && p.contact !== p.name && p.contact !== p.company ? `Hola ${p.contact}` : 'Hola')

const TEMPLATES = [
  {
    id: 'followup',
    label: 'Seguimiento',
    build: (p, yo) =>
      `${hola(p)}, soy ${yo} de KIUVO 👋\n\nGracias por el tiempo que me dio en ${p.name}. ¿Le quedó alguna duda de lo que platicamos?\n\nSi gusta, paso a enseñárselo funcionando. ¿Le queda mejor mañana o pasado?`,
  },
  {
    id: 'quote',
    label: 'Cotización',
    build: (p, yo) =>
      `${hola(p)}, soy ${yo} de KIUVO.\n\n¿Pudo revisar la cotización de ${p.name}? Si quiere ajustar cantidades o productos, la cambio ahorita mismo.\n\n¿La dejamos así o le movemos algo?`,
  },
  {
    id: 'appointment',
    label: 'Cita',
    build: (p, yo) =>
      `${hola(p)}, soy ${yo} de KIUVO.\n\nMe gustaría visitarle en ${p.name} y enseñarle cómo funciona, son 10 minutos. ¿Le queda mejor en la mañana o en la tarde?`,
  },
  {
    id: 'intro',
    label: 'Presentación',
    build: (p, yo) =>
      `${hola(p)}, soy ${yo} de KIUVO 👋\n\nAyudamos a negocios como ${p.name} a conseguir más reseñas en Google, a que sus clientes regresen y a compartir sus datos con solo acercar el celular.\n\n¿Puedo pasar a enseñárselo? ¿Mañana o pasado?`,
  },
  {
    id: 'close',
    label: 'Cierre',
    build: (p, yo) =>
      `${hola(p)}, soy ${yo} de KIUVO.\n\nTengo lista su propuesta para ${p.name}, solo falta su visto bueno para empezar.\n\n¿Paga en efectivo o prefiere transferencia?`,
  },
  {
    id: 'custom',
    label: 'Personalizado',
    build: () => '',
  },
]

const ELLIPSIS = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }

function StageDot({ color }) {
  return <span style={{ width: 10, height: 10, borderRadius: '50%', background: color || 'var(--fg-tertiary)', flexShrink: 0 }} />
}

// ── Main ──────────────────────────────────────────────────────────
export default function WhatsAppModal({ onClose }) {
  const { prospects } = useAdminProspects({ alcance: 'nuevos' })
  const { profile } = useAuth()
  const yo = (profile?.full_name || '').split(' ')[0] || 'su asesor'
  const [search, setSearch]         = useState('')
  const [selected, setSelected]     = useState(null)   // prospect id
  const [templateId, setTemplateId] = useState('followup')
  const [message, setMessage]       = useState('')
  const [sent, setSent]             = useState(false)

  const prospect  = prospects.find(p => p.id === selected)
  const stage     = prospect ? STAGE_BY_ID[prospect.stage] : null

  const filtered = prospects.filter(p =>
    p.name.toLowerCase().includes(search.toLowerCase()) ||
    (p.contact || '').toLowerCase().includes(search.toLowerCase())
  )

  const selectProspect = (p) => {
    setSelected(p.id)
    const tpl = TEMPLATES.find(t => t.id === templateId)
    if (templateId !== 'custom') setMessage(tpl.build(p, yo))
  }

  const selectTemplate = (tpl) => {
    setTemplateId(tpl.id)
    if (tpl.id === 'custom') {
      setMessage('')
    } else if (prospect) {
      setMessage(tpl.build(prospect, yo))
    }
  }

  const handleSend = () => {
    if (!canSend) return
    const phone = `52${telefono10(prospect.phone)}`
    const url   = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
    window.open(url, '_blank')
    setSent(true)
    setTimeout(onClose, 1600)
  }

  const canSend = !!telefono10(prospect?.phone) && message.trim().length > 0

  if (sent) {
    return (
      <Sheet title="Listo" onClose={onClose}>
        <SentView prospect={prospect} />
      </Sheet>
    )
  }

  return (
    <Sheet
      full
      title="WhatsApp"
      onClose={onClose}
      footer={
        <>
          {prospect && (
            <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginBottom: 10, textAlign: 'center' }}>
              {telefono10(prospect.phone)
                ? <>Se abrirá WhatsApp con {prospect.contact} ({formatPhone(prospect.phone)})</>
                : 'No tiene número guardado. Agrégalo en tu embudo, en Editar datos.'}
            </div>
          )}
          <Button variant="accent" block size="lg" icon="brand-whatsapp" disabled={!canSend} onClick={handleSend}>
            Abrir en WhatsApp
          </Button>
        </>
      }
    >
      {/* Destinatario */}
      <Label>Destinatario</Label>
      {prospect ? (
        <Card style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22 }}>
          <StageDot color={stage?.color} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 600, ...ELLIPSIS }}>{prospect.name}</div>
            <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 2, ...ELLIPSIS }}>
              {prospect.contact} · {formatPhone(prospect.phone)}
            </div>
          </div>
          <Button variant="soft" size="sm" onClick={() => setSelected(null)}>Cambiar</Button>
        </Card>
      ) : (
        <div style={{ marginBottom: 22 }}>
          <SearchInput value={search} onChange={setSearch} placeholder="Buscar prospecto o contacto…" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10, maxHeight: 260, overflowY: 'auto' }}>
            {filtered.length === 0 ? (
              <Empty icon="search">Sin resultados</Empty>
            ) : filtered.map(p => (
              <button key={p.id} type="button" onClick={() => selectProspect(p)} style={{
                display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left',
                minHeight: 56, padding: '10px 14px', borderRadius: 'var(--r-md)', background: 'var(--surface)',
              }}>
                <StageDot color={STAGE_BY_ID[p.stage]?.color} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 500, ...ELLIPSIS }}>{p.name}</div>
                  <div style={{ fontSize: 13, color: 'var(--fg-secondary)', ...ELLIPSIS }}>{p.contact} · {formatPhone(p.phone)}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Plantilla */}
      <Label>Plantilla</Label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 22 }}>
        {TEMPLATES.map(t => (
          <Chip key={t.id} selected={templateId === t.id} onClick={() => selectTemplate(t)}>{t.label}</Chip>
        ))}
      </div>

      {/* Mensaje */}
      <Label>Mensaje</Label>
      <textarea
        className="k-input"
        value={message}
        onChange={e => setMessage(e.target.value)}
        placeholder={prospect ? 'Selecciona una plantilla o escribe tu mensaje…' : 'Primero elige un prospecto…'}
        rows={7}
        style={{ lineHeight: 1.5 }}
      />
      <div style={{ fontSize: 13, color: 'var(--fg-tertiary)', marginTop: 6, textAlign: 'right' }}>
        {message.length} caracteres
      </div>
    </Sheet>
  )
}

function SentView({ prospect }) {
  return (
    <div style={{ padding: '12px 0 24px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, textAlign: 'center' }}>
      <div style={{
        width: 84, height: 84, borderRadius: '50%', background: 'var(--accent)', color: 'var(--accent-fg)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <Icon name="brand-whatsapp" size={40} />
      </div>
      <div className="k-display" style={{ fontSize: 24, fontWeight: 700 }}>¡WhatsApp abierto!</div>
      <div style={{ fontSize: 15, color: 'var(--fg-secondary)', lineHeight: 1.5 }}>
        El mensaje para <b style={{ color: 'var(--fg)' }}>{prospect?.contact}</b> de <b style={{ color: 'var(--fg)' }}>{prospect?.name}</b> está listo para enviar.
      </div>
    </div>
  )
}

function formatPhone(phone) {
  if (!phone) return 'sin teléfono'
  return phone.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3')
}
