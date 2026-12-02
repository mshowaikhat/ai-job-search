"""Turns the raw pictures from `bun scripts/showcase.ts` into the files in assets/showcase/.

    python ui/scripts/showcase_assets.py

Reads ui/.shots/showcase/*.png and walkthrough.mp4. Writes, in assets/showcase/:
  - one WebP per still (the repo's .gitignore keeps *.png and *.jpg out, as personal photos), and the same stills as
    PNG in assets/showcase/png/ for pasting into a chat (ignored by git, so they stay on this computer);
  - hero.webp and png/hero.png, made from two of the real screenshots (no drawn interface);
  - walkthrough.gif and walkthrough.mp4, from the recorded video (needs ffmpeg on PATH).
"""
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "ui" / ".shots" / "showcase"
OUT = ROOT / "assets" / "showcase"
PNG = OUT / "png"
STILLS = ["inbox", "inbox-ar", "programs", "tracker", "companies", "preferences", "settings"]
PAPER = (236, 233, 227)


def rounded(img: Image.Image, radius: int) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, *img.size), radius, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def with_shadow(canvas: Image.Image, shot: Image.Image, at: tuple[int, int], blur: int = 30, drop: int = 18, strength: int = 70) -> None:
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    shade = Image.new("RGBA", shot.size, (40, 35, 25, strength))
    shade.putalpha(ImageChops.multiply(shot.getchannel("A"), Image.new("L", shot.size, strength)))
    layer.paste(shade, (at[0], at[1] + drop))
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(blur)))
    canvas.alpha_composite(shot, at)


def hero() -> Image.Image:
    """The English Inbox in front, the Arabic one behind and to the right and a little higher: the same screen both ways."""
    width = 1560
    english = rounded(Image.open(RAW / "inbox.png").convert("RGB").resize((width, round(width * 1800 / 2880)), Image.LANCZOS), 18)
    arabic = rounded(Image.open(RAW / "inbox-ar.png").convert("RGB").resize((width, round(width * 1800 / 2880)), Image.LANCZOS), 18)
    h = english.height
    pad = 70
    shift_x, shift_y = 480, 90
    canvas = Image.new("RGBA", (pad * 2 + width + shift_x, pad * 2 + h + shift_y), PAPER + (255,))
    with_shadow(canvas, arabic, (pad + shift_x, pad))
    with_shadow(canvas, english, (pad, pad + shift_y))
    return canvas.convert("RGB")


def save(img: Image.Image, name: str) -> None:
    img.save(PNG / f"{name}.png", optimize=True)
    img.save(OUT / f"{name}.webp", quality=92, method=6)


def video() -> None:
    src = RAW / "walkthrough.mp4"
    if not src.exists():
        print("no walkthrough.mp4: run `bun scripts/showcase.ts walkthrough` first")
        return
    gif = OUT / "walkthrough.gif"
    filters = "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf", filters, str(gif)], check=True)
    shutil.copyfile(src, OUT / "walkthrough.mp4")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    PNG.mkdir(parents=True, exist_ok=True)
    for name in STILLS:
        save(Image.open(RAW / f"{name}.png").convert("RGB"), name)
    save(hero(), "hero")
    video()
    for f in sorted(OUT.rglob("*")):
        if f.is_file():
            print(f"{f.relative_to(ROOT).as_posix():45} {f.stat().st_size / 1024:8.0f} KB")


if __name__ == "__main__":
    sys.exit(main())
