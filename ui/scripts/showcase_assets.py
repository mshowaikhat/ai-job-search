"""Turns the raw pictures from `bun scripts/showcase.ts` into the files in assets/showcase/.

    python ui/scripts/showcase_assets.py          everything
    python ui/scripts/showcase_assets.py video    only the film (walkthrough.*), after `bun scripts/showcase.ts walkthrough`

Reads ui/.shots/showcase/*.png, walkthrough-<lang>-1.mp4, walkthrough-<lang>-2.mp4 and walkthrough-<lang>.json. Writes, in assets/showcase/:
  - one WebP per still (the repo's .gitignore keeps *.png and *.jpg out, as personal photos), and the same stills as
    PNG in assets/showcase/png/ for pasting into a chat (ignored by git, so they stay on this computer);
  - hero.webp and png/hero.png, made from two of the real screenshots (no drawn interface);
  - walkthrough.mp4 (with sound), walkthrough-silent.mp4, walkthrough-ar.mp4 (the Arabic cut), walkthrough.gif and
    walkthrough-poster.webp, from the recorded parts (needs ffmpeg on PATH). The sounds are synthesised here by ffmpeg from
    sine waves and noise, and placed from the recording's own event timeline.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "ui" / ".shots" / "showcase"
OUT = ROOT / "assets" / "showcase"
PNG = OUT / "png"
STILLS = ["inbox", "inbox-ar", "programs", "tracker", "companies", "preferences", "settings", "cv", "cv-score", "cv-ar", "cv-dark"]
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


def seconds_of(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True)
    return float(out.stdout.strip())


# The page's clock (the events and beat times in walkthrough-<lang>.json) against the recorded video's: measured on the recordings
# by finding the first frame of a click's ripple, which came 0.03 s before its event (within a frame or two, over 18 clicks in
# three parts). Sounds and cuts are moved by it.
SYNC = -0.03

# ---------------------------------------------------------------- the sounds
# Every sound is made here by ffmpeg from sine waves and noise with short envelopes: nothing sampled or downloaded, so there is
# no licence to carry. Quiet on purpose: the loudest peak is about -18 dBFS, with silence between events and no music.
SOUNDS = {
    # A soft low click, about 30 ms: a low sine that dies at once, with a touch of low-passed noise at its start.
    "click": ("0.80*sin(2*PI*165*t)*exp(-t*150)+0.20*(random(0)*2-1)*exp(-t*500)", 0.07, "lowpass=f=1100,volume=-13.5dB"),
    # A soft tick: a higher, shorter sine.
    "tick": ("sin(2*PI*1500*t)*exp(-t*260)", 0.06, "lowpass=f=3500,volume=-17.5dB"),
    # A gentle two-note rise (C5, then E5) when the scores finish.
    "chime": (
        "(sin(2*PI*523.25*t)+0.18*sin(2*PI*1046.5*t))*exp(-t*11)*min(1,t/0.012)"
        "+if(gte(t,0.14),(sin(2*PI*659.25*(t-0.14))+0.18*sin(2*PI*1318.5*(t-0.14)))*exp(-(t-0.14)*10)*min(1,(t-0.14)/0.012),0)",
        0.9,
        "volume=-15.7dB",
    ),
}
# What each recorded event sounds like, and when after the event: every press clicks; a press that changes something ticks as it lands.
TICK_AFTER = 0.12
PLAYS = {
    "click": [("click", 0.0)],
    "save": [("click", 0.0), ("tick", TICK_AFTER)],
    "stage": [("click", 0.0), ("tick", TICK_AFTER)],
    "choose": [("click", 0.0), ("tick", TICK_AFTER)],
    "scored": [("chime", 0.0)],
}


def make_sounds(folder: Path) -> dict[str, Path]:
    folder.mkdir(parents=True, exist_ok=True)
    made = {}
    for name, (expression, length, chain) in SOUNDS.items():
        path = folder / f"{name}.wav"
        ffmpeg("-f", "lavfi", "-i", f"aevalsrc='{expression}':d={length}:s=48000", "-af", f"{chain},afade=t=in:d=0.002", "-ac", "2", str(path))
        made[name] = path
    return made


def soundtrack(parts: list[dict], offsets: list[float], total: float, target: Path) -> int:
    """Mixes the film's sounds from the events its recording wrote (part clock + SYNC + where the part starts in the film).
    Returns how many sounds were placed."""
    sounds = make_sounds(target.parent)
    placed: list[tuple[str, float]] = []
    for part, offset in zip(parts, offsets):
        for event in part["events"]:
            for sound, after in PLAYS.get(event["kind"], []):
                placed.append((sound, offset + event["t"] + SYNC + after))
    placed.sort(key=lambda p: p[1])
    names = sorted(sounds)
    lines = []
    for n, name in enumerate(names):
        count = sum(1 for s, _ in placed if s == name)
        if count:
            lines.append(f"[{n}:a]asplit={count}" + "".join(f"[{name}{i}]" for i in range(count)))
    used = {name: 0 for name in names}
    labels = []
    for k, (name, at) in enumerate(placed):
        ms = max(0, round(at * 1000))
        lines.append(f"[{name}{used[name]}]adelay={ms}|{ms}[p{k}]")
        used[name] += 1
        labels.append(f"[p{k}]")
    lines.append(f"anullsrc=r=48000:cl=stereo:d={total:.3f}[quiet]")
    lines.append("[quiet]" + "".join(labels) + f"amix=inputs={len(placed) + 1}:normalize=0:duration=first[mix]")
    script = target.parent / "mix.txt"
    script.write_text(";\n".join(lines), encoding="utf-8")
    ffmpeg(*[arg for name in names for arg in ("-i", str(sounds[name]))], "-filter_complex_script", str(script), "-map", "[mix]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(target))
    return len(placed)


def join(lang: str) -> tuple[list[dict], list[float], Path]:
    """The two recorded parts of a language, joined into one silent file (each part begins and ends on white or on a card, so
    the join is a plain cut that reads as a fade)."""
    parts = json.loads((RAW / f"walkthrough-{lang}.json").read_text(encoding="utf-8"))["parts"]
    sources = [RAW / part["video"] for part in parts]
    lengths = [seconds_of(src) for src in sources]
    offsets = [sum(lengths[:n]) for n in range(len(lengths))]
    inputs = [arg for src in sources for arg in ("-i", str(src))]
    graph = "".join(f"[{n}:v]fps=30,format=yuv420p[v{n}];" for n in range(len(sources))) + "".join(f"[v{n}]" for n in range(len(sources))) + f"concat=n={len(sources)}:v=1:a=0[v]"
    silent = RAW / f"walkthrough-{lang}-silent.mp4"
    ffmpeg(*inputs, "-filter_complex", graph, "-map", "[v]", "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart", "-an", str(silent))
    return parts, offsets, silent


def with_sound(parts: list[dict], offsets: list[float], silent: Path, out: Path) -> float:
    total = seconds_of(silent)
    wav = RAW / "sounds" / "film.wav"
    placed = soundtrack(parts, offsets, total, wav)
    ffmpeg("-i", str(silent), "-i", str(wav), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", "-shortest", str(out))
    print(f"{out.name}: {placed} sounds placed")
    return total


def gif(parts: list[dict], target: Path) -> None:
    """The README's short film, 20 to 25 seconds, cut from the first recorded part: the check and its scores, one job opened, the
    save, and the first stage in the Tracker. Five windows, each found from the recording's own beats and events."""
    first = next(p for p in parts if p["beats"][0]["beat"] == 1)
    beat = {b["key"]: b["at"] for b in first["beats"]}
    event = lambda kind, n=0: [e["t"] for e in first["events"] if e["kind"] == kind][n]
    # The check itself takes as long as it takes: the window keeps its start and the scores arriving, and drops the wait between.
    windows = [
        (beat["find"] - 0.3, beat["find"] + 3.0),
        (event("scored") - 1.0, event("scored") + 1.4),
        (beat["open"] - 0.1, beat["open"] + 4.0),
        (beat["save"] - 0.1, event("save") + 1.9),
        (beat["stages"] - 0.1, event("stage") + 2.3),
    ]
    src = RAW / first["video"]
    cuts = "".join(f"[0:v]trim=start={a + SYNC:.3f}:end={b + SYNC:.3f},setpts=PTS-STARTPTS[w{n}];" for n, (a, b) in enumerate(windows))
    graph = cuts + "".join(f"[w{n}]" for n in range(len(windows))) + f"concat=n={len(windows)}:v=1:a=0,fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    ffmpeg("-i", str(src), "-filter_complex", graph, str(target))
    print(f"{target.name}: windows {[(round(a, 1), round(b, 1)) for a, b in windows]}, {sum(b - a for a, b in windows):.1f} s")


