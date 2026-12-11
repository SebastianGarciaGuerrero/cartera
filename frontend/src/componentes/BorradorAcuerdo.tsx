import { useEffect, useState } from 'react'
import { BotonCerrar, avisoBreve, cierreDeFondo, clp, fechaLegible } from './utiles'

// El acuerdo como quedaría, en una imagen para mandársela al deudor: pie,
// fechas y total de cada cuota, sin el desglose interno. Va marcada como
// borrador: no es un documento oficial ni deja nada registrado. Lleva el ID
// de la cuenta y no el nombre, por si la imagen termina en otras manos.

export interface DatosBorrador {
  cuenta: string // p. ej. "ID de cuenta 198765"
  empresa: string
  pie: number
  fechaPie: string | null
  cuotas: { fecha: string | null; monto: number }[]
}

const ANCHO = 640
const M = 44
const FILA = 34
const POR_COLUMNA = 16 // pagos (pie + cuotas) que caben en una columna; con más se usan dos

const TINTA = '#18181b'
const SUAVE = '#52525b'
const TENUE = '#71717a'
const LINEA = '#e4e4e7'
const FONDO = '#f4f4f5'

function hoyLegible(): string {
  const h = new Date()
  const dos = (n: number) => String(n).padStart(2, '0')
  return `${dos(h.getDate())}-${dos(h.getMonth() + 1)}-${h.getFullYear()}`
}

