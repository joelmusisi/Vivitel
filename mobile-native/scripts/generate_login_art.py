"""Generate the dark brand backdrop and white logo used by the login page and screen headers.

Run from mobile-native/:  python scripts/generate_login_art.py   (needs Pillow)
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src" / "assets"
LOGO = ROOT.parent / "frontend" / "public" / "logo-vivi-telematics-nav-dark.png"
W, H, SS = 1080, 1920, 2


def vertical(size, top, bottom):
    strip = Image.new("RGB", (1, size[1]))
    for y in range(size[1]):
        t = y / (size[1] - 1)
        strip.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return strip.resize(size)


def curve(p0, p1, p2, p3, n=80):
    return [
        tuple(
            (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t**3 * d
            for a, b, c, d in zip(p0, p1, p2, p3)
        )
        for t in (i / n for i in range(n + 1))
    ]


def swoosh(img, pts, fill):
    mask = Image.new("L", (W * SS, H * SS), 0)
    ImageDraw.Draw(mask).polygon([(0, 0)] + [(x * SS, y * SS) for x, y in pts], fill=255)
    img.paste(fill, (0, 0), mask.resize((W, H), Image.LANCZOS))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    img = vertical((W, H), (62, 74, 92), (28, 36, 48))
    swoosh(img, curve((660, 0), (330, 60), (110, 250), (0, 480)), vertical((W, H), (78, 91, 110), (60, 72, 90)))

    lime = Image.new("RGB", (W, H))
    grad = Image.linear_gradient("L").rotate(90).resize((420, H))
    lime.paste(Image.composite(Image.new("RGB", (420, H), (91, 166, 15)), Image.new("RGB", (420, H), (190, 240, 0)), grad), (0, 0))
    swoosh(img, curve((400, 0), (210, 50), (70, 170), (0, 340)), lime)

    dots = Image.new("RGBA", (W * SS, H * SS), (255, 255, 255, 0))
    d = ImageDraw.Draw(dots)
    cx, cy = W + 40, -40
    for ring in range(22):
        radius = 120 + ring * 24
        alpha = round(150 * (1 - ring / 22) ** 1.3)
        for k in range(int(radius * 1.57 / 17)):
            a = math.pi / 2 + k * 17 / radius
            x, y, r = cx + radius * math.cos(a), cy + radius * math.sin(a), 2.1
            d.ellipse([(x - r) * SS, (y - r) * SS, (x + r) * SS, (y + r) * SS], fill=(255, 255, 255, alpha))
    img = Image.alpha_composite(img.convert("RGBA"), dots.resize((W, H), Image.LANCZOS)).convert("RGB")
    img.save(OUT / "login-backdrop.jpg", quality=88, optimize=True)

    logo = Image.open(LOGO).convert("RGBA")
    logo.crop(logo.getbbox()).resize((600, round(600 * 403 / 761)), Image.LANCZOS).save(OUT / "logo-white.png", optimize=True)


if __name__ == "__main__":
    main()
