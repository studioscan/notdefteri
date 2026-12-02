"""ezdxf ile test DXF dosyalari uretir (R2018).

plan_A.dxf / plan_B.dxf: HGM mahal bloklari (normal + dinamik benzeri anonim *U),
dondurulmus katmanda uzak nesne, olcu, tarama, mtext, yay iceren polyline,
aynalanmis daire (extrusion 0,0,-1), grup ve coklu oklu yazi.
"""
import sys
import ezdxf
from ezdxf.render.mleader import ConnectionSide
from ezdxf.math import Vec3, Vec2

out = sys.argv[1] if len(sys.argv) > 1 else "."


def hgm_block(doc, name="HGM mahal"):
    blk = doc.blocks.new(name)
    blk.add_lwpolyline([(0, 0), (1000, 0), (1000, 500), (0, 500)], close=True)
    for i, tag in enumerate(["BLOK", "KAT", "MAHAL_NO", "MAHAL_ADI", "ALAN"]):
        blk.add_attdef(tag, (50, 400 - i * 80), dxfattribs={"height": 50})
    return blk


def add_hgm(msp, name, pos, vals):
    ref = msp.add_blockref(name, pos)
    ref.add_auto_attribs(vals)
    return ref


def make(fname, seed, extra_tag=None):
    doc = ezdxf.new("R2018", setup=True)
    doc.header["$INSUNITS"] = 4
    msp = doc.modelspace()
    doc.layers.add("DUVAR", color=1)
    doc.layers.add("DONUK", color=3).freeze()
    doc.layers.add("KAPALI", color=4).off()
    doc.layers.add("TARAMA", color=8)

    hgm_block(doc)
    kolon = doc.blocks.new("KOLON")
    kolon.add_lwpolyline([(-150, -150), (150, -150), (150, 150), (-150, 150)], close=True)
    kolon.add_hatch(color=2).paths.add_polyline_path([(-150, -150), (150, -150), (150, 150), (-150, 150)])

    # Dinamik blok benzeri: anonim *U blogu + AcDbBlockRepBTag xdata
    named_br = doc.block_records.get("HGM mahal")
    anon = doc.blocks.new_anonymous_block("U")
    anon.add_lwpolyline([(0, 0), (1200, 0), (1200, 500), (0, 500)], close=True)
    for i, tag in enumerate(["BLOK", "KAT", "MAHAL_NO", "MAHAL_ADI", "ALAN"]):
        anon.add_attdef(tag, (50, 400 - i * 80), dxfattribs={"height": 50})
    if "AcDbBlockRepBTag" not in doc.appids:
        doc.appids.new("AcDbBlockRepBTag")
    anon.block_record.set_xdata("AcDbBlockRepBTag", [(1070, 1), (1005, named_br.dxf.handle)])

    # Geometri (gorunur): 0..20000 x 0..12000 civari + seed kaymasi
    ox = seed * 1000
    msp.add_lwpolyline([(ox, 0), (ox + 20000, 0), (ox + 20000, 12000), (ox, 12000)], close=True, dxfattribs={"layer": "DUVAR"})
    msp.add_lwpolyline([(ox + 2000, 2000), (ox + 6000, 2000, 0.5), (ox + 6000, 6000)], dxfattribs={"layer": "DUVAR"})
    msp.add_circle((ox + 10000, 6000), 500, dxfattribs={"layer": "DUVAR"})
    msp.add_arc((ox + 12000, 6000), 800, 0, 180, dxfattribs={"layer": "DUVAR"})
    # aynalanmis daire: OCS x = -WCS x
    msp.add_circle((-(ox + 15000), 3000), 300, dxfattribs={"layer": "DUVAR", "extrusion": (0, 0, -1)})
    msp.add_text("PLAN " + fname, dxfattribs={"height": 300, "layer": "DUVAR"}).set_placement((ox + 1000, 13000))
    msp.add_mtext("Cok satirli\\Pnot", dxfattribs={"char_height": 200, "insert": (ox + 16000, 11000)})
    h = msp.add_hatch(color=5, dxfattribs={"layer": "TARAMA"})
    h.set_pattern_fill("ANSI31", scale=50)
    h.paths.add_polyline_path([(ox + 1000, 8000), (ox + 3000, 8000), (ox + 3000, 10000), (ox + 1000, 10000)])
    ep = h.paths.add_edge_path()
    ep.add_line((ox + 4000, 8000), (ox + 6000, 8000))
    ep.add_arc((ox + 5000, 8000), 1000, 0, 180)
    h.set_seed_points([(ox + 2000, 9000)])
    for x in (0, 6000, 12000, 18000):
        msp.add_blockref("KOLON", (ox + x + 1000, 1000), dxfattribs={"layer": "DUVAR"})
    dim = msp.add_linear_dim(base=(ox, -1500), p1=(ox, 0), p2=(ox + 20000, 0), dimstyle="EZDXF")
    dim.render()
    ml = msp.add_multileader_mtext("Standard")
    ml.set_content("Not")
    ml.add_leader_line(ConnectionSide.left, [Vec3(ox + 8000, 9000)])
    ml.build(insert=Vec2(ox + 9000, 10000))
    # 3B polyline
    msp.add_polyline3d([(ox + 100, 100, 0), (ox + 900, 100, 50), (ox + 900, 900, 100)], dxfattribs={"layer": "DUVAR"})
    # spline / ellipse
    msp.add_spline([(ox + 14000, 1000), (ox + 15000, 2000), (ox + 16000, 1000)])
    msp.add_ellipse((ox + 18000, 9000), major_axis=(1000, 0), ratio=0.5)

    # HGM mahal bloklari
    add_hgm(msp, "HGM mahal", (ox + 2000, 4000), {"BLOK": f"{fname}-A", "KAT": "1", "MAHAL_NO": "101", "MAHAL_ADI": "Ofis Çğış", "ALAN": "24,5"})
    add_hgm(msp, "HGM mahal", (ox + 4000, 4000), {"BLOK": f"{fname}-A", "KAT": "1", "MAHAL_NO": "0102", "MAHAL_ADI": "Koridor", "ALAN": "12"})
    r = msp.add_blockref(anon.name, (ox + 7000, 4000))
    r.add_auto_attribs({"BLOK": f"{fname}-B", "KAT": "2", "MAHAL_NO": "201", "MAHAL_ADI": "WC (dinamik)", "ALAN": "4.5"})
    # BLOK tagi olmayan HGM -> alinmamali
    nb = doc.blocks.new("HGM_MAHAL_ETIKET")
    nb.add_attdef("NOT", (0, 0), dxfattribs={"height": 50})
    x = msp.add_blockref("HGM_MAHAL_ETIKET", (ox + 9000, 4000))
    x.add_auto_attribs({"NOT": "bu satir gelmemeli"})
    if extra_tag:
        add_hgm(msp, "HGM mahal", (ox + 11000, 4000), {"BLOK": f"{fname}-C", "KAT": "3", "MAHAL_NO": "301", "MAHAL_ADI": 'Tırnak "x"', "ALAN": "1e3"})

    # Uzak, dondurulmus/kapali katman nesneleri (sinir hesabina girmemeli)
    msp.add_line((-255500, 0), (-255000, 0), dxfattribs={"layer": "DONUK"})
    msp.add_line((300000, 0), (300500, 0), dxfattribs={"layer": "KAPALI"})

    # grup
    g = doc.groups.new("DUVARLAR")
    g.extend([e for e in msp.query("LWPOLYLINE[layer=='DUVAR']")])

    # kagit uzayi nesnesi
    doc.layouts.get("Layout1").add_line((0, 0), (100, 100))
    doc.saveas(f"{out}/{fname}.dxf")


make("plan_A", 0)
make("plan_B", 3, extra_tag=True)
print("ok")
