"""Turns the raw pictures from `bun scripts/showcase.ts` into the files in assets/showcase/.

    python ui/scripts/showcase_assets.py          everything
    python ui/scripts/showcase_assets.py video    only the film (walkthrough.*), after `bun scripts/showcase.ts walkthrough`

Reads ui/.shots/showcase/*.png, walkthrough-1.mp4, walkthrough-2.mp4 and walkthrough.json. Writes, in assets/showcase/:
  - one WebP per still (the repo's .gitignore keeps *.png and *.jpg out, as personal photos), and the same stills as
    PNG in assets/showcase/png/ for pasting into a chat (ignored by git, so they stay on this computer);
  - hero.webp and png/hero.png, made from two of the real screenshots (no drawn interface);
  - walkthrough.mp4, walkthrough.gif and walkthrough-poster.webp, from the two recorded parts (needs ffmpeg on PATH).
"""
import json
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


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def video() -> None:
    """The film is recorded in two parts (`bun scripts/showcase.ts walkthrough`), each beginning and ending on white, so joining
    them is a plain cut that reads as one fade. Writes:
      walkthrough.mp4          both parts, 1920x1080, H.264, yuv420p, 30 fps, no sound, with the index at the front;
      walkthrough.gif          part one only (the first six beats), 960 wide at 12 fps, for the README;
      walkthrough-poster.webp  the scored Inbox, the last moment of the third beat.
    """
    index = RAW / "walkthrough.json"
    if not index.exists():
        print("no walkthrough.json: run `bun scripts/showcase.ts walkthrough` first")
        return
    parts = json.loads(index.read_text(encoding="utf-8"))["parts"]
    sources = [RAW / part["video"] for part in parts]
    inputs = [arg for src in sources for arg in ("-i", str(src))]
    joined = "".join(f"[{n}:v]fps=30,format=yuv420p[v{n}];" for n in range(len(sources))) + "".join(f"[v{n}]" for n in range(len(sources))) + f"concat=n={len(sources)}:v=1:a=0[v]"
    ffmpeg(*inputs, "-filter_complex", joined, "-map", "[v]", "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart", "-an", str(OUT / "walkthrough.mp4"))

    first = next(part for part in parts if part["beats"][0]["beat"] == 1)
    gif_filters = "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    ffmpeg("-i", str(RAW / first["video"]), "-vf", gif_filters, str(OUT / "walkthrough.gif"))

    # The scores have all filled in just before the fourth beat begins; the frame a third of a second earlier is the Inbox at rest.
    at = next(b["at"] for b in first["beats"] if b["beat"] == 4) - 0.35
    frame = RAW / "walkthrough-poster.png"
    ffmpeg("-ss", f"{at:.2f}", "-i", str(RAW / first["video"]), "-frames:v", "1", str(frame))
    Image.open(frame).convert("RGB").save(OUT / "walkthrough-poster.webp", quality=90, method=6)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    PNG.mkdir(parents=True, exist_ok=True)
    # `python ui/scripts/showcase_assets.py video` rebuilds only the film's files, after `bun scripts/showcase.ts walkthrough`.
    if sys.argv[1:] != ["video"]:
        for name in STILLS:
            save(Image.open(RAW / f"{name}.png").convert("RGB"), name)
        save(hero(), "hero")
    video()
    for f in sorted(OUT.rglob("*")):
        if f.is_file():
            print(f"{f.relative_to(ROOT).as_posix():45} {f.stat().st_size / 1024:8.0f} KB")


if __name__ == "__main__":
    sys.exit(main())
