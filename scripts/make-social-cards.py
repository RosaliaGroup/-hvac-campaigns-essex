#!/usr/bin/env python3
"""
Render the daily Facebook/Instagram feed images (1080x1350, 4:5) to
client/public/social/<slug>.jpg, served at https://mechanicalenterprise.com/social/<slug>.jpg.

Owner request (Nov 30, 2026): a post every day on Facebook and Instagram.
Photo cards use the crew's own job photos (client/public/sp-k7w3); tip cards
are plain branded text. Copy rules: installs only, no rebates/incentives,
no prices, no 24/7 or same-day, no owner cell numbers.

Usage: python3 scripts/make-social-cards.py
"""
import os

from PIL import Image, ImageDraw, ImageFont, ImageOps

W, H = 1080, 1350
ORANGE = (255, 107, 53)
WHITE = (255, 255, 255)
NAVY = (14, 30, 52)
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
JOBS = os.path.join(ROOT, "client", "public", "sp-k7w3")
OUT = os.path.join(ROOT, "client", "public", "social")
FONT = "/usr/share/fonts/opentype/inter/"
F_BLACK = os.path.join(FONT, "Inter-Black.otf")
F_BOLD = os.path.join(FONT, "Inter-Bold.otf")
F_MED = os.path.join(FONT, "Inter-Medium.otf")

