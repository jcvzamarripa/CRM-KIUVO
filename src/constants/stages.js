// Los ids vienen de la base y no cambian; la etiqueta dice qué toca hacer.
export const STAGES = [
  { id: 'prospeccion',  label: 'Por volver',  color: '#EF9F27', min: 1 },
  { id: 'presentacion', label: 'Cita',        color: '#8F7BEA', min: 1 },
  { id: 'cotizacion',   label: 'Por cotizar', color: '#378ADD', min: 1 },
  { id: 'negociacion',  label: 'Cotizado',    color: '#185FA5', min: 1 },
  { id: 'cierre',       label: 'Vendido',     color: '#1D9E75', min: 1 },
]

export const REPOSITORIO_STAGE = {
  id: 'repositorio', label: 'No le interesó', color: '#6B7280', min: 0, isRepository: true,
}

// Stage IDs that cannot be deleted by admins
export const SYSTEM_STAGE_IDS = new Set([
  'prospeccion', 'presentacion', 'cotizacion', 'negociacion', 'cierre', 'repositorio',
])

export const STAGE_BY_ID = Object.fromEntries(
  [...STAGES, REPOSITORIO_STAGE].map(s => [s.id, s])
)
