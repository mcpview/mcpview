"""Formatting helpers that model the proposed formatQuantity / humanizeLabel.

Reference formatter of the components mockup, kept unchanged. gen_oracle.py reads it
to build src/fixtures/format-oracle.json. Do not edit it to match src/format.ts: the
cases where the specification differs are excluded by gen_oracle.py, with a reason.

Rules (as drawn on the page):
- exact integers >= 10 in their own unit render as integers (20, 138, 1 232);
- everything else renders with 3 significant digits, trailing zeros kept
  (5.00, 0.500, 94.0, 1.50 k, 55.0 M);
- SI prefix only outside [0.1, 1000) in the base unit (0.416 s, 1.24 mA);
- dimensionless probabilities below 0.01 use "x 10^n" with a real superscript.
"""
import math
from decimal import Decimal, ROUND_HALF_UP

MINUS = "−"
NNBSP = " "  # narrow no-break space: digit grouping and number-unit gap
TIMES = "×"

PREFIXES = {-9: "n", -6: "µ", -3: "m", 0: "", 3: "k", 6: "M", 9: "G"}


def _round(a, d):
    """Half-up rounding on the decimal repr (0.1735 -> 0.174)."""
    qv = Decimal(1).scaleb(-d)
    return str(Decimal(repr(a)).quantize(qv, rounding=ROUND_HALF_UP))


def group(n: int) -> str:
    s = str(abs(int(n)))
    if len(s) <= 3:
        out = s
    else:
        parts = []
        while s:
            parts.insert(0, s[-3:])
            s = s[:-3]
        out = NNBSP.join(parts)
    return (MINUS if n < 0 else "") + out


def num(x, sig=3, integer=False, keep_int=True, signed=False):
    if x == 0:
        return "0"
    neg = x < 0
    a = abs(x)
    if integer or (keep_int and float(a).is_integer() and a >= 10):
        s = group(int(round(a)))
    else:
        e = math.floor(math.log10(a))
        d = sig - 1 - e
        if d <= 0:
            s = group(int(round(a, d)))
        else:
            s = _round(a, d)
            if float(s) >= 10 ** (e + 1):
                s = _round(a, max(d - 1, 0))
    sign = MINUS if neg else ("+" if signed else "")
    return sign + s


def fixed(x, dp, signed=False):
    """Per-column fixed precision for compared values."""
    if x == 0:
        return "0"
    s = _round(abs(x), dp)
    sign = MINUS if x < 0 else ("+" if signed else "")
    return sign + s


def si(x, unit, sig=3, signed=False):
    """Return (value, unit) with an SI prefix only outside [0.1, 1000)."""
    if x == 0:
        return "0", unit
    a = abs(x)
    if 0.1 <= a < 1000:
        return num(x, sig, signed=signed), unit
    e3 = int(math.floor(math.log10(a) / 3) * 3)
    e3 = max(-9, min(9, e3))
    m = x / 10 ** e3
    if abs(float(num(abs(m), sig, keep_int=False))) >= 1000 and e3 < 9:
        e3 += 3
        m = x / 10 ** e3
    return num(m, sig, keep_int=False, signed=signed), PREFIXES[e3] + unit


def sci(x, sig=3):
    """1.47413e-05 -> '1.47 x 10<sup>-5</sup>' (HTML)."""
    if x == 0:
        return "0"
    e = math.floor(math.log10(abs(x)))
    m = x / 10 ** e
    ms = num(m, sig, keep_int=False)
    if ms.lstrip(MINUS).startswith("10"):
        e += 1
        ms = num(x / 10 ** e, sig, keep_int=False)
    exp = (MINUS + str(-e)) if e < 0 else str(e)
    return f'{ms}{NNBSP}{TIMES}{NNBSP}10<sup class="q-exp">{exp}</sup>'


def q(value_html, unit=""):
    """Quantity span: value + unit, nowrap, tabular."""
    if not unit:
        return f'<span class="mcp-view-quantity">{value_html}</span>'
    return (
        f'<span class="mcp-view-quantity">{value_html}{NNBSP}'
        f'<span class="mcp-view-quantity-unit">{unit}</span></span>'
    )


def qsi(x, unit, **kw):
    v, u = si(x, unit, **kw)
    return q(v, u)


def eur(x):
    return q(f"€{x:,.2f}".replace(",", NNBSP))


HUMAN = {
    "water_temperature_max": "Max water temperature",
    "heater_energy": "Heater energy",
    "heater_power_peak": "Peak heater power",
    "time_to_target_temperature": "Time to target temperature",
    "initial_water_temperature": "Initial water temperature",
    "ambient_temperature": "Ambient temperature",
    "heater_power": "Heater power",
    "water_mass": "Water mass",
    "boiler_heat_capacity": "Boiler heat capacity",
    "heat_loss_conductance": "Heat loss conductance",
    "setpoint_temperature": "Setpoint",
    "hysteresis": "Hysteresis",
    "cad-geometry": "CAD geometry",
    "structural-fea": "Structural FEA",
    "SUBMITTED": "Submitted",
    "ISSUED": "Issued",
    "MADE_AVAILABLE": "Made available",
    "DELIVERED": "Delivered",
    "IN_HAND": "In hand",
    "APPROVED": "Approved",
    "PAYMENT_SENT": "Payment sent",
    "PAYMENT_RECEIVED": "Payment received",
    "PLATFORM": "Platform",
    "BUYER": "Buyer",
    "SELLER": "Seller",
}

UNIT_SYMBOL = {"degC": "°C", "C": "°C", "cm2": "cm²", "cm3": "cm³", "um": "µm", "mm2": "mm²"}


def human(key):
    return HUMAN.get(key, key)


def unit_symbol(u):
    return UNIT_SYMBOL.get(u, u)