CARDS = [
    {"slug": "furnace-install", "photo": "furnace-install-1", "kicker": "RECENT INSTALL", "title": "New furnace, *clean* install"},
    {"slug": "signs-furnace", "kicker": "WINTER CHECK", "title": "5 signs your furnace is *near the end*",
     "bullets": ["15+ years old", "Repairs every season", "Rooms that never warm up", "Strange noises or smells", "Heating bills creeping up"]},
    {"slug": "mini-split", "photo": "minisplit", "kicker": "DUCTLESS", "title": "Heat *and* AC, no ducts needed"},
    {"slug": "quote-checklist", "kicker": "BEFORE YOU SIGN", "title": "What a real HVAC quote *should include*",
     "bullets": ["A sizing check of your home", "The exact equipment model", "Ductwork and line set work", "Warranty terms in writing"]},
    {"slug": "before-after", "before": "furnace-before", "after": "furnace-install-2", "kicker": "BEFORE & AFTER", "title": "Out with the old, *in with the new*"},
    {"slug": "right-size", "kicker": "SIZING MATTERS", "title": "Bigger isn't better. *Right-sized* is.",
     "bullets": ["Too big: short cycles, uneven rooms", "Too small: never keeps up", "Right size: steady comfort"]},
    {"slug": "outdoor-units", "photo": "condensers", "kicker": "RECENT INSTALL", "title": "Outdoor units, *mounted right*"},
    {"slug": "heat-pump-vs-furnace", "kicker": "NJ HOMEOWNERS", "title": "Heat pump or furnace: *which fits?*",
     "bullets": ["Heat pump: heats and cools in one", "Furnace: gas heat you already know", "We look at your home, then recommend"]},
    {"slug": "ductwork", "photo": "ductwork", "kicker": "DETAILS MATTER", "title": "Sealed, insulated *ductwork*"},
    {"slug": "oil-heat", "kicker": "STILL ON OIL?", "title": "What switching off oil *looks like*",
     "bullets": ["We check your home and current system", "You get options in writing", "We remove the old, install the new"]},
    {"slug": "furnace-install-2", "photo": "furnace-install-2", "kicker": "RECENT INSTALL", "title": "Another furnace replacement, *done right*"},
    {"slug": "ask-before-hire", "kicker": "HIRING AN HVAC COMPANY?", "title": "Ask these *before* you hire",
     "bullets": ["Will you size my home?", "What exact model are you installing?", "What does the warranty cover?", "Is everything in writing?"]},
    {"slug": "free-estimate", "photo": "minisplit", "kicker": "PLANNING A REPLACEMENT?", "title": "Book a *free* in-home estimate"},
    # Funny / engagement cards (owner, Nov 30: posts people want to follow and comment on). Original jokes only.
    {"slug": "thermostat-wars", "kicker": "THERMOSTAT WARS", "title": "Who *really* controls the thermostat in your house?",
     "bullets": ["A) Me", "B) My spouse", "C) The kids", "D) Whoever got up last"]},
    {"slug": "furnace-noises", "kicker": "BE HONEST", "title": "Rate your furnace's noises from *1 (silent)* to *10 (haunted)*", "bullets": []},
    {"slug": "nj-january", "kicker": "THINGS NJ HOMEOWNERS SAY IN JANUARY", "title": "Sound *familiar?*",
     "bullets": ["\"Close the door, we're not heating the whole street!\"", "\"Put on a sweater.\"", "\"WHO touched the thermostat?\""]},
    # Week of Dec 15 (weekly batch, Dec 3 run).
    {"slug": "ductless-rooms", "kicker": "DUCTLESS", "title": "Where ductless *makes sense*",
     "bullets": ["Additions and sunrooms", "Finished attics and basements", "Homes with no ductwork", "That one room that's always cold"]},
    {"slug": "replace-before", "kicker": "PLAN AHEAD", "title": "Replace it *before* it quits",
     "bullets": ["You choose the equipment", "You pick the install date", "No scrambling in a cold snap"]},
    {"slug": "heat-pump-winter", "kicker": "NJ WINTERS", "title": "Do heat pumps work *in the cold?*",
     "bullets": ["Cold-climate models heat well below freezing", "Sizing and install quality matter most", "We check your home before recommending"]},
    {"slug": "estimate-steps", "kicker": "YOUR FREE ESTIMATE", "title": "What happens *at the visit*",
     "bullets": ["We look at your home and current system", "We check sizing room by room", "You get options in writing"]},
    {"slug": "sweater-or-thermostat", "kicker": "PICK A SIDE", "title": "Cold house. Do you grab a *sweater* or the *thermostat?*",
     "bullets": ["A) Sweater, always", "B) Thermostat, no shame", "C) Both, and a blanket"]},
    {"slug": "furnace-name", "kicker": "SERIOUS QUESTION", "title": "Does your furnace *have a name?*", "bullets": []},
    {"slug": "nj-winter-pack", "kicker": "NJ WINTER STARTER PACK", "title": "Check off *what you own*",
     "bullets": ["Wool socks for indoor use", "A blanket on every couch", "A family thermostat rule nobody follows"]},
    {"slug": "ran-hot-and-cold", "kicker": "HVAC JOKE OF THE WEEK", "title": "Why did the furnace and the AC *break up?*",
     "bullets": ["They kept running hot and cold."]},
    # Week of Dec 21 (weekly batch, Dec 17 run): one card per daily category + 2 weekend funny cards.
    {"slug": "commercial-rtu", "kicker": "COMMERCIAL", "title": "Replacing a rooftop unit *without closing your doors*",
     "bullets": ["Roof, curb and electrical checked first", "New unit ordered before the old one comes off", "Crane day planned around your business hours"]},
    {"slug": "multifamily-phasing", "kicker": "MULTIFAMILY", "title": "Replacing HVAC *with residents at home*",
     "bullets": ["Work phased floor by floor", "Residents notified before each visit", "Each unit left heating before we move on"]},
    {"slug": "build-early", "kicker": "DEVELOPERS & GCs", "title": "Bring HVAC in *before the drywall*",
     "bullets": ["Load calculations from your drawings", "Duct and line set routes planned early", "Equipment locations set with your architect"]},
    {"slug": "pm-2027-plan", "kicker": "PROPERTY MANAGERS", "title": "Your *2027* replacement list starts now",
     "bullets": ["List every system and its age", "Flag what's 15+ years old", "Schedule replacements before they fail"]},
    {"slug": "ratings-explained", "kicker": "BUYING A NEW SYSTEM?", "title": "SEER2, HSPF2, AFUE *in plain English*",
     "bullets": ["SEER2: how efficiently it cools", "HSPF2: how efficiently a heat pump heats", "AFUE: how much of a furnace's fuel becomes heat"]},
    {"slug": "warm-safe-holidays", "kicker": "WARM & SAFE", "title": "Know a senior *without safe heat?*",
     "bullets": ["Nominate them for a free in-home heating assessment", "For every 20 installs we complete, we install 1 free", "Our goal: grow it to 1-for-1"]},
    {"slug": "cold-room", "kicker": "AFTER THE HOLIDAYS", "title": "Who got stuck in the *cold room* this year?", "bullets": []},
    {"slug": "hvac-resolutions", "kicker": "OUR HOUSE'S 2027 RESOLUTIONS", "title": "New year, *new rules*",
     "bullets": ["Stop parking the couch on the vent", "Let the thermostat live in peace", "Change the filter before it turns gray"]},
    # Week of Dec 28 (weekly batch, Dec 24 run): one card per daily category + 2 funny.
    {"slug": "clean-install-details", "photo": "furnace-install-1", "kicker": "WHAT A GOOD INSTALL LOOKS LIKE", "title": "The details you *see after* we leave"},
    {"slug": "commercial-bid", "kicker": "COMMERCIAL", "title": "Two HVAC bids that *don't match?*",
     "bullets": ["Same tonnage and exact model?", "Crane, curb and electrical listed?", "Work hours that fit your business?", "Startup and warranty in writing?"]},
    {"slug": "multifamily-ptac", "kicker": "MULTIFAMILY", "title": "Loud wall units? Replace them *one apartment at a time*",
     "bullets": ["Quiet ductless heads instead of rattling sleeves", "Residents stay home during the work", "One building, one schedule, one crew"]},
    {"slug": "gc-bid-package", "kicker": "DEVELOPERS & GCs", "title": "Send us these and *we'll bid your HVAC*",
     "bullets": ["Architectural drawings (PDF is fine)", "Mechanical drawings, if you have them", "Unit count and square footage", "Your target schedule"]},
    {"slug": "pm-one-contact", "kicker": "PROPERTY MANAGERS", "title": "Five buildings. *One HVAC contact.*",
     "bullets": ["One bid format for every property", "One replacement schedule for the year", "One person to call from bid to startup"]},
    {"slug": "stages-explained", "kicker": "BUYING A NEW SYSTEM?", "title": "Single-stage, two-stage, variable: *what's the difference?*",
     "bullets": ["Single-stage: on or off, full blast", "Two-stage: low most days, high when it's cold", "Variable: small steps, steadier temperatures"]},
    {"slug": "zoning", "kicker": "ZONING", "title": "Stop heating rooms *nobody uses*",
     "bullets": ["A thermostat for each floor or wing", "Dampers in the ducts open and close", "Easiest to plan with a new system"]},
    {"slug": "so-cold", "kicker": "FILL IN THE BLANK", "title": "My house is so cold that *______*", "bullets": []},
    {"slug": "socks-in-bed", "kicker": "SETTLE THIS", "title": "Socks in bed: *yes* or *absolutely not?*", "bullets": []},
    # Week of Jan 4, 2027 (weekly batch, Dec 31 run): one card per daily category + 2 funny. Sun = Warm & Safe (reuses warm-safe-holidays).
    {"slug": "boiler-signs", "kicker": "HOT WATER HEAT", "title": "Signs your boiler is *near the end*",
     "bullets": ["Banging or kettling when it fires", "Radiators slow or uneven to heat", "Rust or small leaks at the base", "Another repair every winter"]},
    {"slug": "rtu-plan-january", "kicker": "COMMERCIAL", "title": "Plan summer's rooftop swap *in January*",
     "bullets": ["Walk the roof: curb, gas, electrical", "Get the new unit specified and ordered", "Book the crane day around your hours"]},
    {"slug": "hoa-central-or-unit", "kicker": "CONDOS & HOAs", "title": "Central plant or *unit-by-unit?*",
     "bullets": ["Central: one system, one budget line", "Unit-by-unit: each owner controls their own", "We survey the building, then show both in writing"]},
    {"slug": "gut-reno-ducts", "kicker": "GUT RENOVATIONS", "title": "Walls open? *Decide on the ducts now.*",
     "bullets": ["Check old duct sizes against a new load calc", "Reroute supplies and returns while it's framing", "Plan where equipment and line sets go"]},
    {"slug": "pm-work-orders", "kicker": "PROPERTY MANAGERS", "title": "Your work orders know *what to replace first*",
     "bullets": ["Count last year's tickets per system", "Add each system's age", "Most calls + most years = top of the list"]},
    {"slug": "dual-fuel", "kicker": "BUYING A NEW SYSTEM?", "title": "Heat pump *and* furnace? That's *dual fuel.*",
     "bullets": ["Heat pump runs most winter days and all summer", "Gas furnace takes the coldest nights", "One thermostat decides which one runs"]},
    {"slug": "thermostat-number", "kicker": "HONEST ANSWERS ONLY", "title": "What's your thermostat set to *right now?*", "bullets": []},
    {"slug": "winter-personality", "kicker": "PICK ONE", "title": "Your *winter personality*",
     "bullets": ["A) Blanket burrito", "B) Hoodie indoors, all day", "C) \"It's not even that cold\"", "D) Guards the thermostat"]},
]


