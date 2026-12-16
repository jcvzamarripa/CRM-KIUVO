// Conexión permanente con Google Calendar. El vendedor autoriza una vez; aquí se
// guarda su permiso (refresh token) y con él se pide uno nuevo cada que hace falta.
// Secretos: GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.
// Se despliega con verify_jwt apagado: la sesión se revisa en `usuario()`.

const BASE = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ZONA = 'America/Mexico_City'
const PERMISO = 'https://www.googleapis.com/auth/calendar.events'
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const TIPOS: Record<string, string> = {
  visita: 'Visita', llamada: 'Llamada', reunion: 'Reunión', cotizacion: 'Cotización', cierre: 'Cierre',
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const responder = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

async function db(ruta: string, init: RequestInit = {}) {
  const r = await fetch(`${BASE}/rest/v1/${ruta}`, {
    ...init,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', ...init.headers },
  })
  if (!r.ok) throw new Error(`Base de datos ${r.status}`)
  const t = await r.text()
  return t ? JSON.parse(t) : null
}

async function usuario(req: Request): Promise<string | null> {
  const r = await fetch(`${BASE}/auth/v1/user`, {
    headers: { apikey: SERVICE, Authorization: req.headers.get('Authorization') || '' },
  })
  return r.ok ? (await r.json()).id ?? null : null
}

async function pedirToken(datos: Record<string, string>) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: Deno.env.get('GOOGLE_CLIENT_ID')!, client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!, ...datos,
    }),
  })
  return { ok: r.ok, datos: await r.json() }
}

const borrarConexion = (uid: string) => db(`google_conexiones?user_id=eq.${uid}`, { method: 'DELETE' })

// deno-lint-ignore no-explicit-any
type Fila = any

