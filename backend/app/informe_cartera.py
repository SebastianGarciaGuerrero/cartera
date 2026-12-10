"""
Excel del INFORME GENERAL (estado de la cartera): en qué está cada cobranza
de un cliente, para el equipo y para enviarle al cliente (una sola versión).
Montos con punto de miles y cada celda con su recuadro.

  Hoja "Resumen"  → cifras de la cartera, cuántas cobranzas hay en cada
                    resolución (extrajudicial y judicial), por filial, y qué
                    significa cada resolución.
  Una hoja por filial (o por cliente, si el informe es de todos) → cada
                    cobranza con su deuda, su resolución (en color), sus 3
                    últimas gestiones y, si está demandada, su rol, tribunal,
                    resolución judicial y 3 últimos trámites.

La resolución la calcula app/resolucion.py. Los datos llegan ya filtrados
por organización; aquí solo se da forma.
"""

import re
from collections import Counter, OrderedDict
from datetime import date
from decimal import Decimal
from typing import Optional

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from app.formato_excel import MILES, PORCENTAJE, pesos

from app.resolucion import ETAPAS_RESOLUCION, EXTRAJUDICIAL, ORDEN_EXTRAJUDICIAL, TONOS, EstadoCobranza
from app.rut import rut_con_puntos

MESES = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
         "septiembre", "octubre", "noviembre", "diciembre")
NOMBRE_ETAPA = {"ingreso": "Ingreso", "extrajudicial": "Extrajudicial",
                "para_demanda": "Para demanda", "judicial": "Judicial"}
ABIERTAS = ("activa", "acuerdo_pago", "judicial")

# Montos y cantidades con punto de miles (19.000) en cualquier computador: app/formato_excel.py.
FECHA = "DD-MM-YYYY"

# Paleta sobria: encabezados en pizarra, bandas de grupo en tonos suaves.
PIZARRA = "1F2A37"
PIZARRA_SUAVE = "374151"
GRIS_TEXTO = "6B7280"
LINEA = "BFC4CC"
BANDAS = {"deuda": "E5E7EB", "extrajudicial": "DCE9F7", "judicial": "EDE4F7"}

F_TITULO = Font(name="Calibri", size=16, bold=True, color=PIZARRA)
F_SUBTITULO = Font(name="Calibri", size=11, color=PIZARRA_SUAVE)
F_NOTA = Font(name="Calibri", size=9, color=GRIS_TEXTO)
F_SECCION = Font(name="Calibri", size=12, bold=True, color=PIZARRA)
F_ENCABEZADO = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
F_BANDA = Font(name="Calibri", size=9, bold=True, color=PIZARRA_SUAVE)
F_NORMAL = Font(name="Calibri", size=10)
F_NEGRITA = Font(name="Calibri", size=10, bold=True)
F_KPI_ETIQUETA = Font(name="Calibri", size=9, color=GRIS_TEXTO)
F_KPI_VALOR = Font(name="Calibri", size=15, bold=True, color=PIZARRA)

R_ENCABEZADO = PatternFill("solid", start_color=PIZARRA, end_color=PIZARRA)
R_TOTAL = PatternFill("solid", start_color="F3F4F6", end_color="F3F4F6")
R_KPI = PatternFill("solid", start_color="F9FAFB", end_color="F9FAFB")
RELLENOS = {tono: PatternFill("solid", start_color=hex_, end_color=hex_) for tono, hex_ in TONOS.items()}

FINA = Side(style="thin", color=LINEA)
# Cada celda con su recuadro: en una fila larga no se pierde de qué cobranza es cada dato.
BORDE = Border(left=FINA, right=FINA, top=FINA, bottom=FINA)
BORDE_CAJA = BORDE

A_IZQ = Alignment(vertical="top", wrap_text=False)
A_TEXTO = Alignment(vertical="top", wrap_text=True)
A_CENTRO = Alignment(horizontal="center", vertical="center", wrap_text=True)
A_DER = Alignment(horizontal="right", vertical="top")

LARGO_TEXTO = 180  # una gestión larga se corta: la fila no debe crecer sin fin


def fecha_larga(d: date) -> str:
    return f"{d.day} de {MESES[d.month - 1]} de {d.year}"


def _corto(texto: str, largo: int = LARGO_TEXTO) -> str:
    return texto if len(texto) <= largo else texto[: largo - 1].rstrip() + "…"


