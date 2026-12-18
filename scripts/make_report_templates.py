"""Build the one-page 2027 scouting report template (Word) for every watch-list position.

Layout ("C"): Games watched, Frame / Athleticism / Strength, How He Wins / Where He Struggles,
Scheme Fit & NFL Role, Summary, the 2026 testing row, and the grade (same scale as 2026: 8-9 1st round
... 0-2 UDFA) beside an Injury / Character box. Gray prompts in each box are specific to the position
(CATEGORIES: the traits to look at); scripts/import_data.py drops them when importing a report.

Starts from the 2026 template (fonts, margins, theme) and replaces its body.
Run:  python scripts/make_report_templates.py
Writes  DRAFT/2027/Scouting Report Templates/<POS> - Scouting Report.docx
"""
from pathlib import Path

import docx
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt, RGBColor

BASE = Path(r"C:\Users\benja\OneDrive\Desktop\2026 Draft\Scouting Report Template.docx")
OUT = Path(r"C:\Users\benja\OneDrive\Desktop\DRAFT\2027\Scouting Report Templates")
TITLE_FONT = "Gill Sans Ultra Bold"
TEST_FONT = "Amasis MT Pro Black"
HINT = RGBColor(0x8A, 0x8A, 0x8A)
WIDTH = 7.5  # inches between the 0.5" margins

SCALE = [("8.00-9.00", "1st Round"), ("7.00-8.00", "2nd Round"), ("6.00-7.00", "3rd Round"),
         ("5.00-6.00", "4th Round"), ("4.00-5.00", "5th Round"), ("3.00-4.00", "6th Round"),
         ("2.00-3.00", "7th Round"), ("0-2.00", "UDFA")]