def font(path, size):
    return ImageFont.truetype(path, size)


def cover(im, w, h):
    im = ImageOps.exif_transpose(im).convert("RGB")
    return ImageOps.fit(im, (w, h), Image.LANCZOS, centering=(0.5, 0.45))


def tokens(s):
    out, hot = [], False
    for part in s.split("*"):
        for w in part.split():
            out.append((w, hot))
        hot = not hot
    return out


def wrap(draw, text, f, maxw):
    lines, cur = [], []
    for w, hot in tokens(text):
        trial = " ".join(x for x, _ in cur + [(w, hot)])
        if cur and draw.textlength(trial, font=f) > maxw:
            lines.append(cur)
            cur = [(w, hot)]
        else:
            cur.append((w, hot))
    if cur:
        lines.append(cur)
    return lines


def draw_title(draw, text, x, y, f, maxw, color=WHITE):
    lh = int(f.size * 1.12)
    for line in wrap(draw, text, f, maxw):
        cx = x
        for w, hot in line:
            draw.text((cx, y), w, font=f, fill=ORANGE if hot else color)
            cx += draw.textlength(w + " ", font=f)
        y += lh
    return y


def footer(img):
    d = ImageDraw.Draw(img)
    d.rectangle([0, H - 120, W, H], fill=NAVY)
    d.rectangle([0, H - 120, W, H - 114], fill=ORANGE)
    d.text((60, H - 92), "MECHANICAL ENTERPRISE", font=font(F_BLACK, 34), fill=WHITE)
    d.text((60, H - 48), "Free in-home estimate · mechanicalenterprise.com", font=font(F_MED, 26), fill=(200, 210, 225))


