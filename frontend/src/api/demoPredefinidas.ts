// Demo: gestiones predefinidas de cada cuenta (GET/POST/PUT/DELETE /gestiones/predefinidas).
// La lista de siempre es copia de backend/app/predefinidas.py (DEFECTO): si cambia allá, cambiarla aquí.
import type { GestionPredefinida } from './tipos'

// [grupo, texto en el menú, código del tipo, lo que escribe, próximo contacto en días hábiles]
const DEFECTO: [string, string, string, string, number][] = [
  ['Contacto', 'No contesta', 'no_contesta', 'Se llama, no contesta.', 1],
  ['Contacto', 'Volver a llamar', 'llamada', 'Se acuerda volver a llamar.', 1],
  ['Contacto', 'Buzón de voz / apagado', 'llamada', 'Teléfono apagado o buzón de voz.', 1],
  ['Contacto', 'Número equivocado', 'llamada', 'Número equivocado: no corresponde al deudor.', 1],
  ['Contacto', 'Sin contacto', 'llamada', 'Sin contacto: no se logra hablar con el deudor.', 2],
  ['Contacto', 'Contesta un tercero, deja recado', 'llamada', 'Contesta un tercero; se deja recado para que se comunique.', 2],
  ['Contacto', 'Corta / no quiere hablar', 'llamada', 'Contesta y corta; no quiere hablar.', 3],
  ['Contacto', 'Pide detalle de la deuda', 'llamada', 'Solicita el detalle de la deuda; se le envía.', 2],
  ['Contacto', 'WhatsApp enviado', 'whatsapp', 'Se envía mensaje de cobranza por WhatsApp.', 2],
  ['Contacto', 'Correo enviado', 'email', 'Se envía correo de cobranza.', 3],
  ['Contacto', 'SMS enviado', 'sms', 'Se envía SMS de cobranza.', 2],
  ['Contacto', 'Carta enviada', 'carta', 'Se envía carta de cobranza.', 7],
  ['Lo que dice el deudor', 'Consulta por el detalle de su cuenta', 'llamada',
    'Deudor consulta por el detalle de su cuenta; se le entregan los antecedentes solicitados.', 2],
  ['Lo que dice el deudor', 'Se compromete a abonar próximamente', 'llamada', 'Deudor se compromete a abonar próximamente.', 3],
  ['Lo que dice el deudor', 'Intenta convenio de pago', 'llamada', 'Deudor intenta un convenio de pago; se le explican las opciones.', 3],
  ['Lo que dice el deudor', 'Indica que ya pagó', 'nota', 'Indica que ya pagó: se le solicita el comprobante.', 2],
  ['Lo que dice el deudor', 'Documenta deuda', 'nota', 'Deudor documenta la deuda.', 5],
  ['Lo que dice el deudor', 'Múltiples acreedores', 'nota', 'Deudor tiene múltiples acreedores.', 7],
  ['Lo que dice el deudor', 'Sin intención de pago', 'negativa_pago', 'Sin intención de pago.', 7],
  ['Lo que dice el deudor', 'Se niega a pagar', 'negativa_pago', 'Se niega a pagar la deuda.', 7],
  ['Terreno', 'Se visita en terreno', 'visita', 'Se visita en terreno.', 7],
  ['Terreno', 'Vecinos informan que vive allí', 'visita', 'Se visita en terreno: vecinos informan que el deudor vive allí.', 7],
  ['Terreno', 'Desconocido en domicilio', 'visita', 'Se visita en terreno: desconocido en el domicilio.', 7],
  ['Con el cliente', 'Se solicitan instrucciones al cliente', 'nota', 'Se solicitan instrucciones al cliente.', 5],
  ['Con el cliente', 'Se solicita informe de bienes', 'nota', 'Se solicita informe de bienes del deudor.', 10],
  ['Con el cliente', 'Recomendamos demandar', 'nota', 'Se recomienda al cliente demandar.', 5],
  ['Con el cliente', 'Se envía a abogado corresponsal', 'nota', 'Se envía la cobranza a abogado corresponsal.', 10],
]

type Fila = GestionPredefinida & { usuario_id: string; activo: boolean }
interface Base { predefinidas?: Fila[]; tiposGestion: { id: number; codigo: string | null }[] }
type Respuesta = { datos: unknown; status: number } | { error: [number, string] }

function deLaCuenta(base: Base, yo: string, uid: () => string): Fila[] {
  base.predefinidas ??= []
  if (!base.predefinidas.some((p) => p.usuario_id === yo)) {
    DEFECTO.forEach(([grupo, texto, codigo, descripcion, dias], orden) => base.predefinidas!.push({
      id: uid(), usuario_id: yo, activo: true, grupo, texto, descripcion, dias, orden,
      tipo_id: base.tiposGestion.find((t) => t.codigo === codigo)?.id ?? null,
    }))
  }
  return base.predefinidas.filter((p) => p.usuario_id === yo && p.activo).sort((a, b) => a.orden - b.orden)
}

function validar(d: Record<string, unknown>): string | null {
  if (String(d.texto ?? '').trim().length < 2) return 'Escribe cómo se verá en el menú.'
  if (String(d.descripcion ?? '').trim().length < 2) return 'Escribe el texto de la gestión.'
  const dias = Number(d.dias ?? 1)
  if (!(dias >= 0 && dias <= 60)) return 'El próximo contacto va de 0 a 60 días.'
  return null
}

const limpio = (d: Record<string, unknown>) => ({
  grupo: String(d.grupo ?? '').trim() || 'Mis gestiones', texto: String(d.texto).trim(),
  descripcion: String(d.descripcion).trim(), tipo_id: (d.tipo_id as number | null) ?? null, dias: Number(d.dias ?? 1),
})

export function apiPredefinidas(db: unknown, metodo: string, url: string, datos: Record<string, unknown>,
  yo: string, uid: () => string): Respuesta {
  const base = db as Base
  const lista = deLaCuenta(base, yo, uid)
  const sinId = ({ usuario_id: _u, activo: _a, ...p }: Fila) => p
  if (url === '/gestiones/predefinidas' && metodo === 'GET') return { datos: lista.map(sinId), status: 200 }
  if (url === '/gestiones/predefinidas' && metodo === 'POST') {
    const falla = validar(datos)
    if (falla) return { error: [422, falla] }
    const orden = Math.max(0, ...base.predefinidas!.filter((p) => p.usuario_id === yo).map((p) => p.orden)) + 1
    const nueva: Fila = { id: uid(), usuario_id: yo, activo: true, orden, ...limpio(datos) }
    base.predefinidas!.push(nueva)
    return { datos: sinId(nueva), status: 201 }
  }
  const p = lista.find((x) => x.id === url.split('/')[3])
  if (!p) return { error: [404, 'Gestión predefinida no encontrada.'] }
  if (metodo === 'PUT') {
    const falla = validar(datos)
    if (falla) return { error: [422, falla] }
    Object.assign(p, limpio(datos))
    return { datos: sinId(p), status: 200 }
  }
  if (metodo === 'DELETE') {
    p.activo = false
    return { datos: null, status: 204 }
  }
  return { error: [405, 'Método no permitido.'] }
}
