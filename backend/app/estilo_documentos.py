"""
Estilo de los documentos Word que salen del sistema: serio y jurídico, en
negro y plomo (gris). Membrete en el encabezado de cada página, pie con los
datos de contacto y "Página X de Y", tablas con encabezado negro y etiquetas
en plomo claro.

Lo institucional (nombre, logo, dirección, firma) sale de Mi empresa.
"""

from io import BytesIO
from urllib.parse import quote

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

from app.models.empresa import Empresa

FUENTE = "Georgia"
NEGRO = RGBColor(0x14, 0x14, 0x16)
PLOMO = RGBColor(0x5F, 0x63, 0x68)
BLANCO = RGBColor(0xFF, 0xFF, 0xFF)
HEX_NEGRO = "141416"
HEX_PLOMO = "8C9095"
HEX_PLOMO_CLARO = "E8E9EB"
HEX_CEBRA = "F5F5F6"

ANCHO_TEXTO = Cm(16.0)  # carta con márgenes de 2,8 / 2,2 cm


# ------------------------------------------------------------ piezas sueltas

def texto(p, contenido: str, tam: float = 10.5, negrita: bool = False, color: RGBColor = NEGRO,
          cursiva: bool = False, versalitas: bool = False, espaciado: float = 0):
    r = p.add_run(contenido)
    r.font.name = FUENTE
    r._element.rPr.rFonts.set(qn("w:eastAsia"), FUENTE)
    r.font.size = Pt(tam)
    r.font.color.rgb = color
    r.bold = negrita
    r.italic = cursiva
    if versalitas:
        r.font.small_caps = True
    if espaciado:
        sp = OxmlElement("w:spacing")
        sp.set(qn("w:val"), str(int(espaciado * 20)))
        r._element.rPr.append(sp)
    return r


def parrafo(doc_o_celda, contenido: str = "", alineacion=None, antes: float = 0, despues: float = 4, **kw):
    p = doc_o_celda.add_paragraph()
    p.paragraph_format.space_before = Pt(antes)
    p.paragraph_format.space_after = Pt(despues)
    if alineacion is not None:
        p.alignment = alineacion
    if contenido:
        texto(p, contenido, **kw)
    return p


def borde_parrafo(p, lado: str = "bottom", color: str = HEX_NEGRO, grosor: int = 12, separacion: int = 4):
    pPr = p._p.get_or_add_pPr()
    bordes = pPr.find(qn("w:pBdr"))
    if bordes is None:
        bordes = OxmlElement("w:pBdr")
        pPr.append(bordes)
    b = OxmlElement(f"w:{lado}")
    b.set(qn("w:val"), "single")
    b.set(qn("w:sz"), str(grosor))
    b.set(qn("w:space"), str(separacion))
    b.set(qn("w:color"), color)
    bordes.append(b)


def sombra(celda, color: str):
    tcPr = celda._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color)
    tcPr.append(shd)


def bordes_tabla(tabla, color: str = HEX_PLOMO, grosor: int = 4, interiores: bool = True):
    tblPr = tabla._tbl.tblPr
    bordes = OxmlElement("w:tblBorders")
    lados = ["top", "left", "bottom", "right"] + (["insideH", "insideV"] if interiores else [])
    for lado in lados:
        b = OxmlElement(f"w:{lado}")
        b.set(qn("w:val"), "single")
        b.set(qn("w:sz"), str(grosor))
        b.set(qn("w:space"), "0")
        b.set(qn("w:color"), color)
        bordes.append(b)
    tblPr.append(bordes)


def margen_celdas(tabla, arriba: int = 70, lados: int = 110):
    tblPr = tabla._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for lado, valor in (("top", arriba), ("bottom", arriba), ("left", lados), ("right", lados)):
        m = OxmlElement(f"w:{lado}")
        m.set(qn("w:w"), str(valor))
        m.set(qn("w:type"), "dxa")
        mar.append(m)
    tblPr.append(mar)


def _campo(p, instruccion: str, tam: float, color: RGBColor):
    """Campo de Word (PAGE, NUMPAGES) que se calcula al abrir el documento."""
    r = texto(p, "", tam=tam, color=color)
    for tipo, contenido in (("begin", None), (None, instruccion), ("end", None)):
        if tipo:
            f = OxmlElement("w:fldChar")
            f.set(qn("w:fldCharType"), tipo)
            r._element.append(f)
        else:
            i = OxmlElement("w:instrText")
            i.set(qn("xml:space"), "preserve")
            i.text = f" {contenido} "
            r._element.append(i)


