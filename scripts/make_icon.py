from PIL import Image, ImageDraw, ImageFilter
import os, math

OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'assets')
os.makedirs(OUT, exist_ok=True)
S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# Rounded square with diagonal gradient.
mask = Image.new('L', (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle((52, 52, S - 52, S - 52), radius=240, fill=255)
grad = Image.new('RGBA', (S, S))
gp = grad.load()
c1 = (142, 124, 255)
c2 = (78, 57, 214)
for y in range(S):
    for x in range(S):
        t = (x * 0.35 + y * 0.65) / S
        r = int(c1[0] * (1 - t) + c2[0] * t)
        g = int(c1[1] * (1 - t) + c2[1] * t)
        b = int(c1[2] * (1 - t) + c2[2] * t)
        gp[x, y] = (r, g, b, 255)
img.paste(grad, (0, 0), mask)

# Soft inner highlight at top.
hl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
hd = ImageDraw.Draw(hl)
hd.ellipse((-80, -520, S + 80, 480), fill=(255, 255, 255, 48))
hl = hl.filter(ImageFilter.GaussianBlur(70))
hl.putalpha(Image.composite(hl.getchannel('A'), Image.new('L', (S, S), 0), mask))
img = Image.alpha_composite(img, hl)
d = ImageDraw.Draw(img)

# Bold M glyph with a soft drop shadow.
white = (255, 255, 255, 255)
pts = [
    (288, 706), (288, 318), (392, 318), (512, 486), (632, 318), (736, 318),
    (736, 706), (634, 706), (634, 464), (512, 640), (390, 464), (390, 706),
]
shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(shadow)
sd.polygon([(x + 8, y + 18) for x, y in pts], fill=(36, 22, 120, 120))
shadow = shadow.filter(ImageFilter.GaussianBlur(18))
img = Image.alpha_composite(img, shadow)
d = ImageDraw.Draw(img)
d.polygon(pts, fill=white)

# Small online status dot.
d.ellipse((688, 682, 828, 822), fill=(45, 213, 164, 255), outline=(255, 255, 255, 245), width=18)

# Subtle outer shadow glow for presentation on dark backgrounds.
# Save a tightly squared transparent icon (no outer glow to keep ico clean).
for size in (16, 24, 32, 48, 64, 128, 256, 512):
    out = img.resize((size, size), Image.Resampling.LANCZOS)
    out.save(os.path.join(OUT, f'icon-{size}.png'))
    if size == 128:
        out.save(os.path.join(OUT, 'icon.png'))
    if size == 256:
        out.save(os.path.join(OUT, 'icon-256.png'))

# Windows .ico with multiple sizes.
img.resize((256, 256), Image.Resampling.LANCZOS).save(
    os.path.join(OUT, 'icon.ico'),
    format='ICO',
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print('icons written to', os.path.abspath(OUT))
