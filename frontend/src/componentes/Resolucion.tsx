import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import type { Resolucion } from '../api/tipos'

// Resolución de la cobranza (en qué está hoy) en una etiqueta de color con la
// etapa general (Sin contactar, Contactado sin compromiso, Con compromiso, En riesgo, En espera, Judicial,
// Terminada). El detalle (la resolución exacta y su porqué) va al pasar el mouse;
// el informe general trae las dos. Se calcula en el servidor: app/resolucion.py.

/** Resoluciones de estas cobranzas (una página de Cartera o una ficha). */
export function useResoluciones(ids: string[]) {
  const clave = [...ids].sort()
  return useQuery({
    queryKey: ['resoluciones', clave],
    enabled: ids.length > 0,
    staleTime: 30_000,
    placeholderData: (anterior) => anterior,
    queryFn: async () => (await api.get<Record<string, Resolucion>>('/cobranzas/resoluciones', {
      params: { ids }, paramsSerializer: { indexes: null },
    })).data,
  })
}

const soloLetras = (s: string) => s.toLocaleLowerCase('es').replace(/[^\p{L}\p{N}]+/gu, '')

/** "Con compromiso" en verde; al pasar el mouse: "Acuerdo de pago al día: 2 de 6 cuotas pagadas…". */
export function EtiquetaResolucion({ r, conDetalle = false, extra, alClic }: {
  r?: Resolucion
  /** Muestra también la resolución exacta ("Con compromiso · Acuerdo de pago al día"). */
  conDetalle?: boolean
  /** Una línea más para el texto al pasar el mouse (ej. el estado de la cobranza). */
  extra?: string
  /** Si se puede hacer algo al pulsarla (ej. registrar que la situación se resolvió). */
  alClic?: () => void
}) {
  if (!r) return null
  const etapa = r.etapa
  const detalle = [
    `${r.nombre}${r.detalle ? `: ${r.detalle}` : ''}`,
    r.significado,
    r.judicial ? `Judicial: ${r.judicial.nombre}` : '',
    extra,
  ].filter(Boolean).join('\n')
  // El detalle solo si dice algo más que la etapa ("Contactado, sin compromiso" no se repite).
  const exacta = r.judicial?.nombre ?? r.nombre
  const repite = etapa !== undefined && etapa !== null && soloLetras(exacta) === soloLetras(etapa.nombre)
  const contenido = (<>
    <i aria-hidden="true" />
    {etapa?.nombre ?? r.nombre}
    {conDetalle && etapa && !repite && <span className="resolucion-detalle">· {exacta}</span>}
  </>)
  const clase = `resolucion resolucion-${etapa?.clave ?? 'otra'}`
  return alClic
    ? <button type="button" className={clase} title={detalle} onClick={alClic}>{contenido}</button>
    : <span className={clase} title={detalle}>{contenido}</span>
}
