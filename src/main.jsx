import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { cuidarPantalla } from './lib/pantalla'
import './styles/fonts.css'
import './styles/tokens.css'
import './styles/global.css'
import './styles/ui.css'
import 'leaflet/dist/leaflet.css'

cuidarPantalla()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// Registrar Service Worker (solo en producción)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // Versión nueva: se aplica al abrir la app o cuando queda en segundo plano,
  // nunca a media visita.
  const yaHabia = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!yaHabia) return
    // Con una hoja abierta no se recarga: abrir la cámara o WhatsApp también
    // manda la app al fondo, y se perdería lo capturado.
    const recargar = () => { if (!document.querySelector('[role=dialog]')) window.location.reload() }
    if (performance.now() < 15000) recargar()
    document.addEventListener('visibilitychange', () => { if (document.hidden) recargar() })
  })

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(reg => console.info('[SW] registrado:', reg.scope))
      .catch(err => console.warn('[SW] error al registrar:', err))
  })
}
