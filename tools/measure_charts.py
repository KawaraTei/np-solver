"""Measure local 13x13 RGB charts with dark grid lines. No network access."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

RANKS = "AKQJT98765432"


def boundaries(brightness):
    """Locate the twelve interior borders near the regular grid positions."""
    marks = []
    for x in np.linspace(0, len(brightness), 14)[1:-1]:
        left = int(x - 10)
        marks.append(left + int(np.argmin(brightness[left:int(x + 10)])))
    step = (marks[-1] - marks[0]) / 11
    edges = [round(marks[0] - step), *marks, round(marks[-1] + step)]
    if step < 85 or max(abs(np.diff(edges) - step)) >= 2.5 or abs(edges[0]) > 6:
        raise ValueError("Check chart crop, resolution and 13x13 grid alignment")
    return edges


def read_grid(img, xs, ys, trim=2, start=.60, end=.85):
    result = {}
    for i, a in enumerate(RANKS):
        y = ys[i]
        height = ys[i + 1] - y
        strip = img[round(y + start * height):round(y + end * height)]
        for j, b in enumerate(RANKS):
            hand = a + b if i == j else a + b + "s" if i < j else b + a + "o"
            data = strip[:, max(0, xs[j] + trim):xs[j + 1] + 1 - trim]
            rgb = np.median(data, axis=0)
            if len(rgb) <= 75 or np.median(np.ptp(rgb, axis=1)) < 8:
                raise ValueError(f"Indistinct colors or low resolution at {hand}")
            red, green, blue = np.bincount(rgb.argmax(axis=1), minlength=3)
            result[hand] = [blue / len(rgb), green / len(rgb), red / len(rgb)]
    return result


def weight(hand):
    return (6 if len(hand) == 2 else 4 if hand[2] == "s" else 12) / 1326


def measure(path):
    with Image.open(path) as image:
        img = np.asarray(image.convert("RGB"))
    brightness = img.max(2)
    xs, ys = boundaries(brightness.mean(0)), boundaries(brightness.mean(1))
    grid = read_grid(img, xs, ys)
    rates = sum(np.array(v) * weight(h) for h, v in grid.items())
    # Probe sensitivity to two different strips and border widths. This cannot
    # detect a different game tree, wrong legend or incorrect chart selection.
    sensitivity = []
    for settings in [(1, .54, .70), (4, .74, .91)]:
        alt = read_grid(img, xs, ys, *settings)
        sensitivity.append(sum(abs(np.array(v) - alt[h]).sum() * weight(h) / 2 for h, v in grid.items()))
    print(f"{path.stem:9}", " ".join(f"{v * 100:6.2f}" for v in rates),
          "   TV (pp)", " ".join(f"{v * 100:.2f}" for v in sensitivity))
    return grid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Local PNG/JPEG crops named UTG, UTG-BTN, etc.")
    parser.add_argument("output", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--url", required=True)
    args = parser.parse_args()
    if not args.url.startswith("https://") or not 0 < len(args.name) < 100:
        parser.error("Provide a source name and an HTTPS URL")
    charts = [p for p in sorted(args.directory.iterdir()) if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}]
    if not charts or len({p.stem for p in charts}) != len(charts):
        parser.error("Provide one cropped image per spot")
    print("100bb      fold   call  raise")
    spots = {p.stem: measure(p) for p in charts}
    source = dict(name=args.name, url=args.url, stack=100, rake=.05, cap=4, estimated=True)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(dict(source=source, spots=spots), output, ensure_ascii=False)


if __name__ == "__main__":
    main()