# The traits to look at for each position: (trait, details). Used for the How He Wins / Where He Struggles prompts.
CATEGORIES = {
    "QB": [("Accuracy & Ball Placement", "Short / intermediate / deep, on the move, touch vs. velocity"),
           ("Processing & Reads", "Full-field reads, anticipation, coverage ID, decision-making"),
           ("Pocket Presence", "Feel for pressure, climbing, eyes downfield under duress"),
           ("Arm Talent & Creation", "Velocity, arm angles, off-platform throws, scrambling")],
    "RB": [("Vision & Patience", "Reading blocks, cutback lanes, zone vs. gap"),
           ("Contact Balance & Power", "Yards after contact, finishing runs, short yardage"),
           ("Elusiveness & Burst", "Jump cuts, making the first man miss, home-run speed"),
           ("Passing Game", "Hands, routes out of the backfield, pass protection")],
    "WR": [("Release vs. Press", "Footwork, hands, getting off the line clean"),
           ("Route Running & Separation", "Tempo, breaks, stem, tree depth"),
           ("Hands & Contested Catches", "Drops, catch radius, body control, 50/50 balls"),
           ("After the Catch", "Run-after-catch, elusiveness, blocking effort")],
    "TE": [("Receiving & Routes", "Separation vs. LBs and safeties, seam and option routes"),
           ("Hands & Catch Radius", "Drops, contested catches, catching in traffic"),
           ("In-Line Blocking", "Leverage, hand placement, sustain vs. edge defenders"),
           ("Versatility", "In-line, wing, slot, H-back usage")],
    "OT": [("Pass Pro: Set & Mirror", "Kick-slide, depth and angles, handling speed"),
           ("Hand Usage & Anchor", "Punch timing and placement, anchoring vs. power"),
           ("Run Blocking", "Drive blocks, reach and down blocks, finishing"),
           ("Recovery & Awareness", "Redirecting vs. counters, stunts and blitz pickup")],
    "IOL": [("Pass Pro & Anchor", "Anchor vs. bull rush, hands, mirror in a phone booth"),
            ("Run Blocking: Drive & Combo", "Movement at the point, double teams, displacement"),
            ("Movement Skills", "Pulling, reaching, climbing to the second level"),
            ("Awareness vs. Stunts & Blitz", "Passing off twists, picking up pressure, communication")],
    "EDGE": [("Get-Off & Bend", "First step, flexibility, turning the corner"),
             ("Pass Rush Plan & Hands", "Moves and counters, hand usage, power"),
             ("Run Defense: Setting the Edge", "Taking on blocks, shedding, containing outside runs"),
             ("Motor & Finishing", "Effort, chasing plays down, finishing sacks")],
    "IDL": [("First Step & Pad Level", "Get-off, leverage, winning the first contact"),
            ("Run Defense: Anchor & Shed", "Holding double teams, shedding, gap integrity"),
            ("Pass Rush Moves", "Hands, counters, collapsing the pocket"),
            ("Motor & Alignment Versatility", "Effort, playing 0/1/3/5-tech")],
    "LB": [("Instincts & Diagnosis", "Reading keys, trigger speed, run fits"),
           ("Range & Pursuit", "Sideline to sideline, angles, closing speed"),
           ("Taking On & Shedding Blocks", "Stacking linemen, working off blocks, tackling"),
           ("Coverage", "Zone drops, matching backs and TEs, ball skills")],
    "CB": [("Man Coverage", "Press technique, mirror, hip transitions, staying in phase"),
           ("Zone & Instincts", "Eyes, route recognition, breaking on the ball"),
           ("Ball Skills", "Locating the ball, PBUs, INTs, playing the catch point"),
           ("Run Support & Tackling", "Willingness, angles, wrapping up, shedding WR blocks")],
    "SAF": [("Range & Deep Coverage", "Single-high and two-high range, angles, speed"),
            ("Instincts & Communication", "Reading the QB, diagnosing route concepts, alignment"),
            ("Man Coverage: Slot & TE", "Matching tight ends and slots, playing the catch point"),
            ("Run Support & Tackling", "Downhill triggering, angles, tackling in space")],
}
# Short prompts for Layout C's How he wins / Where he struggles boxes.
LOOK_FOR = {p: " · ".join(t for t, _ in cats) for p, cats in CATEGORIES.items()}
FIT = {
    "QB": "Offense he fits (West Coast, spread, play-action), starter vs. developmental",
    "RB": "Zone vs. gap, early down vs. 3rd down, committee vs. lead back",
    "WR": "X / Z / slot, deep threat vs. possession, special teams",
    "TE": "Y in-line vs. move/F, blocking vs. receiving role",
    "OT": "Left vs. right tackle, zone vs. gap, kick inside to guard?",
    "IOL": "Guard vs. center, zone vs. gap/power scheme",
    "EDGE": "4-3 DE vs. 3-4 OLB, every-down vs. pass-rush specialist",
    "IDL": "0/1-tech vs. 3-tech vs. 5-tech, 1-gap vs. 2-gap",
    "LB": "MIKE vs. WILL/SAM, every-down vs. two-down",
    "CB": "Outside vs. slot, press-man vs. zone scheme",
    "SAF": "Free vs. strong, box vs. post vs. slot/nickel",
}


def clear_body(d):
    body = d.element.body
    for el in list(body):
        if not el.tag.endswith("sectPr"):
            body.remove(el)


def tight(p, align=None):
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    if align is not None:
        p.alignment = align
    return p


def run(p, text, font=None, size=None, color=None, italic=False):
    r = p.add_run(text)
    if font:
        r.font.name = font
        rpr = r._element.get_or_add_rPr()
        rpr.get_or_add_rFonts().set(docx.oxml.ns.qn("w:eastAsia"), font)
    if size:
        r.font.size = Pt(size)
    if color:
        r.font.color.rgb = color
    r.italic = italic
    return r


def table(d, widths, height, rule=WD_ROW_HEIGHT_RULE.AT_LEAST):
    t = d.add_table(rows=1, cols=len(widths))
    t.style = d.styles["Table Grid"]
    t.autofit = False
    row = t.rows[0]
    row.height, row.height_rule = Inches(height), rule
    for c, w in zip(row.cells, widths):
        c.width = Inches(w)
        c.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
    return t


def gap(d, pts=3):
    p = tight(d.add_paragraph())
    p.paragraph_format.line_spacing = Pt(pts)


