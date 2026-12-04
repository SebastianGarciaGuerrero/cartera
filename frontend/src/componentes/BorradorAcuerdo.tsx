import { useEffect, useState } from 'react'
import { BotonCerrar, avisoBreve, cierreDeFondo, clp, fechaLegible } from './utiles'

// El acuerdo como quedaría, en una imagen para mandársela al deudor: pie,
// fechas y total de cada cuota, sin el desglose interno. Va marcada como
// borrador: no es un documento oficial ni deja nada registrado.

export interface DatosBorrador {
  deudor: string
  empresa: string
  pie: number
  fechaPie: string | null
  cuotas: { fecha: string | null; monto: number }[]
}

const ANCHO = 720
const FILA = 34
const POR_COLUMNA = 18

function dibujar(d: DatosBorrador): HTMLCanvasElement {
  const columnas = Math.min(3, Math.ceil(d.cuotas.length / POR_COLUMNA))
  const filas = Math.ceil(d.cuotas.length / columnas)
  const ancho = columnas === 3 ? 960 : ANCHO
  const alto = 292 + filas * FILA + (d.pie > 0 ? 46 : 0) + 116
  const escala = 2
  const lienzo = document.createElement('canvas')
  lienzo.width = ancho * escala
  lienzo.height = alto * escala
  const c = lienzo.getContext('2d')!
  c.scale(escala, escala)
  const letra = (peso: number, px: number, color = '#212126') => {
    c.font = `${peso} ${px}px 'Segoe UI', system-ui, sans-serif`
    c.fillStyle = color
  }
  const escribir = (t: string, x: number, y: number, alinear: CanvasTextAlign = 'left', max?: number) => {
    c.textAlign = alinear
    c.fillText(t, x, y, max)
  }
  const M = 40
  c.fillStyle = '#ffffff'
  c.fillRect(0, 0, ancho, alto)

  // Franja de borrador: lo primero que se lee.
  c.fillStyle = '#fef3c7'
  c.fillRect(0, 0, ancho, 44)
  letra(700, 15, '#78350f')
  escribir('BORRADOR · NO ES UN DOCUMENTO OFICIAL', ancho / 2, 28, 'center')

  letra(700, 26)
  escribir('Propuesta de acuerdo de pago', M, 92)
  letra(400, 16, '#52525b')
  escribir(d.deudor, M, 120, 'left', ancho - M * 2)

  // Resumen: cantidad de cuotas, valor y total.
  const montos = new Set(d.cuotas.map((q) => Math.round(q.monto)))
  const total = d.pie + d.cuotas.reduce((s, q) => s + q.monto, 0)
  const cifras: [string, string][] = [
    ['Cuotas', String(d.cuotas.length)],
    ['Valor de la cuota', montos.size === 1 ? clp(d.cuotas[0].monto) : 'Según detalle'],
    ['Total a pagar', clp(total)],
  ]
  c.fillStyle = '#f4f4f5'
  c.fillRect(M, 142, ancho - M * 2, 82)
  cifras.forEach(([nombre, valor], i) => {
    const x = M + 20 + i * ((ancho - M * 2) / 3)
    letra(400, 14, '#52525b'); escribir(nombre, x, 172)
    letra(700, 22); escribir(valor, x, 202, 'left', (ancho - M * 2) / 3 - 24)
  })

  let y = 258
  if (d.pie > 0) {
    letra(700, 16); escribir('Pie', M, y)
    letra(400, 16, '#3f3f46'); escribir(fechaLegible(d.fechaPie), M + 110, y)
    letra(700, 16); escribir(clp(d.pie), M + 330, y, 'right')
    c.fillStyle = '#d4d4d8'; c.fillRect(M, y + 16, ancho - M * 2, 1)
    y += 46
  }
  const anchoCol = (ancho - M * 2 + 32) / columnas
  for (let k = 0; k < columnas; k++) {
    const x = M + k * anchoCol
    const fin = x + Math.min(anchoCol - 32, 330)
    letra(600, 13, '#71717a')
    escribir('Cuota', x, y); escribir('Vence', x + 60, y); escribir('Monto', fin, y, 'right')
  }
  d.cuotas.forEach((q, i) => {
    const x = M + Math.floor(i / filas) * anchoCol
    const fin = x + Math.min(anchoCol - 32, 330)
    const yy = y + 30 + (i % filas) * FILA
    letra(600, 16); escribir(String(i + 1), x, yy)
    letra(400, 16, '#3f3f46'); escribir(fechaLegible(q.fecha), x + 60, yy)
    letra(700, 16); escribir(clp(q.monto), fin, yy, 'right')
  })

  const pie = alto - 84
  c.fillStyle = '#d4d4d8'; c.fillRect(M, pie, ancho - M * 2, 1)
  letra(400, 13, '#52525b')
  escribir('Referencia de cómo quedaría el acuerdo. Puede cambiar y no obliga a las partes', M, pie + 26)
  escribir('hasta que se formalice.', M, pie + 44)
  letra(600, 13); escribir(d.empresa, ancho - M, pie + 64, 'right')
  return lienzo
}

export default function BorradorAcuerdo({ datos, alCerrar }: { datos: DatosBorrador; alCerrar: () => void }) {
  const [imagen, setImagen] = useState<{ blob: Blob; url: string } | null>(null)
  const clave = JSON.stringify(datos)
  useEffect(() => {
    let url = ''
    let vivo = true
    dibujar(JSON.parse(clave) as DatosBorrador).toBlob((blob) => {
      if (!blob || !vivo) return
      url = URL.createObjectURL(blob)
      setImagen({ blob, url })
    }, 'image/png')
    return () => { vivo = false; if (url) URL.revokeObjectURL(url) }
  }, [clave])

  async function copiarImagen() {
    if (!imagen) return
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': imagen.blob })])
      avisoBreve('Imagen copiada: pégala en WhatsApp o en el correo')
    } catch {
      avisoBreve('Este navegador no deja copiar imágenes: usa Descargar')
    }
  }

  return (
    <div className="modal-fondo" {...cierreDeFondo(alCerrar)}>
      <div className="modal modal-borrador" role="dialog" aria-modal="true" aria-label="Borrador para el deudor"
        onClick={(e) => e.stopPropagation()}>
        <BotonCerrar alCerrar={alCerrar} />
        <h3>Borrador para el deudor</h3>
        {imagen ? <img src={imagen.url} alt="Borrador del acuerdo con el pie, las fechas y el monto de cada cuota" />
          : <p className="suave">Preparando la imagen…</p>}
        <div className="acciones-fila">
          <button type="button" className="btn btn-primario" disabled={!imagen} onClick={copiarImagen}>Copiar imagen</button>
          {imagen && <a className="btn btn-secundario" href={imagen.url} download="borrador-acuerdo.png">Descargar</a>}
        </div>
      </div>
    </div>
  )
}
