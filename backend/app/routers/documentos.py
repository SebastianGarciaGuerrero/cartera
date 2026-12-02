"""
Documentos Word (.docx) formales para entregar a clientes, deudores o
tribunales.

El membrete, la firma y el pie de página NO están escritos acá: salen de la
tabla `empresa` (Configuración → Mi empresa). Así el mismo código sirve para
cualquier empresa que instale el sistema.

  GET /api/documentos/informe-gestiones/{cobranza_id} → Word con el historial
      completo de gestiones del caso a la fecha.
  GET /api/documentos/estado-cuenta/{cobranza_id}     → Word con el estado de
      cuenta actualizado (deuda, abonos, acuerdo, cuotas).
"""

from io import BytesIO
from uuid import UUID
from datetime import date, datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

from app.database import get_db
from app.security import usuario_autorizado
from app.models.cobranza import Cobranza
from app.models.gestion import Gestion, TipoGestion
from app.models.acuerdo import AcuerdoPago
from app.models.pago import Pago
from app.models.empresa import Empresa
from app.rut import rut_con_puntos
from app import estilo_documentos as ed


router = APIRouter(
    prefix="/api/documentos",
    tags=["Documentos Word"],
    dependencies=[Depends(usuario_autorizado)],
)

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

GRIS_OSCURO = RGBColor(0x21, 0x21, 0x26)
GRIS_SUAVE = RGBColor(0x71, 0x71, 0x7A)

MESES = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
    "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]


def _clp(valor) -> str:
    return "$" + f"{int(valor):,}".replace(",", ".")


def _fecha_larga(f: date) -> str:
    return f"{f.day} de {MESES[f.month - 1]} de {f.year}"


def _fecha_corta(f) -> str:
    return f.strftime("%d-%m-%Y") if f else "—"


def _membrete(doc: Document, emp: Empresa):
    """Encabezado institucional: logo (o el nombre configurado) + línea divisoria."""
    titulo = doc.add_paragraph()
    titulo.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if emp.logo:
        titulo.add_run().add_picture(BytesIO(emp.logo), height=Cm(2.0))
        titulo = doc.add_paragraph()
        titulo.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = titulo.add_run(emp.wordmark)
    r.bold = True
    r.font.size = Pt(18)
    r.font.color.rgb = GRIS_OSCURO

    if emp.bajada:
        sub = doc.add_paragraph()
        sub.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = sub.add_run(emp.bajada)
        r.font.size = Pt(9)
        r.font.color.rgb = GRIS_SUAVE
        r.font.name = "Segoe UI"

    linea = doc.add_paragraph()
    linea.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = linea.add_run("_" * 72)
    r.font.color.rgb = GRIS_SUAVE
    r.font.size = Pt(8)


def _titulo_documento(doc: Document, texto: str):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(14)
    r = p.add_run(texto)
    r.bold = True
    r.font.size = Pt(13)
    r.font.color.rgb = GRIS_OSCURO


def _tabla_datos(doc: Document, pares: list):
    """Tabla de dos columnas etiqueta/valor con estilo sobrio."""
    tabla = doc.add_table(rows=len(pares), cols=2)
    tabla.style = "Table Grid"
    tabla.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, (etiqueta, valor) in enumerate(pares):
        c0, c1 = tabla.rows[i].cells
        c0.width, c1.width = Cm(5.5), Cm(10.5)
        r = c0.paragraphs[0].add_run(etiqueta)
        r.bold = True
        r.font.size = Pt(10)
        r = c1.paragraphs[0].add_run(str(valor))
        r.font.size = Pt(10)
    return tabla


def _pie_firma(doc: Document, emp: Empresa):
    doc.add_paragraph()
    doc.add_paragraph()
    firma = doc.add_paragraph()
    firma.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = firma.add_run("_______________________________")
    r.font.color.rgb = GRIS_OSCURO
    quien = doc.add_paragraph()
    quien.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = quien.add_run(emp.firma_documentos or emp.razon_social)
    r.bold = True
    r.font.size = Pt(10)
    if emp.ciudad:
        dire = doc.add_paragraph()
        dire.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = dire.add_run(emp.ciudad)
        r.font.size = Pt(9)
        r.font.color.rgb = GRIS_SUAVE


def _empresa(db: Session) -> Empresa:
    """
    Datos de la organización que emite el documento.
    Si no están cargados, mejor un error explícito que un documento con el
    membrete en blanco.
    """
    emp = db.query(Empresa).first()
    if emp is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Faltan los datos de la empresa. Cárgalos en "
                   "Configuración → Mi empresa antes de emitir documentos.",
        )
    return emp