def _nombre_hoja(nombre: str, usados: set) -> str:
    base = re.sub(r"[\[\]:*?/\\]", " ", nombre or "Sin nombre").strip()[:31] or "Hoja"
    final, n = base, 2
    while final.lower() in usados:
        sufijo = f" ({n})"
        final = base[: 31 - len(sufijo)] + sufijo
        n += 1
    usados.add(final.lower())
    return final


def _celda(ws: Worksheet, fila: int, col: int, valor=None, fuente=F_NORMAL, formato=None,
           alineacion=None, relleno=None, borde=None):
    c = ws.cell(row=fila, column=col, value=valor)
    c.font = fuente
    if formato:
        c.number_format = formato
    if alineacion is not None:
        c.alignment = alineacion
    if relleno is not None:
        c.fill = relleno
    if borde is not None:
        c.border = borde
    return c


def _imprimir(ws: Worksheet, filas_titulo: Optional[str] = None, columnas_titulo: Optional[str] = None) -> None:
    """Con columnas_titulo (detalle ancho): a escala, en varias hojas a lo ancho repitiendo esas columnas."""
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_LEGAL if columnas_titulo else ws.PAPERSIZE_LETTER
    if columnas_titulo:
        ws.page_setup.scale = 70
        ws.print_title_cols = columnas_titulo
    else:
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_options.horizontalCentered = True
    ws.page_margins.left = ws.page_margins.right = 0.4
    ws.page_margins.top = ws.page_margins.bottom = 0.5
    ws.oddFooter.center.text = "Página &P de &N"
    ws.oddFooter.center.size = 8
    if filas_titulo:
        ws.print_title_rows = filas_titulo


# ------------------------------------------------------------ cifras

def _cifras(filas: list[EstadoCobranza]) -> dict:
    asignado = sum((f.monto_original for f in filas), Decimal(0))
    recuperado = sum((f.recuperado for f in filas), Decimal(0))
    abiertas = [f for f in filas if f.estado in ABIERTAS]
    saldo = sum((f.saldo for f in abiertas), Decimal(0))
    return {
        "cobranzas": len(filas),
        "abiertas": len(abiertas),
        "asignado": asignado,
        "recuperado": recuperado,
        "saldo": saldo,
        "pct": float(recuperado / asignado) if asignado else 0.0,
        "demandadas": sum(1 for f in filas if f.judicial is not None),
    }


# ------------------------------------------------------------ resumen

def _tabla_resolucion(ws: Worksheet, fila: int, titulo: str, grupos: "OrderedDict[str, list]",
                      tonos: dict, total: int, etiqueta_cantidad: str = "Cobranzas") -> int:
    _celda(ws, fila, 1, titulo, F_SECCION)
    fila += 1
    for col, texto in enumerate(["Resolución", etiqueta_cantidad, "% del total", "Monto asignado",
                                 "Recuperado", "Saldo por cobrar"], start=1):
        _celda(ws, fila, col, texto, F_ENCABEZADO, alineacion=A_CENTRO, relleno=R_ENCABEZADO, borde=BORDE)
    inicio = fila + 1
    totales = [Decimal(0)] * 3
    for nombre, grupo in grupos.items():
        fila += 1
        montos = [sum((f.monto_original for f in grupo), Decimal(0)), sum((f.recuperado for f in grupo), Decimal(0)),
                  sum((f.saldo for f in grupo if f.estado in ABIERTAS), Decimal(0))]
        _celda(ws, fila, 1, nombre, F_NEGRITA, relleno=RELLENOS.get(tonos.get(nombre, "neutro")), borde=BORDE)
        _celda(ws, fila, 2, len(grupo), borde=BORDE, formato=MILES)
        _celda(ws, fila, 3, len(grupo) / total if total else 0, formato=PORCENTAJE, borde=BORDE)
        for col, monto in enumerate(montos, start=4):
            _celda(ws, fila, col, monto, formato=pesos(monto), borde=BORDE)
        totales = [t + m for t, m in zip(totales, montos)]
    fila += 1
    _celda(ws, fila, 1, "Total", F_NEGRITA, relleno=R_TOTAL, borde=BORDE)
    formatos = [MILES, PORCENTAJE] + [pesos(t) for t in totales]
    for col, formato in enumerate(formatos, start=2):
        letra = get_column_letter(col)
        _celda(ws, fila, col, f"=SUM({letra}{inicio}:{letra}{fila - 1})", F_NEGRITA, formato, relleno=R_TOTAL,
               borde=BORDE)
    return fila + 2


