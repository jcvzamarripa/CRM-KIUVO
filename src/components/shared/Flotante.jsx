import { createPortal } from 'react-dom'

// Cuelga un botón o aviso del marco de la app, junto a la barra de navegación.
// Dentro del área que se desliza, "fixed" se desacomoda en iPhone y tapa la barra.
export default function Flotante({ children }) {
  const marco = document.getElementById('marco-vendedor')
  return marco ? createPortal(children, marco) : null
}
