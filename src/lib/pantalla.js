/**
 * En iPhone, abierta desde el ícono, la app llega hasta atrás del reloj pero el
 * sistema a veces reporta la pantalla más corta (le resta esa franja) y todo lo
 * pegado abajo queda flotando. `--falta` es lo que hay que bajar; en cualquier
 * otro equipo vale 0.
 */
function medir() {
  const raiz = document.documentElement
  // Con el teclado abierto la altura cambia por otra razón: se deja como estaba
  if (document.activeElement?.matches?.('input, textarea, select')) return
  let falta = 0
  if (navigator.standalone === true) {
    const arriba = parseFloat(getComputedStyle(raiz).getPropertyValue('--sa-t')) || 0
    const acostado = window.innerWidth > window.innerHeight
    const { width, height } = window.screen
    const alto = acostado ? Math.min(width, height) : Math.max(width, height)
    const dif = alto - window.innerHeight
    if (arriba > 0 && Math.abs(dif - arriba) <= 4) falta = dif
  }
  raiz.style.setProperty('--falta', `${falta}px`)
}

export function cuidarPantalla() {
  medir()
  // iOS acomoda la medida un instante después de abrir o girar
  const luego = () => { medir(); setTimeout(medir, 350) }
  for (const ev of ['resize', 'orientationchange', 'pageshow', 'focusout']) window.addEventListener(ev, luego)
  document.addEventListener('visibilitychange', luego)
  setTimeout(medir, 600)
}