def _pie_carta(emp: Empresa) -> str:
    """Pie de página de la carta, armado con lo que tenga cargado la empresa."""
    primera = ", ".join(x for x in (emp.direccion, emp.ciudad) if x)
    if emp.horario_atencion:
        primera = (f"{primera} ({emp.horario_atencion})" if primera
                   else emp.horario_atencion)
    if emp.telefonos:
        primera = (f"{primera}. Fono: {emp.telefonos}" if primera
                   else f"Fono: {emp.telefonos}")
    segunda = " ".join(x for x in (emp.emails, emp.sitio_web) if x)
    return "\n".join(x for x in (primera, segunda) if x)


def _cargar_cobranza(db: Session, cobranza_id: UUID) -> Cobranza:
    cobranza = db.query(Cobranza).filter(Cobranza.id == cobranza_id).first()
    if not cobranza:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Cobranza con id {cobranza_id} no encontrada",
        )
    return cobranza


def _responder_docx(doc: Document, nombre: str) -> StreamingResponse:
    buffer = BytesIO()
    doc.save(buffer)
    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type=DOCX_MIME,
        headers={"Content-Disposition": f'attachment; filename="{nombre}"'},
    )


def _datos_deudor(cob: Cobranza) -> dict:
    """Todo lo que se sabe del deudor y de los terceros del caso, listo para el documento."""
    d = cob.deudor
    activos = [c for c in (d.contactos if d else []) if c.activo]
    telefonos = [c.valor for c in activos if c.tipo != "email"]
    correos = [c.valor for c in activos if c.tipo == "email"]
    direccion = None
    if d is not None and d.direccion:
        direccion = ", ".join(x for x in (d.direccion, d.comuna, d.ciudad) if x)
    terceros = []
    for v in cob.terceros:
        extra = [x["valor"] for x in v.contactos]
        terceros.append((v.rol.replace("_", " ").capitalize(),
                         v.nombre + (f" · RUT {_rut_con_puntos(v.rut)}" if v.rut else "")
                         + (f" · {', '.join(extra)}" if extra else "")))
    return {
        "nombre": d.nombre if d else "—",
        "rut": _rut_con_puntos(d.rut) if d and d.rut else None,
        "direccion": direccion,
        "telefonos": telefonos,
        "correos": correos,
        "terceros": terceros,
    }


def _hoy_chile() -> date:
    from app.indicadores import hoy_chile
    return hoy_chile()


@router.get("/informe-gestiones/{cobranza_id}")
def informe_gestiones(cobranza_id: UUID, db: Session = Depends(get_db)):
    """Word formal con los antecedentes del caso y todas sus gestiones a la fecha."""
    emp = _empresa(db)
    cob = _cargar_cobranza(db, cobranza_id)
    gestiones = (db.query(Gestion).filter(Gestion.cobranza_id == cobranza_id)
                 .order_by(Gestion.fecha_gestion).all())
    tipos = {t.id: t.nombre for t in db.query(TipoGestion).all()}
    pagos = db.query(Pago).filter(Pago.cobranza_id == cobranza_id, Pago.anulado_at.is_(None)).all()
    dd = _datos_deudor(cob)
    hoy = _hoy_chile()
    cliente = (cob.cliente.nombre_fantasia or cob.cliente.razon_social) if cob.cliente else "—"

    doc = ed.nuevo_documento(
        emp, f"Informe de gestiones — {dd['nombre']}",
        f"Cobranza N° {cob.numero}" + (f" · ID {cob.id_externo}" if cob.id_externo else "") + f" · {cliente}",
        ", ".join(x for x in (dd["nombre"], dd["rut"], str(cob.numero), cob.id_externo) if x))
    ed.titulo(doc, "Informe de gestiones de cobranza",
              f"Cobranza N° {cob.numero}" + (f"  ·  ID {cob.id_externo}" if cob.id_externo else "")
              + f"  ·  Emitido el {_fecha_larga(hoy)}")

    lugar = f"En {emp.ciudad}, a" if emp.ciudad else "A"
    ed.parrafo(doc, f"{lugar} {_fecha_larga(hoy)}, {emp.razon_social} informa a {cliente} el detalle de las "
               f"gestiones de cobranza realizadas a la fecha respecto del caso que se individualiza a continuación.",
               alineacion=WD_ALIGN_PARAGRAPH.JUSTIFY, despues=6)

    ed.seccion(doc, "I. Antecedentes del caso")
    ed.tabla_datos(doc, [
        ("Mandante", cliente + (f" · {cob.filial.nombre}" if cob.filial else "")),
        ("N° de cobranza", cob.numero),
        ("ID de la cuenta", cob.id_externo),
        ("Deudor", dd["nombre"].upper()),
        ("RUT", dd["rut"]),
        ("Domicilio", dd["direccion"]),
        ("Teléfonos", " · ".join(dd["telefonos"])),
        ("Correo electrónico", " · ".join(dd["correos"])),
        *dd["terceros"],
        ("Fecha de asignación", _fecha_corta(cob.fecha_ingreso)),
        ("Ejecutivo a cargo", cob.ejecutivo.nombre if cob.ejecutivo else None),
    ])

    ed.seccion(doc, "II. Estado de la deuda")
    pagado = sum((p.monto for p in pagos), Decimal(0))
    ed.tabla_listado(doc, ["Concepto", "Monto"], [
        ["Deuda original (capital)", _clp(cob.monto_original)],
        ["Pagado a la fecha", _clp(pagado)],
    ], [11.0, 5.0], derecha=(1,), total=("Saldo capital a la fecha", _clp(cob.monto_actual)))

    ed.seccion(doc, f"III. Detalle de gestiones ({len(gestiones)})")
    if gestiones:
        ed.tabla_listado(doc, ["Fecha", "Tipo", "Detalle de la gestión"], [
            [g.fecha_gestion.strftime("%d-%m-%Y"), tipos.get(g.tipo_id, "Gestión"), g.descripcion]
            for g in gestiones
        ], [2.4, 3.3, 10.3], tam=8.5)
    else:
        ed.parrafo(doc, "No hay gestiones registradas a la fecha.", tam=10, color=ed.PLOMO, cursiva=True)

    ed.parrafo(doc, "Es todo cuanto podemos informar a la fecha.", antes=12, despues=0)
    ed.firma(doc, emp, "Departamento de cobranza")
    return ed.responder(doc, ed.nombre_archivo("Informe de gestiones", dd["nombre"], cob.numero, hoy))


