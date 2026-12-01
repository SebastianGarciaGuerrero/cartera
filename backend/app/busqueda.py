"""
Búsqueda por cualquier dato del deudor (la usan /api/cobranzas/buscar y
/api/deudores/buscar), además de lo de siempre (N°, ID cliente, RUT, nombre):

  - sus contactos: teléfono (por los dígitos: "9 1234 5678" encuentra
    "+56912345678") y correo;
  - su dirección, comuna y ciudad; empleador, cargo y datos del trabajo;
  - su contacto alternativo (nombre y teléfono);
  - los terceros de sus cobranzas (paciente, aval, codeudor...): nombre, RUT
    y contactos;
  - de sus cobranzas: N° de documento, N° de operación y campos personalizados
    (también los del deudor).

Para no traer media cartera con una letra, estos datos se buscan desde
`MIN_LETRAS` caracteres (y los teléfonos desde `MIN_DIGITOS` dígitos).
`explicar()` dice dónde coincidió, para mostrarlo en el resultado.
"""

import re
from typing import Iterable, Optional

from sqlalchemy import exists, func, or_, select, union
from sqlalchemy.orm import Session

from app.models.cobranza import Cobranza
from app.models.deudor import ContactoDeudor, Deudor
from app.models.tercero import CobranzaTercero, ContactoTercero, Tercero

MIN_LETRAS = 3
MIN_DIGITOS = 6

NOMBRE_CONTACTO = {"telefono": "Teléfono", "celular": "Celular", "email": "Correo", "whatsapp": "WhatsApp"}

# (columna del deudor, cómo se llama en pantalla)
CAMPOS_DEUDOR = [
    ("direccion", "Dirección"), ("comuna", "Comuna"), ("ciudad", "Ciudad"),
    ("empleador", "Empleador"), ("cargo", "Cargo"), ("direccion_trabajo", "Dirección del trabajo"),
    ("telefono_trabajo", "Teléfono del trabajo"),
    ("contacto_alt_nombre", "Contacto alternativo"), ("contacto_alt_telefono", "Teléfono contacto alternativo"),
]
FONOS_DEUDOR = {"telefono_trabajo", "contacto_alt_telefono"}
CAMPOS_COBRANZA = [("numero_documento", "N° documento"), ("numero_operacion", "N° operación")]


def digitos(texto: Optional[str]) -> str:
    return re.sub(r"\D", "", texto or "")


def amplia(q: str) -> bool:
    """Si el texto alcanza para buscar en todos los datos."""
    return len(q.strip()) >= MIN_LETRAS


def _fono(columna, q: str):
    """Coincidencia por dígitos (sin espacios, guiones ni +56)."""
    d = digitos(q)
    if len(d) < MIN_DIGITOS:
        return None
    return func.regexp_replace(columna, r"\D", "", "g").like(f"%{d}%")


def _texto_o_fono(columna, q: str, es_fono: bool = True):
    condiciones = [columna.ilike(f"%{q}%")]
    if es_fono and (c := _fono(columna, q)) is not None:
        condiciones.append(c)
    return or_(*condiciones)


def _en_campos_extra(columna, q: str):
    """Algún valor de los campos personalizados (JSONB) contiene el texto (no los nombres de los campos)."""
    valores = func.jsonb_each_text(columna).table_valued("key", "value").render_derived(name="extra")
    return exists(select(1).select_from(valores).where(valores.c.value.ilike(f"%{q}%")))


def deudores_por_sus_datos(q: str):
    """Ids de deudores por sus propios datos (contactos, dirección, trabajo, campos extra)."""
    q = q.strip()
    por_campos = select(Deudor.id).where(or_(
        *[_texto_o_fono(getattr(Deudor, c), q, c in FONOS_DEUDOR) for c, _ in CAMPOS_DEUDOR],
        _en_campos_extra(Deudor.datos_extra, q),
    ))
    por_contacto = select(ContactoDeudor.deudor_id).where(
        ContactoDeudor.activo.isnot(False), _texto_o_fono(ContactoDeudor.valor, q))
    return union(por_campos, por_contacto)


def cobranzas_por_sus_datos(q: str):
    """Ids de cobranzas por sus terceros (paciente, aval...), documento y campos extra."""
    q = q.strip()
    patron = f"%{q}%"
    rut = q.replace(".", "")
    terceros = select(Tercero.id).where(or_(Tercero.nombre.ilike(patron), Tercero.rut.ilike(f"%{rut}%")))
    contactos = select(ContactoTercero.tercero_id).where(
        ContactoTercero.activo.isnot(False), _texto_o_fono(ContactoTercero.valor, q))
    por_tercero = select(CobranzaTercero.cobranza_id).where(
        or_(CobranzaTercero.tercero_id.in_(terceros), CobranzaTercero.tercero_id.in_(contactos)))
    por_campos = select(Cobranza.id).where(or_(
        *[getattr(Cobranza, c).ilike(patron) for c, _ in CAMPOS_COBRANZA],
        _en_campos_extra(Cobranza.datos_extra, q),
    ))
    return union(por_tercero, por_campos)