def _solo_tab_derecha(p):
    """El estilo de encabezado de Word trae tabulaciones al centro y a la derecha (3,25" y 6,5"):
    se anulan y queda una sola, a la derecha del texto."""
    tabs = p.paragraph_format.tab_stops
    for pulgadas in (3.25, 6.5):
        tabs.add_tab_stop(Inches(pulgadas), WD_TAB_ALIGNMENT.CLEAR)
    tabs.add_tab_stop(ANCHO_TEXTO, WD_TAB_ALIGNMENT.RIGHT)


# ------------------------------------------------------------ documento base

def nuevo_documento(emp: Empresa, titulo: str, asunto: str, palabras: str = "") -> Document:
    """Carta con membrete (encabezado) y pie con contacto y numeración en cada página."""
    doc = Document()
    estilo = doc.styles["Normal"]
    estilo.font.name = FUENTE
    estilo.element.rPr.rFonts.set(qn("w:eastAsia"), FUENTE)
    estilo.font.size = Pt(10.5)
    estilo.font.color.rgb = NEGRO

    s = doc.sections[0]
    s.page_width, s.page_height = Cm(21.59), Cm(27.94)  # carta
    s.top_margin, s.bottom_margin = Cm(2.2), Cm(2.0)
    s.left_margin, s.right_margin = Cm(2.8), Cm(2.2)
    s.header_distance, s.footer_distance = Cm(1.0), Cm(1.0)

    # Propiedades del archivo: que digan de quién y de qué es.
    cp = doc.core_properties
    cp.title = titulo
    cp.subject = asunto
    cp.author = emp.razon_social
    cp.last_modified_by = emp.razon_social
    cp.keywords = palabras
    cp.comments = f"Emitido por {emp.razon_social}"

    # Membrete: logo (si hay) a la izquierda; nombre y bajada a la derecha; línea negra.
    enc = s.header.paragraphs[0]
    enc.paragraph_format.space_after = Pt(0)
    _solo_tab_derecha(enc)
    if emp.logo:
        enc.add_run().add_picture(BytesIO(emp.logo), height=Cm(1.3))
    texto(enc, "\t" + (emp.wordmark or emp.razon_social).upper(), tam=13, negrita=True, espaciado=1.5)
    sub = s.header.add_paragraph()
    sub.paragraph_format.space_after = Pt(0)
    _solo_tab_derecha(sub)
    texto(sub, "\t" + (emp.bajada or emp.razon_social), tam=8.5, color=PLOMO, versalitas=True, espaciado=0.5)
    borde_parrafo(sub, "bottom", HEX_NEGRO, 12, 6)

    # Pie: datos de contacto en plomo y numeración.
    pie = s.footer.paragraphs[0]
    pie.alignment = WD_ALIGN_PARAGRAPH.CENTER
    borde_parrafo(pie, "top", HEX_PLOMO, 4, 6)
    contacto = " · ".join(x for x in (
        ", ".join(y for y in (emp.direccion, emp.ciudad) if y),
        f"Tel. {emp.telefonos}" if emp.telefonos else None, emp.emails, emp.sitio_web) if x)
    texto(pie, contacto or emp.razon_social, tam=7.5, color=PLOMO)
    num = s.footer.add_paragraph()
    num.alignment = WD_ALIGN_PARAGRAPH.CENTER
    texto(num, "Página ", tam=7.5, color=PLOMO)
    _campo(num, "PAGE", 7.5, PLOMO)
    texto(num, " de ", tam=7.5, color=PLOMO)
    _campo(num, "NUMPAGES", 7.5, PLOMO)
    return doc


def titulo(doc, principal: str, secundario: str = ""):
    p = parrafo(doc, alineacion=WD_ALIGN_PARAGRAPH.CENTER, antes=10, despues=2)
    texto(p, principal.upper(), tam=13.5, negrita=True, espaciado=2)
    if secundario:
        parrafo(doc, secundario, alineacion=WD_ALIGN_PARAGRAPH.CENTER, despues=12, tam=9.5, color=PLOMO)


def seccion(doc, contenido: str):
    """Subtítulo numerado (I., II.…) con línea plomo debajo."""
    p = parrafo(doc, antes=12, despues=6)
    texto(p, contenido.upper(), tam=10, negrita=True, espaciado=1)
    borde_parrafo(p, "bottom", HEX_PLOMO, 6, 3)
    return p