/** El evento de la agenda como lo entiende Google. `h` dice si ya cambió. */
function aGoogle(e: Fila) {
  const ini = e.start_time.slice(0, 5)
  let fin = e.end_time.slice(0, 5)
  if (fin <= ini) {
    const [h, m] = ini.split(':').map(Number)
    fin = h >= 23 ? '23:59' : `${String(h + 1).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
  const cuerpo = {
    summary: `${TIPOS[e.type] || 'Evento'} · ${e.name}`,
    location: e.address || '',
    description: [e.contact, e.notes].filter(Boolean).join('\n'),
    start: { dateTime: `${e.date}T${ini}:00`, timeZone: ZONA },
    end: { dateTime: `${e.date}T${fin}:00`, timeZone: ZONA },
  }
  const h = [cuerpo.summary, cuerpo.location, cuerpo.description, e.date, ini, fin].join('|')
  let n = 0
  for (const c of h) n = (Math.imul(n, 31) + c.codePointAt(0)!) | 0
  return { ...cuerpo, extendedProperties: { private: { kiuvo: '1', h: String(n) } } }
}
// Google acepta ids propios: así nunca se duplica un evento
const idGoogle = (id: string) => 'kiuvo' + id.replaceAll('-', '')
const idNuestro = (g: string) => g.slice(5).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')

async function sincronizar(uid: string, token: string) {
  const google = async (url: string, method = 'GET', body?: unknown) => {
    const r = await fetch(url, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!r.ok && ![404, 409, 410].includes(r.status)) throw new Error(`Google ${r.status}`)
    return { status: r.status, datos: r.status === 204 ? null : await r.json().catch(() => null) }
  }
  const listar = async (extra: Record<string, string>) => {
    const items: Fila[] = []
    let pageToken = ''
    do {
      const q = new URLSearchParams({ singleEvents: 'true', maxResults: '250', ...extra, ...(pageToken && { pageToken }) })
      const { datos } = await google(`${CAL}?${q}`)
      items.push(...(datos?.items || []))
      pageToken = datos?.nextPageToken || ''
    } while (pageToken)
    return items
  }

  const dia = (n: number) => new Date(Date.now() + n * 864e5)
  const ayer = dia(-1).toLocaleDateString('en-CA', { timeZone: ZONA })
  const campos = 'select=id,date,start_time,end_time,type,name,contact,address,notes'
  const nuestros: Fila[] = await db(`agenda_events?seller_id=eq.${uid}&date=gte.${ayer}&${campos}&limit=500`)
  const enGoogle = new Map((await listar({
    privateExtendedProperty: 'kiuvo=1', showDeleted: 'true', timeMin: dia(-2).toISOString(),
  })).map(g => [g.id, g]))

  const vistos = new Set<string>()
  for (const e of nuestros) {
    const id = idGoogle(e.id)
    vistos.add(id)
    const cuerpo = aGoogle(e)
    const ya = enGoogle.get(id)
    if (ya?.status === 'cancelled') continue // lo borró en su Google: se respeta
    if (ya?.extendedProperties?.private?.h === cuerpo.extendedProperties.private.h) continue
    if (ya) await google(`${CAL}/${id}`, 'PATCH', cuerpo)
    else {
      const { status } = await google(CAL, 'POST', { id, ...cuerpo })
      if (status === 409) {
        const { datos } = await google(`${CAL}/${id}`)
        if (datos?.status !== 'cancelled') await google(`${CAL}/${id}`, 'PATCH', cuerpo)
      }
    }
  }

  // Lo que ya no está en la agenda se quita; lo que solo se movió al pasado se queda
  const sobran = [...enGoogle.values()].filter(g => !vistos.has(g.id) && g.status !== 'cancelled' && /^kiuvo[0-9a-f]{32}$/.test(g.id))
  if (sobran.length) {
    const vivos: Fila[] = await db(`agenda_events?seller_id=eq.${uid}&select=id&id=in.(${sobran.map(g => idNuestro(g.id)).join(',')})`)
    const quedan = new Set(vivos.map(v => idGoogle(v.id)))
    for (const g of sobran) if (!quedan.has(g.id)) await google(`${CAL}/${g.id}`, 'DELETE')
  }

  const suyos = await listar({ timeMin: dia(-7).toISOString(), timeMax: dia(30).toISOString(), orderBy: 'startTime' })
  return suyos.filter(g => !g.extendedProperties?.private?.kiuvo && g.status !== 'cancelled').map(g => ({
    id: g.id, titulo: g.summary || '(Sin título)', inicio: g.start?.dateTime || `${g.start?.date}T00:00:00`,
    fin: g.end?.dateTime || `${g.end?.date}T00:00:00`, lugar: g.location || '', notas: g.description || '',
  }))
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const uid = await usuario(req)
    if (!uid) return responder({ error: 'Hay que iniciar sesión' }, 401)
    const clientId = Deno.env.get('GOOGLE_CLIENT_ID')
    if (!clientId || !Deno.env.get('GOOGLE_CLIENT_SECRET')) return responder({ disponible: false, conectado: false })

    const { accion, code, redirect } = await req.json()

    if (accion === 'conectar') {
      const { ok, datos } = await pedirToken({ grant_type: 'authorization_code', code, redirect_uri: redirect })
      if (!ok) return responder({ error: 'Google no aceptó la conexión. Intenta otra vez.' }, 400)
      if (!datos.refresh_token || !String(datos.scope).split(' ').includes(PERMISO)) {
        return responder({ error: 'Falta el permiso del calendario. Intenta otra vez y deja marcada la casilla.' }, 400)
      }
      await db('google_conexiones', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ user_id: uid, refresh_token: datos.refresh_token, connected_at: new Date().toISOString() }),
      })
      return responder({ disponible: true, conectado: true })
    }

    const [conexion] = await db(`google_conexiones?user_id=eq.${uid}&select=refresh_token`)

    if (accion === 'desconectar') {
      if (conexion) {
        await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST', body: new URLSearchParams({ token: conexion.refresh_token }),
        }).catch(() => {})
        await borrarConexion(uid)
      }
      return responder({ disponible: true, conectado: false, clientId })
    }

    if (!conexion) return responder({ disponible: true, conectado: false, clientId })
    const { ok, datos } = await pedirToken({ grant_type: 'refresh_token', refresh_token: conexion.refresh_token })
    if (!ok) {
      if (datos.error !== 'invalid_grant') throw new Error(`Google token ${datos.error}`)
      await borrarConexion(uid) // quitó el permiso desde su cuenta de Google
      return responder({ disponible: true, conectado: false, clientId })
    }
    return responder({ disponible: true, conectado: true, eventos: await sincronizar(uid, datos.access_token) })
  } catch (e) {
    console.error('[google-calendar]', (e as Error).message)
    return responder({ error: 'No se pudo sincronizar con Google' }, 500)
  }
})
