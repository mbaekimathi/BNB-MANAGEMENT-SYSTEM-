#!/usr/bin/env python3
"""Regenerate the installable-app icons into frontend/public/icons/.

Run:  python frontend/scripts/generate_icons.py

Both icons share the same mark — a modern apartment tower with a shorter wing,
lit windows in brand colours and the company name below. The portal icon sits
on an indigo/violet/amber gradient; the chat icon puts the building inside a
speech bubble on a teal/emerald/cyan gradient so the two apps read as siblings,
not duplicates. Everything is drawn at 4x and downscaled for crisp edges.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "icons"
SS = 4          # supersampling factor
U = 512         # design space is 512 x 512 units
S = U * SS      # canvas size in pixels

# The off/unlit window — translucent navy so it works on both walls.
WINDOW_LIT = ["#fbbf24", "#38bdf8", "#34d399", "#fb7185", "#c4b5fd", "#fbbf24"]
WINDOW_OFF = (11, 16, 32, 92)
CHAT_WINDOW_OFF = (4, 60, 54, 150)

FONT_CANDIDATES = [
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/calibrib.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
]


def lerp(a: tuple, b: tuple, t: float) -> tuple:
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient_color(stops: list, t: float) -> tuple:
    for i in range(len(stops) - 1):
        p0, c0 = stops[i]
        p1, c1 = stops[i + 1]
        if t <= p1 or i == len(stops) - 2:
            f = 0.0 if p1 == p0 else (t - p0) / (p1 - p0)
            return lerp(c0, c1, max(0.0, min(1.0, f)))
    return stops[-1][1]


def diagonal_gradient(size: int, stops: list, angle: float = 38) -> Image.Image:
    """Multi-stop gradient rotated `angle` degrees so colour flows corner to corner."""
    big = size * 2
    img = Image.new("RGB", (big, big))
    d = ImageDraw.Draw(img)
    for y in range(big):
        d.line([(0, y), (big, y)], fill=gradient_color(stops, y / (big - 1)))
    img = img.rotate(angle, resample=Image.BICUBIC, center=(big / 2, big / 2))
    left = (big - size) // 2
    return img.crop((left, left, left + size, left + size))


def load_font(px: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, px)
    return ImageFont.load_default()


def tracked_text(d: ImageDraw.ImageDraw, cx: float, y: float, text: str,
                 fnt: ImageFont.FreeTypeFont, fill, tracking: float) -> None:
    """Draw `text` centred on cx with `tracking` px between letters."""
    widths = [d.textlength(ch, font=fnt) for ch in text]
    x = cx - (sum(widths) + tracking * (len(text) - 1)) / 2
    for ch, w in zip(text, widths):
        d.text((x, y), ch, font=fnt, fill=fill)
        x += w + tracking


def glow(img: Image.Image) -> None:
    """Soft top-left light + bottom vignette for depth."""
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    s = img.size[0] / U
    d.ellipse([-150 * s, -190 * s, 320 * s, 210 * s], fill=(255, 255, 255, 34))
    d.ellipse([110 * s, 430 * s, 560 * s, 700 * s], fill=(0, 0, 0, 30))
    img.alpha_composite(ov)


def rounded_top(d: ImageDraw.ImageDraw, box: list, radius: float, fill) -> None:
    """Rectangle with only the top corners rounded (building silhouettes)."""
    x0, y0, x1, y1 = box
    d.rounded_rectangle(box, radius=radius, fill=fill)
    d.rectangle([x0, y0 + radius, x1, y1], fill=fill)


def window_grid(d: ImageDraw.ImageDraw, cells: list, size: float, radius: float,
                lit: list, off) -> None:
    """cells: list of (x, y, lit_index_or_None)."""
    for x, y, k in cells:
        fill = lit[k % len(lit)] if k is not None else off
        d.rounded_rectangle([x, y, x + size, y + size], radius=radius, fill=fill)


def tower_windows(xs: list, ys: list, w: float) -> list:
    """Grid cell origins for the tower, lit pattern picked to look lived-in."""
    pattern = [
        [0, None, 1],
        [None, 2, None],
        [1, 0, 4],
        [None, None, 3],
        [2, 1, 0],
    ]
    cells = []
    for r, y in enumerate(ys):
        for c, x in enumerate(xs):
            cells.append((x, y, pattern[r][c]))
    return cells


def wing_windows(xs: list, ys: list) -> list:
    pattern = [[1, None], [0, None], [None, 2]]
    return [(x, y, pattern[r][c]) for r, y in enumerate(ys) for c, x in enumerate(xs)]


def artwork_portal(d: ImageDraw.ImageDraw, s: float) -> None:
    wall = "#ffffff"
    # Ground shadow.
    d.ellipse([126 * s, 330 * s, 386 * s, 354 * s], fill=(10, 8, 30, 80))
    # Soft drop shadow, then the building silhouette.
    for dx, dy, fill in ((4, 7, (10, 8, 30, 70)), (0, 0, wall)):
        rounded_top(d, [(162 + dx) * s, (96 + dy) * s, (276 + dx) * s, (336 + dy) * s], 26 * s, fill)
        rounded_top(d, [(276 + dx) * s, (172 + dy) * s, (370 + dx) * s, (336 + dy) * s], 18 * s, fill)
        d.rounded_rectangle([(198 + dx) * s, (78 + dy) * s, (240 + dx) * s, (100 + dy) * s], radius=8 * s, fill=fill)
    # Pin light on the parapet.
    d.ellipse([214 * s, 66 * s, 224 * s, 76 * s], fill="#fbbf24")
    # Windows — a lit colour or a dark pane.
    tw = tower_windows([x * s for x in (178, 209, 240)], [y * s for y in (120, 156, 192, 228, 264)], 20 * s)
    window_grid(d, tw, 20 * s, 5 * s, WINDOW_LIT, WINDOW_OFF)
    ww = wing_windows([x * s for x in (294, 324)], [y * s for y in (196, 237, 278)])
    window_grid(d, ww, 22 * s, 5 * s, WINDOW_LIT, WINDOW_OFF)
    # Entrance.
    d.rounded_rectangle([206 * s, 296 * s, 234 * s, 336 * s], radius=6 * s, fill="#1e1b4b")


def artwork_chat(d: ImageDraw.ImageDraw, s: float) -> None:
    teal = "#0f766e"
    white = "#ffffff"
    # Speech-bubble tail (drawn first so the bubble rounds over its base).
    d.polygon([(186 * s, 344 * s), (238 * s, 344 * s), (170 * s, 402 * s)], fill=white)
    d.ellipse([170 * s, 334 * s, 202 * s, 356 * s], fill=white)
    d.ellipse([222 * s, 334 * s, 254 * s, 356 * s], fill=white)
    # Bubble.
    d.rounded_rectangle([104 * s, 76 * s, 408 * s, 356 * s], radius=52 * s, fill=white)
    # Building, filled with the app's teal so it reads inside the white bubble.
    rounded_top(d, [176 * s, 118 * s, 270 * s, 330 * s], 24 * s, teal)
    rounded_top(d, [270 * s, 188 * s, 338 * s, 330 * s], 16 * s, teal)
    d.rounded_rectangle([198 * s, 104 * s, 232 * s, 122 * s], radius=7 * s, fill=teal)
    d.ellipse([211 * s, 94 * s, 219 * s, 102 * s], fill="#fbbf24")
    # Windows — light colours on the teal wall.
    tw = tower_windows([x * s for x in (190, 220, 250)], [y * s for y in (134, 170, 206, 242, 278)], 18 * s)
    window_grid(d, tw, 18 * s, 4 * s, ["#fbbf24", "#a5f3fc", "#ffffff"], CHAT_WINDOW_OFF)
    ww = wing_windows([x * s for x in (284, 310)], [y * s for y in (210, 252, 294)])
    window_grid(d, ww, 16 * s, 4 * s, ["#fbbf24", "#a5f3fc", "#ffffff"], CHAT_WINDOW_OFF)
    # Entrance.
    d.rounded_rectangle([208 * s, 292 * s, 234 * s, 330 * s], radius=6 * s, fill=white)


PORTAL_BG = [(0.0, (49, 46, 129)), (0.55, (124, 58, 237)), (1.0, (245, 158, 11))]
CHAT_BG = [(0.0, (15, 118, 110)), (0.55, (16, 185, 129)), (1.0, (34, 211, 238))]


def compose(kind: str, maskable: bool) -> Image.Image:
    stops, draw_art, label = (
        (PORTAL_BG, artwork_portal, "HAVEN STAYS") if kind == "portal" else (CHAT_BG, artwork_chat, "HAVEN CHAT")
    )
    img = diagonal_gradient(S, stops).convert("RGBA")
    glow(img)
    art = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(art)
    shrink = 0.74 if maskable else 1.0
    # Draw into a scaled layer so maskable variants keep the safe zone clear.
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    draw_art(ld, SS)
    tracked_text(ld, S / 2, 404 * SS, label, load_font(44 * SS), "#ffffff", 7 * SS)
    if shrink != 1.0:
        small = layer.resize((round(S * shrink), round(S * shrink)), Image.LANCZOS)
        off = (S - small.size[0]) // 2
        art.alpha_composite(small, (off, off))
    else:
        art = layer
    img.alpha_composite(art)
    if not maskable:
        # Squircle corners — maskable icons stay square (the platform crops).
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=112 * SS, fill=255)
        img.putalpha(mask)
    return img


def emit(kind: str) -> None:
    prefix = "icon" if kind == "portal" else "chat"
    normal = compose(kind, maskable=False)
    masked = compose(kind, maskable=True)
    for size in (512, 192):
        normal.resize((size, size), Image.LANCZOS).save(OUT / f"{prefix}-{size}.png")
        masked.resize((size, size), Image.LANCZOS).save(OUT / f"{prefix}-maskable-{size}.png")
    if kind == "portal":
        normal.resize((180, 180), Image.LANCZOS).save(OUT / "apple-touch-icon.png")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    emit("portal")
    emit("chat")
    print(f"Wrote icons to {OUT}")


if __name__ == "__main__":
    main()
