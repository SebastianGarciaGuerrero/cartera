"""
Gestiones predefinidas de cada cuenta (el menú bajo "¿Qué pasó?").

La primera vez que alguien abre el menú se le copian las de DEFECTO; desde
ahí son suyas: las agrega, corrige y quita sin tocar las de nadie más.
Quitar una la deja con activo = False, así que quien las quitó todas no
vuelve a recibir las de siempre.

La demo (frontend/src/api/demoPredefinidas.ts) trae la misma lista.
"""

from sqlalchemy.orm import Session

from app.models.gestion import GestionPredefinida, TipoGestion

# (grupo, texto en el menú, código del tipo de gestión, lo que escribe, próximo contacto en días hábiles)
DEFECTO: list[tuple[str, str, str, str, int]] = [
    ("Contacto", "No contesta", "no_contesta", "Se llama, no contesta.", 1),
    ("Contacto", "Volver a llamar", "llamada", "Se acuerda volver a llamar.", 1),
    ("Contacto", "Buzón de voz / apagado", "llamada", "Teléfono apagado o buzón de voz.", 1),
    ("Contacto", "Número equivocado", "llamada", "Número equivocado: no corresponde al deudor.", 1),
    ("Contacto", "Sin contacto", "llamada", "Sin contacto: no se logra hablar con el deudor.", 2),
    ("Contacto", "Contesta un tercero, deja recado", "llamada",
     "Contesta un tercero; se deja recado para que se comunique.", 2),
    ("Contacto", "Corta / no quiere hablar", "llamada", "Contesta y corta; no quiere hablar.", 3),
    ("Contacto", "Pide detalle de la deuda", "llamada", "Solicita el detalle de la deuda; se le envía.", 2),
    ("Contacto", "WhatsApp enviado", "whatsapp", "Se envía mensaje de cobranza por WhatsApp.", 2),
    ("Contacto", "Correo enviado", "email", "Se envía correo de cobranza.", 3),
    ("Contacto", "SMS enviado", "sms", "Se envía SMS de cobranza.", 2),
    ("Contacto", "Carta enviada", "carta", "Se envía carta de cobranza.", 7),
    ("Lo que dice el deudor", "Consulta por el detalle de su cuenta", "llamada",
     "Deudor consulta por el detalle de su cuenta; se le entregan los antecedentes solicitados.", 2),
    ("Lo que dice el deudor", "Se compromete a abonar próximamente", "llamada",
     "Deudor se compromete a abonar próximamente.", 3),
    ("Lo que dice el deudor", "Intenta convenio de pago", "llamada",
     "Deudor intenta un convenio de pago; se le explican las opciones.", 3),
    ("Lo que dice el deudor", "Indica que ya pagó", "nota", "Indica que ya pagó: se le solicita el comprobante.", 2),
    ("Lo que dice el deudor", "Documenta deuda", "nota", "Deudor documenta la deuda.", 5),
    ("Lo que dice el deudor", "Múltiples acreedores", "nota", "Deudor tiene múltiples acreedores.", 7),
    ("Lo que dice el deudor", "Sin intención de pago", "negativa_pago", "Sin intención de pago.", 7),
    ("Lo que dice el deudor", "Se niega a pagar", "negativa_pago", "Se niega a pagar la deuda.", 7),
    ("Terreno", "Se visita en terreno", "visita", "Se visita en terreno.", 7),
    ("Terreno", "Vecinos informan que vive allí", "visita",
     "Se visita en terreno: vecinos informan que el deudor vive allí.", 7),
    ("Terreno", "Desconocido en domicilio", "visita", "Se visita en terreno: desconocido en el domicilio.", 7),
    ("Con el cliente", "Se solicitan instrucciones al cliente", "nota", "Se solicitan instrucciones al cliente.", 5),
    ("Con el cliente", "Se solicita informe de bienes", "nota", "Se solicita informe de bienes del deudor.", 10),
    ("Con el cliente", "Recomendamos demandar", "nota", "Se recomienda al cliente demandar.", 5),
    ("Con el cliente", "Se envía a abogado corresponsal", "nota", "Se envía la cobranza a abogado corresponsal.", 10),
]


def de_la_cuenta(db: Session, usuario_id) -> list[GestionPredefinida]:
    """Las predefinidas vigentes de una persona; la primera vez, le copia las de siempre."""
    propias = db.query(GestionPredefinida).filter(GestionPredefinida.usuario_id == usuario_id)
    if propias.first() is None:
        codigos = {c for _, _, c, _, _ in DEFECTO}
        ids = dict(
            db.query(TipoGestion.codigo, TipoGestion.id)
            .filter(TipoGestion.codigo.in_(codigos), TipoGestion.organizacion_id.is_(None))
            .all()
        )
        for orden, (grupo, texto, codigo, descripcion, dias) in enumerate(DEFECTO):
            db.add(GestionPredefinida(usuario_id=usuario_id, grupo=grupo, texto=texto, descripcion=descripcion,
                                      tipo_id=ids.get(codigo), dias=dias, orden=orden))
        db.commit()
    return (
        propias.filter(GestionPredefinida.activo.is_(True))
        .order_by(GestionPredefinida.orden, GestionPredefinida.created_at)
        .all()
    )
