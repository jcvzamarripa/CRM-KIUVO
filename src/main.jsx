import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './styles/tokens.css'
import './styles/global.css'
import './styles/ui.css'
import 'leaflet/dist/leaflet.css'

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
    if (performance.now() < 15000) { window.location.reload(); return }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) window.location.reload()
    }, { once: true })
  })

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(reg => console.info('[SW] registrado:', reg.scope))
      .catch(err => console.warn('[SW] error al registrar:', err))
  })
}
