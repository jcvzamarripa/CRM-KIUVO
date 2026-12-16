import React, { useState } from 'react'
import { Button } from '../ui'
import { saveFile } from '../../lib/saveFile'
import { telefono10 } from '../../lib/siguiente'

/**
 * Manda el PDF como archivo por WhatsApp. El enlace de WhatsApp a un número no
 * acepta adjuntos, y la hoja de compartir no acepta número: por eso son dos pasos.
 * archivo: { blob, name }, o null mientras se prepara.
 * onReintentar: solo si no se pudo preparar.
 */
export default function MandarPDF({ archivo, telefono = '', mensaje, onTelefono, onMandado, onReintentar }) {
  const [numero, setNumero] = useState(telefono10(telefono))
  const [aviso, setAviso] = useState('')

  function abrirChat() {
    const tel = telefono10(numero)
    if (tel !== telefono10(telefono)) onTelefono?.(tel)
    window.open(`https://wa.me/52${tel}?text=${encodeURIComponent(mensaje)}`, '_blank')
  }

  async function mandar() {
    setAviso('')
    const file = new File([archivo.blob], archivo.name, { type: 'application/pdf' })
    const esTelefono = window.matchMedia('(pointer: coarse)').matches
    if (esTelefono && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); onMandado?.(); return }
      catch (e) { if (e?.name === 'AbortError') return }
    }
    await saveFile(archivo.blob, archivo.name)
    onMandado?.()
    setAviso('El PDF se descargó. Adjúntalo en el chat del cliente.')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      <input className="k-input" type="tel" inputMode="tel" aria-label="WhatsApp del cliente" value={numero}
        onChange={e => setNumero(e.target.value)} placeholder="WhatsApp del cliente (10 dígitos)" />
      <Button variant="primary" size="lg" block icon="brand-whatsapp" disabled={!telefono10(numero)} onClick={abrirChat}>
        1. Abrir su chat
      </Button>
      {onReintentar
        ? <Button variant="accent" size="lg" block icon="refresh" onClick={onReintentar}>Volver a preparar el PDF</Button>
        : <Button variant="accent" size="lg" block icon="send" loading={!archivo} disabled={!archivo} onClick={mandar}>
            {archivo ? '2. Mandar el PDF' : 'Preparando el PDF…'}
          </Button>}
      <div style={{ fontSize: 13, color: 'var(--fg-secondary)', textAlign: 'center', lineHeight: 1.4 }}>
        {aviso || 'Manda primero el mensaje: así el cliente queda hasta arriba en WhatsApp al escoger a quién va el PDF.'}
      </div>
    </div>
  )
}
