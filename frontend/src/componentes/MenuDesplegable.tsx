import { useEffect, useRef, useState } from 'react'

// Botón con un menú que se despliega (Contactar ▾, Más ▾): agrupa acciones
// para que la ficha no se llene de botones. Se cierra al elegir, al hacer
// clic afuera o con Escape.

export type ItemMenu = 'separador' | {
  texto: string
  /** Texto chico a la derecha (ej. el número de teléfono). */
  detalle?: string
  al?: () => void
  /** Enlace (tel:, mailto:, https://): se abre como enlace. */
  href?: string
  externo?: boolean
  deshabilitado?: boolean
}

export default function MenuDesplegable({ etiqueta, items, primario = false }: {
  etiqueta: string
  items: ItemMenu[]
  primario?: boolean
}) {
  const [abierto, setAbierto] = useState(false)
  const caja = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!abierto) return
    const fuera = (e: MouseEvent) => { if (!caja.current?.contains(e.target as Node)) setAbierto(false) }
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') setAbierto(false) }
    document.addEventListener('mousedown', fuera)
    document.addEventListener('keydown', tecla)
    return () => {
      document.removeEventListener('mousedown', fuera)
      document.removeEventListener('keydown', tecla)
    }
  }, [abierto])

  const visibles = items.filter((it, i, lista) => it !== 'separador'
    || (i > 0 && i < lista.length - 1 && lista[i - 1] !== 'separador'))
  if (visibles.length === 0) return null

  return (
    <div className="menu-d" ref={caja}>
      <button type="button" className={`btn btn-chico ${primario ? 'btn-primario' : 'btn-secundario'}`}
        aria-haspopup="menu" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
        {etiqueta} <span aria-hidden="true">▾</span>
      </button>
      {abierto && (
        <div className="menu-d-lista" role="menu">
          {visibles.map((it, i) => {
            if (it === 'separador') return <hr key={`sep-${i}`} />
            const contenido = (
              <>
                <span>{it.texto}</span>
                {it.detalle && <span className="menu-d-detalle">{it.detalle}</span>}
              </>
            )
            return it.href && !it.deshabilitado ? (
              <a key={it.texto} role="menuitem" href={it.href} onClick={() => setAbierto(false)}
                {...(it.externo ? { target: '_blank', rel: 'noreferrer' } : {})}>
                {contenido}
              </a>
            ) : (
              <button key={it.texto} type="button" role="menuitem" disabled={it.deshabilitado}
                onClick={() => { setAbierto(false); it.al?.() }}>
                {contenido}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
