"""Build src/fixtures/format-oracle.json from the Python reference formatter fmt.py.

Usage, from packages/view-contracts:

    python3 -I scripts/format-oracle/gen_oracle.py scripts/format-oracle/fmt.py \
        src/fixtures/format-oracle.json
    deno fmt src/fixtures/format-oracle.json

The output is deterministic: the inputs are fixed lists and a seeded generator.

The reference is loaded by file path (no sys.path change), so nothing next to it
is imported. Every expected string is the reference output. Rows where the
specification overrides the reference are dropped, and the drop count is kept
per reason in the JSON.
"""
import importlib.util
import json
import math
import re
import sys
from decimal import Decimal, ROUND_HALF_EVEN, ROUND_HALF_UP

FMT_PATH, OUT_PATH = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("fmt_reference", FMT_PATH)
fmt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fmt)

NNBSP = fmt.NNBSP
MINUS = fmt.MINUS

# --- probe: Python rounds integer positions with round(), which is half-even on
# the binary value; the specification rounds half up on the decimal repr.
FLAGS = set()
_orig_num = fmt.num


def _num_probe(x, sig=3, integer=False, keep_int=True, signed=False):
    if x != 0:
        a = abs(x)
        if not (integer or (keep_int and float(a).is_integer() and a >= 10)):
            e = math.floor(math.log10(a))
            d = sig - 1 - e
            if d <= 0:
                py = int(round(a, d))
                up = int(Decimal(repr(a)).quantize(Decimal(1).scaleb(-d), rounding=ROUND_HALF_UP))
                if py != up:
                    FLAGS.add("binary_half_even_rounding")
    return _orig_num(x, sig, integer, keep_int, signed)


fmt.num = _num_probe

SUPERSCRIPT = str.maketrans("0123456789" + MINUS, "⁰¹²³⁴⁵⁶⁷⁸⁹⁻")


def sup_to_unicode(html):
    m = re.fullmatch(r'(.*)10<sup class="q-exp">([^<]*)</sup>', html)
    assert m, html
    return m.group(1) + "10" + m.group(2).translate(SUPERSCRIPT)


# --- the specification's decisions, used only to decide exclusions -----------

def round_sig(a, sig):
    d = Decimal(repr(a))
    return d.quantize(Decimal(1).scaleb(d.adjusted() - sig + 1), rounding=ROUND_HALF_UP)


def spec_notation(a, sig, si):
    """Return plain-integer, plain, prefix or scientific for |value| = a > 0."""
    integer = float(a).is_integer() and a >= 10
    if si:
        if integer and a < 1000:
            return "plain-integer"
        e = round_sig(a, sig).adjusted()
        if -1 <= e <= 2:
            return "plain"
        p = math.floor(e / 3) * 3
        return "prefix" if -9 <= p <= 9 else "scientific"
    if integer and a < 1_000_000:
        return "plain-integer"
    e = round_sig(a, sig).adjusted()
    return "plain" if -2 <= e <= 5 else "scientific"


def python_notation(a, sig, si):
    integer = float(a).is_integer() and a >= 10
    if si:
        if 0.1 <= a < 1000:
            return "plain-integer" if integer else "plain"
        return "prefix"
    return "plain-integer" if integer else "plain"


def division_changes_rounding(x, power, sig):
    """True when x / 10**power, as the reference computes it, rounds unlike the exact shift."""
    exact = Decimal(repr(abs(x))).scaleb(-power)
    floated = Decimal(repr(abs(x) / 10 ** power))
    if exact == floated:
        return False

    def rnd(d):
        return d.quantize(Decimal(1).scaleb(d.adjusted() - sig + 1), rounding=ROUND_HALF_UP)

    return rnd(exact) != rnd(floated)


def si_division_risk(x, sig):
    a = abs(x)
    if a == 0 or 0.1 <= a < 1000:
        return False
    e3 = max(-9, min(9, int(math.floor(math.log10(a) / 3) * 3)))
    return any(division_changes_rounding(x, p, sig) for p in (e3, e3 + 3))


def sci_division_risk(x, sig):
    if x == 0:
        return False
    e = math.floor(math.log10(abs(x)))
    return any(division_changes_rounding(x, p, sig) for p in (e, e + 1))


