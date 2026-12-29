const GOOD_ACCURACY_M = 30

/**
 * Lee la ubicación con GPS de alta precisión. Sigue afinando hasta lograr
 * ≤ 30 m o agotar `settleMs`, y entrega la mejor lectura obtenida.
 * Rechaza con { code } de GeolocationPositionError (1 = permiso denegado).
 */
export function getPosition({ settleMs = 8000, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject({ code: 0 }); return }

    let best = null
    let watchId = null
    let settleTimer = null

    const finish = () => {
      clearTimeout(settleTimer)
      if (watchId != null) navigator.geolocation.clearWatch(watchId)
      watchId = null
    }

    watchId = navigator.geolocation.watchPosition(
      pos => {
        const reading = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy),
        }
        if (!best || reading.accuracy < best.accuracy) best = reading
        if (best.accuracy <= GOOD_ACCURACY_M) { finish(); resolve(best) }
      },
      err => {
        finish()
        if (best) resolve(best)
        else reject({ code: err?.code ?? 0 })
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
    )

    settleTimer = setTimeout(() => {
      if (!best) return // sin lectura aún: que decida el timeout del propio GPS
      finish()
      resolve(best)
    }, settleMs)
  })
}

export function distanceM(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null
  const rad = d => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(6371000 * 2 * Math.asin(Math.sqrt(h)))
}

export function fmtDistance(m) {
  if (m == null) return ''
  return m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`
}

/**
 * El DENUE pone varios negocios de una plaza en el mismo punto: por más zoom
 * que se haga, un pin tapa al otro. Los que están a menos de 2 m se abren en
 * circulito. Solo cambia dónde se dibujan (pos), no su ubicación real.
 */
export function separarEncimados(lista) {
  const grupos = []
  for (const p of lista) {
    const lat = Number(p.lat), lng = Number(p.lng)
    const mLng = 111320 * Math.cos(lat * Math.PI / 180)
    const g = grupos.find(x => Math.hypot((x.lat - lat) * 111320, (x.lng - lng) * mLng) < 2)
    if (g) g.items.push(p); else grupos.push({ lat, lng, mLng, items: [p] })
  }
  return grupos.flatMap(g => g.items.map((p, i) => {
    if (g.items.length === 1) return { p, pos: [g.lat, g.lng] }
    const n = g.items.length
    const radio = Math.max(2, n * 0.45)          // metros: a máximo zoom caben sin tocarse
    const a = (2 * Math.PI * i) / n - Math.PI / 2
    return { p, pos: [g.lat - Math.sin(a) * radio / 111320, g.lng + Math.cos(a) * radio / g.mLng] }
  }))
}
