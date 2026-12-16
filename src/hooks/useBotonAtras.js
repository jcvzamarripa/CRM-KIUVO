import { useEffect, useRef } from 'react'

/**
 * "Atrás" (botón de Android o deslizar desde la orilla) como en una app nativa:
 * cierra la ventana abierta, luego regresa a Inicio, y solo desde ahí sale.
 */
export function useBotonAtras(enInicio, irAInicio) {
  const ref = useRef()
  ref.current = { enInicio, irAInicio }

  useEffect(() => {
    const alRegresar = () => {
      const cerrar = [...document.querySelectorAll('[role=dialog] [aria-label="Cerrar"]')].pop()
      if (cerrar) cerrar.click()
      else if (!ref.current.enInicio) ref.current.irAInicio()
      else return
      poner()
    }
    // Un paso de historial de reserva, para que "atrás" no salga de la app.
    // Se repone al volver a tocar: así, atrás dos veces seguidas en Inicio sí sale.
    poner()
    window.addEventListener('popstate', alRegresar)
    window.addEventListener('click', poner, true)
    return () => {
      window.removeEventListener('popstate', alRegresar)
      window.removeEventListener('click', poner, true)
    }
  }, [])
}

function poner() {
  if (!window.history.state?.kiuvo) window.history.pushState({ ...window.history.state, kiuvo: true }, '')
}