def _hoja_resumen(wb: Workbook, filas: list[EstadoCobranza], titulo: str, emisor: str, corte: date,
                  grupo_nombre: str, grupos: "OrderedDict[str, list]") -> None:
    ws = wb.active
    ws.title = "Resumen"
    ws.sheet_view.showGridLines = False
    for col, ancho in enumerate([34, 16, 18, 18, 18, 18, 14, 14], start=1):
        ws.column_dimensions[get_column_letter(col)].width = ancho

    _celda(ws, 1, 1, "Informe general", F_TITULO)
    _celda(ws, 2, 1, titulo, F_SUBTITULO)
    _celda(ws, 3, 1, f"Información al {fecha_larga(corte)} · {emisor}", F_NOTA)

    # Cifras principales, en recuadros.
    c = _cifras(filas)
    kpis = [("Cobranzas", c["cobranzas"], MILES), ("En cobranza (abiertas)", c["abiertas"], MILES),
            ("Monto asignado", c["asignado"], pesos(c["asignado"])),
            ("Recuperado", c["recuperado"], pesos(c["recuperado"])),
            ("Saldo por cobrar", c["saldo"], pesos(c["saldo"])), ("% recuperado", c["pct"], PORCENTAJE)]
    for i, (etiqueta, valor, formato) in enumerate(kpis, start=1):
        _celda(ws, 5, i, etiqueta, F_KPI_ETIQUETA, alineacion=A_CENTRO, relleno=R_KPI, borde=BORDE_CAJA)
        _celda(ws, 6, i, valor, F_KPI_VALOR, formato, alineacion=A_CENTRO, relleno=R_KPI, borde=BORDE_CAJA)
    ws.row_dimensions[6].height = 26
    fila = 8
    if c["demandadas"]:
        _celda(ws, fila - 1, 1, f"{c['demandadas']} cobranza{'s' if c['demandadas'] != 1 else ''} "
                                f"con demanda (ver la resolución judicial).", F_NOTA)
        fila += 1

    # Primero las 7 etapas de resolución (se leen de un vistazo); después el detalle.
    por_etapa: "OrderedDict[str, list]" = OrderedDict()
    tonos_etapa: dict = {}
    for clave, (nombre, tono, _) in ETAPAS_RESOLUCION.items():
        grupo = [f for f in filas if f.resolucion.etapa == clave]
        if grupo:
            por_etapa[nombre] = grupo
            tonos_etapa[nombre] = tono
    fila = _tabla_resolucion(ws, fila, "Etapa de resolución", por_etapa, tonos_etapa, len(filas))

    # Por resolución extrajudicial (el detalle), en el orden del informe.
    por_extra: "OrderedDict[str, list]" = OrderedDict()
    tonos: dict = {}
    for f in sorted(filas, key=lambda f: ORDEN_EXTRAJUDICIAL.get(f.resolucion.clave, 99)):
        por_extra.setdefault(f.resolucion.nombre, []).append(f)
        tonos[f.resolucion.nombre] = f.resolucion.tono
    fila = _tabla_resolucion(ws, fila, "Detalle de la resolución", por_extra, tonos, len(filas))

    # Por resolución judicial, de la más a la menos frecuente.
    demandadas = [f for f in filas if f.judicial is not None]
    if demandadas:
        conteo = Counter(f.judicial.nombre for f in demandadas)
        por_judicial: "OrderedDict[str, list]" = OrderedDict((n, []) for n, _ in conteo.most_common())
        tonos_j: dict = {}
        for f in demandadas:
            por_judicial[f.judicial.nombre].append(f)
            tonos_j[f.judicial.nombre] = f.judicial.tono
        fila = _tabla_resolucion(ws, fila, "Resolución judicial (cobranzas demandadas)", por_judicial, tonos_j,
                                 len(demandadas))

    # Por filial (o cliente): cifras y cuántas hay en cada resolución.
    if len(grupos) > 1:
        _celda(ws, fila, 1, f"Por {grupo_nombre.lower()}", F_SECCION)
        fila += 1
        for col, texto in enumerate([grupo_nombre, "Cobranzas", "Abiertas", "Monto asignado", "Recuperado",
                                     "Saldo por cobrar", "% recuperado"], start=1):
            _celda(ws, fila, col, texto, F_ENCABEZADO, alineacion=A_CENTRO, relleno=R_ENCABEZADO, borde=BORDE)
        inicio = fila + 1
        for nombre, grupo in grupos.items():
            fila += 1
            g = _cifras(grupo)
            _celda(ws, fila, 1, nombre, F_NEGRITA, borde=BORDE)
            _celda(ws, fila, 2, g["cobranzas"], formato=MILES, borde=BORDE)
            _celda(ws, fila, 3, g["abiertas"], formato=MILES, borde=BORDE)
            _celda(ws, fila, 4, g["asignado"], formato=pesos(g["asignado"]), borde=BORDE)
            _celda(ws, fila, 5, g["recuperado"], formato=pesos(g["recuperado"]), borde=BORDE)
            _celda(ws, fila, 6, g["saldo"], formato=pesos(g["saldo"]), borde=BORDE)
            _celda(ws, fila, 7, g["pct"], formato=PORCENTAJE, borde=BORDE)
        fila += 1
        _celda(ws, fila, 1, "Total", F_NEGRITA, relleno=R_TOTAL, borde=BORDE)
        formatos = [MILES, MILES, pesos(c["asignado"]), pesos(c["recuperado"]), pesos(c["saldo"])]
        for col, formato in enumerate(formatos, start=2):
            letra = get_column_letter(col)
            _celda(ws, fila, col, f"=SUM({letra}{inicio}:{letra}{fila - 1})", F_NEGRITA, formato, relleno=R_TOTAL,
                   borde=BORDE)
        _celda(ws, fila, 7, f"=IF(D{fila}=0,0,E{fila}/D{fila})", F_NEGRITA, PORCENTAJE, relleno=R_TOTAL,
               borde=BORDE)
        fila += 2

        # Cuántas en cada etapa de resolución, por filial (cuadro de doble entrada).
        nombres = list(por_etapa)
        tonos = tonos_etapa
        _celda(ws, fila, 1, f"Etapa de resolución por {grupo_nombre.lower()} (cantidad de cobranzas)", F_SECCION)
        fila += 1
        _celda(ws, fila, 1, grupo_nombre, F_ENCABEZADO, alineacion=A_CENTRO, relleno=R_ENCABEZADO, borde=BORDE)
        for j, nombre in enumerate(nombres, start=2):
            _celda(ws, fila, j, nombre, F_BANDA, alineacion=A_CENTRO,
                   relleno=RELLENOS.get(tonos.get(nombre, "neutro")), borde=BORDE_CAJA)
            ws.column_dimensions[get_column_letter(j)].width = max(ws.column_dimensions[get_column_letter(j)].width or 0, 14)
        ws.row_dimensions[fila].height = 40
        for nombre, grupo in grupos.items():
            fila += 1
            conteo = Counter(ETAPAS_RESOLUCION[f.resolucion.etapa][0] for f in grupo if f.resolucion.etapa)
            _celda(ws, fila, 1, nombre, F_NEGRITA, borde=BORDE)
            for j, res in enumerate(nombres, start=2):
                _celda(ws, fila, j, conteo.get(res) or None, formato=MILES,
                       alineacion=Alignment(horizontal="center"), borde=BORDE)
        fila += 2

    # Qué significa cada resolución que aparece.
    _celda(ws, fila, 1, "Qué significa cada resolución", F_SECCION)
    fila += 1
    vistas = {f.resolucion.clave for f in filas}
    etapas_vistas = {f.resolucion.etapa for f in filas}
    for clave, (nombre, tono, significado) in ETAPAS_RESOLUCION.items():
        if clave in etapas_vistas:
            _significado(ws, fila, f"Etapa: {nombre}", significado, RELLENOS[tono])
            fila += 1
    for clave, (nombre, tono, significado) in EXTRAJUDICIAL.items():
        if clave not in vistas:
            continue
        _significado(ws, fila, nombre, significado, RELLENOS[tono])
        fila += 1
    if demandadas:
        _significado(ws, fila, "Resolución judicial", "El último trámite de la causa (o su resultado, si terminó).",
                     None)
    _imprimir(ws)
    ws.page_setup.orientation = "portrait"


