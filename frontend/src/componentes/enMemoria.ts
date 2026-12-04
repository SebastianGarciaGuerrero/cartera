import { useCallback, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

// Estado que sobrevive al cambiar de pantalla (no al recargar): por ejemplo
// el archivo elegido y su revisión en la carga masiva. Se guarda también si
// la respuesta llega cuando la persona ya está en otra pantalla.
const memoria = new Map<string, unknown>()

export function useEnMemoria<T>(clave: string, inicial: T): [T, Dispatch<SetStateAction<T>>] {
  const [valor, setValor] = useState<T>(() => (memoria.has(clave) ? memoria.get(clave) as T : inicial))
  const fijar = useCallback<Dispatch<SetStateAction<T>>>((v) => {
    const actual = (memoria.has(clave) ? memoria.get(clave) : inicial) as T
    const nuevo = typeof v === 'function' ? (v as (a: T) => T)(actual) : v
    memoria.set(clave, nuevo)
    setValor(() => nuevo)
    // `inicial` solo cuenta la primera vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave])
  return [valor, fijar]
}