def tabla_datos(doc, pares: list, ancho_etiqueta: float = 4.8):
    """Etiqueta (plomo claro, negrita) / valor. Omite los pares sin valor."""
    pares = [(e, v) for e, v in pares if v not in (None, "", "—")]
    tabla = doc.add_table(rows=len(pares), cols=2)
    tabla.alignment = WD_TABLE_ALIGNMENT.CENTER
    bordes_tabla(tabla)
    margen_celdas(tabla)
    for i, (etiqueta, valor) in enumerate(pares):
        c0, c1 = tabla.rows[i].cells
        c0.width, c1.width = Cm(ancho_etiqueta), Cm(16.0 - ancho_etiqueta)
        sombra(c0, HEX_PLOMO_CLARO)
        p = c0.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        texto(p, etiqueta, tam=9, negrita=True)
        p = c1.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        for j, linea in enumerate(str(valor).split("\n")):
            if j:
                p = c1.add_paragraph()
                p.paragraph_format.space_after = Pt(0)
            texto(p, linea, tam=9.5)
    return tabla


def tabla_listado(doc, encabezados: list, filas: list, anchos: list, derecha: tuple = (),
                  total: tuple | None = None, tam: float = 9):
    """Encabezado negro con letras blancas, filas en cebra y (opcional) fila de total en negro."""
    tabla = doc.add_table(rows=1, cols=len(encabezados))
    tabla.alignment = WD_TABLE_ALIGNMENT.CENTER
    bordes_tabla(tabla)
    margen_celdas(tabla)

    def llenar(celdas, valores, negrita=False, color=NEGRO, fondo=None):
        for i, (celda, valor) in enumerate(zip(celdas, valores)):
            celda.width = Cm(anchos[i])
            if fondo:
                sombra(celda, fondo)
            p = celda.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            if i in derecha:
                p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            texto(p, str(valor), tam=tam, negrita=negrita, color=color)

    llenar(tabla.rows[0].cells, [e.upper() for e in encabezados], negrita=True, color=BLANCO, fondo=HEX_NEGRO)
    for n, fila in enumerate(filas):
        llenar(tabla.add_row().cells, fila, fondo=HEX_CEBRA if n % 2 else None)
    if total:
        llenar(tabla.add_row().cells, total, negrita=True, color=BLANCO, fondo=HEX_NEGRO)
    # El encabezado se repite si la tabla pasa de página.
    trPr = tabla.rows[0]._tr.get_or_add_trPr()
    rep = OxmlElement("w:tblHeader")
    rep.set(qn("w:val"), "true")
    trPr.append(rep)
    return tabla


def recuadro(doc, lineas: list, titulo_recuadro: str = ""):
    """Caja en plomo claro (ej. formas de pago)."""
    tabla = doc.add_table(rows=1, cols=1)
    tabla.alignment = WD_TABLE_ALIGNMENT.CENTER
    bordes_tabla(tabla, HEX_PLOMO, 4, interiores=False)
    margen_celdas(tabla, 110, 160)
    celda = tabla.rows[0].cells[0]
    celda.width = ANCHO_TEXTO
    sombra(celda, HEX_PLOMO_CLARO)
    p = celda.paragraphs[0]
    p.paragraph_format.space_after = Pt(3)
    if titulo_recuadro:
        texto(p, titulo_recuadro.upper(), tam=9, negrita=True, espaciado=1)
        p = celda.add_paragraph()
        p.paragraph_format.space_after = Pt(1)
    for i, linea in enumerate(lineas):
        if i:
            p = celda.add_paragraph()
            p.paragraph_format.space_after = Pt(1)
        texto(p, linea, tam=9.5)
    return tabla


def firma(doc, emp: Empresa, cargo: str = ""):
    parrafo(doc, despues=0)
    parrafo(doc, despues=0)
    p = parrafo(doc, alineacion=WD_ALIGN_PARAGRAPH.CENTER, antes=18, despues=0)
    texto(p, "_" * 38, color=PLOMO)
    p = parrafo(doc, alineacion=WD_ALIGN_PARAGRAPH.CENTER, despues=0)
    texto(p, emp.firma_documentos or emp.razon_social, tam=10, negrita=True)
    if cargo:
        parrafo(doc, cargo, alineacion=WD_ALIGN_PARAGRAPH.CENTER, despues=0, tam=9, color=PLOMO)


def responder(doc: Document, nombre: str):
    """Descarga con nombre legible (con tildes) y respaldo ASCII para navegadores antiguos."""
    from fastapi.responses import StreamingResponse
    import unicodedata
    buffer = BytesIO()
    doc.save(buffer)
    buffer.seek(0)
    ascii_ = unicodedata.normalize("NFKD", nombre).encode("ascii", "ignore").decode().replace('"', "")
    return StreamingResponse(
        buffer,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f"attachment; filename=\"{ascii_}\"; filename*=UTF-8''{quote(nombre)}"},
    )


def nombre_archivo(tipo: str, nombre_deudor: str | None, numero, fecha) -> str:
    persona = " ".join((nombre_deudor or "Sin deudor").title().split()[:4])
    return f"{tipo} - {persona} - N° {numero} - {fecha.strftime('%d-%m-%Y')}.docx"
