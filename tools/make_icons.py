"""Generate Pellet80's launcher icons (legacy and round PNGs, the adaptive icon's foreground VectorDrawable), the SVG
and 512 px icons in assets/icons, the Fastlane store icon, and the banner that stands for the app on a TV's home screen.
Run: python tools/make_icons.py

Original geometric design (108x108 adaptive-icon canvas, 66 dp safe zone):
  - Deep black arcade cabinet background (#000000)
  - Neon arcade-maze blue (#2121ff with subtle #47b8ff inner highlight) L-corridor walls
  - Warm arcade-peach dots (#ffb8ae) leading into a glowing yellow power pellet (#ffff00)
    in the corner intersection (a pure glowing circle — zero copyrighted characters or logos).

Pure Python (no PIL): supersampled anti-aliased PNGs + Android VectorDrawable + SVG.
"""
import math, os, struct, zlib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
RES = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')

BLACK = (0, 0, 0)
BLUE = (33, 33, 255)      # #2121ff classic arcade maze blue
CYAN = (71, 184, 255)     # #47b8ff subtle inner neon highlight
PEACH = (255, 184, 174)   # #ffb8ae classic arcade pellet dot
YELLOW = (255, 255, 0)    # #ffff00 power pellet


def in_rounded_rect(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_circle(x, y, cx, cy, r):
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def dist_to_l_rail(x, y, a, b, corner_r):
    """Distance from (x, y) to the rounded L-rail: (a, b) -> (a, a+r) -> arc -> (a+r, a) -> (b, a)."""
    # Vertical segment: x = a, y in [a + corner_r, b]
    vy = min(max(y, a + corner_r), b)
    dv = math.hypot(x - a, y - vy)
    # Horizontal segment: y = a, x in [a + corner_r, b]
    hx = min(max(x, a + corner_r), b)
    dh = math.hypot(x - hx, y - a)
    # Corner quarter-circle centered at (a + corner_r, a + corner_r) in top-left quadrant
    cx, cy = a + corner_r, a + corner_r
    if x <= cx and y <= cy:
        dc = abs(math.hypot(x - cx, y - cy) - corner_r)
    else:
        dc = min(dv, dh)
    return min(dv, dh, dc)


def sample_fg(u, v):
    """Return (r, g, b, alpha) in 108x108 icon coordinates matching VECTOR / SVG L-rail maze corridor."""
    # 1. Glowing yellow power pellet in the corridor corner (40.5, 40.5)
    if in_circle(u, v, 40.5, 40.5, 7.6):
        return YELLOW + (1.0,)

    # 2. Warm peach regular pellets marching right and down along the maze corridor
    for px, py in ((57.5, 40.5), (71.5, 40.5), (40.5, 57.5), (40.5, 71.5)):
        if in_circle(u, v, px, py, 3.2):
            return PEACH + (1.0,)

    # 3. Outer & inner neon-blue L-rail maze walls with bright cyan center highlight
    d_out = dist_to_l_rail(u, v, 26.0, 78.0, 9.0)
    d_in = dist_to_l_rail(u, v, 55.0, 80.0, 6.0)
    if d_out <= 0.65 or d_in <= 0.6:
        return CYAN + (1.0,)
    if d_out <= 2.25 or d_in <= 2.1:
        return BLUE + (1.0,)

    # 4. Soft yellow glow around the power pellet
    d2 = (u - 40.5) ** 2 + (v - 40.5) ** 2
    if d2 < 12.2 ** 2:
        t = max(0.0, 1.0 - math.sqrt(d2) / 12.2)
        return YELLOW + (0.28 * t * t,)

    return (0, 0, 0, 0.0)


def render(size, to_units, bg_shape):
    rows, n = [], 6
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            # Fast 5-point probe before full n x n supersampling
            probes = []
            for ox, oy in ((0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (0.5, 0.5)):
                u, v = to_units(x + ox), to_units(y + oy)
                fg = sample_fg(u, v)
                bg = 1.0 if bg_shape(u, v) else 0.0
                probes.append((fg, bg))
            if all(p == probes[0] for p in probes):
                samples = [probes[0]]
            else:
                samples = []
                for i in range(n):
                    for j in range(n):
                        u, v = to_units(x + (i + 0.5) / n), to_units(y + (j + 0.5) / n)
                        fg = sample_fg(u, v)
                        bg = 1.0 if bg_shape(u, v) else 0.0
                        samples.append((fg, bg))
            inv = 1.0 / len(samples)
            for (fr, fg_c, fb, fa), bg in samples:
                oa = fa + bg * (1.0 - fa)
                a_acc += oa
                r_acc += fr * fa + BLACK[0] * bg * (1.0 - fa)
                g_acc += fg_c * fa + BLACK[1] * bg * (1.0 - fa)
                b_acc += fb * fa + BLACK[2] * bg * (1.0 - fa)
            a = a_acc * inv
            if a > 1e-6:
                px = (
                    min(255, round(r_acc * inv / a)),
                    min(255, round(g_acc * inv / a)),
                    min(255, round(b_acc * inv / a)),
                    min(255, round(255 * a)),
                )
            else:
                px = (0, 0, 0, 0)
            row += bytes(px)
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows, height=None):
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(
            b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', size, height or size, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b''.join(rows), 9))
            + chunk(b'IEND', b'')
        )


def legacy(size, round_mask):
    pad = size / 24
    to_units = lambda p: 18 + (p - pad) * 72 / (size - 2 * pad)
    if round_mask:
        shape = lambda u, v: (u - 54) ** 2 + (v - 54) ** 2 <= 36 * 36
    else:
        shape = lambda u, v: in_rounded_rect(u, v, 18, 18, 90, 90, 9)
    return render(size, to_units, shape)


LETTERS = {
    'P': ('111111.', '11...11', '11...11', '11...11', '111111.', '11.....', '11.....'),
    'E': ('1111111', '11.....', '11.....', '111111.', '11.....', '11.....', '1111111'),
    'L': ('11.....', '11.....', '11.....', '11.....', '11.....', '11.....', '1111111'),
    'T': ('111111.', '..11...', '..11...', '..11...', '..11...', '..11...', '..11...'),
    '8': ('.11111.', '11...11', '11...11', '.11111.', '11...11', '11...11', '.11111.'),
    '0': ('..111..', '.1..11.', '11...11', '11...11', '11...11', '.11..1.', '..111..'),
}


def tv_banner():
    """The 320x180 banner: the icon's maze corner over the name, on black."""
    w, h, art, cell, name = 320, 180, 104, 4, 'PELLET80'
    rows = [bytearray([0]) + bytearray(BLACK + (255,)) * w for _ in range(h)]
    left = (w - art) // 2
    corner = render(art, lambda p: 18 + p * 72 / art, lambda u, v: True)
    for y, row in enumerate(corner):
        rows[14 + y][1 + 4 * left:1 + 4 * (left + art)] = row[1:]
    x0, y0 = (w - (8 * len(name) - 1) * cell) // 2, 134
    for i, ch in enumerate(name):
        for r, line in enumerate(LETTERS[ch]):
            for c, on in enumerate(line):
                if on == '1':
                    x = x0 + (8 * i + c) * cell
                    for y in range(y0 + r * cell, y0 + (r + 1) * cell):
                        rows[y][1 + 4 * x:1 + 4 * (x + cell)] = bytes(YELLOW + (255,)) * cell
    return w, h, [bytes(r) for r in rows]


VECTOR = '''<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by tools/make_icons.py. Original Pellet80 neon arcade-maze corridor + glowing power pellet icon. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Outer neon-blue maze corner wall (top + left + right-top/bottom-left stubs) -->
    <path
        android:pathData="M26,78 L26,35 Q26,26 35,26 L78,26"
        android:strokeColor="#2121FF"
        android:strokeWidth="4.4"
        android:strokeLineCap="round"
        android:fillColor="#00000000" />
    <path
        android:pathData="M26,78 L26,35 Q26,26 35,26 L78,26"
        android:strokeColor="#47B8FF"
        android:strokeWidth="1.2"
        android:strokeLineCap="round"
        android:fillColor="#00000000" />
    <!-- Inner neon-blue maze corner block (bottom-right) -->
    <path
        android:pathData="M55,80 L55,61 Q55,55 61,55 L80,55"
        android:strokeColor="#2121FF"
        android:strokeWidth="4.2"
        android:strokeLineCap="round"
        android:fillColor="#00000000" />
    <path
        android:pathData="M55,80 L55,61 Q55,55 61,55 L80,55"
        android:strokeColor="#47B8FF"
        android:strokeWidth="1.1"
        android:strokeLineCap="round"
        android:fillColor="#00000000" />
    <!-- Glowing yellow power pellet at corridor corner (40.5, 40.5) -->
    <path
        android:fillColor="#FFFF00"
        android:pathData="M40.5,32.9 A7.6,7.6 0,1 1,40.49 32.9 Z" />
    <!-- Warm arcade-peach regular pellets -->
    <path
        android:fillColor="#FFB8AE"
        android:pathData="M57.5,37.3 A3.2,3.2 0,1 1,57.49 37.3 Z M71.5,37.3 A3.2,3.2 0,1 1,71.49 37.3 Z M40.5,54.3 A3.2,3.2 0,1 1,40.49 54.3 Z M40.5,68.3 A3.2,3.2 0,1 1,40.49 68.3 Z" />
</vector>
'''

SVG = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="512" height="512">
  <rect width="108" height="108" rx="22" fill="#000000"/>
  <path d="M22,82 L22,33 Q22,22 33,22 L82,22" fill="none" stroke="#2121FF" stroke-width="5.2" stroke-linecap="round"/>
  <path d="M22,82 L22,33 Q22,22 33,22 L82,22" fill="none" stroke="#47B8FF" stroke-width="1.3" stroke-linecap="round"/>
  <path d="M55,84 L55,62 Q55,55 62,55 L84,55" fill="none" stroke="#2121FF" stroke-width="4.8" stroke-linecap="round"/>
  <path d="M55,84 L55,62 Q55,55 62,55 L84,55" fill="none" stroke="#47B8FF" stroke-width="1.2" stroke-linecap="round"/>
  <circle cx="39" cy="39" r="12.5" fill="#FFFF00" opacity="0.22"/>
  <circle cx="39" cy="39" r="8.2" fill="#FFFF00"/>
  <circle cx="58" cy="39" r="3.4" fill="#FFB8AE"/>
  <circle cx="74" cy="39" r="3.4" fill="#FFB8AE"/>
  <circle cx="39" cy="58" r="3.4" fill="#FFB8AE"/>
  <circle cx="39" cy="74" r="3.4" fill="#FFB8AE"/>
</svg>
'''

if __name__ == '__main__':
    with open(os.path.join(RES, 'drawable', 'ic_launcher_foreground.xml'), 'w', newline='\n') as f:
        f.write(VECTOR)
    for d, s in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
        folder = os.path.join(RES, 'mipmap-' + d)
        os.makedirs(folder, exist_ok=True)
        write_png(os.path.join(folder, 'ic_launcher.png'), s, legacy(s, False))
        write_png(os.path.join(folder, 'ic_launcher_round.png'), s, legacy(s, True))
    icons_dir = os.path.join(ROOT, 'assets', 'icons')
    os.makedirs(icons_dir, exist_ok=True)
    with open(os.path.join(icons_dir, 'pellet80-icon.svg'), 'w', newline='\n') as f:
        f.write(SVG)
    icon512 = render(512, lambda p: 16 + p * 76 / 512, lambda u, v: in_rounded_rect(u, v, 16, 16, 92, 92, 14))
    write_png(os.path.join(icons_dir, 'pellet80-icon-512.png'), 512, icon512)
    fastlane_img = os.path.join(ROOT, 'fastlane', 'metadata', 'android', 'en-US', 'images')
    os.makedirs(fastlane_img, exist_ok=True)
    write_png(os.path.join(fastlane_img, 'icon.png'), 512, icon512)
    folder = os.path.join(RES, 'drawable-xhdpi')
    os.makedirs(folder, exist_ok=True)
    w, h, rows = tv_banner()
    write_png(os.path.join(folder, 'tv_banner.png'), w, rows, h)
    print('Pellet80 icons (including 512x512 Fastlane icon) written')