EXCLUDED = {}
REASONS = {
    "python_error":
        "the reference raised an exception: si() calls float() on a grouped mantissa such as "
        "1 000 when the prefix rolls over (999 960 V)",
    "binary_half_even_rounding":
        "the reference rounds with round() or format(), half-even on the binary value; "
        "the specification rounds half up on the shortest decimal representation",
    "range_decided_on_rounded_value":
        "the reference picks plain or prefixed notation from the unrounded value "
        "(999.95 gives 1 000); the specification decides on the rounded value (1.00 k)",
    "outside_prefix_range":
        "the reference clamps the prefix to n..G and prints long decimals; "
        "the specification switches to x 10^n",
    "outside_plain_range":
        "without SI prefixes the reference prints every digit; the specification "
        "switches to x 10^n below 0.01 and from 10^6",
    "ungrouped_integer_part":
        "the reference does not group the integer part of a decimal number; "
        "the specification groups integer parts of 4 digits or more",
    "float_division_rounding":
        "the reference divides by a power of ten in binary floating point before rounding "
        "(0.01005 / 0.001 gives 10.049999...); the specification shifts the decimal digits",
    "fixed_exact_zero": "the reference prints 0 for zero; formatFixed keeps the decimals",
    "negative_rounded_zero": "the reference keeps the minus sign on a value rounded to zero",
    "ascii_minus": "the reference currency helper prints an ASCII hyphen for negatives",
    "si_without_unit":
        "the specification refuses si: true without a unit, which would print a bare prefix",
}


def exclude(reason):
    EXCLUDED[reason] = EXCLUDED.get(reason, 0) + 1


def run(fn):
    FLAGS.clear()
    try:
        out = fn()
    except Exception:  # noqa: BLE001 - the reference may raise on its own edge cases
        exclude("python_error")
        return None
    if FLAGS:
        exclude(sorted(FLAGS)[0])
        return None
    return out


# --- inputs ------------------------------------------------------------------

REAL = [
    -0.001238, 0.001238, 493914.2758, 6.94169, 112.8878, 0.4158, 2512, 125.6, 11.39,
    1.47413e-05, 0.233625, 0.226949, 138, 20, 1232, 5, 0.5, 94, 1500, 55e6, 0.1735,
    0.00124, 0.416, -3.5, 7.2e-07, 4.7e-09, 1e-30, 0.0, -0.0, 999.95, 999.4, 0.09996,
    0.0999, 0.1, 1000, 999999, 1e6, 123456.7, 9.995, 9.9996, 99.95, 0.0005, 2.675,
    1.005, 0.125, 1234.5, 12345.678, -12.5, -0.75, 1e12, 3.6e15,
]

MANTISSAS = ["1", "1.005", "1.2345", "2.5", "3.14159265", "4.4445", "7.0710678", "9.99951"]
SWEEP = [float(f"{m}e{k}") for k in range(-13, 14) for m in MANTISSAS]


def lcg_values(count, seed=20261205):
    """Deterministic values with 7 significant digits, exponents -10..13."""
    state = seed
    out = []
    for _ in range(count):
        state = (state * 6364136223846793005 + 1442695040888963407) % (1 << 64)
        mant = 1_000_000 + (state >> 20) % 9_000_000
        state = (state * 6364136223846793005 + 1442695040888963407) % (1 << 64)
        exp = (state >> 33) % 24 - 10
        sign = -1 if (state >> 7) & 1 else 1
        out.append(sign * float(f"{mant / 1_000_000:.6f}e{exp}"))
    return out


LCG = lcg_values(80)

quantity_rows = []


def add_quantity(value, unit, sig, si, signed):
    if si and not unit:
        exclude("si_without_unit")
        return
    a = abs(value)
    if value != 0:
        s_note = spec_notation(a, sig, si)
        if s_note == "scientific":
            exclude("outside_prefix_range" if si else "outside_plain_range")
            return
        if s_note != python_notation(a, sig, si):
            exclude("range_decided_on_rounded_value")
            return
    if si and si_division_risk(value, sig):
        exclude("float_division_rounding")
        return
    if si:
        res = run(lambda: fmt.si(value, unit, sig=sig, signed=signed))
        if res is None:
            return
        v, u = res
        out = v + (NNBSP + u if u else "")
    else:
        v = run(lambda: fmt.num(value, sig, signed=signed))
        if v is None:
            return
        out = v + (NNBSP + unit if unit else "")
    if re.search(r"\d{4,}", out):
        exclude("ungrouped_integer_part")
        return
    options = {"sig": sig, "si": si}
    if unit:
        options["unit"] = unit
    if signed:
        options["signed"] = True
    quantity_rows.append({"value": value, "options": options, "expected": out})


