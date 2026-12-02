import { useEffect, useState } from 'react'
import { useIsFetching, useIsMutating } from '@tanstack/react-query'

/**
 * Esperas visibles en toda la app:
 *  - una línea animada arriba mientras se espera al servidor (cargar datos,
 *    guardar, descargar); aparece si la espera pasa de 250 ms, para no
 *    parpadear en lo instantáneo;
 *  - mientras se guarda algo, el botón que se apretó muestra un circulito
 *    girando (aria-busy), sin tener que tocar cada formulario.
 */
export default function BarraActividad() {
  const guardando = useIsMutating()
  const ocupada = useIsFetching() + guardando > 0
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!ocupada) { setVisible(false); return }
    const t = window.setTimeout(() => setVisible(true), 250)
    return () => window.clearTimeout(t)
  }, [ocupada])

  useEffect(() => {
    if (!guardando) return
    const boton = document.activeElement
    if (!(boton instanceof HTMLButtonElement) || !boton.classList.contains('btn')) return
    boton.setAttribute('aria-busy', 'true')
    return () => boton.removeAttribute('aria-busy')
  }, [guardando])

  return <div className={`barra-actividad${visible ? ' activa' : ''}`} aria-hidden="true" />
}