function dibujar(d: DatosBorrador): HTMLCanvasElement {
  const pagos = [
    ...(d.pie > 0 ? [{ nombre: 'Pie', fecha: d.fechaPie, monto: d.pie, esPie: true }] : []),
    ...d.cuotas.map((q, i) => ({ nombre: `Cuota ${i + 1}`, fecha: q.fecha, monto: q.monto, esPie: false })),
  ]
  const columnas = pagos.length > POR_COLUMNA ? 2 : 1
  const porColumna = Math.ceil(pagos.length / columnas)
  const ancho = columnas === 2 ? 900 : ANCHO
  const util = ancho - M * 2
  const centro = ancho / 2

  // Posiciones verticales de cada bloque, de arriba abajo.
  const yTarjetas = 162
  const altoTarjeta = 100
  const yTitulo = yTarjetas + altoTarjeta + 46
  const yEncabezado = yTitulo + 14
  const yFilas = yEncabezado + FILA
  const yTotal = yFilas + porColumna * FILA + 6
  const yNota = yTotal + 44 + 26
  const alto = yNota + 96

  const escala = 2
  const lienzo = document.createElement('canvas')
  lienzo.width = ancho * escala
  lienzo.height = alto * escala
  const c = lienzo.getContext('2d')!
  c.scale(escala, escala)
  const letra = (peso: number, px: number, color = TINTA) => {
    c.font = `${peso} ${px}px 'Segoe UI', system-ui, sans-serif`
    c.fillStyle = color
  }
  const escribir = (t: string, x: number, y: number, alinear: CanvasTextAlign = 'left', max?: number) => {
    c.textAlign = alinear
    c.fillText(t, x, y, max)
  }
  const rectangulo = (x: number, y: number, w: number, h: number, color: string, radio = 0) => {
    c.fillStyle = color
    c.beginPath()
    c.roundRect(x, y, w, h, radio)
    c.fill()
  }
  c.fillStyle = '#ffffff'
  c.fillRect(0, 0, ancho, alto)

  // Franja de borrador: lo primero que se lee.
  rectangulo(0, 0, ancho, 44, '#fef3c7')
  letra(700, 15, '#78350f')
  escribir('BORRADOR · NO ES UN DOCUMENTO OFICIAL', centro, 28, 'center')

  // Fecha en que se generó, arriba a la derecha.
  letra(400, 12, TENUE)
  escribir(`Generado el ${hoyLegible()}`, ancho - M, 70, 'right')

  letra(700, 26)
  escribir('Propuesta de acuerdo de pago', centro, 106, 'center', util)
  letra(500, 16, SUAVE)
  escribir(d.cuenta, centro, 134, 'center', util)

  // Resumen: el pie (si hay) y las cuotas, cada uno en su tarjeta. El total va al
  // final del calendario.
  const n = d.cuotas.length
  const iguales = new Set(d.cuotas.map((q) => Math.round(q.monto))).size === 1
  const total = d.pie + d.cuotas.reduce((s, q) => s + q.monto, 0)
  const primera = fechaLegible(d.cuotas[0]?.fecha ?? null)
  const ultima = fechaLegible(d.cuotas.at(-1)?.fecha ?? null)
  const tarjetas: { nombre: string; valor: string; detalle: string }[] = [
    ...(d.pie > 0 ? [{ nombre: 'Pie', valor: clp(d.pie), detalle: d.fechaPie ? `Pagar el ${fechaLegible(d.fechaPie)}` : '' }] : []),
    {
      nombre: n === 1 ? 'Cuota' : 'Cuotas',
      valor: iguales && n > 0 ? `${n} de ${clp(d.cuotas[0].monto)}` : String(n),
      detalle: n === 1 ? `El ${primera}` : n > 1 ? `Del ${primera} al ${ultima}` : '',
    },
  ]
  const separacion = 12
  // Ancho tope para que una o dos tarjetas no se estiren de lado a lado: van centradas.
  const anchoTarjeta = Math.min(260, (util - separacion * (tarjetas.length - 1)) / tarjetas.length)
  const inicio = centro - (tarjetas.length * anchoTarjeta + separacion * (tarjetas.length - 1)) / 2
  tarjetas.forEach((t, i) => {
    const x = inicio + i * (anchoTarjeta + separacion)
    const medio = x + anchoTarjeta / 2
    rectangulo(x, yTarjetas, anchoTarjeta, altoTarjeta, FONDO, 10)
    letra(600, 13, TENUE); escribir(t.nombre, medio, yTarjetas + 30, 'center')
    letra(700, 22); escribir(t.valor, medio, yTarjetas + 62, 'center', anchoTarjeta - 24)
    letra(400, 13, SUAVE); escribir(t.detalle, medio, yTarjetas + 84, 'center', anchoTarjeta - 24)
  })

  // Calendario: todos los pagos, el pie primero, a lo ancho de la imagen.
  letra(700, 16); escribir('Calendario de pagos', M, yTitulo)
  const brecha = 24
  const anchoCol = (util - brecha * (columnas - 1)) / columnas
  for (let k = 0; k < columnas; k++) {
    const x = M + k * (anchoCol + brecha)
    rectangulo(x, yEncabezado, anchoCol, FILA, FONDO, 6)
    letra(600, 12, TENUE)
    escribir('PAGO', x + 14, yEncabezado + 22)
    escribir('FECHA DE PAGO', x + anchoCol / 2, yEncabezado + 22, 'center')
    escribir('MONTO', x + anchoCol - 14, yEncabezado + 22, 'right')
  }
  pagos.forEach((p, i) => {
    const x = M + Math.floor(i / porColumna) * (anchoCol + brecha)
    const y = yFilas + (i % porColumna) * FILA
    if (p.esPie) rectangulo(x, y, anchoCol, FILA, '#fffbeb')
    letra(p.esPie ? 700 : 500, 15); escribir(p.nombre, x + 14, y + 22)
    letra(400, 15, '#3f3f46'); escribir(fechaLegible(p.fecha), x + anchoCol / 2, y + 22, 'center')
    letra(700, 15); escribir(clp(p.monto), x + anchoCol - 14, y + 22, 'right')
    rectangulo(x, y + FILA - 1, anchoCol, 1, LINEA)
  })
  rectangulo(M, yTotal, util, 2, TINTA)
  letra(700, 16); escribir('Total a pagar', M + 14, yTotal + 30)
  letra(700, 18); escribir(clp(total), M + util - 14, yTotal + 30, 'right')

  // Nota de borrador y quién la envía.
  rectangulo(M, yNota, util, 1, LINEA)
  letra(400, 13, SUAVE)
  escribir('Referencia de cómo quedaría el acuerdo.', centro, yNota + 28, 'center', util)
  escribir('Puede cambiar y no obliga a las partes hasta que se formalice.', centro, yNota + 46, 'center', util)
  letra(600, 13); escribir(d.empresa, centro, yNota + 76, 'center', util)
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
