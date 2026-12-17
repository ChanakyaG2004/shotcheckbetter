"""Reproducible geometric application icon, drawn at double resolution for clean edges."""
from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent.parent
image = Image.new('RGBA', (2048, 2048), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((104, 104, 1944, 1944), radius=420, fill='#294d3e')
# Viewfinder corners and a check mark.
for points in (
    [(540, 850), (540, 550), (840, 550)],
    [(1208, 550), (1508, 550), (1508, 850)],
    [(540, 1200), (540, 1498), (840, 1498)],
    [(1208, 1498), (1508, 1498), (1508, 1200)],
):
    draw.line(points, fill='#e9eee7', width=85, joint='curve')
draw.line([(750, 1000), (945, 1195), (1320, 810)], fill='#bdd69e', width=110, joint='curve')
image = image.resize((1024, 1024), Image.Resampling.LANCZOS)
image.save(root / 'apps/desktop/assets/icon.png')
image.save(root / 'apps/desktop/assets/icon.icns')