for value in REAL + SWEEP + [-x for x in SWEEP[::3]]:
    add_quantity(value, "V", 3, True, False)
for value in REAL + SWEEP[::2]:
    add_quantity(value, "mm", 3, False, False)
for value in REAL[:30]:
    add_quantity(value, "", 3, True, True)
    add_quantity(value, "", 3, False, True)
for sig in (1, 2, 4, 5, 6):
    for value in LCG[::4] + REAL[:12]:
        add_quantity(value, "W", sig, True, False)
        add_quantity(value, "°C", sig, False, False)

scientific_rows = []
for sig in (1, 2, 3, 4, 5, 6):
    pool = REAL + LCG if sig == 3 else LCG[::4] + REAL[:8]
    for value in pool:
        if sci_division_risk(value, sig):
            exclude("float_division_rounding")
            continue
        out = run(lambda: fmt.sci(value, sig))
        if out is None:
            continue
        if out != "0":
            out = sup_to_unicode(out)
        scientific_rows.append({"value": value, "sig": sig, "expected": out})

fixed_rows = []
for decimals in (0, 1, 2, 3, 6):
    for value in REAL + LCG[::8]:
        if value == 0:
            exclude("fixed_exact_zero")
            continue
        out = run(lambda: fmt.fixed(value, decimals))
        if out is None:
            continue
        if re.fullmatch(MINUS + r"0(\.0+)?", out):
            exclude("negative_rounded_zero")
            continue
        if re.search(r"\d{4,}", out):
            exclude("ungrouped_integer_part")
            continue
        fixed_rows.append({"value": value, "decimals": decimals, "expected": out})

currency_rows = []
for value in REAL + LCG[::2]:
    html = run(lambda: fmt.eur(value))
    if html is None:
        continue
    out = re.fullmatch(r'<span class="mcp-view-quantity">(.*)</span>', html).group(1)
    if "-" in out:
        exclude("ascii_minus")
        continue
    up = Decimal(repr(abs(value))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    even = format(abs(value), ",.2f").replace(",", "")
    if str(up) != even:
        exclude("binary_half_even_rounding")
        continue
    currency_rows.append({"value": value, "currency": "EUR", "expected": out})

humanize_rows = [
    {"id": key, "dictionary": "human", "expected": fmt.human(key)} for key in fmt.HUMAN
]

oracle = {
    "description":
        "Expected outputs of the Python reference formatter scripts/format-oracle/fmt.py, "
        "built by scripts/format-oracle/gen_oracle.py. Superscript exponents of the scientific rows "
        "are mapped from HTML <sup> to Unicode superscript digits and U+207B. Rows where the "
        "specification overrides the reference are left out; excluded counts them by reason.",
    "excluded": dict(sorted(EXCLUDED.items())),
    "excludedReasons": {k: REASONS[k] for k in sorted(EXCLUDED)},
    "dictionaries": {"human": dict(fmt.HUMAN)},
    "quantity": quantity_rows,
    "scientific": scientific_rows,
    "fixed": fixed_rows,
    "currency": currency_rows,
    "humanize": humanize_rows,
}

def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(", ", ": "))


def row(item):
    """One row per line, in the layout deno fmt keeps."""
    return re.sub(r"\{([^{}]*)\}", lambda m: "{ " + m.group(1) + " }", dump(item))


lines = ["{"]
keys = list(oracle)
for i, key in enumerate(keys):
    end = "," if i < len(keys) - 1 else ""
    value = oracle[key]
    if isinstance(value, list):
        lines.append(f"  {dump(key)}: [")
        lines.extend(f"    {row(item)}" + ("," if j < len(value) - 1 else "") for j, item in enumerate(value))
        lines.append(f"  ]{end}")
    elif isinstance(value, dict):
        lines.append(f"  {dump(key)}: " + json.dumps(value, ensure_ascii=False, indent=2).replace("\n", "\n  ") + end)
    else:
        lines.append(f"  {dump(key)}: {dump(value)}{end}")
lines.append("}")
with open(OUT_PATH, "w", encoding="utf-8") as fh:
    fh.write("\n".join(lines) + "\n")

print(json.dumps({k: len(v) for k, v in oracle.items() if isinstance(v, list)}))
print(json.dumps(oracle["excluded"]))
