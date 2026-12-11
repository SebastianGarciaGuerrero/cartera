"""
Resolución de cada cobranza: en qué está, en palabras que entiende el cliente.

Es la columna que más se mira del informe general (estado de la cartera). Hay dos:

  Extrajudicial → sale de los datos, en este orden:
      1. Cobranza cerrada: pagada, castigo, deudor fallecido, devuelta…
      2. Situación marcada por el equipo (`cobranzas.situacion`): lo que el
         sistema no puede saber (reclamo, pendiente GGCC: gastos de cobranza,
         pago por confirmar…). Se marca como resultado de la gestión
         (`marcar_situacion`) y manda mientras la cobranza siga abierta.
      3. Acuerdo vigente: al día o con cuotas atrasadas.
      4. Pagos sin acuerdo vigente: abona sin acuerdo.
      5. Etapa: para demanda / en cobranza judicial.
      6. Última gestión: promesa de pago (con fecha por venir) o negativa.
      7. Sin contactar (sin gestiones manuales, o solo intentos sin contacto)
         o contactado sin compromiso. Las gestiones masivas no cuentan.
  Judicial → solo si la cobranza tiene causa: el último trámite con tipo de
      la causa (vigente primero), en una etiqueta corta ("Encargada a
      receptor", "Búsqueda negativa", "Notificado"…), o su resultado si la
      causa terminó.

Todo se calcula en lote (pocas consultas para toda la cartera) y con
`organizacion_id = :org` explícito además de la RLS, como las vistas.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from typing import Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.ciclo import MOTIVOS_CIERRE, MOTIVOS_SISTEMA
from app.indicadores import hoy_chile
from app.models.cobranza import Cobranza
from app.models.gestion import Gestion, TipoGestion


# ------------------------------------------------------------ catálogos

# Colores suaves para la celda (Excel) y la etiqueta (pantalla).
TONOS = {
    "verde": "D9F2E3",
    "azul": "DCE9F7",
    "ambar": "FCEFCF",
    "rojo": "F8D9D9",
    "gris": "E8E9EB",
    "neutro": "F5F5F6",
    "celeste": "E0F2F7",
}

# Marca manual (`cobranzas.situacion`): debe calzar con el CHECK de las migraciones 0023 y 0027.
# codigo → (nombre, qué significa)
SITUACIONES = {
    "reclamo": ("Reclamo", "El deudor reclama la deuda o su monto; se espera respuesta del cliente."),
    "solo_gastos": ("Pendiente GGCC",
                    "El capital está pagado; quedan pendientes los gastos de cobranza (GGCC)."),
    "pago_por_confirmar": ("Pago por confirmar", "El deudor informa que pagó; se está verificando con el cliente."),
    "suspendida_cliente": ("Suspendida por el cliente", "El cliente pidió detener la cobranza por ahora."),
    "fallecido": ("Deudor fallecido", "El deudor falleció; se espera instrucción o se gestiona con herederos."),
    "quiebra": ("Deudor en quiebra",
                "El deudor está en liquidación o reorganización (Ley 20.720); se verifica el crédito en el procedimiento."),
    "inubicable": ("Inubicable", "No se ubica al deudor: desconocido en el domicilio y sin teléfono que funcione."),
    "antieconomico": ("Antieconómico demandar",
                      "No conviene demandar (monto bajo o sin bienes); se recomienda al cliente devolver o castigar."),
    "sin_contacto": ("Sin datos de contacto", "No hay teléfono, correo ni dirección que funcionen."),
    "otra": ("Otra situación", "Ver el detalle."),
}

# Resolución extrajudicial: clave → (nombre, tono, qué significa). En el orden del informe.
EXTRAJUDICIAL = {
    "en_gestion": ("Contactado, sin compromiso", "neutro",
                   "Ya se habló con el deudor (o respondió), pero aún no hay compromiso de pago."),
    "intentando": ("Intentando contactar", "neutro",
                   "Hay gestiones del equipo, pero todavía ninguna con contacto (no contesta, buzón…)."),
    "sin_gestion": ("Sin gestiones aún", "neutro",
                    "Todavía no hay gestiones del equipo (las masivas no cuentan)."),
    "promesa": ("Promesa de pago", "azul", "El deudor se comprometió a pagar en una fecha que aún no llega."),
    "acuerdo_al_dia": ("Acuerdo de pago al día", "verde", "Tiene un acuerdo de pago en cuotas y va al día."),
    "acuerdo_atrasado": ("Acuerdo con cuotas atrasadas", "ambar", "Tiene un acuerdo de pago, pero con cuotas vencidas sin pagar."),
    "abona_sin_acuerdo": ("Abona sin acuerdo", "azul", "Ha hecho abonos, sin un acuerdo de pago vigente."),
    "pago_por_confirmar": ("Pago por confirmar", "ambar", SITUACIONES["pago_por_confirmar"][1]),
    "solo_gastos": ("Pendiente GGCC", "ambar", SITUACIONES["solo_gastos"][1]),
    "reclamo": ("Reclamo", "rojo", SITUACIONES["reclamo"][1]),
    "negativa": ("Se niega a pagar", "rojo", "En el último contacto el deudor se negó a pagar."),
    "sin_contacto": ("Sin datos de contacto", "gris", SITUACIONES["sin_contacto"][1]),
    "inubicable": ("Inubicable", "gris", SITUACIONES["inubicable"][1]),
    "otra": ("Otra situación", "gris", SITUACIONES["otra"][1]),
    "para_demanda": ("Para demanda", "ambar", "Se agotó la cobranza extrajudicial; se prepara la demanda."),
    "judicial": ("En cobranza judicial", "azul", "Está demandada: ver la resolución judicial."),
    "suspendida_cliente": ("Suspendida por el cliente", "gris", SITUACIONES["suspendida_cliente"][1]),
    "fallecido": ("Deudor fallecido", "gris", SITUACIONES["fallecido"][1]),
    "quiebra": ("Deudor en quiebra", "gris", SITUACIONES["quiebra"][1]),
    "antieconomico": ("Antieconómico demandar", "gris", SITUACIONES["antieconomico"][1]),
    "pagado": ("Pagado", "verde", "La deuda está pagada."),
    "devuelta": ("Devuelta al cliente", "gris", "Se devolvió al cliente sin terminar la cobranza."),
    "cerrada": ("Cerrada", "gris", "Se dejó de cobrar (ver el detalle: inubicable, sin bienes, prescrita…)."),
    "castigo": ("Castigo", "gris", "Se propuso o hizo el castigo contable de la deuda."),
}

# Etapas de resolución: las resoluciones agrupadas en 7, para leerlas de un
# vistazo (etiqueta de color en la ficha y en Cartera, primera tabla del
# informe). El detalle (la resolución exacta) se ve al pasar el mouse y en el
# informe. clave → (nombre, tono, qué significa). En el orden del informe.
ETAPAS_RESOLUCION = {
    "sin_contactar": ("Sin contactar", "neutro",
                      "Aún no se habla con el deudor: sin gestiones del equipo o solo intentos sin contacto."),
    "contactado": ("Contactado sin compromiso", "celeste",
                   "Ya hubo contacto con el deudor, pero todavía no se compromete a pagar."),
    "compromiso": ("Con compromiso", "verde", "El deudor se comprometió: promesa de pago, acuerdo al día o abonos."),
    "en_riesgo": ("En riesgo", "rojo", "Acuerdo con cuotas atrasadas, se niega a pagar, inubicable o sin datos de contacto."),
    "en_espera": ("En espera", "ambar",
                  "Depende de otro: reclamo, pago por confirmar, gastos de cobranza, suspendida, fallecido, quiebra, "
                  "antieconómico demandar u otra."),
    "judicial": ("Judicial", "azul", "Para demandar o con demanda: ver la resolución judicial."),
    "terminada": ("Terminada", "gris", "Pagada, devuelta al cliente, cerrada o castigo."),
}
ETAPA_DE = {
    "sin_gestion": "sin_contactar", "intentando": "sin_contactar", "en_gestion": "contactado",
    "promesa": "compromiso", "acuerdo_al_dia": "compromiso", "abona_sin_acuerdo": "compromiso",
    "acuerdo_atrasado": "en_riesgo", "negativa": "en_riesgo", "sin_contacto": "en_riesgo",
    "inubicable": "en_riesgo",
    "reclamo": "en_espera", "pago_por_confirmar": "en_espera", "solo_gastos": "en_espera",
    "suspendida_cliente": "en_espera", "fallecido": "en_espera", "otra": "en_espera",
    "quiebra": "en_espera", "antieconomico": "en_espera",
    "para_demanda": "judicial", "judicial": "judicial",
    "pagado": "terminada", "devuelta": "terminada", "cerrada": "terminada", "castigo": "terminada",
}
assert set(ETAPA_DE) == set(EXTRAJUDICIAL), "cada resolución extrajudicial va en una etapa"
_ETAPAS = list(ETAPAS_RESOLUCION)
# Orden del informe: por etapa y, dentro de cada una, como en EXTRAJUDICIAL.
ORDEN_EXTRAJUDICIAL = {clave: i for i, clave in enumerate(
    sorted(EXTRAJUDICIAL, key=lambda k: (_ETAPAS.index(ETAPA_DE[k]), list(EXTRAJUDICIAL).index(k))))}

# Último trámite de la causa → (resolución judicial, tono). Los trámites propios
# de cada organización (sin código) usan su nombre; lo demás, la etapa procesal.
JUDICIAL = {
    "demanda_presentada": ("Demanda presentada", "azul"),
    "demanda_ejecutiva": ("Demanda presentada", "azul"),
    "distribucion_rol": ("Rol asignado", "azul"),
    "acompana_documentos": ("Rol asignado", "azul"),
    "patrocinio_poder": ("Rol asignado", "azul"),
    "rectifica_demanda": ("Demanda rectificada", "azul"),
    "mandamiento": ("Mandamiento encargado", "azul"),
    "exhorto": ("Exhorto a otro tribunal", "azul"),
    "encarga_notificacion": ("Encargada a receptor", "azul"),
    "reitera_receptor": ("Encargada a receptor", "azul"),
    "nuevo_domicilio": ("Nuevo domicilio", "azul"),
    "busqueda_positiva": ("Búsqueda positiva", "azul"),
    "busqueda_negativa": ("Búsqueda negativa", "rojo"),
    "deudor_cambio_domicilio": ("Búsqueda negativa", "rojo"),
    "domicilio_inexistente": ("Búsqueda negativa", "rojo"),
    "receptor_inubicable": ("Deudor inubicable", "rojo"),
    "pide_art44": ("Notificación por art. 44 en trámite", "azul"),
    "notificado_requerido": ("Notificado", "azul"),
    "notificado_art44": ("Notificado", "azul"),
    "notificado_cedula": ("Notificado", "azul"),
    "notificado_art52": ("Notificado", "azul"),
    "notificado_protesto_cheque": ("Notificado", "azul"),
    "notificado_protesto_letra": ("Notificado", "azul"),
    "notificada_factura": ("Notificado", "azul"),
    "notificada_confesion": ("Notificado", "azul"),
    "notificada_demanda_ordinaria": ("Notificado", "azul"),
    "certificado_no_excepciones": ("Sin excepciones", "azul"),
    "opone_excepciones": ("Excepciones opuestas", "rojo"),
    "contesta_excepciones": ("Excepciones opuestas", "rojo"),
    "rechazo_excepciones": ("Excepciones rechazadas", "azul"),
    "sentencia": ("Sentencia dictada", "azul"),
    "notifica_sentencia": ("Se notifica sentencia", "azul"),
    "embargo_bienes": ("Embargo", "azul"),
    "embargo_vehiculo": ("Embargo", "azul"),
    "embargo_inmueble": ("Embargo", "azul"),
    "inscripcion_conservador": ("Embargo", "azul"),
    "retiro_especies": ("Embargo", "azul"),
    "retencion_fondos": ("Embargo de cuenta", "azul"),
    "oficio_bancos": ("Se oficia a bancos", "azul"),
    "apercibimiento_banco": ("Apercibimiento al banco", "azul"),
    "embargo_frustrado": ("Embargo frustrado", "rojo"),
    "retiro_frustrado": ("Embargo frustrado", "rojo"),
    "consignacion_deudor": ("Deudor consignó", "verde"),
    "liquidacion_credito": ("Liquidación del crédito", "azul"),
    "giro_cheque": ("Solicita giro de cheque", "verde"),
    "retira_cheque": ("Cheque retirado", "verde"),
    "da_cuenta_pago": ("Pagado", "verde"),
    "avenimiento": ("Avenimiento", "verde"),
    "cumplimiento_avenimiento": ("Avenimiento incumplido", "rojo"),
    "avenimiento_cumplido": ("Avenimiento cumplido", "verde"),
    "desistimiento": ("Desistida", "gris"),
    "abandono": ("Abandono del procedimiento", "gris"),
    "prescripcion": ("Prescrita", "gris"),
    "deudor_sin_bienes": ("Sin bienes embargables", "rojo"),
    "deudor_fallecido": ("Deudor fallecido", "gris"),
    "deudor_liquidacion": ("Deudor en liquidación", "gris"),
    "verificacion_credito": ("Deudor en liquidación", "gris"),
    "certificado_castigo": ("Propuesta de castigo", "gris"),
    "carta_castigo": ("Castigo", "gris"),
    "causa_archivada": ("Archivada", "gris"),
    "desarchivo": ("Desarchivo solicitado", "azul"),
    "suspendida_cliente": ("Suspendida por el cliente", "gris"),
    "acumula_causa": ("Acumulada a otra causa", "gris"),
    "expediente_extraviado": ("Expediente en reconstitución", "ambar"),
    "reconstitucion": ("Expediente en reconstitución", "ambar"),
    "compulsas": ("Querella", "azul"),
    "envio_compulsas": ("Querella", "azul"),
    "querella": ("Querella", "azul"),
    "formalizacion": ("Querella", "azul"),
    "orden_detencion": ("Querella", "azul"),
    "sentencia_penal": ("Querella", "azul"),
    "sobreseimiento": ("Sobreseída", "gris"),
}
POR_ETAPA_PROCESAL = {
    "demanda": "Demanda presentada",
    "notificacion": "En notificación",
    "embargo": "Embargo",
    "defensa": "Excepciones y sentencia",
    "remate": "Remate en trámite",
}
RESULTADO_CAUSA = {
    "pagada": ("Pagado", "verde"),
    "avenimiento_cumplido": ("Avenimiento cumplido", "verde"),
    "castigo": ("Castigo", "gris"),
    "desistida": ("Desistida", "gris"),
    "abandono": ("Abandono del procedimiento", "gris"),
    "prescrita": ("Prescrita", "gris"),
    "archivada": ("Archivada", "gris"),
}

# Gestiones que no cuentan como "lo último que pasó" con el deudor: cambios de
# datos o de etapa, el alta y las notas internas.
RUIDO = ("cambio_datos", "etapa", "ingreso", "nota")
# Gestiones que no cuentan como "gestión del equipo" para saber si se contactó al
# deudor: lo que deja el sistema solo (ingreso, cambios, situaciones…).
SIN_CONTACTO = ("automatica", "ingreso", "cambio_datos", "etapa", "eliminada_cartera", "pago_anulado",
                "acuerdo_baja", "gasto", "tramite", "embargo", "demanda")

ABIERTAS = ("activa", "acuerdo_pago", "judicial")

# Suspendida por el cliente: a los cuántos días se revisa el estado de cuenta (agenda).
DIAS_REVISAR_SITUACION = 20
# Situaciones que, al marcarse, dejan en la agenda de quien las marcó un recordatorio a
# DIAS_REVISAR_SITUACION días: (título del recordatorio, frase para la gestión).
REVISAR_SITUACION = {
    "suspendida_cliente": ("Revisar estado de cuenta: suspendida por el cliente", "revisar el estado de cuenta"),
    "reclamo": ("Revisar respuesta del reclamo", "revisar la respuesta del reclamo"),
}


# ------------------------------------------------------------ marcar la situación

class ErrorSituacion(ValueError):
    pass


def marcar_situacion(db: Session, cobranza: Cobranza, usuario_id, situacion: Optional[str],
                     nota: Optional[str] = None, canal: Optional[TipoGestion] = None,
                     fecha_proximo_contacto: Optional[date] = None) -> Gestion:
    """
    Resultado "situación" de una gestión: fija (o quita, con None) la situación
    de la cobranza y deja la gestión con su tipo ("Reclamo", "Situación
    resuelta"…), el canal y el comentario. No hace commit.
    """
    from app.operaciones import con_nota, gestion_automatica

    reabre = cobranza.estado == "pagada" and situacion == "solo_gastos"
    if cobranza.estado not in ABIERTAS and not reabre:
        raise ErrorSituacion("La cobranza está cerrada: su resolución sale del cierre (pagada, castigo…)."
                             + (" Si quedan gastos de cobranza, márcala como Pendiente GGCC."
                                if cobranza.estado == "pagada" else ""))
    nota = " ".join((nota or "").split()) or None
    hoy = hoy_chile()
    if situacion is None:
        if not cobranza.situacion:
            raise ErrorSituacion("La cobranza no tiene una situación marcada.")
        anterior = SITUACIONES[cobranza.situacion][0]
        texto = f"SITUACIÓN RESUELTA: deja de estar en «{anterior}». La resolución vuelve a calcularse sola."
        cobranza.situacion = cobranza.situacion_nota = cobranza.situacion_desde = None
        codigo = "situacion_fin"
    else:
        if situacion not in SITUACIONES:
            raise ErrorSituacion("Situación desconocida.")
        if situacion == "otra" and not nota:
            raise ErrorSituacion("Escribe cuál es la situación.")
        texto = SITUACIONES[situacion][0].upper() + "."
        if cobranza.situacion and cobranza.situacion != situacion:
            texto += f" Antes: {SITUACIONES[cobranza.situacion][0]}."
        nueva = cobranza.situacion != situacion
        if nueva:
            cobranza.situacion_desde = hoy
        cobranza.situacion = situacion
        cobranza.situacion_nota = nota[:300] if nota else None
        codigo = f"situacion_{situacion}"
        if situacion in REVISAR_SITUACION and nueva:
            # Recién suspendida o en reclamo: en DIAS_REVISAR_SITUACION días, a la agenda
            # de quien la marcó, revisar con el cliente cómo sigue.
            from app.models.agenda import Recordatorio
            titulo, frase = REVISAR_SITUACION[situacion]
            revisar = hoy + timedelta(days=DIAS_REVISAR_SITUACION)
            db.add(Recordatorio(usuario_id=usuario_id, creado_por=usuario_id, cobranza_id=cobranza.id,
                                fecha=revisar, tipo="tarea", titulo=titulo, nota=nota))
            texto += f" Recordatorio para {frase} el {_fecha(revisar)}."
        if reabre:
            # Pagó el capital pero no los gastos de cobranza: la cobranza vuelve a
            # estar abierta (no es un cierre) hasta que se paguen los GGCC.
            cobranza.estado, cobranza.motivo_cierre, cobranza.fecha_cierre = "activa", None, None
            texto += " La cobranza sigue abierta hasta que se paguen los gastos de cobranza."
    return gestion_automatica(db, cobranza.id, usuario_id, codigo, con_nota(texto, nota, canal),
                              fecha_proximo_contacto)


# ------------------------------------------------------------ resultado

@dataclass
class Resolucion:
    clave: str
    nombre: str
    tono: str
    detalle: str = ""

    @property
    def etapa(self) -> Optional[str]:
        """Etapa de resolución (solo las extrajudiciales: la judicial es su propio detalle)."""
        return ETAPA_DE.get(self.clave)

    def json(self) -> dict:
        datos = {"clave": self.clave, "nombre": self.nombre, "tono": self.tono, "detalle": self.detalle}
        if self.etapa:
            nombre, tono, significado = ETAPAS_RESOLUCION[self.etapa]
            datos["etapa"] = {"clave": self.etapa, "nombre": nombre, "tono": tono, "significado": significado}
            datos["significado"] = EXTRAJUDICIAL[self.clave][2]
        return datos


@dataclass
class EstadoCobranza:
    """Una fila del informe: la cobranza, sus cifras y sus dos resoluciones."""
    id: str
    numero: int
    id_externo: Optional[str]
    cliente: str
    filial: Optional[str]
    deudor: str
    rut: Optional[str]
    ejecutivo: Optional[str]
    fecha_ingreso: Optional[date]
    monto_original: Decimal
    saldo: Decimal
    recuperado: Decimal
    estado: str
    etapa: str
    resolucion: Resolucion
    judicial: Optional[Resolucion] = None
    rol: Optional[str] = None
    tribunal: Optional[str] = None
    gestiones: list = field(default_factory=list)  # [(fecha, texto)] lo más reciente primero
    tramites: list = field(default_factory=list)   # [(fecha, texto)]


def _fecha(d: Optional[date]) -> str:
    return d.strftime("%d-%m-%Y") if d else ""


def _extra(clave: str, detalle: str = "") -> Resolucion:
    nombre, tono, _ = EXTRAJUDICIAL[clave]
    return Resolucion(clave, nombre, tono, detalle)


def resolucion_extrajudicial(c: dict, acuerdo: Optional[dict], pagos: Optional[dict],
                             ultima: Optional[dict], hoy: date) -> Resolucion:
    """Ver el orden en el docstring del módulo."""
    estado, motivo = c["estado"], c["motivo_cierre"]
    if estado == "pagada":
        return _extra("pagado", _fecha(c["fecha_cierre"]) and f"Pagada el {_fecha(c['fecha_cierre'])}")
    if estado == "castigo":
        return _extra("castigo")
    if estado == "eliminada":
        return _extra("cerrada", MOTIVOS_SISTEMA.get(motivo) or MOTIVOS_CIERRE["eliminada_cartera"])
    if estado not in ABIERTAS:  # archivada
        if motivo in ("fallecido", "suspendida_cliente"):
            return _extra(motivo)
        if motivo == "devuelta_cliente":
            return _extra("devuelta")
        if motivo in ("pagada", "avenimiento_cumplido"):
            return _extra("pagado", MOTIVOS_CIERRE[motivo])
        return _extra("cerrada", MOTIVOS_CIERRE.get(motivo or "", "Sin motivo"))

    if c["situacion"]:
        partes = [c["situacion_nota"] or "", f"desde el {_fecha(c['situacion_desde'])}" if c["situacion_desde"] else ""]
        return _extra(c["situacion"], " · ".join(p for p in partes if p))
    if acuerdo is not None:
        if acuerdo["vencidas"]:
            n = acuerdo["vencidas"]
            return _extra("acuerdo_atrasado", f"{n} cuota{'s' if n > 1 else ''} vencida{'s' if n > 1 else ''}"
                          f" · {acuerdo['pagadas']} de {acuerdo['cuotas']} pagadas")
        detalle = f"{acuerdo['pagadas']} de {acuerdo['cuotas']} cuotas pagadas"
        if acuerdo["proxima"]:
            detalle += f" · próxima el {_fecha(acuerdo['proxima'])}"
        return _extra("acuerdo_al_dia", detalle)
    if pagos and pagos["cantidad"]:
        return _extra("abona_sin_acuerdo", f"{pagos['cantidad']} abono{'s' if pagos['cantidad'] > 1 else ''}"
                      f" · último el {_fecha(pagos['ultimo'])}")
    if c["etapa"] == "para_demanda":
        return _extra("para_demanda")
    if c["etapa"] == "judicial":
        return _extra("judicial")
    if ultima is not None:
        if ultima["codigo"] == "promesa_pago" and ultima["proximo"] and ultima["proximo"] >= hoy:
            return _extra("promesa", f"Para el {_fecha(ultima['proximo'])}")
        if ultima["codigo"] == "negativa_pago":
            return _extra("negativa", f"El {_fecha(ultima['fecha'])}")
    if not c.get("contactada"):
        if not c.get("gestionada"):
            return _extra("sin_gestion")
        return _extra("intentando", f"Última gestión el {_fecha(c['ultima_manual'])}" if c.get("ultima_manual") else "")
    if ultima is not None and ultima["proximo"] and ultima["proximo"] >= hoy:
        return _extra("en_gestion", f"Próximo contacto el {_fecha(ultima['proximo'])}")
    return _extra("en_gestion")


def resolucion_judicial(c: dict, causa: dict, ultimo: Optional[dict]) -> Resolucion:
    if c["estado"] == "pagada":
        return Resolucion("pagado", "Pagado", "verde")
    if causa["estado"] == "terminada" and causa["resultado"] in RESULTADO_CAUSA:
        nombre, tono = RESULTADO_CAUSA[causa["resultado"]]
        return Resolucion(causa["resultado"], nombre, tono)
    if ultimo is None:
        return Resolucion("demanda_presentada", "Demanda presentada", "azul")
    codigo = ultimo["codigo"]
    if codigo in JUDICIAL:
        nombre, tono = JUDICIAL[codigo]
        return Resolucion(codigo, nombre, tono)
    if codigo is None or ultimo["propio"]:
        return Resolucion(f"propio:{ultimo['tipo']}", ultimo["tipo"], "azul")
    nombre = POR_ETAPA_PROCESAL.get(ultimo["etapa"] or causa["etapa_procesal"], "En tramitación")
    return Resolucion(f"etapa:{nombre}", nombre, "azul")


# ------------------------------------------------------------ consultas

def _texto_gestion(tipo: Optional[str], descripcion: Optional[str], anulado: bool) -> str:
    desc = " ".join((descripcion or "").split())
    if tipo and not desc.lower().startswith(tipo.lower()):
        desc = f"{tipo}: {desc}" if desc else tipo
    return desc + (" [pago anulado]" if anulado else "")


def _texto_tramite(tipo: Optional[str], descripcion: Optional[str]) -> str:
    desc = " ".join((descripcion or "").split())
    if tipo:
        return f"{tipo}. {desc}" if desc else tipo
    return desc or "Observación"


def estado_cartera(db: Session, organizacion_id, *, cliente_id=None, filial_id: Optional[int] = None,
                   cobranza_ids: Optional[list] = None, incluir_cerradas: bool = True,
                   historial: int = 3, hoy: Optional[date] = None) -> list[EstadoCobranza]:
    """
    Las cobranzas pedidas (sin las eliminadas de cartera) con su resolución
    extrajudicial y judicial y, si historial > 0, sus últimas gestiones y
    trámites. Ordenadas por resolución y deudor.
    """
    hoy = hoy or hoy_chile()
    params: dict = {"org": organizacion_id, "hoy": hoy, "ruido": list(RUIDO), "n": historial,
                    "ruido_contacto": list(SIN_CONTACTO)}
    filtros = ["c.organizacion_id = :org", "c.estado <> 'eliminada'"]
    if cliente_id is not None:
        filtros.append("c.cliente_id = :cliente")
        params["cliente"] = cliente_id
    if filial_id is not None:
        filtros.append("c.filial_id = :filial")
        params["filial"] = filial_id
    if cobranza_ids is not None:
        filtros.append("c.id = ANY(CAST(:ids AS uuid[]))")
        params["ids"] = [str(i) for i in cobranza_ids]
    if not incluir_cerradas:
        filtros.append("c.estado IN ('activa', 'acuerdo_pago', 'judicial')")
    sel = "sel AS (SELECT c.id FROM cobranzas c WHERE " + " AND ".join(filtros) + ")"

    def q(sql: str):
        return db.execute(text(f"WITH {sel} {sql}"), params).mappings().all()

    cobranzas = q("""
        SELECT c.id, c.numero, c.id_externo, COALESCE(cl.nombre_fantasia, cl.razon_social) AS cliente,
               f.nombre AS filial, d.nombre AS deudor, d.rut, u.nombre AS ejecutivo, c.fecha_ingreso,
               c.monto_original, c.monto_actual, c.estado, c.etapa, c.motivo_cierre, c.fecha_cierre,
               c.situacion, c.situacion_nota, c.situacion_desde,
               gm.ultima_manual, (gm.ultima_manual IS NOT NULL) AS gestionada, COALESCE(gm.contactada, false) AS contactada
        FROM sel JOIN cobranzas c ON c.id = sel.id
        -- Gestiones del equipo (no masivas): si hay alguna y si alguna fue con contacto
        -- (mismo criterio que "deudores contactados" de los reportes, más promesa/negativa/acuerdo).
        LEFT JOIN LATERAL (
            SELECT (max(g.fecha_gestion) AT TIME ZONE 'America/Santiago')::date AS ultima_manual,
                   bool_or((tg.categoria = 'contacto' AND tg.codigo IS DISTINCT FROM 'no_contesta')
                           OR tg.codigo IN ('promesa_pago', 'negativa_pago', 'acuerdo')) AS contactada
            FROM gestiones g
            LEFT JOIN tipos_gestion tg ON tg.id = g.tipo_id
            WHERE g.organizacion_id = :org AND g.cobranza_id = c.id AND NOT g.es_masivo
              AND (tg.codigo IS NULL OR NOT (tg.codigo = ANY(:ruido_contacto)))
        ) gm ON true
        JOIN deudores d ON d.id = c.deudor_id
        JOIN clientes cl ON cl.id = c.cliente_id
        LEFT JOIN filiales f ON f.id = c.filial_id
        LEFT JOIN usuarios u ON u.id = c.ejecutivo_id
    """)
    if not cobranzas:
        return []

    pagos = {r["cobranza_id"]: r for r in q("""
        SELECT p.cobranza_id, count(*) AS cantidad, COALESCE(sum(p.capital), 0) AS capital,
               max(p.fecha_pago) AS ultimo
        FROM sel JOIN pagos p ON p.cobranza_id = sel.id
        WHERE p.organizacion_id = :org AND p.anulado_at IS NULL
        GROUP BY p.cobranza_id
    """)}
    acuerdos = {r["cobranza_id"]: r for r in q("""
        SELECT a.cobranza_id,
               count(cu.id) AS cuotas,
               count(cu.id) FILTER (WHERE cu.estado = 'pagada') AS pagadas,
               count(cu.id) FILTER (WHERE cu.estado <> 'pagada' AND cu.fecha_vencimiento < :hoy) AS vencidas,
               min(cu.fecha_vencimiento) FILTER (WHERE cu.estado <> 'pagada') AS proxima
        FROM sel JOIN acuerdos_pago a ON a.cobranza_id = sel.id
        LEFT JOIN cuotas cu ON cu.acuerdo_id = a.id
        WHERE a.organizacion_id = :org AND a.estado = 'vigente'
        GROUP BY a.cobranza_id, a.id
    """)}
    gestiones: dict = {}
    for r in q("""
        SELECT sel.id AS cobranza_id, g.fecha_gestion, g.descripcion, g.fecha_proximo_contacto,
               t.codigo, t.nombre AS tipo, (p.anulado_at IS NOT NULL) AS anulado
        FROM sel
        CROSS JOIN LATERAL (
            SELECT g.fecha_gestion, g.created_at, g.descripcion, g.fecha_proximo_contacto, g.tipo_id, g.pago_id
            FROM gestiones g
            LEFT JOIN tipos_gestion tg ON tg.id = g.tipo_id
            WHERE g.organizacion_id = :org AND g.cobranza_id = sel.id
              AND (tg.codigo IS NULL OR NOT (tg.codigo = ANY(:ruido)))
            ORDER BY g.fecha_gestion DESC, g.created_at DESC
            LIMIT GREATEST(:n, 1)
        ) g
        LEFT JOIN tipos_gestion t ON t.id = g.tipo_id
        LEFT JOIN pagos p ON p.id = g.pago_id
        ORDER BY sel.id, g.fecha_gestion DESC, g.created_at DESC
    """):
        gestiones.setdefault(r["cobranza_id"], []).append(r)

    causa_sql = """
        , cau AS (
            SELECT DISTINCT ON (cc.cobranza_id) cc.cobranza_id, ca.id AS causa_id, ca.rol,
                   tb.nombre AS tribunal, ca.estado, ca.resultado, ca.etapa_procesal
            FROM sel JOIN causa_cobranzas cc ON cc.cobranza_id = sel.id
            JOIN causas ca ON ca.id = cc.causa_id
            LEFT JOIN tribunales tb ON tb.id = ca.tribunal_id
            WHERE cc.organizacion_id = :org
            ORDER BY cc.cobranza_id, (ca.estado = 'vigente') DESC, ca.fecha_ingreso DESC, ca.created_at DESC
        )
    """
    causas = {r["cobranza_id"]: r for r in q(causa_sql + "SELECT * FROM cau")}
    ultimos: dict = {}
    tramites: dict = {}
    if causas:
        ultimos = {r["causa_id"]: r for r in q(causa_sql + """
            SELECT cau.causa_id, tt.codigo, tt.nombre AS tipo, tt.etapa, (tt.organizacion_id IS NOT NULL) AS propio
            FROM cau CROSS JOIN LATERAL (
                SELECT t.tipo_id FROM tramites t
                WHERE t.organizacion_id = :org AND t.causa_id = cau.causa_id AND t.tipo_id IS NOT NULL
                ORDER BY t.fecha DESC, t.created_at DESC LIMIT 1
            ) t
            JOIN tipos_tramite tt ON tt.id = t.tipo_id
        """)}
        if historial > 0:
            for r in q(causa_sql + """
                SELECT cau.causa_id, t.fecha, t.descripcion, tt.nombre AS tipo
                FROM cau CROSS JOIN LATERAL (
                    SELECT t.fecha, t.created_at, t.descripcion, t.tipo_id FROM tramites t
                    WHERE t.organizacion_id = :org AND t.causa_id = cau.causa_id
                    ORDER BY t.fecha DESC, t.created_at DESC LIMIT :n
                ) t
                LEFT JOIN tipos_tramite tt ON tt.id = t.tipo_id
                ORDER BY cau.causa_id, t.fecha DESC, t.created_at DESC
            """):
                tramites.setdefault(r["causa_id"], []).append(r)

    filas = []
    for c in cobranzas:
        cid = c["id"]
        hist = gestiones.get(cid, [])
        ultima = None
        if hist:
            g = hist[0]
            ultima = {"codigo": g["codigo"], "proximo": g["fecha_proximo_contacto"], "fecha": g["fecha_gestion"].date()}
        pago = pagos.get(cid)
        fila = EstadoCobranza(
            id=str(cid), numero=c["numero"], id_externo=c["id_externo"], cliente=c["cliente"],
            filial=c["filial"], deudor=c["deudor"], rut=c["rut"], ejecutivo=c["ejecutivo"],
            fecha_ingreso=c["fecha_ingreso"], monto_original=c["monto_original"] or Decimal(0),
            saldo=c["monto_actual"] or Decimal(0), recuperado=pago["capital"] if pago else Decimal(0),
            estado=c["estado"], etapa=c["etapa"],
            resolucion=resolucion_extrajudicial(c, acuerdos.get(cid), pago, ultima, hoy),
            gestiones=[(_local(g["fecha_gestion"]), _texto_gestion(g["tipo"], g["descripcion"], g["anulado"]))
                       for g in hist[:historial]],
        )
        causa = causas.get(cid)
        if causa is not None:
            fila.judicial = resolucion_judicial(c, causa, ultimos.get(causa["causa_id"]))
            fila.rol, fila.tribunal = causa["rol"], causa["tribunal"]
            fila.tramites = [(t["fecha"], _texto_tramite(t["tipo"], t["descripcion"]))
                             for t in tramites.get(causa["causa_id"], [])]
        filas.append(fila)

    filas.sort(key=lambda f: (ORDEN_EXTRAJUDICIAL.get(f.resolucion.clave, 99), f.deudor.lower(), f.numero))
    return filas


def _local(momento) -> date:
    """Fecha de la gestión en hora de Chile."""
    from app.indicadores import ZONA_CHILE
    return momento.astimezone(ZONA_CHILE).date()