def video() -> None:
    """The film is recorded in two parts per language (`bun scripts/showcase.ts walkthrough`). Writes, in assets/showcase/:
      walkthrough.mp4          the English film, 1920x1080, H.264 and AAC (48 kHz stereo), faststart, with its sounds;
      walkthrough-silent.mp4   the same without sound;
      walkthrough-ar.mp4       the Arabic cut, with its sounds;
      walkthrough.gif          the README's short version (20 to 25 s), 960 wide at 12 fps, from the English recording;
      walkthrough-poster.webp  the scored Inbox, just before the first job is opened.
    """
    if not (RAW / "walkthrough-en.json").exists():
        print("no walkthrough-en.json: run `bun scripts/showcase.ts walkthrough` first")
        return
    parts, offsets, silent = join("en")
    with_sound(parts, offsets, silent, OUT / "walkthrough.mp4")
    shutil.copyfile(silent, OUT / "walkthrough-silent.mp4")
    gif(parts, OUT / "walkthrough.gif")

    # The scores have all filled in just before the fourth beat begins; the frame a third of a second earlier is the Inbox at rest.
    first = next(p for p in parts if p["beats"][0]["beat"] == 1)
    at = next(b["at"] for b in first["beats"] if b["key"] == "open") - 0.35 + SYNC
    frame = RAW / "walkthrough-poster.png"
    ffmpeg("-ss", f"{at:.2f}", "-i", str(RAW / first["video"]), "-frames:v", "1", str(frame))
    Image.open(frame).convert("RGB").save(OUT / "walkthrough-poster.webp", quality=90, method=6)

    if (RAW / "walkthrough-ar.json").exists():
        parts_ar, offsets_ar, silent_ar = join("ar")
        with_sound(parts_ar, offsets_ar, silent_ar, OUT / "walkthrough-ar.mp4")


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