# ------------------------------------------------------------
# Estado de cuenta: carta formal al deudor
# ------------------------------------------------------------

NOMBRE_DOCUMENTO = {
    "pagare": "Pagaré", "factura": "Factura", "letra": "Letra de cambio", "cheque": "Cheque",
    "contrato": "Contrato", "boleta": "Boleta", "credito": "Crédito", "otro": "Documento",
}

_rut_con_puntos = rut_con_puntos


@router.get("/estado-cuenta/{cobranza_id}")
def estado_cuenta(cobranza_id: UUID, db: Session = Depends(get_db)):
    """Carta formal al deudor con el estado de su deuda y las formas de pago."""
    emp = _empresa(db)
    cob = _cargar_cobranza(db, cobranza_id)
    pagos = db.query(Pago).filter(Pago.cobranza_id == cobranza_id, Pago.anulado_at.is_(None)).all()
    cliente = cob.cliente
    dd = _datos_deudor(cob)
    hoy = _hoy_chile()

    nominal = int(cob.monto_original)
    gastos = int(cob.gastos or 0)
    abonos = int(sum((p.capital or 0) for p in pagos))
    honorarios = int(cob.honorarios or 0)
    intereses = int(cob.intereses or 0)
    saldo = int(cob.monto_actual) + honorarios + intereses + gastos

    doc = ed.nuevo_documento(
        emp, f"Estado de cuenta — {dd['nombre']}",
        f"Cobranza N° {cob.numero}" + (f" · ID {cob.id_externo}" if cob.id_externo else ""),
        ", ".join(x for x in (dd["nombre"], dd["rut"], str(cob.numero), cob.id_externo) if x))

    lugar = f"{emp.ciudad}, " if emp.ciudad else ""
    ed.parrafo(doc, f"{lugar}{_fecha_larga(hoy)}", alineacion=WD_ALIGN_PARAGRAPH.RIGHT, antes=4, despues=14)

    # Destinatario: los datos del deudor.
    ed.parrafo(doc, "Señor(a)", despues=0, tam=10)
    ed.parrafo(doc, dd["nombre"].upper(), despues=0, tam=11, negrita=True)
    if dd["rut"]:
        ed.parrafo(doc, f"RUT {dd['rut']}", despues=0, tam=10)
    if dd["direccion"]:
        ed.parrafo(doc, dd["direccion"], despues=0, tam=10)
    contacto = " · ".join(x for x in (dd["telefonos"][0] if dd["telefonos"] else None,
                                      dd["correos"][0] if dd["correos"] else None) if x)
    if contacto:
        ed.parrafo(doc, contacto, despues=0, tam=10, color=ed.PLOMO)
    ed.parrafo(doc, "Presente", despues=12, tam=10, cursiva=True)

    # Referencia.
    p = ed.parrafo(doc, despues=2)
    ed.texto(p, "Ref.: ", tam=10, negrita=True)
    ed.texto(p, f"Estado de cuenta · Cobranza N° {cob.numero}"
             + (f" · ID {cob.id_externo}" if cob.id_externo else ""), tam=10, negrita=True)
    for rol, quien in dd["terceros"]:
        ed.parrafo(doc, f"{rol}: {quien.split(' · ')[0]}", despues=0, tam=9.5, color=ed.PLOMO)
    ed.parrafo(doc, despues=8)

    ed.parrafo(doc, "De nuestra consideración:", despues=8)
    mandante = cliente.razon_social if cliente else "nuestro mandante"
    rut_mandante = f", RUT {_rut_con_puntos(cliente.rut)}" if cliente and cliente.rut else ""
    ed.parrafo(doc, f"Por encargo de nuestro mandante {mandante}{rut_mandante}, ponemos en su conocimiento "
               f"que, según sus registros, usted mantiene una obligación impaga cuya cobranza "
               f"{cob.tipo} ha sido encomendada a {emp.razon_social}, de acuerdo con el siguiente detalle:",
               alineacion=WD_ALIGN_PARAGRAPH.JUSTIFY, despues=10)

    ed.tabla_listado(doc, ["Documento", "N° documento", "Vencimiento", "Monto"], [[
        NOMBRE_DOCUMENTO.get(cob.tipo_documento or "otro", "Documento"),
        cob.numero_documento or cob.id_externo or "—",
        _fecha_corta(cob.fecha_vencimiento_documento),
        _clp(nominal),
    ]], [4.2, 4.8, 3.2, 3.8], derecha=(3,))
    ed.parrafo(doc, despues=6)

    filas = [["Capital nominal", _clp(nominal)]]
    if gastos:
        filas.append(["Gastos de cobranza", _clp(gastos)])
    if abonos:
        filas.append(["Abonos recibidos", "– " + _clp(abonos)])
    if honorarios:
        filas.append(["Honorarios", _clp(honorarios)])
    if intereses:
        filas.append(["Intereses", _clp(intereses)])
    ed.tabla_listado(doc, ["Resumen de la deuda", "Monto"], filas, [11.0, 5.0], derecha=(1,),
                     total=(f"Total adeudado al {_fecha_corta(hoy)}", _clp(saldo)), tam=9.5)
    ed.parrafo(doc, despues=8)

    ed.parrafo(doc, "Le solicitamos regularizar esta situación a la brevedad, mediante alguna de las "
               "siguientes formas de pago:", alineacion=WD_ALIGN_PARAGRAPH.JUSTIFY, despues=6)
    formas = (cliente.instrucciones_pago if cliente else None) or emp.instrucciones_pago or ""
    lineas = [f.strip().lstrip("-").strip() for f in formas.splitlines() if f.strip().lstrip("-").strip()]
    ed.recuadro(doc, lineas or ["Comuníquese con nosotros para coordinar el pago."], "Formas de pago")
    ed.parrafo(doc, despues=6)
    ed.parrafo(doc, "Una vez efectuado el pago, le rogamos enviarnos el comprobante indicando su RUT y/o el ID "
               "de la cuenta, para registrarlo y dar término a la cobranza. Si a la fecha de recepción de esta "
               "carta ya hubiese pagado, le rogamos no considerarla.",
               alineacion=WD_ALIGN_PARAGRAPH.JUSTIFY, despues=10)
    ed.parrafo(doc, "Sin otro particular, le saluda atentamente,", despues=0)
    ed.firma(doc, emp, "Departamento de cobranza")
    return ed.responder(doc, ed.nombre_archivo("Estado de cuenta", dd["nombre"], cob.numero, hoy))


