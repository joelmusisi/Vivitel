"""Generate VIVI Mobile launcher icons and Google Play listing graphics.

The mark is the green location pin from frontend/public/favicon.svg on the VIVI dark background.
Run from mobile-native/:  python scripts/generate_icons.py   (needs Pillow)

Writes:
  android/app/src/main/res/mipmap-*/ic_launcher.png, ic_launcher_round.png  (pre-Android 8 launchers)
  store/play-icon-512.png              Play Console app icon (512x512, no transparency)
  store/feature-graphic-1024x500.png   Play Console feature graphic
The adaptive icon (Android 8+) is vector: res/mipmap-anydpi-v26 + res/drawable/ic_launcher_foreground.xml.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android" / "app" / "src" / "main" / "res"
STORE = ROOT / "store"

BG = (17, 17, 17)        # #111111, ic_launcher_background
GREEN = (137, 200, 74)   # #89c84a, pin
SS = 4                   # supersampling factor for smooth edges


def cubic(p0, p1, p2, p3, n=48):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        pts.append((
            u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
            u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
        ))
    return pts


# Pin outline in favicon.svg units: head radius 24 centred on (0, 0), tip at (0, 38.4).
PIN = [(0, -24)]
PIN += cubic((0, -24), (13.2, -24), (24, -13.2), (24, 0))
PIN += cubic((24, 0), (24, 9.6), (13.2, 22.8), (0, 38.4))
PIN += cubic((0, 38.4), (-13.2, 22.8), (-24, 9.6), (-24, 0))
PIN += cubic((-24, 0), (-24, -13.2), (-13.2, -24), (0, -24))
HOLE_R = 9.6
PIN_H = 62.4
PIN_MID_Y = 7.2  # vertical centre of the pin's bounding box


def draw_pin(draw, cx, cy, height):
    """Draw the pin with its bounding box centred on (cx, cy)."""
    s = height / PIN_H
    oy = cy - PIN_MID_Y * s
    draw.polygon([(cx + x * s, oy + y * s) for x, y in PIN], fill=GREEN)
    r = HOLE_R * s
    draw.ellipse((cx - r, oy - r, cx + r, oy + r), fill=BG)


def render_icon(size, shape):
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if shape == "round":
        d.ellipse((0, 0, big - 1, big - 1), fill=BG)
    elif shape == "rounded":
        d.rounded_rectangle((0, 0, big - 1, big - 1), radius=big * 0.18, fill=BG)
    else:
        d.rectangle((0, 0, big, big), fill=BG)
    draw_pin(d, big / 2, big / 2, big * 0.56)
    return img.resize((size, size), Image.LANCZOS)


def font(size):
    for name in ("arialbd.ttf", "Arial Bold.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def feature_graphic():
    w, h = 1024, 500
    img = Image.new("RGB", (w * SS, h * SS), BG)
    d = ImageDraw.Draw(img)
    draw_pin(d, 230 * SS, h / 2 * SS, 250 * SS)
    d.text((370 * SS, 160 * SS), "VIVI Mobile", font=font(92 * SS), fill=(255, 255, 255))
    d.text((374 * SS, 280 * SS), "Live fleet tracking and alerts", font=font(38 * SS), fill=GREEN)
    return img.resize((w, h), Image.LANCZOS)


def main():
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for name, px in densities.items():
        folder = RES / f"mipmap-{name}"
        folder.mkdir(parents=True, exist_ok=True)
        render_icon(px, "rounded").save(folder / "ic_launcher.png")
        render_icon(px, "round").save(folder / "ic_launcher_round.png")

    STORE.mkdir(exist_ok=True)
    render_icon(512, "square").convert("RGB").save(STORE / "play-icon-512.png")
    feature_graphic().save(STORE / "feature-graphic-1024x500.png")
    print("Icons written to", RES, "and", STORE)


if __name__ == "__main__":
    main()
