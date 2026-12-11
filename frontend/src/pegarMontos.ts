// Montos pegados al estilo chileno en un campo numérico: el punto separa miles, no decimales.
//   "263.236" → 263236 · "$ 1.234.567" → 1234567 · "39.841,72" → 39841.72 · "1.234,5" → 1234.5
// Sin esto el navegador lee "263.236" como 263,236 (un decimal). "1.5" o "0.75" se pegan tal cual.

/** El valor que corresponde a lo pegado, o null si se pega tal cual. */
export function numeroPegado(texto: string): string | null {
  const t = texto.trim().replace(/^\$\s*/, '').replace(/\s+/g, '')
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) return t.replace(/\./g, '').replace(',', '.')
  if (/^-?\d+,\d+$/.test(t)) return t.replace(',', '.')
  if (/^-?\d+$/.test(t) && t !== texto) return t // venía con "$" o espacios
  return null
}

/** Activa la regla en toda la app: cualquier <input type="number"> que reciba un pegado. */
export function activarPegadoDeMontos() {
  document.addEventListener('paste', (e) => {
    const campo = e.target
    if (!(campo instanceof HTMLInputElement) || campo.type !== 'number') return
    const numero = numeroPegado(e.clipboardData?.getData('text') ?? '')
    if (numero == null) return
    e.preventDefault()
    // Con el setter nativo React se entera del cambio y corre el onChange del campo.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(campo, numero)
    campo.dispatchEvent(new Event('input', { bubbles: true }))
  }, true)
}
