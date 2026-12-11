import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useAuth } from '../auth'
import { mensajeDeError } from '../api/client'
import { BotonCerrar, cierreDeFondo } from './utiles'

// Antes de guardar un cambio: muestra la gestión que va a quedar en el
// historial a nombre de quien lo hace y pide confirmar. Todo cambio sobre
// una cobranza (abono, acuerdo, gasto, datos…) pasa por aquí.

export default function ConfirmarGestion({
  titulo, gestion, detalle, confirmar = 'Confirmar', pendiente = false, error, alConfirmar, alCancelar,
}: {
  titulo: string
  /** Texto de la gestión que se registrará. */
  gestion: string
  /** Resumen opcional del cambio (montos, datos). */
  detalle?: ReactNode
  confirmar?: string
  pendiente?: boolean
  error?: string
  alConfirmar: () => void
  alCancelar: () => void
}) {
  const { usuario } = useAuth()
  const caja = useRef<HTMLDivElement>(null)
  const boton = useRef<HTMLButtonElement>(null)

  // El foco va al botón solo al abrir, y no si el detalle ya lo tomó (un motivo con autoFocus).
  // No va en el efecto de abajo: el padre pasa alCancelar nuevo en cada render, así que al
  // escribir en un campo del detalle el foco saltaba al botón con cada letra.
  useEffect(() => {
    if (!caja.current?.contains(document.activeElement)) boton.current?.focus()
  }, [])

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape' && !pendiente) alCancelar() }
    document.addEventListener('keydown', tecla)
    return () => document.removeEventListener('keydown', tecla)
  }, [alCancelar, pendiente])

  return (
    // Puede abrirse sobre otro modal: el clic no debe llegar al de abajo.
    <div className="modal-fondo" {...cierreDeFondo(() => { if (!pendiente) alCancelar() })}>
      <div ref={caja} className="modal confirmar-gestion" role="alertdialog" aria-modal="true" aria-labelledby="confirmar-titulo"
        onClick={(e) => e.stopPropagation()}><BotonCerrar alCerrar={() => { if (!pendiente) alCancelar() }} />
        <h3 id="confirmar-titulo">{titulo}</h3>
        {detalle && <div className="confirmar-detalle">{detalle}</div>}
        <p className="suave confirmar-aviso">
          Quedará en el historial como gestión de <strong>{usuario?.nombre ?? 'tu usuario'}</strong>:
        </p>
        <blockquote className="confirmar-texto">{gestion}</blockquote>
        {error && <div className="alerta-error">{error}</div>}
        <div className="acciones-fila">
          <button ref={boton} type="button" className="btn btn-primario" disabled={pendiente} onClick={alConfirmar}>
            {pendiente ? 'Guardando…' : confirmar}
          </button>
          <button type="button" className="btn btn-secundario" disabled={pendiente} onClick={alCancelar}>Volver</button>
        </div>
      </div>
    </div>
  )
}

interface Pedido {
  titulo: string
  gestion: string
  detalle?: ReactNode
  confirmar?: string
  /** Lo que se guarda al confirmar (si falla, el error queda en el modal). */
  accion: () => Promise<unknown>
}

/**
 * Para formularios: `pedir({ titulo, gestion, accion })` abre la confirmación
 * y `modal` es lo que hay que dibujar.
 */
export function useConfirmacion() {
  const [pedido, setPedido] = useState<Pedido | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  async function confirmar() {
    if (!pedido) return
    setGuardando(true)
    setError('')
    try {
      await pedido.accion()
      setPedido(null)
    } catch (e) {
      setError(mensajeDeError(e))
    } finally {
      setGuardando(false)
    }
  }

  const modal = pedido && (
    <ConfirmarGestion titulo={pedido.titulo} gestion={pedido.gestion} detalle={pedido.detalle}
      confirmar={pedido.confirmar} pendiente={guardando} error={error}
      alConfirmar={confirmar} alCancelar={() => { setPedido(null); setError('') }} />
  )
  return { pedir: (p: Pedido) => { setError(''); setPedido(p) }, modal }
}
