"""
Informe por ejecutivo (para el administrador, desde Equipo).

  metricas(db, usuario, desde, hasta) → cifras del período: gestiones (por
      tipo y por día), deudores gestionados y contactados, % de contacto,
      promesas, acuerdos, pagos que ingresó y lo recuperado en su cartera
      (para el cliente: capital + intereses; para el estudio: honorarios),
      cartera asignada y cuentas sin gestión.
  comparacion(actual, anterior) → variación contra el período anterior de
      igual largo, con una frase de lectura para el jefe.
  documento(...) → Word: la primera página es el resumen (cifras, gráficos y
      comparación); las siguientes, todas las gestiones numeradas con fecha.

Las gestiones cargadas en bloque (historial de otro sistema) no cuentan.
"""

from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from io import BytesIO

from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm
from sqlalchemy.orm import Session, joinedload

from app import estilo_documentos as ed
from app.indicadores import ZONA_CHILE
from app.models.acuerdo import AcuerdoPago
from app.models.cobranza import Cobranza
from app.models.empresa import Empresa
from app.models.gestion import TIPOS_DE_SISTEMA, Gestion, TipoGestion
from app.models.pago import Pago
from app.models.trabajo import Trabajo
from app.models.usuario import Usuario
from app.operaciones import ABIERTAS

MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
         "septiembre", "octubre", "noviembre", "diciembre"]


def _limites(desde: date, hasta: date):
    return (datetime.combine(desde, time.min, tzinfo=ZONA_CHILE).astimezone(timezone.utc),
            datetime.combine(hasta, time.max, tzinfo=ZONA_CHILE).astimezone(timezone.utc))


def _entero(x) -> int:
    return int(Decimal(x or 0))


def metricas(db: Session, usuario: Usuario, desde: date, hasta: date, con_detalle: bool = False) -> dict:
    ini, fin = _limites(desde, hasta)
    filas = (db.query(Gestion, Cobranza, TipoGestion)
             .join(Cobranza, Gestion.cobranza_id == Cobranza.id)
             .outerjoin(TipoGestion, Gestion.tipo_id == TipoGestion.id)
             .options(joinedload(Cobranza.deudor))
             .filter(Gestion.usuario_id == usuario.id, Gestion.es_masivo.is_(False),
                     Gestion.fecha_gestion >= ini, Gestion.fecha_gestion <= fin)
             .order_by(Gestion.fecha_gestion).all())
    por_tipo: Counter = Counter()
    por_dia: Counter = Counter()
    por_hora: Counter = Counter()
    gestionados, contactados, cobranzas = set(), set(), set()
    intentos = con_contacto = promesas = 0
    lista = []
    # Lo que deja el sistema (abono, cambio de datos, etapa…) no es una gestión del ejecutivo.
    filas = [(g, cob, tipo) for g, cob, tipo in filas if not (tipo and tipo.codigo in TIPOS_DE_SISTEMA)]
    for g, cob, tipo in filas:
        local = g.fecha_gestion.astimezone(ZONA_CHILE)
        por_tipo[tipo.nombre if tipo else "Gestión"] += 1
        por_dia[local.date()] += 1
        por_hora[local.hour] += 1
        gestionados.add(cob.deudor_id)
        cobranzas.add(cob.id)
        codigo = tipo.codigo if tipo else None
        if (tipo and tipo.categoria == "contacto") or codigo == "no_contesta":
            intentos += 1
            if codigo != "no_contesta":
                con_contacto += 1
                contactados.add(cob.deudor_id)
        if codigo == "promesa_pago":
            promesas += 1
        if con_detalle:
            lista.append({"fecha": local.strftime("%d-%m-%y %H:%M"), "numero": cob.numero,
                          "deudor": cob.deudor.nombre if cob.deudor else "—",
                          "tipo": tipo.nombre if tipo else "Gestión", "descripcion": g.descripcion})

    acuerdos = (db.query(AcuerdoPago).filter(AcuerdoPago.usuario_id == usuario.id,
                                             AcuerdoPago.fecha_acuerdo >= desde, AcuerdoPago.fecha_acuerdo <= hasta).count())
    ingresados = (db.query(Pago).filter(Pago.usuario_id == usuario.id, Pago.anulado_at.is_(None),
                                        Pago.fecha_pago >= desde, Pago.fecha_pago <= hasta).all())
    de_su_cartera = (db.query(Pago).join(Cobranza, Pago.cobranza_id == Cobranza.id)
                     .filter(Cobranza.ejecutivo_id == usuario.id, Pago.anulado_at.is_(None),
                             Pago.fecha_pago >= desde, Pago.fecha_pago <= hasta).all())
    capital = sum(_entero(p.capital) for p in de_su_cartera)
    intereses = sum(_entero(p.intereses) for p in de_su_cartera)
    honorarios = sum(_entero(p.honorarios) for p in de_su_cartera)
    por_semana: Counter = Counter()
    for p in de_su_cartera:
        lunes = p.fecha_pago - timedelta(days=p.fecha_pago.weekday())
        por_semana[lunes] += _entero(p.monto)

    # Cargas masivas de gestiones que subió (sin contar las pruebas) y cuántas gestiones dejaron.
    cargas = [tr for tr in db.query(Trabajo).filter(Trabajo.tipo == "carga_gestiones", Trabajo.creado_por == usuario.id,
                                                    Trabajo.estado == "terminado",
                                                    Trabajo.created_at >= ini, Trabajo.created_at <= fin).all()
              if not (tr.resultado or {}).get("simulacion")]
    masivas = (db.query(Gestion).filter(Gestion.carga_id.in_([tr.id for tr in cargas])).count() if cargas else 0)

    asignadas = {c for (c,) in db.query(Cobranza.id).filter(Cobranza.ejecutivo_id == usuario.id,
                                                             Cobranza.estado.in_(ABIERTAS))}
    datos = {
        "usuario": {"id": str(usuario.id), "nombre": usuario.nombre, "email": usuario.email,
                    "rol": usuario.rol_nombre, "activo": usuario.activo},
        "desde": desde.isoformat(), "hasta": hasta.isoformat(),
        "gestiones": len(filas),
        "por_tipo": dict(por_tipo.most_common()),
        "por_dia": {d.isoformat(): n for d, n in sorted(por_dia.items())},
        "dias_trabajados": len(por_dia),
        "promedio_diario": round(len(filas) / len(por_dia), 1) if por_dia else 0,
        "dias_top": [{"fecha": d.isoformat(), "gestiones": n} for d, n in
                     sorted(por_dia.items(), key=lambda x: (-x[1], x[0]))[:3]],
        "hora_pico": max(por_hora.items(), key=lambda x: x[1])[0] if por_hora else None,
        "deudores_gestionados": len(gestionados),
        "deudores_contactados": len(contactados),
        "tasa_contacto": round(100 * con_contacto / intentos) if intentos else None,
        "promesas": promesas,
        "acuerdos": acuerdos,
        "pagos_ingresados": len(ingresados),
        "monto_ingresado": sum(_entero(p.monto) for p in ingresados),
        "recuperado": sum(_entero(p.monto) for p in de_su_cartera),
        "para_cliente": capital + intereses,
        "para_estudio": honorarios,
        "pagos_cartera": len(de_su_cartera),
        "recuperado_por_semana": {d.isoformat(): n for d, n in sorted(por_semana.items())},
        "cargas_masivas": len(cargas),
        "gestiones_masivas": masivas,
        "cartera_asignada": len(asignadas),
        "sin_gestion": len(asignadas - cobranzas),
    }
    if con_detalle:
        datos["lista"] = lista
    return datos


