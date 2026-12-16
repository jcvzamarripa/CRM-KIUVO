import React, { useState } from 'react'
import MandarPDF from '../shared/MandarPDF'
import Icon from '../shared/Icon'
import { IconButton, Card, Sheet, Pill, Segmented, SearchInput, Empty, Bone } from '../ui'
import { useAuth } from '../../contexts/AuthContext'
import { useQuoteHistory } from '../../hooks/useQuoteHistory'
import { generarPDF, nombrePDF, mensajeWhatsApp } from '../../lib/enviarCotizacion'
import { supabase } from '../../lib/supabase'
import { saveFile } from '../../lib/saveFile'

const fmt = n => '$' + Number(n).toLocaleString('es-MX', { minimumFractionDigits: 0 })

const STATUS = {
  draft:    { label: 'Borrador',  tone: undefined },
  sent:     { label: 'Enviada',   tone: 'sky' },
  approved: { label: 'Aprobada',  tone: 'success' },
  rejected: { label: 'Rechazada', tone: 'coral' },
}

const FILTERS = [
  { id: 'all',      label: 'Todas' },
  { id: 'sent',     label: 'Enviadas' },
  { id: 'approved', label: 'Aprobadas' },
  { id: 'draft',    label: 'Borradores' },
  { id: 'rejected', label: 'Rechazadas' },
]

export default function SellerQuotesScreen({ onBack }) {
  const { user } = useAuth()
  const { quotes, loading, reload } = useQuoteHistory({ sellerId: user?.id })
  const [downloading, setDownloading] = useState(null) // quote id being downloaded
  const [mandando, setMandando] = useState(null)   // { q, archivo }
  const [aviso, setAviso] = useState('')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')

  // Al abrir la hoja se arma el PDF: cuando el vendedor toca, ya está listo
  async function mandar(q) {
    setAviso('')
    setMandando({ q, archivo: null })
    try {
      const blob = await generarPDF(q)
      setMandando(m => (m?.q.id === q.id ? { q, archivo: { blob, name: nombrePDF(q) } } : m))
    } catch (e) {
      console.error('[mandar]', e)
      setMandando(null)
      setAviso('No se pudo preparar el PDF. Revisa tu señal e intenta otra vez.')
    }
  }

  async function marcarEnviada(q) {
    if (q.status !== 'draft') return
    await supabase.from('quotes').update({ status: 'sent' }).eq('id', q.id)
    reload()
  }

  async function handleDownload(q) {
    setDownloading(q.id)
    try {
      const blob = await generarPDF(q)
      await saveFile(blob, nombrePDF(q))
    } catch (err) {
      console.error('[handleDownload]', err)
      setAviso('No se pudo preparar el PDF. Revisa tu señal e intenta otra vez.')
    } finally {
      setDownloading(null)
    }
  }

  const filtered = quotes.filter(q => {
    const matchFilter = filter === 'all' || q.status === filter
    const matchSearch = q.prospectName.toLowerCase().includes(search.toLowerCase())
    return matchFilter && matchSearch
  })

  // Group by prospect for easy reading
  const grouped = filtered.reduce((acc, q) => {
    const key = q.prospectName
    if (!acc[key]) acc[key] = []
    acc[key].push(q)
    return acc
  }, {})

  return (
    <div style={{ background: 'var(--bg)', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
      <div className="k-screenhead">
        <IconButton icon="arrow-left" label="Volver" onClick={onBack} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="k-screenhead__title">Mis cotizaciones</div>
          <div style={{ fontSize: 13, color: 'var(--fg-secondary)' }}>{quotes.length} en total</div>
        </div>
        <IconButton icon="refresh" label="Actualizar" onClick={reload} />
      </div>

      <div style={{ padding: '4px 14px 0', flexShrink: 0 }}>
        <SearchInput value={search} onChange={setSearch} placeholder="Buscar por cliente…" />
      </div>

      <div style={{ padding: '12px 14px 4px', flexShrink: 0 }}>
        <Segmented size="lg" surface options={FILTERS} value={filter} onChange={setFilter} style={{ display: 'flex' }} />
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 14px 120px' }}>
        {aviso && <Card style={{ background: 'var(--coral-soft)', color: 'var(--coral-fg)', fontSize: 14, marginBottom: 8 }}>{aviso}</Card>}
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8 }}>
            {[0, 1, 2].map(i => <Bone key={i} h={84} r="var(--r-lg)" />)}
          </div>
        ) : filtered.length === 0 ? (
          <Empty icon="file-invoice">Sin cotizaciones</Empty>
        ) : (
          Object.entries(grouped).map(([prospect, qs]) => (
            <div key={prospect} style={{ marginBottom: 22 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, margin: '10px 4px' }}>
                <span className="k-h3" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{prospect}</span>
                <span style={{ fontSize: 13, color: 'var(--fg-tertiary)', flexShrink: 0 }}>
                  {qs.length} {qs.length === 1 ? 'cotización' : 'cotizaciones'}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {qs.map(q => {
                  const st = STATUS[q.status] || STATUS.draft
                  const isDown = downloading === q.id
                  return (
                    <Card key={q.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 14 }}>
                      <span className="k-iconbtn k-iconbtn--soft" aria-hidden="true">
                        <Icon name="file-invoice" size={22} />
                      </span>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                          <span className="k-num" style={{ fontSize: 20 }}>{fmt(q.total)}</span>
                          <Pill tone={st.tone}>{st.label}</Pill>
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--fg-secondary)', marginTop: 5 }}>
                          {q.quoteNumber ? `Cotización #${q.quoteNumber}` : `#${q.shortId}`} · {q.itemCount} producto{q.itemCount !== 1 ? 's' : ''} · {q.dateStr}
                        </div>
                      </div>

                      <button
                        className="k-iconbtn k-iconbtn--ink"
                        onClick={() => mandar(q)}
                        aria-label="Mandar por WhatsApp"
                        title="Mandar por WhatsApp"
                      >
                        <Icon name="brand-whatsapp" size={20} />
                      </button>
                      <button
                        className="k-iconbtn k-iconbtn--soft"
                        onClick={() => handleDownload(q)}
                        disabled={isDown}
                        aria-label="Descargar PDF"
                        title="Descargar PDF"
                        style={{ opacity: isDown ? 0.6 : 1 }}
                      >
                        {isDown
                          ? <span className="k-spin" style={{ display: 'inline-flex' }}><Icon name="loader" size={20} /></span>
                          : <Icon name="download" size={20} />}
                      </button>
                    </Card>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {mandando && (
        <Sheet title={`Mandar a ${mandando.q.prospectName}`} onClose={() => setMandando(null)}>
          <MandarPDF onMandado={() => marcarEnviada(mandando.q)} archivo={mandando.archivo} telefono={mandando.q.telefono}
            mensaje={mensajeWhatsApp(mandando.q, { deVendedor: true })} />
        </Sheet>
      )}
    </div>
  )
}
