"""
Formatos de número para los Excel, con la notación chilena (19.000) en
cualquier computador.

Un formato como `#,##0` deja el separador de miles a la configuración de quien
abre el archivo: con Windows, Mac o Excel en inglés sale 19,000. Aquí el punto
va escrito dentro del formato como texto, por tramos (Excel acepta dos
condiciones más el resto). La celda sigue siendo un número: se suma, se ordena
y se filtra igual.

Los porcentajes van sin decimales por lo mismo (el decimal también depende de
la configuración): "27%", y "<1%" cuando no llega al 1 %.
"""

from decimal import Decimal
from typing import Optional, Union

Numero = Union[int, float, Decimal]


def _formato(prefijo: str, hasta_miles_de_millones: bool) -> str:
    p = f'"{prefijo}"' if prefijo else ""
    millones = f'{p}#"."###"."###'
    miles = f'{p}#"."###'
    if hasta_miles_de_millones:
        # Solo para una celda que ya pasa los mil millones (ver `pesos`).
        return f'[>=1000000000]{p}#"."###"."###"."###;[>=1000000]{millones};{miles}'
    return f"[>=1000000]{millones};[>=1000]{miles};{p}0"


MILES = _formato("", False)
PESOS = _formato("$", False)
PORCENTAJE = '[=0]"0%";[<0.01]"<1%";0%'


def pesos(valor: Optional[Numero] = None) -> str:
    """Formato de pesos para una celda; con un valor de mil millones o más, el que alcanza a ese tramo."""
    if valor is not None and abs(valor) >= 1_000_000_000:
        return _formato("$", True)
    return PESOS


def miles(valor: Optional[Numero] = None) -> str:
    """Como `pesos`, sin el signo $ (cantidades)."""
    if valor is not None and abs(valor) >= 1_000_000_000:
        return _formato("", True)
    return MILES