def _significado(ws: Worksheet, fila: int, nombre: str, texto: str, relleno) -> None:
    _celda(ws, fila, 1, nombre, F_NEGRITA, relleno=relleno, borde=BORDE)
    for col in range(2, 7):
        _celda(ws, fila, col, None, borde=BORDE)
    _celda(ws, fila, 2, texto, alineacion=Alignment(vertical="center"), borde=BORDE)
    ws.merge_cells(start_row=fila, start_column=2, end_row=fila, end_column=6)


# ------------------------------------------------------------ detalle

def _hoja_detalle(wb: Workbook, nombre_hoja: str, titulo: str, corte: date, filas: list[EstadoCobranza],
                  etiqueta_id: str, con_judicial: bool, con_grupo: Optional[str]) -> None:
    ws = wb.create_sheet(nombre_hoja)
    ws.sheet_view.showGridLines = False

    columnas = [("N°", 8, "deuda"), (etiqueta_id, 14, "deuda"), ("Deudor", 34, "deuda"), ("RUT", 13, "deuda")]
    if con_grupo:
        columnas.append((con_grupo, 16, "deuda"))
    columnas += [("Monto asignado", 14, "deuda"), ("Recuperado", 13, "deuda"), ("Saldo", 13, "deuda"),
                 ("Etapa", 13, "deuda"),
                 ("Etapa de resolución", 16, "extrajudicial"), ("Resolución", 24, "extrajudicial"),
                 ("Detalle", 28, "extrajudicial")]
    for i in (1, 2, 3):
        columnas += [(f"Fecha {i}", 11, "extrajudicial"), (f"Gestión {i}", 46, "extrajudicial")]
    if con_judicial:
        columnas += [("Rol", 12, "judicial"), ("Tribunal", 24, "judicial"), ("Resolución judicial", 24, "judicial")]
        for i in (1, 2, 3):
            columnas += [(f"Fecha {i}", 11, "judicial"), (f"Trámite {i}", 40, "judicial")]

    c = _cifras(filas)
    _celda(ws, 1, 1, titulo, F_TITULO)
    _celda(ws, 2, 1, f"Información al {fecha_larga(corte)} · {c['cobranzas']:,} cobranzas · asignado "
                     f"${int(c['asignado']):,} · recuperado ${int(c['recuperado']):,} · saldo "
                     f"${int(c['saldo']):,}".replace(",", "."), F_NOTA)

    # Banda de grupos (fila 4) y encabezados (fila 5).
    nombres_banda = {"deuda": "Deuda", "extrajudicial": "Gestión extrajudicial", "judicial": "Gestión judicial"}
    inicio_grupo = 1
    for col, (texto, ancho, grupo) in enumerate(columnas, start=1):
        ws.column_dimensions[get_column_letter(col)].width = ancho
        _celda(ws, 5, col, texto, F_ENCABEZADO, alineacion=A_CENTRO, relleno=R_ENCABEZADO, borde=BORDE)
        siguiente = columnas[col][2] if col < len(columnas) else None
        if siguiente != grupo:
            relleno = PatternFill("solid", start_color=BANDAS[grupo], end_color=BANDAS[grupo])
            for k in range(inicio_grupo, col + 1):
                _celda(ws, 4, k, None, relleno=relleno, borde=BORDE)
            _celda(ws, 4, inicio_grupo, nombres_banda[grupo], F_BANDA, relleno=relleno, borde=BORDE)
            if col > inicio_grupo:
                ws.merge_cells(start_row=4, start_column=inicio_grupo, end_row=4, end_column=col)
            ws.cell(row=4, column=inicio_grupo).alignment = Alignment(horizontal="center")
            inicio_grupo = col + 1
    ws.row_dimensions[5].height = 30

    fila = 5
    for f in filas:
        fila += 1
        valores = [f.numero, f.id_externo, f.deudor, rut_con_puntos(f.rut) if f.rut else None]
        if con_grupo:
            valores.append(f.filial or "")
        etapa = NOMBRE_ETAPA.get(f.etapa, f.etapa) if f.estado in ABIERTAS else "Cerrada"
        etapa_res = ETAPAS_RESOLUCION[f.resolucion.etapa] if f.resolucion.etapa else None
        valores += [f.monto_original, f.recuperado, f.saldo if f.estado in ABIERTAS else Decimal(0), etapa,
                    etapa_res[0] if etapa_res else None, f.resolucion.nombre, f.resolucion.detalle or None]
        for i in range(3):
            fecha, texto = f.gestiones[i] if i < len(f.gestiones) else (None, None)
            valores += [fecha, _corto(texto) if texto else None]
        if con_judicial:
            valores += [f.rol, f.tribunal, f.judicial.nombre if f.judicial else None]
            for i in range(3):
                fecha, texto = f.tramites[i] if i < len(f.tramites) else (None, None)
                valores += [fecha, _corto(texto) if texto else None]

        for col, valor in enumerate(valores, start=1):
            titulo_col = columnas[col - 1][0]
            celda = ws.cell(row=fila, column=col, value=valor)
            celda.font = F_NORMAL
            celda.border = BORDE
            if titulo_col in ("Monto asignado", "Recuperado", "Saldo"):
                celda.number_format = pesos(valor)
                celda.alignment = A_DER
            elif titulo_col.startswith("Fecha"):
                celda.number_format = FECHA
                celda.alignment = A_IZQ
            elif titulo_col.startswith(("Gestión", "Trámite", "Detalle")):
                celda.alignment = A_TEXTO
            else:
                celda.alignment = A_IZQ
            if titulo_col == "Etapa de resolución" and etapa_res:
                celda.fill = RELLENOS[etapa_res[1]]
                celda.font = F_NEGRITA
            elif titulo_col == "Resolución":
                celda.fill = RELLENOS[f.resolucion.tono]
            elif titulo_col == "Resolución judicial" and f.judicial is not None:
                celda.fill = RELLENOS[f.judicial.tono]
                celda.font = F_NEGRITA

    ultima = get_column_letter(len(columnas))
    ws.freeze_panes = "D6"
    if filas:
        ws.auto_filter.ref = f"A5:{ultima}{fila}"
    _imprimir(ws, "4:5", "A:C")