# ------------------------------------------------------------ dónde coincidió

def _contiene(valor, q: str, es_fono: bool = False) -> bool:
    if valor is None or valor == "":
        return False
    texto = str(valor)
    if q.lower() in texto.lower():
        return True
    d = digitos(q)
    return es_fono and len(d) >= MIN_DIGITOS and d in digitos(texto)


def _en_extra(datos: Optional[dict], q: str) -> Optional[str]:
    for valor in (datos or {}).values():
        if valor is not None and not isinstance(valor, (dict, list)) and _contiene(valor, q):
            return str(valor)
    return None


class Datos:
    """Lo necesario para explicar las coincidencias de un grupo de resultados (pocas consultas)."""

    def __init__(self, db: Session, deudor_ids: Iterable, cobranza_ids: Iterable):
        deudor_ids, cobranza_ids = list(set(deudor_ids)), list(set(cobranza_ids))
        self.contactos: dict = {}
        if deudor_ids:
            for c in (db.query(ContactoDeudor).filter(ContactoDeudor.deudor_id.in_(deudor_ids),
                                                     ContactoDeudor.activo.isnot(False))):
                self.contactos.setdefault(c.deudor_id, []).append(c)
        self.terceros: dict = {}
        if cobranza_ids:
            filas = (db.query(CobranzaTercero.cobranza_id, CobranzaTercero.rol, Tercero)
                     .join(Tercero, Tercero.id == CobranzaTercero.tercero_id)
                     .filter(CobranzaTercero.cobranza_id.in_(cobranza_ids)).all())
            ids = {t.id for _, _, t in filas}
            fonos: dict = {}
            if ids:
                for c in db.query(ContactoTercero).filter(ContactoTercero.tercero_id.in_(ids),
                                                         ContactoTercero.activo.isnot(False)):
                    fonos.setdefault(c.tercero_id, []).append(c)
            for cobranza_id, rol, t in filas:
                self.terceros.setdefault(cobranza_id, []).append((rol, t, fonos.get(t.id, [])))


def explicar(q: str, deudor: Optional[Deudor], cobranzas: Iterable[Cobranza], datos: Datos) -> Optional[str]:
    """
    Dónde coincidió la búsqueda, si no fue por lo que ya se ve en el
    resultado (N°, ID cliente, RUT o nombre del deudor). Ej.: "Celular: +56 9 1234 5678".
    """
    q = q.strip()
    if not q or deudor is None:
        return None
    rut = q.replace(".", "").replace("-", "").lower()
    if _contiene(deudor.nombre, q) or (rut and rut in deudor.rut.replace("-", "").lower()):
        return None
    for c in cobranzas:
        if _contiene(c.numero, q) or _contiene(c.id_externo, q):
            return None
    for c in datos.contactos.get(deudor.id, []):
        if _contiene(c.valor, q, es_fono=True):
            return f"{NOMBRE_CONTACTO.get(c.tipo, c.tipo.capitalize())}: {c.valor}"
    for campo, nombre in CAMPOS_DEUDOR:
        valor = getattr(deudor, campo)
        if _contiene(valor, q, es_fono=campo in FONOS_DEUDOR):
            return f"{nombre}: {valor}"
    if (valor := _en_extra(deudor.datos_extra, q)) is not None:
        return f"Dato del deudor: {valor}"
    for c in cobranzas:
        for rol, t, fonos in datos.terceros.get(c.id, []):
            nombre_rol = rol.replace("_", " ").capitalize()
            if _contiene(t.nombre, q) or (t.rut and q.replace(".", "").lower() in t.rut.lower()):
                return f"{nombre_rol}: {t.nombre}" + (f" ({t.rut})" if t.rut else "")
            for f in fonos:
                if _contiene(f.valor, q, es_fono=True):
                    return f"{nombre_rol} {t.nombre}: {f.valor}"
        for campo, nombre in CAMPOS_COBRANZA:
            if _contiene(getattr(c, campo), q):
                return f"{nombre}: {getattr(c, campo)}"
        if (valor := _en_extra(c.datos_extra, q)) is not None:
            return f"Dato de la cobranza N° {c.numero}: {valor}"
    return None