def periodo_anterior(desde: date, hasta: date) -> tuple[date, date]:
    """Contra qué se compara: si el período parte un día 1, los mismos días del mes anterior
    (mes completo → mes anterior completo); si no, el tramo de igual largo justo antes."""
    if desde.day == 1:
        fin_mes_anterior = desde - timedelta(days=1)
        ini = fin_mes_anterior.replace(day=1)
        return ini, min(fin_mes_anterior, ini + timedelta(days=(hasta - desde).days))
    largo = (hasta - desde).days + 1
    return desde - timedelta(days=largo), desde - timedelta(days=1)


COMPARABLES = [
    ("gestiones", "Gestiones"), ("deudores_contactados", "Deudores contactados"),
    ("tasa_contacto", "% de contacto"), ("promesas", "Promesas de pago"), ("acuerdos", "Acuerdos"),
    ("recuperado", "Recuperado en su cartera"), ("para_estudio", "Honorarios para el estudio"),
]


def comparacion(actual: dict, anterior: dict) -> dict:
    filas = []
    for clave, nombre in COMPARABLES:
        a, b = actual.get(clave) or 0, anterior.get(clave) or 0
        variacion = None if not b else round(100 * (a - b) / b)
        filas.append({"clave": clave, "nombre": nombre, "actual": a, "anterior": b, "variacion": variacion})
    return {"desde": anterior["desde"], "hasta": anterior["hasta"], "filas": filas, "lectura": _lectura(actual, anterior)}


