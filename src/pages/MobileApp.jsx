import React, { useState, useEffect, useRef, Suspense, lazy } from 'react'
import { useNotifications } from '../hooks/useNotifications'
import { useGoogleCalendar } from '../hooks/useGoogleCalendar'
import ErrorBoundary from '../components/shared/ErrorBoundary'
import BottomNav from '../components/mobile/BottomNav'
import { useBotonAtras } from '../hooks/useBotonAtras'
import Dashboard from '../components/mobile/Dashboard'
import Kanban, { embudoGuardado } from '../components/mobile/Kanban'
import CheckInModal from '../components/mobile/CheckInModal'
import CheckInRapido from '../components/mobile/CheckInRapido'
import RegistroVisita from '../components/mobile/RegistroVisita'
import NewProspectModal from '../components/mobile/NewProspectModal'
import NotificationsPanel from '../components/mobile/NotificationsPanel'
import WhatsAppModal from '../components/mobile/WhatsAppModal'
import AgendaScreen from '../components/mobile/AgendaScreen'
import ReactivadorModal from '../components/mobile/ReactivadorModal'
import ProfileScreen from '../components/mobile/ProfileScreen'
import MapScreen from '../components/mobile/MapScreen'
import Icon from '../components/shared/Icon'
import { Card, Empty } from '../components/ui'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../contexts/ToastContext'
import { supabase } from '../lib/supabase'
import { precargarCatalogo } from '../hooks/useProducts'
import { lugarDeProspecto } from '../lib/siguiente'
import { getQueueCount } from '../lib/offlineQueue'

// Carga lazy: react-pdf (~1.4 MB) solo cuando el usuario abre el módulo de cotizaciones
const QuoteModal         = lazy(() => import('../components/mobile/QuoteModal'))
const SellerQuotesScreen = lazy(() => import('../components/mobile/SellerQuotesScreen'))
const RouteScreen        = lazy(() => import('../components/mobile/RouteScreen'))

function PlaceholderScreen({ title, icon }) {
  return (
    <div style={{ background: 'var(--bg)', minHeight: '100%', padding: '14px 14px 120px' }}>
      <div className="k-h1" style={{ margin: '4px 4px 16px' }}>{title}</div>
      <Card><Empty icon={icon}>Próximamente</Empty></Card>
    </div>
  )
}

function MenuRow({ icon, title, sub, onClick, danger }) {
  return (
    <button onClick={onClick} className="k-row" style={{ minHeight: 72, color: danger ? 'var(--coral-fg)' : 'var(--fg)' }}>
      <span className="k-iconbtn k-iconbtn--soft" style={danger ? { background: 'var(--coral-soft)', color: 'var(--coral-fg)' } : undefined}>
        <Icon name={icon} size={22} />
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>{title}</span>
        <span style={{ display: 'block', fontSize: 13, marginTop: 2, color: danger ? 'inherit' : 'var(--fg-secondary)' }}>{sub}</span>
      </span>
      {!danger && <Icon name="chevron-right" size={20} color="var(--fg-tertiary)" />}
    </button>
  )
}