def box(cell, title, hint=None, size=11):
    p = tight(cell.paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER)
    run(p, title, TITLE_FONT, size)
    if hint:
        run(tight(cell.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), hint, size=7.5, color=HINT, italic=True)
    tight(cell.add_paragraph())  # where the writing starts


def header(d, pos):
    t = table(d, [5.55, 0.95, 1.0], 0.68)
    a, b, c = t.rows[0].cells
    run(tight(a.paragraphs[0]), "Player Name", TITLE_FONT, 35)
    run(tight(b.paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER), pos, TITLE_FONT, 16)
    run(tight(b.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), "School", TITLE_FONT, 8)
    run(tight(b.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), "Class", TITLE_FONT, 8)
    for label in ("Height:", "", "Weight:", ""):
        run(tight(c.add_paragraph() if c.paragraphs[0].text or label == "" else c.paragraphs[0]), label, TITLE_FONT, 8)
    gap(d)
    t = table(d, [WIDTH], 0.28)
    p = tight(t.rows[0].cells[0].paragraphs[0])
    run(p, "Games watched:  ", TITLE_FONT, 9)
    run(p, "Opponent (year), Opponent (year), ...", size=8, color=HINT, italic=True)
    gap(d)


def frame_row(d, height=1.25):
    t = table(d, [2.5, 2.5, 2.5], height)
    for c, title in zip(t.rows[0].cells, ("Frame", "Athleticism", "Strength")):
        box(c, title)
    gap(d)


def testing(d):
    t = d.add_table(rows=2, cols=6)
    t.style = d.styles["Table Grid"]
    t.autofit = False
    for i, label in enumerate(("40 yd Dash", "Vertical", "Broad", "Bench", "Shuttle", "3-Cone")):
        c = t.rows[0].cells[i]
        c.width = Inches(1.25)
        run(tight(c.paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER), label, TEST_FONT, 10)
        t.rows[1].cells[i].width = Inches(1.25)
        tight(t.rows[1].cells[i].paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER)
    t.rows[0].height, t.rows[0].height_rule = Inches(0.24), WD_ROW_HEIGHT_RULE.AT_LEAST
    t.rows[1].height, t.rows[1].height_rule = Inches(0.36), WD_ROW_HEIGHT_RULE.AT_LEAST
    gap(d)


def grade_row(d):
    t = table(d, [2.5, 2.5, 2.5], 1.05)
    key, mid, right = t.rows[0].cells
    run(tight(key.paragraphs[0]), "Grading scale", TITLE_FONT, 8)
    for rng, rnd in SCALE:
        run(tight(key.add_paragraph()), f"{rng}   {rnd}", size=7.5, color=HINT)
    run(tight(mid.paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER), "Grade", TITLE_FONT, 11)
    tight(mid.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER)
    run(tight(mid.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), "0.00", TITLE_FONT, 20)
    run(tight(mid.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), "Round", TITLE_FONT, 10)
    run(tight(right.paragraphs[0], WD_ALIGN_PARAGRAPH.CENTER), "Injury / Character", TITLE_FONT, 9)
    run(tight(right.add_paragraph(), WD_ALIGN_PARAGRAPH.CENTER), "Injury history, durability, off-field notes",
        size=7.5, color=HINT, italic=True)
    tight(right.add_paragraph())


def build(pos):
    d = docx.Document(BASE)
    clear_body(d)
    header(d, pos)
    frame_row(d, 1.2)
    t = table(d, [3.75, 3.75], 3.0)
    a, b = t.rows[0].cells
    box(a, "How He Wins", f"Look at: {LOOK_FOR[pos]}")
    box(b, "Where He Struggles", f"Look at: {LOOK_FOR[pos]}")
    gap(d)
    t = table(d, [WIDTH], 1.0)
    box(t.rows[0].cells[0], "Scheme Fit & NFL Role", FIT[pos])
    gap(d)
    t = table(d, [WIDTH], 1.8)
    box(t.rows[0].cells[0], "Summary")
    gap(d)
    testing(d)
    grade_row(d)
    return d


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for pos in CATEGORIES:
        build(pos).save(OUT / f"{pos} - Scouting Report.docx")
    print("wrote", OUT)


if __name__ == "__main__":
    main()