# ------------------------------------------------------------ libro

def libro(filas: list[EstadoCobranza], *, cliente: Optional[str], filial: Optional[str], emisor: str,
          corte: date, etiquetas: dict) -> Workbook:
    """
    cliente=None: informe de todos los clientes (una hoja por cliente).
    Con cliente: una hoja por filial (o una sola, "Detalle", si no hay filiales).
    """
    etiqueta_filial = etiquetas.get("filial", "Filial")
    etiqueta_cliente = etiquetas.get("cliente", "Cliente")
    if cliente is None:
        grupo_nombre, clave = etiqueta_cliente, (lambda f: f.cliente)
        con_grupo = etiqueta_filial
        titulo = f"Todos los {etiquetas.get('clientes', 'clientes').lower()}"
    else:
        grupo_nombre, clave = etiqueta_filial, (lambda f: f.filial or f"Sin {etiqueta_filial.lower()}")
        con_grupo = None
        titulo = cliente + (f" · {filial}" if filial else "")

    grupos: "OrderedDict[str, list]" = OrderedDict()
    for f in sorted(filas, key=lambda f: (clave(f).lower(),)):
        grupos.setdefault(clave(f), []).append(f)
    # dentro de cada grupo se mantiene el orden por resolución y deudor
    for nombre in grupos:
        grupos[nombre].sort(key=lambda f: (ORDEN_EXTRAJUDICIAL.get(f.resolucion.clave, 99), f.deudor.lower(), f.numero))

    wb = Workbook()
    _hoja_resumen(wb, filas, titulo, emisor, corte, grupo_nombre, grupos)
    con_judicial = any(f.judicial is not None for f in filas)
    etiqueta_id = etiquetas.get("id_externo", "ID cliente")
    usados = {"resumen"}
    if not filas:
        ws = wb.active
        _celda(ws, 8, 1, "No hay cobranzas para informar con estos filtros.", F_SUBTITULO)
        return wb
    sin_filiales = cliente is not None and all(f.filial is None for f in filas)
    if sin_filiales:
        _hoja_detalle(wb, "Detalle", f"{titulo} — detalle", corte, filas, etiqueta_id, con_judicial, None)
    else:
        for nombre, grupo in grupos.items():
            titulo_hoja = f"{nombre} — detalle" if cliente is None else f"{cliente} · {nombre}"
            _hoja_detalle(wb, _nombre_hoja(nombre, usados), titulo_hoja, corte, grupo, etiqueta_id,
                          con_judicial, con_grupo)
    return wb