def _lectura(a: dict, b: dict) -> list[str]:
    """Frases cortas de retroalimentación, para leer de un vistazo."""
    frases = []

    def cambio(clave):
        x, y = a.get(clave) or 0, b.get(clave) or 0
        return None if not y else round(100 * (x - y) / y)

    g = cambio("gestiones")
    if g is not None:
        frases.append(f"{'Aumentó' if g >= 0 else 'Bajó'} su volumen de gestiones en un {abs(g)} % "
                      f"({b['gestiones']} → {a['gestiones']}).")
    elif a["gestiones"]:
        frases.append(f"Registró {a['gestiones']} gestiones (el período anterior no tuvo).")
    r = cambio("recuperado")
    if r is not None:
        frases.append(f"Lo recuperado en su cartera {'subió' if r >= 0 else 'bajó'} un {abs(r)} %.")
    elif a["recuperado"]:
        frases.append("Recuperó dinero en un período en que el anterior no tuvo pagos.")
    if a.get("tasa_contacto") is not None and b.get("tasa_contacto") is not None:
        d = a["tasa_contacto"] - b["tasa_contacto"]
        if abs(d) >= 5:
            frases.append(f"Su tasa de contacto {'mejoró' if d > 0 else 'empeoró'} {abs(d)} puntos "
                          f"({b['tasa_contacto']} % → {a['tasa_contacto']} %).")
    if a["sin_gestion"]:
        frases.append(f"Tiene {a['sin_gestion']} de {a['cartera_asignada']} cuentas asignadas sin gestión en el período.")
    if not frases:
        frases.append("Sin actividad comparable en ambos períodos.")
    return frases


# ------------------------------------------------------------ Word

def _clp(n) -> str:
    return "$" + f"{int(n):,}".replace(",", ".")


def _fecha(iso: str) -> str:
    d = date.fromisoformat(iso)
    return d.strftime("%d-%m-%Y")


