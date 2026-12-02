"""Birlestirilmis DXF'leri ezdxf ile dogrular."""
import sys, collections
import ezdxf
from ezdxf import bbox, recover

d = sys.argv[1]


def check(fname, sources, expect_dx):
    print("=" * 70, fname)
    doc, auditor = recover.readfile(f"{d}/out/{fname}")
    print(" recover errors:", len(auditor.errors), "fixes:", len(auditor.fixes))
    for e in auditor.errors[:10]:
        print("   ERR", e.message)
    for e in auditor.fixes[:10]:
        print("   FIX", e.message)
    a = doc.audit()
    print(" audit errors:", len(a.errors), "fixes:", len(a.fixes))
    for e in a.errors[:10]:
        print("   AERR", e.message)
    for e in a.fixes[:15]:
        print("   AFIX", e.message)
    msp = doc.modelspace()
    c = collections.Counter(e.dxftype() for e in msp)
    print(" msp:", dict(c))
    exp = collections.Counter()
    for s in sources:
        sd = ezdxf.readfile(f"{d}/{s}")
        exp.update(e.dxftype() for e in sd.modelspace())
    print(" kaynak toplam:", dict(exp))
    print(" bloklar:", [b.name for b in doc.blocks if not b.name.startswith("*D")][:40])
    print(" gruplar:", [n for n, g in doc.groups])
    print(" layouts:", doc.layouts.names())
    return doc


def shifted(src, merged, dx, types=("LINE", "CIRCLE", "ARC", "LWPOLYLINE", "INSERT", "TEXT", "MTEXT", "HATCH", "DIMENSION", "SPLINE", "ELLIPSE", "POLYLINE")):
    """Kaynak dosyadaki varliklarin sinirlarini dx kaydirilmis olarak birlesik dosyada arar."""
    sd = ezdxf.readfile(f"{d}/{src}")
    cache = bbox.Cache()
    want = collections.Counter()
    for e in sd.modelspace():
        if e.dxftype() in types:
            b = bbox.extents([e])
            if b.has_data:
                want[(e.dxftype(), round(b.extmin.x + dx, 1), round(b.extmin.y, 1), round(b.extmax.x + dx, 1), round(b.extmax.y, 1))] += 1
    have = collections.Counter()
    for e in merged.modelspace():
        if e.dxftype() in types:
            b = bbox.extents([e])
            if b.has_data:
                have[(e.dxftype(), round(b.extmin.x, 1), round(b.extmin.y, 1), round(b.extmax.x, 1), round(b.extmax.y, 1))] += 1
    missing = want - have
    print(f"  {src} dx={dx}: {sum(want.values())} varlik, eslesmeyen {sum(missing.values())}")
    for k in list(missing)[:12]:
        print("     eksik/kaymis:", k)


m = check("merge_AB.dxf", ["plan_A.dxf", "plan_B.dxf"], None)
shifted("plan_A.dxf", m, 0.0)
shifted("plan_B.dxf", m, 25000.09)
m = check("merge_XX.dxf", ["example_2018.dxf"] * 2, None)
shifted("example_2018.dxf", m, 0.0)
shifted("example_2018.dxf", m, 3541842.70)
m = check("merge_2000.dxf", ["example_2000.dxf"] * 2, None)
shifted("example_2000.dxf", m, 3541842.70)
m = check("merge_ABX.dxf", ["plan_A.dxf", "plan_B.dxf", "example_2018.dxf"], None)
