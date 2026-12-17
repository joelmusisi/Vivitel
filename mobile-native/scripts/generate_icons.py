"""Generate VIVI Mobile launcher icons and Google Play listing graphics.

The mark is the VIVI wordmark with the green pin, cut from frontend/public/logo-vivi-telematics.png, on white.
Run from mobile-native/:  python scripts/generate_icons.py   (needs Pillow)

Writes:
  android/app/src/main/res/mipmap-*/ic_launcher.png, ic_launcher_round.png  (pre-Android 8 launchers)
  android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png        (adaptive icon, Android 8+)
  store/play-icon-512.png              Play Console app icon (512x512, no transparency)
  store/feature-graphic-1024x500.png   Play Console feature graphic
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android" / "app" / "src" / "main" / "res"
STORE = ROOT / "store"
LOGO = ROOT.parent / "frontend" / "public" / "logo-vivi-telematics.png"

WORDMARK_BOX = (130, 150, 920, 485)  # "VIVI" + pin
LOCKUP_BOX = (130, 150, 920, 575)    # ... + "TELEMATICS"
WHITE = (255, 255, 255, 255)


def cut(box):
    """Crop the logo and turn its white background into transparency."""
    rgb = Image.open(LOGO).convert("RGB").crop(box)
    r, g, b = rgb.split()
    # Distance from white; the paper has slight noise, so ignore the faintest 5%.
    ink = ImageChops.invert(ImageChops.darker(ImageChops.darker(r, g), b))
    alpha = ink.point(lambda v: max(0, min(255, round((v - 13) * 1.2))))
    out = rgb.convert("RGBA")
    out.putalpha(alpha)
    return out.crop(alpha.getbbox())


def paste_centred(img, mark, width, cx, cy):
    m = mark.resize((round(width), round(width * mark.height / mark.width)), Image.LANCZOS)
    img.alpha_composite(m, (round(cx - m.width / 2), round(cy - m.height / 2)))


def icon(size, shape, mark):
    big = size * 4
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if shape == "round":
        d.ellipse((0, 0, big - 1, big - 1), fill=WHITE)
    elif shape == "rounded":
        d.rounded_rectangle((0, 0, big - 1, big - 1), radius=big * 0.18, fill=WHITE)
    else:
        d.rectangle((0, 0, big, big), fill=WHITE)
    paste_centred(img, mark, big * 0.76, big / 2, big / 2)
    return img.resize((size, size), Image.LANCZOS)


def font(size):
    for name in ("arialbd.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    raise SystemExit("No bold font found")


def main():
    mark = cut(WORDMARK_BOX)
    STORE.mkdir(exist_ok=True)
    for density, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        icon(px, "rounded", mark).save(RES / f"mipmap-{density}" / "ic_launcher.png")
        icon(px, "round", mark).save(RES / f"mipmap-{density}" / "ic_launcher_round.png")

    # 108dp canvas; launchers may mask anything outside the centre 66dp circle.
    fg = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
    paste_centred(fg, mark, 236, 216, 216)
    (RES / "drawable-nodpi").mkdir(exist_ok=True)
    fg.save(RES / "drawable-nodpi" / "ic_launcher_foreground.png")

    icon(512, "square", mark).convert("RGB").save(STORE / "play-icon-512.png")

    feature = Image.new("RGBA", (1024, 500), WHITE)
    paste_centred(feature, cut(LOCKUP_BOX), 460, 512, 205)
    d = ImageDraw.Draw(feature)
    d.text((512, 402), "Live fleet tracking and alerts", font=font(38), fill=(66, 140, 20, 255), anchor="mm")
    feature.convert("RGB").save(STORE / "feature-graphic-1024x500.png")


if __name__ == "__main__":
    main()