def gradient(img, top):
    g = Image.new("L", (1, H))
    for yy in range(H):
        g.putpixel((0, yy), int(max(0, min(1, (yy - top) / (H - top))) * 235))
    shade = Image.new("RGB", (W, H), NAVY)
    img.paste(shade, (0, 0), g.resize((W, H)))


def photo_card(c):
    img = cover(Image.open(os.path.join(JOBS, f"{c['photo']}.jpg")), W, H)
    gradient(img, 520)
    d = ImageDraw.Draw(img)
    d.text((60, 860), c["kicker"], font=font(F_BOLD, 34), fill=ORANGE)
    draw_title(d, c["title"], 60, 910, font(F_BLACK, 74), W - 120)
    footer(img)
    return img


def before_after(c):
    img = Image.new("RGB", (W, H), NAVY)
    half = (W - 30) // 2
    for i, (name, label) in enumerate([(c["before"], "BEFORE"), (c["after"], "AFTER")]):
        p = cover(Image.open(os.path.join(JOBS, f"{name}.jpg")), half, 880)
        x = i * (half + 30)
        img.paste(p, (x, 0))
        d = ImageDraw.Draw(img)
        d.rectangle([x, 0, x + 230, 70], fill=ORANGE if i else (60, 70, 85))
        d.text((x + 24, 14), label, font=font(F_BLACK, 40), fill=WHITE)
    d = ImageDraw.Draw(img)
    d.text((60, 920), c["kicker"], font=font(F_BOLD, 34), fill=ORANGE)
    draw_title(d, c["title"], 60, 970, font(F_BLACK, 70), W - 120)
    footer(img)
    return img


def tip_card(c):
    img = Image.new("RGB", (W, H), NAVY)
    d = ImageDraw.Draw(img)
    d.rectangle([60, 110, 200, 118], fill=ORANGE)
    d.text((60, 140), c["kicker"], font=font(F_BOLD, 36), fill=ORANGE)
    y = draw_title(d, c["title"], 60, 200, font(F_BLACK, 80), W - 120) + 50
    fb = font(F_MED, 44)
    for b in c["bullets"]:
        d.ellipse([64, y + 16, 88, y + 40], fill=ORANGE)
        for k, line in enumerate(wrap(d, b, fb, W - 200)):
            d.text((116, y), " ".join(w for w, _ in line), font=fb, fill=WHITE)
            y += 58
        y += 26
    footer(img)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    for c in CARDS:
        img = before_after(c) if "before" in c else photo_card(c) if "photo" in c else tip_card(c)
        img.save(os.path.join(OUT, f"{c['slug']}.jpg"), quality=88)
        print("wrote", c["slug"])


if __name__ == "__main__":
    main()
