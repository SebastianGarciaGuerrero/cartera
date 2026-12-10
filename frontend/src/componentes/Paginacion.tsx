import { useCallback, useEffect, useState } from 'react'

// Listas sin scroll de la página completa: cada lista muestra solo las filas que
// caben en la pantalla y el resto va en páginas ("Anterior" / "Siguiente").

const ALTO_FILA = 52        // si todavía no hay filas para medir
const RESERVA = 120         // paginación + pie de la página + márgenes
const MINIMO = 5
const MAXIMO = 50
const EN_TELEFONO = 15      // en pantallas angostas se hace scroll igual: van más por página

/**
 * Cuántas filas caben desde donde empieza la lista hasta el borde de la ventana.
 * Devuelve [ref, filas]: el ref va en el contenedor de la tabla (o lista).
 * Mide el alto real de la primera fila (`tbody tr` o el primer hijo) y se recalcula
 * al cambiar el tamaño de la ventana o `recalcular` (lo de arriba que llega después,
 * como las tarjetas de totales). No sigue cada cambio de alto de la página: al marcar
 * filas no cambia cuántas se ven.
 */
export function useFilasQueCaben(recalcular: unknown = null, altoPorDefecto = ALTO_FILA,
  reserva = RESERVA): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [filas, setFilas] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 760 ? EN_TELEFONO : 10))
  const ref = useCallback((nodo: HTMLElement | null) => setEl(nodo), [])

  useEffect(() => {
    if (!el) return
    function medir() {
      if (!el) return
      if (window.innerWidth < 760) { setFilas(EN_TELEFONO); return }
      const arriba = el.getBoundingClientRect().top + window.scrollY
      const fila = el.querySelector('tbody tr') ?? el.firstElementChild
      const alto = fila?.getBoundingClientRect().height || altoPorDefecto
      const cabecera = el.querySelector('thead')?.getBoundingClientRect().height ?? 0
      const libre = window.innerHeight - arriba - cabecera - reserva
      setFilas(Math.max(MINIMO, Math.min(MAXIMO, Math.floor(libre / alto))))
    }
    const cuadro = window.requestAnimationFrame(medir)
    window.addEventListener('resize', medir)
    return () => { window.cancelAnimationFrame(cuadro); window.removeEventListener('resize', medir) }
  }, [el, recalcular, altoPorDefecto, reserva])

  return [ref, filas]
}

/**
 * Paginación en el navegador de una lista que ya llegó completa.
 * `clave`: los filtros de la lista; si cambian, vuelve a la primera página.
 */
export function usePaginado<T>(items: T[] | undefined, porPagina: number, clave = '') {
  const [estado, setEstado] = useState({ clave, pagina: 0 })
  const total = items?.length ?? 0
  const totalPaginas = Math.max(1, Math.ceil(total / porPagina))
  // Si la lista se achica o caben más filas, no queda en una página vacía.
  const pagina = Math.min(estado.clave === clave ? estado.pagina : 0, totalPaginas - 1)
  const visibles = (items ?? []).slice(pagina * porPagina, (pagina + 1) * porPagina)
  const setPagina = (p: number) => setEstado({ clave, pagina: p })
  return { visibles, pagina, setPagina, total, porPagina }
}

/** "← Anterior · Página 2 de 7 · 130 cobranzas · Siguiente →". No se muestra si cabe todo. */
export function Paginacion({ pagina, setPagina, total, porPagina, nombre, compacta = false }: {
  pagina: number
  setPagina: (p: number) => void
  total: number
  porPagina: number
  /** En plural: "cobranzas", "acuerdos"… */
  nombre: string
  /** Solo "‹ 1 de 3 ›", para una sección chica (agenda). */
  compacta?: boolean
}) {
  const totalPaginas = Math.max(1, Math.ceil(total / porPagina))
  if (total <= porPagina) return null
  if (compacta) {
    return (
      <span className="paginacion-compacta">
        <button type="button" disabled={pagina === 0} aria-label="Anteriores"
          onClick={() => setPagina(Math.max(0, pagina - 1))}>‹</button>
        <span className="suave">{pagina + 1} de {totalPaginas}</span>
        <button type="button" disabled={pagina + 1 >= totalPaginas} aria-label="Siguientes"
          onClick={() => setPagina(Math.min(totalPaginas - 1, pagina + 1))}>›</button>
      </span>
    )
  }
  return (
    <div className="paginacion">
      <button type="button" className="btn btn-chico btn-secundario" disabled={pagina === 0}
        onClick={() => setPagina(Math.max(0, pagina - 1))}>← Anterior</button>
      <span className="suave">Página {pagina + 1} de {totalPaginas} · {total.toLocaleString('es-CL')} {nombre}</span>
      <button type="button" className="btn btn-chico btn-secundario" disabled={pagina + 1 >= totalPaginas}
        onClick={() => setPagina(Math.min(totalPaginas - 1, pagina + 1))}>Siguiente →</button>
    </div>
  )
}