export default function MobileApp({ dark, onToggleDark }) {
  const [screen, setScreen] = useState('inicio')
  const [llamada, setLlamada] = useState(false)
  const [eligiendo, setEligiendo] = useState(false)   // check-in rápido: ¿en qué negocio estás?
  const [registro, setRegistro] = useState(null)      // negocio que se está registrando
  const [cotizar, setCotizar] = useState(null)        // { prospect, venta }
  const [refreshKey, setRefreshKey] = useState(0)
  const [showNewProspect, setShowNewProspect] = useState(false)
  const [showNotifications, setShowNotifications] = useState(false)
  const [showQuote, setShowQuote] = useState(false)
  const [showWhatsApp, setShowWhatsApp] = useState(false)
  const [agendaEvent, setAgendaEvent] = useState(null)
  const [agendaPrefill, setAgendaPrefill] = useState(null)
  const [kanbanJump, setKanbanJump] = useState(null)
  const [showReactivador, setShowReactivador] = useState(false)
  const [masSubScreen,   setMasSubScreen]   = useState(null)  // null | 'perfil' | 'cotizaciones'
  const pantallaRef = useRef(null)
  useBotonAtras(screen === 'inicio', () => {
    if (masSubScreen) setMasSubScreen(null)
    else setScreen('inicio')
  })
  const { user, profile, signOut } = useAuth()
  const { addToast } = useToast()
  const notifications = useNotifications()
  const google = useGoogleCalendar()

  // Al regresar de dar el permiso, el resultado se ve en la agenda
  useEffect(() => { if (google.aviso) setScreen('agenda') }, [google.aviso])

  useEffect(() => { precargarCatalogo() }, [])
  useEffect(() => {
    const alSincronizar = () => setRefreshKey(k => k + 1)
    window.addEventListener('kiuvo:sincronizado', alSincronizar)
    return () => window.removeEventListener('kiuvo:sincronizado', alSincronizar)
  }, [])

  // Al volver a la app después de un rato (o al día siguiente), todo al corriente
  useEffect(() => {
    let salio = 0
    const alCambiar = () => {
      if (document.hidden) { salio = Date.now(); return }
      if (salio && Date.now() - salio > 60000) window.dispatchEvent(new Event('kiuvo:sincronizado'))
    }
    document.addEventListener('visibilitychange', alCambiar)
    return () => document.removeEventListener('visibilitychange', alCambiar)
  }, [])

  const goKanban = (stageId) => { setKanbanJump(stageId ? { stage: stageId, ts: Date.now() } : null); setScreen('embudo') }
  const handleNotifNavigate = ({ screen: s, stage }) => {
    if (stage) setKanbanJump({ stage, ts: Date.now() })
    setScreen(s)
  }
  const refrescar = () => setRefreshKey(k => k + 1)

  async function abrirTarea(t) {
    let { data: p } = await supabase.from('prospects')
      .select('id, name, stage_id, contact, phone, address, lat, lng, business_id, next_action, next_at')
      .eq('id', t.prospect_id).maybeSingle()
    // Sin señal: el de la última copia del embudo
    p ||= embudoGuardado(user.id)?.prospects.find(x => x.id === t.prospect_id)
    if (!p) { addToast({ message: 'No se pudo abrir. Revisa tu señal e intenta otra vez.', kind: 'error' }); return }
    if (t.kind === 'quote') setCotizar({ prospect: p, venta: p.stage_id === 'cierre' })
    else setRegistro(lugarDeProspecto(p))
  }

  function salir() {
    const n = getQueueCount()
    if (n && !window.confirm(`Tienes ${n} registro${n > 1 ? 's' : ''} sin enviar en este teléfono. Si sales, se mandan hasta que vuelvas a entrar. ¿Salir?`)) return
    signOut()
  }

  const goAgenda = () => setScreen('agenda')
  const openAgendaEvent = ev => { setAgendaEvent(ev); setScreen('agenda') }
  const scheduleReactivation = (client) => {
    setAgendaPrefill({ title: client.name, type: 'visit' })
    setScreen('agenda')
  }

  let content
  if (screen === 'inicio')
    content = <Dashboard
      profile={profile}
      dark={dark}
      onToggleDark={onToggleDark}
      onOpenKanban={goKanban}
      onRegisterVisit={() => setLlamada(true)}
      onOpenRuta={() => setScreen('ruta')}
      onOpenTask={abrirTarea}
      refreshKey={refreshKey}
      onNewProspect={() => setShowNewProspect(true)}
      onOpenNotifications={() => setShowNotifications(true)}
      onQuote={() => setShowQuote(true)}
      onWhatsApp={() => setShowWhatsApp(true)}
      onOpenAgenda={goAgenda}
      onOpenAgendaEvent={openAgendaEvent}
      onOpenReactivador={() => setShowReactivador(true)}
      unreadCount={notifications.unreadCount}
    />
  else if (screen === 'embudo')
    content = <Kanban jumpTo={kanbanJump} refreshKey={refreshKey} onCheckIn={p => setRegistro(lugarDeProspecto(p))} onOpenNotifications={() => setShowNotifications(true)} unreadCount={notifications.unreadCount} />
  else if (screen === 'ruta')
    content = <Suspense fallback={null}><RouteScreen onExtra={() => setRegistro({ nombre: '', nuevo: true })} /></Suspense>
  else if (screen === 'mapa')
    content = <MapScreen />
  else if (screen === 'agenda')
    content = <AgendaScreen
      google={google}
      pendingEvent={agendaEvent}
      onClearPending={() => setAgendaEvent(null)}
      prefillEvent={agendaPrefill}
      onClearPrefill={() => setAgendaPrefill(null)}
    />
  else if (masSubScreen === 'perfil')
    content = <ProfileScreen onBack={() => setMasSubScreen(null)} />
  else if (masSubScreen === 'cotizaciones')
    content = <Suspense fallback={null}><SellerQuotesScreen onBack={() => setMasSubScreen(null)} /></Suspense>
  else
    content = (
      <div style={{ background: 'var(--bg)', minHeight: '100%', padding: '14px 14px 120px' }}>
        <div className="k-h1" style={{ margin: '4px 4px 16px' }}>Más opciones</div>
        <Card flush>
          <MenuRow icon="file-invoice" title="Mis cotizaciones" sub="Historial, WhatsApp y PDF" onClick={() => setMasSubScreen('cotizaciones')} />
          <MenuRow icon="user-circle" title="Perfil" sub="Foto, nombre y preferencias" onClick={() => setMasSubScreen('perfil')} />
        </Card>
        <Card flush style={{ marginTop: 12 }}>
          <MenuRow danger icon="logout" title="Cerrar sesión" sub="Salir de la cuenta" onClick={salir} />
        </Card>
      </div>
    )

  return (
    <div id="marco-vendedor" className={`kiuvo${dark ? ' kiuvo-dark' : ''}`} style={{
      width: '100%', height: '100%', background: 'var(--bg)',
      position: 'relative', overflow: 'hidden',
    }}>
      <div className="k-pantalla" ref={pantallaRef}>
        <ErrorBoundary key={screen}>
          {content}
        </ErrorBoundary>
      </div>
      <BottomNav
        active={screen}
        onChange={id => {
          // Tocar la pestaña en la que ya estás sube hasta arriba
          if (id === screen && !masSubScreen) pantallaRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
          setMasSubScreen(null); setScreen(id)
        }}
        onCheckIn={() => setEligiendo(true)}
      />
      {llamada && (
        <CheckInModal initialType="call" onClose={() => setLlamada(false)} onSaved={refrescar} />
      )}
      {eligiendo && (
        <CheckInRapido
          onClose={() => setEligiendo(false)}
          onElegir={lugar => { setEligiendo(false); setRegistro(lugar) }}
        />
      )}
      {registro && (
        <RegistroVisita lugar={registro} onRegistrada={refrescar} onCerrar={() => { setRegistro(null); refrescar(); window.dispatchEvent(new Event('kiuvo:sincronizado')) }} />
      )}
      {cotizar && (
        <Suspense fallback={null}>
          <QuoteModal
            venta={cotizar.venta}
            initialProspectId={cotizar.prospect.id}
            initialProspectName={cotizar.prospect.name}
            initialContactName={cotizar.prospect.contact || ''}
            initialPhone={cotizar.prospect.phone || ''}
            onClose={() => { setCotizar(null); refrescar() }}
          />
        </Suspense>
      )}
      {showNewProspect   && <NewProspectModal onCreated={refrescar} onClose={() => setShowNewProspect(false)} />}
      {showNotifications && (
        <NotificationsPanel
          onClose={() => setShowNotifications(false)}
          onNavigate={handleNotifNavigate}
          items={notifications.items}
          loading={notifications.loading}
          unreadCount={notifications.unreadCount}
          markRead={notifications.markRead}
          markAll={notifications.markAll}
          dismiss={notifications.dismiss}
          dismissRead={notifications.dismissRead}
        />
      )}
      {showQuote         && <Suspense fallback={null}><QuoteModal onClose={() => { setShowQuote(false); refrescar() }} /></Suspense>}
      {showWhatsApp      && <WhatsAppModal     onClose={() => setShowWhatsApp(false)} />}
      {showReactivador   && <ReactivadorModal  onClose={() => setShowReactivador(false)} onSchedule={scheduleReactivation} />}
    </div>
  )
}
