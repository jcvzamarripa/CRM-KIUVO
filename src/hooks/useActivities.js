import { useState, useEffect, useCallback } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'
import { localDateStr } from '../lib/dates'

function fmtTime(ts) {
  if (!ts) return ''
  const diff = (Date.now() - new Date(ts)) / 1000
  if (diff < 60)     return 'ahora'
  if (diff < 3600)   return `hace ${Math.floor(diff / 60)} min`
  if (diff < 86400)  return `hace ${Math.floor(diff / 3600)} h`
  if (diff < 172800) return 'ayer'
  return `hace ${Math.floor(diff / 86400)} días`
}

// Mapeo de kind → texto legible para el feed
const KIND_LABELS = {
  visit:    'registró visita en',
  call:     'llamó a',
  whatsapp: 'envió WhatsApp a',
  email:    'envió email a',
  win:      'cerró venta en',
  quote:    'envió cotización a',
  add:      'agregó prospecto',
  new:      'agregó prospecto',
  stage:    'avanzó etapa de',
  msg:      'envió mensaje a',
  sent:     'envió cotización a',
  approved: 'cerró venta en',
}

const OUTCOME_LABELS = {
  no_estaba: 'No estaba el encargado', volver: 'Pidió que regrese', cita: 'Agendó cita',
  cotizacion: 'Pidió cotización', venta: 'Venta cerrada', no_interesa: 'No le interesa', cerrado: 'Estaba cerrado',
}

function verificationText(v) {
  if (v.kind && v.kind !== 'visit') return ''
  const dist = v.distance_m != null ? ` a ${v.distance_m} m` : ''
  return {
    verified:     `Verificada${dist}`,
    no_reference: 'Primera visita con GPS',
    far:          `LEJOS del prospecto (${v.distance_m} m)`,
    no_gps:       'SIN ubicación',
    no_photo:     'SIN foto',
  }[v.verification] || ''
}

export function useActivities({ limit = 50 } = {}) {
  const [activities, setActivities] = useState([])
  const [loading,    setLoading]    = useState(true)

  const fetch = useCallback(async () => {
    if (!isSupabaseConfigured) {
      setActivities([])
      setLoading(false)
      return
    }

    setLoading(true)

    // Consulta 1: visits — incluye kind para distinguir visita/llamada/whatsapp/email
    const visitsPromise = supabase
      .from('visits')
      .select(`
        id, kind, notes, created_at, outcome, verification, distance_m,
        seller:profiles ( full_name, initials, avatar_color ),
        prospect:prospects ( name ),
        business:businesses ( name )
      `)
      .order('created_at', { ascending: false })
      .limit(limit)

    // Consulta 2: quotes enviadas/aprobadas recientes
    const quotesPromise = supabase
      .from('quotes')
      .select(`
        id, status, total, created_at,
        seller:profiles ( full_name, initials, avatar_color ),
        prospect:prospects ( name )
      `)
      .in('status', ['sent', 'approved'])
      .order('created_at', { ascending: false })
      .limit(20)

    // Consulta 3: activities (CRM events — puede estar vacía)
    const activitiesPromise = supabase
      .from('activities')
      .select(`
        id, kind, created_at,
        seller:profiles ( full_name, initials, avatar_color ),
        prospect:prospects ( name )
      `)
      .order('created_at', { ascending: false })
      .limit(20)

    const [visitsRes, quotesRes, activitiesRes] = await Promise.all([
      visitsPromise,
      quotesPromise,
      activitiesPromise,
    ])

    const items = []

    // Visits → siempre tratar como 'visit'
    for (const v of visitsRes.data || []) {
      items.push({
        id:          v.id + '-visit',
        kind:        v.kind || 'visit',
        who:         v.seller?.full_name  || 'Vendedor',
        what:        KIND_LABELS.visit,
        target:      (v.prospect?.name || v.business?.name)    || '',
        prospect:    (v.prospect?.name || v.business?.name)    || '',
        time:        fmtTime(v.created_at),
        timeStr:     new Date(v.created_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }),
        date:        v.created_at ? localDateStr(new Date(v.created_at)) : '',
        created_at:  v.created_at,
        sellerInit:  v.seller?.initials     || '?',
        sellerName:  v.seller?.full_name    || 'Vendedor',
        sellerColor: v.seller?.avatar_color || '#888',
        detail:      [OUTCOME_LABELS[v.outcome], verificationText(v), v.notes].filter(Boolean).join(' · '),
        amount:      '',
      })
    }

    // Quotes → kind basado en status
    for (const q of quotesRes.data || []) {
      const kind = q.status === 'approved' ? 'win' : 'quote'
      const amount = q.total > 0
        ? `$${Number(q.total).toLocaleString('es-MX', { maximumFractionDigits: 2 })}`
        : ''
      items.push({
        id:          q.id + '-quote',
        kind,
        who:         q.seller?.full_name  || 'Vendedor',
        what:        KIND_LABELS[q.status] || KIND_LABELS.quote,
        target:      q.prospect?.name    || '',
        prospect:    q.prospect?.name    || '',
        time:        fmtTime(q.created_at),
        timeStr:     new Date(q.created_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }),
        date:        q.created_at ? localDateStr(new Date(q.created_at)) : '',
        created_at:  q.created_at,
        sellerInit:  q.seller?.initials     || '?',
        sellerName:  q.seller?.full_name    || 'Vendedor',
        sellerColor: q.seller?.avatar_color || '#888',
        detail:      '',
        amount,
      })
    }

    // Activities table (CRM events — solo si tiene datos)
    for (const a of activitiesRes.data || []) {
      items.push({
        id:          a.id + '-act',
        kind:        a.kind || 'visit',
        who:         a.seller?.full_name  || 'Vendedor',
        what:        KIND_LABELS[a.kind] || a.kind,
        target:      a.prospect?.name   || '',
        prospect:    a.prospect?.name   || '',
        time:        fmtTime(a.created_at),
        timeStr:     new Date(a.created_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false }),
        date:        a.created_at ? localDateStr(new Date(a.created_at)) : '',
        created_at:  a.created_at,
        sellerInit:  a.seller?.initials     || '?',
        sellerName:  a.seller?.full_name    || 'Vendedor',
        sellerColor: a.seller?.avatar_color || '#888',
        detail:      a.notes || '',
        amount:      '',
      })
    }

    // Ordenar por fecha descendente y limitar
    items.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    setActivities(items.slice(0, limit))
    setLoading(false)
  }, [limit])

  useEffect(() => { fetch() }, [fetch])

  // Realtime: refrescar al insertar visitas o quotes
  useEffect(() => {
    if (!isSupabaseConfigured) return
    const ch = supabase
      .channel('activity-feed')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'visits' },   () => fetch())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'quotes' },   () => fetch())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'quotes' },   () => fetch())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activities'},() => fetch())
      .subscribe()
    return () => supabase.removeChannel(ch)
  }, [fetch])

  return { activities, loading, reload: fetch }
}
