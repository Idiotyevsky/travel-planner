import math
import os
import subprocess
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
PROMO_DIR = Path(__file__).resolve().parent
CAPTURES_DIR = PROMO_DIR / "captures"
OUTPUT_VIDEO = PROMO_DIR / "shitu-soulway-promo.mp4"

W, H = 1920, 1080
FPS = 30
DURATION = 45.0
TOTAL_FRAMES = int(DURATION * FPS)
TRANSITION_SEC = 0.65

# Editorial palette matching 拾途 · Soulway
IVORY = (250, 247, 241)
NAVY = (23, 61, 92)
INK = (45, 58, 71)
MUTED = (122, 134, 146)
TERRACOTTA = (201, 106, 68)
TERRACOTTA_SOFT = (224, 152, 118)
RULE_COLOR = (222, 213, 200)

# Pure serif font paths (Windows system fonts — never Microsoft YaHei / SimHei)
CN_SERIF_CANDIDATES = [
    r"C:\Windows\Fonts\NotoSerifSC-VF.ttf",
    r"C:\Windows\Fonts\STSONG.TTF",
    r"C:\Windows\Fonts\simsun.ttc",
]
EN_SERIF_CANDIDATES = [
    r"C:\Windows\Fonts\georgia.ttf",
    r"C:\Windows\Fonts\times.ttf",
]
EN_SERIF_BOLD_CANDIDATES = [
    r"C:\Windows\Fonts\georgiab.ttf",
    r"C:\Windows\Fonts\georgia.ttf",
]


def pick_font(candidates, size):
    for p in candidates:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def find_ffmpeg():
    # 1. Self-contained promo/tools/ffmpeg.exe
    bundled = PROMO_DIR / "tools" / "ffmpeg.exe"
    if bundled.exists() and bundled.stat().st_size > 10_000_000:
        return str(bundled)
    # 2. imageio-ffmpeg bundled binary
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.exists(exe):
            return exe
    except Exception:
        pass
    # 3. System PATH
    return "ffmpeg"


def ease_out_cubic(t):
    t = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - t) ** 3


def ease_in_out_sine(t):
    t = max(0.0, min(1.0, t))
    return 0.5 - 0.5 * math.cos(math.pi * t)