# ------------------------------------------------------------
# Acuerdo de pago / avenimiento (formato para aprobación del mandante)
# ------------------------------------------------------------

@router.get("/acuerdo/{acuerdo_id}")
def documento_acuerdo(acuerdo_id: UUID, request: Request, db: Session = Depends(get_db)):
    """Word del acuerdo con su tabla de cuotas, listo para enviar al mandante."""
    from app import documento_acuerdo as plantilla

    acuerdo = db.get(AcuerdoPago, acuerdo_id)
    if acuerdo is None:
        raise HTTPException(status_code=404, detail="Acuerdo no encontrado")
    emp = _empresa(db)
    cob = acuerdo.cobranza
    # Lo pagado antes de firmar este acuerdo (abonos previos a la deuda).
    pagado_antes = sum(
        (Decimal(p.capital or 0) for p in db.query(Pago).filter(Pago.cobranza_id == cob.id, Pago.anulado_at.is_(None)).all()
         if p.created_at and acuerdo.created_at and p.created_at < acuerdo.created_at),
        Decimal(0),
    )
    cierre = (request.state.organizacion.configuracion or {}).get("texto_cierre_acuerdo")
    buffer = plantilla.generar(acuerdo, cob, emp, pagado_antes, cierre, date.today())
    nombre = ("avenimiento" if cob.tipo == "judicial" else "acuerdo") + f"_cobranza_{cob.numero}.docx"
    return StreamingResponse(
        buffer, media_type=DOCX_MIME,
        headers={"Content-Disposition": f'attachment; filename="{nombre}"'},
    )