def _grafico(titulo: str, etiquetas: list, valores: list, pesos: bool = False, ancho_cm: float = 8.0,
             horizontal: bool = False):
    """Barras en negro y plomo (PNG) para el Word."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FuncFormatter

    fig, ax = plt.subplots(figsize=(ancho_cm / 2.54, 5.6 / 2.54), dpi=200)
    if horizontal:
        colores = ["#141416" if i == 0 else "#8C9095" for i in range(len(valores))]
        pos = list(range(len(valores)))[::-1]
        ax.barh(pos, valores, color=colores, height=0.6)
        ax.set_yticks(pos, etiquetas, fontsize=6.5, color="#3a3d42")
        for y, v in zip(pos, valores):
            ax.text(v, y, f" {v}", va="center", fontsize=6.5, color="#141416")
        ax.tick_params(axis="x", labelsize=6, colors="#5F6368", length=0)
        ax.tick_params(axis="y", length=0)
        for lado in ("top", "right", "bottom"):
            ax.spines[lado].set_visible(False)
        ax.spines["left"].set_color("#8C9095")
        ax.grid(axis="x", color="#E8E9EB", linewidth=0.6)
        ax.set_axisbelow(True)
        ax.set_title(titulo, fontsize=7.5, color="#141416", loc="left", fontweight="bold")
        fig.tight_layout()
        salida = BytesIO()
        fig.savefig(salida, format="png")
        plt.close(fig)
        salida.seek(0)
        return salida
    colores = ["#141416" if i == len(valores) - 1 else "#8C9095" for i in range(len(valores))]
    ax.bar(range(len(valores)), valores, color=colores, width=0.62)
    ax.set_xlim(-0.8, max(len(valores), 4) - 0.2)
    ax.set_xticks(range(len(valores)), etiquetas, fontsize=6.5, color="#3a3d42")
    ax.tick_params(axis="y", labelsize=6.5, colors="#5F6368", length=0)
    ax.tick_params(axis="x", length=0)
    if pesos:
        ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f"${v / 1000:,.0f}k".replace(",", ".")))
    for lado in ("top", "right", "left"):
        ax.spines[lado].set_visible(False)
    ax.spines["bottom"].set_color("#8C9095")
    ax.grid(axis="y", color="#E8E9EB", linewidth=0.6)
    ax.set_axisbelow(True)
    ax.set_title(titulo, fontsize=7.5, color="#141416", loc="left", fontweight="bold")
    fig.tight_layout()
    salida = BytesIO()
    fig.savefig(salida, format="png")
    plt.close(fig)
    salida.seek(0)
    return salida


def documento(emp: Empresa, datos: dict, comp: dict, emitido: date):
    u = datos["usuario"]
    periodo = f"{_fecha(datos['desde'])} al {_fecha(datos['hasta'])}"
    doc = ed.nuevo_documento(emp, f"Informe de gestión — {u['nombre']}", f"Período {periodo}",
                             f"{u['nombre']}, informe de gestión, {periodo}")
    ed.titulo(doc, "Informe de gestión del ejecutivo",
              f"{u['nombre']}  ·  Período {periodo}  ·  Emitido el {emitido.day} de {MESES[emitido.month - 1]} de {emitido.year}")

    # Cifras principales (dos tablas lado a lado no son estables en Word: una tabla de 4 columnas).
    ed.seccion(doc, "I. Resumen del período")
    t = ed.tabla_listado(doc, ["Indicador", "Valor", "Indicador", "Valor"], [
        ["Gestiones realizadas", datos["gestiones"], "Recuperado en su cartera", _clp(datos["recuperado"])],
        ["Deudores gestionados", datos["deudores_gestionados"], "Para el cliente (capital + int.)", _clp(datos["para_cliente"])],
        ["Deudores contactados", datos["deudores_contactados"], "Para el estudio (honorarios)", _clp(datos["para_estudio"])],
        ["% de contacto", f"{datos['tasa_contacto']} %" if datos["tasa_contacto"] is not None else "—",
         "Pagos que ingresó", f"{datos['pagos_ingresados']} · {_clp(datos['monto_ingresado'])}"],
        ["Promesas de pago", datos["promesas"], "Acuerdos de pago", datos["acuerdos"]],
        ["Promedio por día trabajado", datos["promedio_diario"], "Cartera asignada (abiertas)", datos["cartera_asignada"]],
        ["Cargas masivas subidas", datos["cargas_masivas"], "Gestiones masivas cargadas", datos["gestiones_masivas"]],
    ], [4.6, 2.2, 5.6, 3.6], derecha=(1, 3), tam=8.5)
    ed.parrafo(doc, "Las gestiones masivas (historial importado en bloque) no se suman a las gestiones realizadas.",
               antes=3, despues=0, tam=8, color=ed.PLOMO, cursiva=True)
    del t

    # Gráficos: recupero por semana y gestiones por tipo.
    semanas = list(datos["recuperado_por_semana"].items())
    tipos = list(datos["por_tipo"].items())[:6]
    p = ed.parrafo(doc, alineacion=WD_ALIGN_PARAGRAPH.CENTER, antes=8, despues=0)
    if semanas:
        img = _grafico("Recuperado por semana", [f"{_fecha(s)[:5]}" for s, _ in semanas], [v for _, v in semanas], pesos=True)
        p.add_run().add_picture(img, width=Cm(7.8))
        p.add_run("  ")
    if tipos:
        img = _grafico("Gestiones por tipo", [n[:18] for n, _ in tipos], [v for _, v in tipos], horizontal=True)
        p.add_run().add_picture(img, width=Cm(7.8))
    if not semanas and not tipos:
        ed.parrafo(doc, "Sin gestiones ni pagos en el período.", tam=9.5, color=ed.PLOMO, cursiva=True)

    # Comparación con el período anterior.
    ed.seccion(doc, f"II. Comparación con el período anterior ({_fecha(comp['desde'])} al {_fecha(comp['hasta'])})")

    def fmt(clave, v):
        if clave in ("recuperado", "para_estudio"):
            return _clp(v)
        if clave == "tasa_contacto":
            return f"{v} %"
        return str(v)
    ed.tabla_listado(doc, ["Indicador", "Anterior", "Actual", "Variación"], [
        [f["nombre"], fmt(f["clave"], f["anterior"]), fmt(f["clave"], f["actual"]),
         "—" if f["variacion"] is None else f"{'▲' if f['variacion'] >= 0 else '▼'} {abs(f['variacion'])} %"]
        for f in comp["filas"]
    ], [6.4, 3.2, 3.2, 3.2], derecha=(1, 2, 3), tam=8.5)
    ed.parrafo(doc, despues=2)
    ed.recuadro(doc, comp["lectura"], "Lectura del período")
    extra = []
    if datos["dias_top"]:
        extra.append("Días con más gestiones: " + ", ".join(f"{_fecha(d['fecha'])} ({d['gestiones']})" for d in datos["dias_top"]))
    if datos["hora_pico"] is not None:
        extra.append(f"Hora con más gestiones: {datos['hora_pico']}:00 a {datos['hora_pico'] + 1}:00")
    for linea in extra:
        ed.parrafo(doc, linea, antes=4, despues=0, tam=9, color=ed.PLOMO)

    # Desde la página 2: todas las gestiones numeradas.
    doc.add_section(WD_SECTION.NEW_PAGE)
    ed.seccion(doc, f"III. Detalle de gestiones ({datos['gestiones']})")
    if datos.get("lista"):
        ed.tabla_listado(doc, ["N°", "Fecha", "Cobranza", "Deudor", "Tipo", "Gestión"], [
            [i, g["fecha"], g["numero"], g["deudor"], g["tipo"], g["descripcion"]]
            for i, g in enumerate(datos["lista"], start=1)
        ], [0.9, 2.9, 1.6, 3.0, 2.2, 5.4], tam=7.5)
    else:
        ed.parrafo(doc, "No registró gestiones en el período.", tam=9.5, color=ed.PLOMO, cursiva=True)
    return doc
