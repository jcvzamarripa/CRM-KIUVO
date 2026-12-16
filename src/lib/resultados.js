// Lo que sigue después de tocar una puerta. Los ids son los de visits.outcome;
// la base decide con ellos la etapa del embudo (ver etapa_de_resultado).
//   accion = lo que el vendedor elige      label = cómo se lee ya registrado
export const RESULTADOS = [
  { id: 'venta',       accion: 'Vender ahora',      label: 'Venta',          icon: 'star',           tone: 'success', color: '#1D9E75', tinta: '#FFFFFF', etapa: 'Vendido' },
  { id: 'cotizacion',  accion: 'Cotizar',           label: 'Cotización',     icon: 'file-invoice',   tone: 'sky',     color: '#185FA5', tinta: '#FFFFFF', etapa: 'Por cotizar' },
  { id: 'cita',        accion: 'Agendar cita',      label: 'Cita',           icon: 'calendar-time',  tone: 'lilac',   color: '#8F7BEA', tinta: '#FFFFFF', etapa: 'Cita' },
  { id: 'volver',      accion: 'Volver otro día',   label: 'Volver',         icon: 'alert-triangle', tone: 'warning', color: '#EF9F27', tinta: '#0E0E0E', etapa: 'Por volver' },
  { id: 'no_estaba',   accion: 'No estaba, volver', label: 'No estaba',      icon: 'clock',          tone: 'warning', color: '#6B6B67', tinta: '#FFFFFF', etapa: 'Por volver' },
  { id: 'cerrado',     accion: 'Está cerrado',      label: 'Cerrado',        icon: 'lock',           tone: undefined, color: '#0E0E0E', tinta: '#FFFFFF', etapa: null },
  { id: 'no_interesa', accion: 'No le interesa',    label: 'No le interesa', icon: 'x',              tone: 'coral',   color: '#F26B5E', tinta: '#0E0E0E', etapa: null },
]

export const RESULTADO_POR_ID = Object.fromEntries(RESULTADOS.map(r => [r.id, r]))

/** Con qué icono se pinta en el mapa un prospecto según su etapa. */
export const RESULTADO_DE_ETAPA = {
  prospeccion: 'volver', presentacion: 'cita', cotizacion: 'cotizacion',
  negociacion: 'cotizacion', cierre: 'venta', repositorio: 'no_interesa',
}

/** Cuándo abre un negocio que se encontró cerrado. La base lo reserva para esa hora. */
export const ABRE = [
  { id: 'manana', label: 'En la mañana' },
  { id: 'tarde',  label: 'En la tarde' },
  { id: 'noche',  label: 'En la noche' },
  { id: 'no_se',  label: 'No sé' },
  { id: 'no_existe', label: 'Ya no existe' },
]

export const MOTIVOS = ['Precio', 'Ya tiene proveedor', 'No lo necesita', 'No decide él', 'Otro']

// Leaflet pinta HTML, no componentes: por eso los trazos van a mano.
const TRAZOS = {
  cita:        '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
  cotizacion:  '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M9 12h6M9 16h6"/>',
  venta:       '<path fill="currentColor" d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z"/>',
  volver:      '<path d="M12 3 2.5 20h19z"/><path d="M12 10v4M12 17v.01"/>',
  no_estaba:   '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cerrado:     '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  no_interesa: '<path d="M6 6l12 12M18 6 6 18"/>',
}

/** HTML de un pin redondo con el icono del resultado, o con `texto` si no hay resultado. */
export function pinHtml(outcome, { texto = '', fondo = '#D9F25A', tinta = '#0E0E0E', size = 28 } = {}) {
  const r = RESULTADO_POR_ID[outcome]
  const px = Math.round(size * 0.58)
  const dentro = r
    ? `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${TRAZOS[r.id]}</svg>`
    : String(texto)
  return `<div style="width:${size}px;height:${size}px;box-sizing:border-box;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${r ? r.color : fondo};color:${r ? r.tinta : tinta};border:2px solid #fff;font:700 12px/1 system-ui;box-shadow:0 2px 6px rgba(0,0,0,.35)">${dentro}</div>`
}