def make_warm_background():
    """Create the warm ivory Mediterranean editorial paper canvas with subtle sunlight blooms."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx = xx / W
    ny = yy / H

    r = np.full((H, W), IVORY[0], dtype=np.float32)
    g = np.full((H, W), IVORY[1], dtype=np.float32)
    b = np.full((H, W), IVORY[2], dtype=np.float32)

    # Top-right warm terracotta sun bloom
    d1 = np.sqrt(((nx - 0.84) * 1.25) ** 2 + ((ny - 0.14) * 1.1) ** 2)
    bloom1 = np.clip(1.0 - d1 / 0.72, 0.0, 1.0) ** 2.2
    r += bloom1 * (-2.0)
    g += bloom1 * (-13.0)
    b += bloom1 * (-22.0)

    # Bottom-left gentle Mediterranean sea mist
    d2 = np.sqrt(((nx - 0.14) * 1.1) ** 2 + ((ny - 0.88) * 1.1) ** 2)
    bloom2 = np.clip(1.0 - d2 / 0.75, 0.0, 1.0) ** 2.4
    r += bloom2 * (-16.0)
    g += bloom2 * (-6.0)
    b += bloom2 * (4.0)

    # Very subtle vignette toward corners for cinematic focus
    dv = np.sqrt((nx - 0.5) ** 2 + (ny - 0.5) ** 2)
    vig = np.clip((dv - 0.36) / 0.45, 0.0, 1.0) ** 2.0
    r -= vig * 8.0
    g -= vig * 8.0
    b -= vig * 9.0

    arr = np.stack([r, g, b], axis=-1)
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGB")


def draw_tracked_text(draw, xy, text, font, fill, tracking=4, anchor="center"):
    """Draw text with custom letter-spacing (tracking) for refined editorial typography."""
    widths = []
    for ch in text:
        bbox = draw.textbbox((0, 0), ch, font=font)
        widths.append(bbox[2] - bbox[0])
    total_w = sum(widths) + tracking * max(0, len(text) - 1)
    x, y = xy
    if anchor == "center":
        cx = x - total_w / 2.0
    elif anchor == "right":
        cx = x - total_w
    else:
        cx = x
    for ch, cw in zip(text, widths):
        draw.text((cx, y), ch, font=font, fill=fill)
        cx += cw + tracking


def make_rounded_mask(w, h, radius):
    scale = 2
    mask = Image.new("L", (w * scale, h * scale), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, w * scale - 1, h * scale - 1], radius=radius * scale, fill=255)
    return mask.resize((w, h), Image.Resampling.LANCZOS)


def make_card_shadow(frame_w, frame_h, radius=20):
    pad = 72
    sw, sh = frame_w + pad * 2, frame_h + pad * 2
    shadow = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    d = ImageDraw.Draw(shadow)
    # Deep ambient shadow
    d.rounded_rectangle(
        [pad + 2, pad + 22, pad + frame_w - 2, pad + frame_h + 22],
        radius=radius,
        fill=(18, 38, 58, 36),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=28))
    # Closer contact shadow
    contact = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    dc = ImageDraw.Draw(contact)
    dc.rounded_rectangle(
        [pad, pad + 6, pad + frame_w, pad + frame_h + 6],
        radius=radius,
        fill=(18, 38, 58, 22),
    )
    contact = contact.filter(ImageFilter.GaussianBlur(radius=10))
    shadow = Image.alpha_composite(shadow, contact)
    return shadow, pad


def build_title_card_renderer(bg_base, emblem_img, is_outro=False):
    font_cn_big = pick_font(CN_SERIF_CANDIDATES, 82)
    font_cn_sub = pick_font(CN_SERIF_CANDIDATES, 32)
    font_cn_foot = pick_font(CN_SERIF_CANDIDATES, 21)
    font_en_brand = pick_font(EN_SERIF_CANDIDATES, 20)

    emblem_base_w = 132
    emblem_base_h = int(emblem_img.height * (emblem_base_w / emblem_img.width))

    # Pre-render seamless full-canvas radial sunlight halo (zero bounding-box clipping!)
    halo_full = Image.new("RGBA", (800, 800), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo_full)
    hd.ellipse([260, 260, 540, 540], fill=(238, 166, 120, 56))
    halo_full = halo_full.filter(ImageFilter.GaussianBlur(radius=84))
    halo_base_alpha = halo_full.split()[3]

    def render(local_t, seg_dur):
        frame = bg_base.copy().convert("RGBA")

        # Soft terracotta halo breathing behind the emblem
        p_halo = ease_out_cubic(local_t / 1.1)
        if p_halo > 0.01:
            h_img = halo_full.copy()
            h_img.putalpha(halo_base_alpha.point(lambda v: int(v * p_halo)))
            frame.alpha_composite(h_img, (W // 2 - 400, 336 - 400))

        # Emblem gentle scale & fade in
        p_emblem = ease_out_cubic(local_t / 1.0)
        scale = 0.92 + 0.08 * p_emblem
        ew = max(1, int(emblem_base_w * scale))
        eh = max(1, int(emblem_base_h * scale))
        emb = emblem_img.resize((ew, eh), Image.Resampling.LANCZOS)
        if p_emblem < 1.0:
            a = emb.split()[3].point(lambda v: int(v * p_emblem))
            emb.putalpha(a)
        ex = (W - ew) // 2
        ey = int(260 - (1.0 - p_emblem) * 14)
        frame.alpha_composite(emb, (ex, ey))

        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        # Brand title 「拾途」
        p_title = ease_out_cubic((local_t - 0.35) / 0.95)
        if p_title > 0.01:
            ty = int(454 + (1.0 - p_title) * 14)
            draw_tracked_text(
                draw,
                (W // 2, ty),
                "拾途",
                font_cn_big,
                (*NAVY, int(255 * p_title)),
                tracking=18,
                anchor="center",
            )

        # Hairline terracotta divider growing from center
        p_rule = ease_out_cubic((local_t - 0.65) / 0.85)
        if p_rule > 0.01:
            half = int(42 * p_rule)
            ry = 574
            draw.line([(W // 2 - half, ry), (W // 2 + half, ry)], fill=(*TERRACOTTA, int(215 * p_rule)), width=2)

        # English wordmark SOULWAY
        p_en = ease_out_cubic((local_t - 0.85) / 0.85)
        if p_en > 0.01:
            ey2 = int(596 + (1.0 - p_en) * 10)
            draw_tracked_text(
                draw,
                (W // 2, ey2),
                "SOULWAY",
                font_en_brand,
                (*TERRACOTTA, int(235 * p_en)),
                tracking=12,
                anchor="center",
            )

        # Poetic tagline
        p_tag = ease_out_cubic((local_t - 1.25) / 1.05)
        if p_tag > 0.01:
            tag_text = "愿每一段出发，都值得回味" if is_outro else "从一个念头，到一段好旅程"
            tag_y = int(662 + (1.0 - p_tag) * 12)
            draw_tracked_text(
                draw,
                (W // 2, tag_y),
                tag_text,
                font_cn_sub,
                (*INK, int(235 * p_tag)),
                tracking=6,
                anchor="center",
            )

        if is_outro:
            p_foot = ease_out_cubic((local_t - 1.75) / 0.9)
            if p_foot > 0.01:
                draw_tracked_text(
                    draw,
                    (W // 2, 742),
                    "本地优先的 AI 慢旅行规划伙伴",
                    font_cn_foot,
                    (*MUTED, int(205 * p_foot)),
                    tracking=4,
                    anchor="center",
                )

        frame = Image.alpha_composite(frame, overlay).convert("RGB")

        # Gentle fade to ivory on final 0.85s of outro
        if is_outro and local_t > seg_dur - 0.85:
            fade = ease_in_out_sine((local_t - (seg_dur - 0.85)) / 0.85)
            frame = Image.blend(frame, bg_base, fade)

        return frame

    return render


def build_showcase_renderer(bg_base, capture_path, index_str, total_str, kicker, title, zoom_start=1.0, zoom_end=1.045, pan_y_start=0.0, pan_y_end=0.045):
    src = Image.open(capture_path).convert("RGB")
    src_w, src_h = src.size

    # Showcase card dimensions: 1408 x 880 (exact 16:10 aspect ratio matching 1440x900 capture!)
    card_w, card_h = 1360, 850
    card_x = (W - card_w) // 2
    card_y = 186
    radius = 18

    mask = make_rounded_mask(card_w, card_h, radius)
    shadow_img, shadow_pad = make_card_shadow(card_w, card_h, radius=radius)

    # Pre-render static chrome: top whisper header + subtle frame border
    font_brand_cn = pick_font(CN_SERIF_CANDIDATES, 22)
    font_brand_en = pick_font(EN_SERIF_CANDIDATES, 14)
    font_kicker = pick_font(EN_SERIF_BOLD_CANDIDATES, 14)
    font_title = pick_font(CN_SERIF_CANDIDATES, 40)
    font_page = pick_font(EN_SERIF_CANDIDATES, 15)

    # Static canvas with shadow already composited at base Y (we can shift gently on entry!)
    chrome_bg = bg_base.copy().convert("RGBA")
    cd = ImageDraw.Draw(chrome_bg)
    # Top-left quiet brand mark
    cd.text((76, 46), "拾途", font=font_brand_cn, fill=(*NAVY, 210))
    cd.text((130, 52), "·  SOULWAY", font=font_brand_en, fill=(*MUTED, 195))
    # Top-right chapter counter
    draw_tracked_text(cd, (W - 76, 52), f"{index_str} / {total_str}", font_page, (*MUTED, 195), tracking=3, anchor="right")
    chrome_bg_rgb = chrome_bg.convert("RGB")

    # Pre-render rim highlight overlay for the card
    rim = Image.new("RGBA", (card_w, card_h), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim)
    rd.rounded_rectangle([0, 0, card_w - 1, card_h - 1], radius=radius, outline=(255, 252, 246, 210), width=2)
    rd.rounded_rectangle([1, 1, card_w - 2, card_h - 2], radius=radius - 1, outline=(23, 61, 92, 26), width=1)

    def render(local_t, seg_dur):
        # Smooth continuous Ken Burns motion across the entire segment
        progress = max(0.0, min(1.0, local_t / max(0.001, seg_dur)))
        motion_p = ease_in_out_sine(progress)

        zoom = zoom_start + (zoom_end - zoom_start) * motion_p
        crop_w = src_w / zoom
        crop_h = src_h / zoom
        cx = (src_w - crop_w) * 0.5
        max_cy = max(0.0, src_h - crop_h)
        cy = max_cy * (pan_y_start + (pan_y_end - pan_y_start) * motion_p)
        # Keep within bounds
        cy = max(0.0, min(max_cy, cy))

        cropped = src.crop((cx, cy, cx + crop_w, cy + crop_h)).resize((card_w, card_h), Image.Resampling.BICUBIC)

        # Gentle vertical entrance slide
        p_in = ease_out_cubic(local_t / 0.85)
        dy_card = int((1.0 - p_in) * 24)
        dy_text = int((1.0 - ease_out_cubic((local_t - 0.08) / 0.75)) * 14)
        text_alpha = ease_out_cubic((local_t - 0.08) / 0.72)

        frame = chrome_bg_rgb.copy().convert("RGBA")
        # Composite soft drop shadow
        frame.alpha_composite(shadow_img, (card_x - shadow_pad, card_y + dy_card - shadow_pad))

        # Composite rounded UI card
        card_rgba = cropped.convert("RGBA")
        card_rgba.putalpha(mask)
        card_rgba = Image.alpha_composite(card_rgba, rim)
        frame.alpha_composite(card_rgba, (card_x, card_y + dy_card))

        # Editorial kicker + serif headline above card
        if text_alpha > 0.01:
            txt = Image.new("RGBA", (W, 180), (0, 0, 0, 0))
            td = ImageDraw.Draw(txt)
            draw_tracked_text(
                td,
                (W // 2, 54 + dy_text),
                kicker,
                font_kicker,
                (*TERRACOTTA, int(230 * text_alpha)),
                tracking=5,
                anchor="center",
            )
            draw_tracked_text(
                td,
                (W // 2, 92 + dy_text),
                title,
                font_title,
                (*NAVY, int(248 * text_alpha)),
                tracking=4,
                anchor="center",
            )
            frame.alpha_composite(txt, (0, 0))

        return frame.convert("RGB")

    return render


def resolve_capture(preferred, fallback=None):
    p = CAPTURES_DIR / preferred
    if p.exists():
        return p
    if fallback:
        f = CAPTURES_DIR / fallback
        if f.exists():
            return f
    raise FileNotFoundError(f"Missing capture: {p}")


def main():
    if len(sys.argv) < 2:
        print("Usage: python promo/render_video.py <bgm_audio_path> [audio_start_sec]", file=sys.stderr)
        sys.exit(1)

    bgm_path = Path(sys.argv[1]).resolve()
    audio_start = float(sys.argv[2]) if len(sys.argv) >= 3 else 0.0
    if not bgm_path.exists():
        raise FileNotFoundError(f"Audio file not found: {bgm_path}")

    ffmpeg_bin = find_ffmpeg()
    print(f"[render] Using ffmpeg: {ffmpeg_bin}")
    print(f"[render] Using BGM: {bgm_path} (start={audio_start}s, duration={DURATION}s)")

    bg_base = make_warm_background()
    emblem_img = Image.open(resolve_capture("brand-emblem.png")).convert("RGBA")

    # Timeline synchronized to the uploaded guitar+accordion+vocal track (00:00–00:45):
    # 00.0–04.8s : Acoustic guitar intro -> Arch of Dawn brand opening
    # 04.8–10.8s : Accordion melody enters -> Home page reveal
    # 10.8–17.5s : Gentle transition into Verse 1 -> Counseling Room proposals
    # 17.5–24.5s : Verse 1 storytelling -> Daily Itinerary & Route
    # 24.5–30.8s : Verse 1 continues -> Print-ready Travel Booklet
    # 30.8–36.8s : Nostalgic lift -> China Footprints Atlas
    # 36.8–41.0s : Gentle wrap -> 5 Editorial Voice Presets
    # 41.0–45.0s : Verse 1 resolves -> Closing Lockup & smooth fade-out
    segments = [
        {
            "start": 0.0,
            "end": 4.8,
            "render": build_title_card_renderer(bg_base, emblem_img, is_outro=False),
        },
        {
            "start": 4.8,
            "end": 10.8,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("01-home.png"),
                "01",
                "06",
                "SERENE DEPARTURE",
                "把心动的想法，安放成从容的出发",
                zoom_start=1.00,
                zoom_end=1.045,
                pan_y_start=0.0,
                pan_y_end=0.18,
            ),
        },
        {
            "start": 10.8,
            "end": 17.5,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("02b-counsel-proposals.png", "02-counsel-cover.png"),
                "02",
                "06",
                "COUNSELING ROOM",
                "还没想好去哪？先在心旅室聊聊",
                zoom_start=1.01,
                zoom_end=1.05,
                pan_y_start=0.0,
                pan_y_end=0.35,
            ),
        },
        {
            "start": 17.5,
            "end": 24.5,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("05-plan.png"),
                "03",
                "06",
                "DAILY ITINERARY",
                "天气、动线、餐宿与预算，一页读懂",
                zoom_start=1.01,
                zoom_end=1.055,
                pan_y_start=0.0,
                pan_y_end=0.45,
            ),
        },
        {
            "start": 24.5,
            "end": 30.8,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("06-booklet.png", "05b-plan-timeline.png"),
                "04",
                "06",
                "PRINT-READY BOOKLET",
                "一键导出便携折页，装进口袋就出发",
                zoom_start=1.00,
                zoom_end=1.045,
                pan_y_start=0.05,
                pan_y_end=0.25,
            ),
        },
        {
            "start": 30.8,
            "end": 36.8,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("04-footprints.png"),
                "05",
                "06",
                "CHINA FOOTPRINTS ATLAS",
                "点亮走过的山海，成为下一站的灵感",
                zoom_start=1.00,
                zoom_end=1.05,
                pan_y_start=0.1,
                pan_y_end=0.2,
            ),
        },
        {
            "start": 36.8,
            "end": 41.0,
            "render": build_showcase_renderer(
                bg_base,
                resolve_capture("07-settings-voice.png"),
                "06",
                "06",
                "EDITORIAL VOICE",
                "五种润色文风，让攻略写得更像你",
                zoom_start=1.00,
                zoom_end=1.04,
                pan_y_start=0.0,
                pan_y_end=0.22,
            ),
        },
        {
            "start": 41.0,
            "end": DURATION,
            "render": build_title_card_renderer(bg_base, emblem_img, is_outro=True),
        },
    ]

    # Audio filter: gentle 0.6s fade-in, smooth 2.8s fade-out at the end, loudness normalized nicely
    fade_out_start = max(0.0, DURATION - 2.8)
    audio_filter = f"afade=t=in:st=0:d=0.6,afade=t=out:st={fade_out_start:.2f}:d=2.8,volume=0.92"

    cmd = [
        ffmpeg_bin,
        "-y",
        "-f", "rawvideo",
        "-vcodec", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{W}x{H}",
        "-r", str(FPS),
        "-i", "-",
        "-ss", f"{audio_start:.2f}",
        "-t", f"{DURATION:.2f}",
        "-i", str(bgm_path),
        "-filter:a", audio_filter,
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "17",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",
        "-shortest",
        str(OUTPUT_VIDEO),
    ]

    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None

    try:
        for i in range(TOTAL_FRAMES):
            t = i / FPS

            # Locate current segment
            seg_idx = len(segments) - 1
            for idx, seg in enumerate(segments):
                if t < seg["end"]:
                    seg_idx = idx
                    break

            seg = segments[seg_idx]
            local_t = t - seg["start"]
            seg_dur = seg["end"] - seg["start"]
            frame = seg["render"](local_t, seg_dur)

            # Smooth cosine cross-dissolve across boundaries
            if seg_idx > 0 and local_t < TRANSITION_SEC:
                prev = segments[seg_idx - 1]
                prev_dur = prev["end"] - prev["start"]
                # Evaluate previous segment slightly past its end cleanly
                prev_frame = prev["render"](prev_dur + local_t * 0.15, prev_dur)
                alpha = ease_in_out_sine(local_t / TRANSITION_SEC)
                frame = Image.blend(prev_frame, frame, alpha)

            # Ultra-thin terracotta editorial progress hairline during showcase scenes (01..06)
            if 4.8 <= t <= 41.0:
                p_bar = (t - 4.8) / (41.0 - 4.8)
                bar_w = int(W * max(0.0, min(1.0, p_bar)))
                if bar_w > 0:
                    d = ImageDraw.Draw(frame)
                    d.rectangle([0, H - 4, W, H], fill=(235, 228, 217))
                    d.rectangle([0, H - 4, bar_w, H], fill=TERRACOTTA)

            proc.stdin.write(frame.tobytes())
            if (i + 1) % 150 == 0 or i + 1 == TOTAL_FRAMES:
                print(f"[render] Rendered {i + 1}/{TOTAL_FRAMES} frames ({(i + 1) / TOTAL_FRAMES * 100:.0f}%)", flush=True)
    finally:
        proc.stdin.close()

    stderr_bytes = proc.stderr.read() if proc.stderr else b""
    rc = proc.wait()
    if rc != 0:
        print(stderr_bytes.decode("utf-8", errors="replace"), file=sys.stderr)
        raise RuntimeError(f"ffmpeg exited with code {rc}")

    size_mb = OUTPUT_VIDEO.stat().st_size / (1024 * 1024)
    print(f"[render] Done! Output: {OUTPUT_VIDEO} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
