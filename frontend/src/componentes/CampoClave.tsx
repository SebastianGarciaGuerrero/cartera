import { useState } from 'react'
import type { InputHTMLAttributes } from 'react'

/** Campo de contraseña con un botón (ojo) para mostrarla u ocultarla. */
export default function CampoClave(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [ver, setVer] = useState(false)
  return (
    <span className="campo-clave">
      <input {...props} type={ver ? 'text' : 'password'} />
      <button type="button" className="ver-clave" onClick={() => setVer(!ver)}
        aria-label={ver ? 'Ocultar contraseña' : 'Mostrar contraseña'} aria-pressed={ver}
        title={ver ? 'Ocultar contraseña' : 'Mostrar contraseña'}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {ver && <path d="M3 3l18 18" />}
        </svg>
      </button>
    </span>
  )
}
