import { useNavigate } from 'react-router-dom'

/** Vuelve a la pantalla de donde se vino (agenda, acuerdos, búsqueda…); si se abrió directo, a `a`. */
export default function Volver({ a, nombre }: { a: string; nombre: string }) {
  const navegar = useNavigate()
  const hayAnterior = ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0
  return (
    <button type="button" className="volver" onClick={() => (hayAnterior ? navegar(-1) : navegar(a))}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3L5 8l5 5" /></svg>
      {hayAnterior ? 'Volver' : nombre}
    </button>
  )
}
