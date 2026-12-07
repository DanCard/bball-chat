#!/usr/bin/env python3
import sys
import os
import json
import subprocess
import re
from datetime import datetime
from PIL import Image, ImageDraw, ImageFont, ImageChops

CACHE_DIR = os.path.expanduser("~/.cache/bball-chat")
CONFIG_DIR = os.path.expanduser("~/.config/bball-chat")
STATUS_FILE = os.path.join(CACHE_DIR, "status.json")
CONFIG_FILE = os.path.join(CONFIG_DIR, "config.json")

OUTPUT_MAIN = os.path.join(CACHE_DIR, "widget.png")
OUTPUT_MTV = os.path.join(CACHE_DIR, "widget_mtv.png")
OUTPUT_MOFFETT = os.path.join(CACHE_DIR, "widget_moffett.png")
LOG_FILE = os.path.join(CACHE_DIR, "bball.log")
MAX_LOG_BYTES = 512 * 1024

DEFAULT_FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONT_PATH = DEFAULT_FONT_PATH

# Distinguishable colors
COLOR_MTV = "#00D2FF"      # Vibrant bright cyan/blue
COLOR_MOFFETT = "#FFA500"  # Warm amber/orange
COLOR_STALE = "#888888"    # Dimmed grey when cached data is stale (> 30 min old)
COLOR_AUTH_ERROR = "#FF3030"  # Red "L": Google login is broken
STALE_DIM_SECONDS = 30 * 60


def log_event(level, message, log_file=None):
    """Append a structured log line to ~/.cache/bball-chat/bball.log."""
    target = log_file or LOG_FILE
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        if os.path.exists(target) and os.path.getsize(target) >= MAX_LOG_BYTES:
            os.replace(target, f"{target}.1")
        ts = datetime.now().astimezone().isoformat(timespec="milliseconds")
        with open(target, "a", encoding="utf-8") as f:
            f.write(f"{ts} [{level}] [render] {message}\n")
    except Exception:
        pass

def get_font_path(config=None):
    if config:
        custom_path = config.get("font_path")
        if custom_path and os.path.exists(custom_path):
            return custom_path
        weight = str(config.get("font_weight", "")).lower()
        if weight == "bold":
            p = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
            if os.path.exists(p):
                return p
        elif weight in ("extralight", "light"):
            p = "/usr/share/fonts/truetype/dejavu/DejaVuSans-ExtraLight.ttf"
            if os.path.exists(p):
                return p
        elif weight == "condensed":
            p = "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed.ttf"
            if os.path.exists(p):
                return p
    if os.path.exists(DEFAULT_FONT_PATH):
        return DEFAULT_FONT_PATH
    return "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

def draw_single_num(num_str, color, panel_w=32, panel_h=38, font_size=None, font_path=None):
    img = Image.new("RGBA", (panel_w, panel_h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    if font_size is None:
        if len(num_str) <= 1:
            font_size = 42
        elif num_str == "11":
            font_size = 31
        else:
            font_size = 26
    fpath = font_path or get_font_path()
    font = ImageFont.truetype(fpath, font_size)
    bbox = font.getbbox(num_str)
    w = bbox[2] - bbox[0]
    h = bbox[3] - bbox[1]
    x = (panel_w - w) // 2 - bbox[0]
    y = (panel_h - h) // 2 - bbox[1]
    draw.text((x, y), num_str, font=font, fill=color)
    return img

def draw_stacked(top_str, top_color, bot_str, bot_color, panel_w=32, panel_h=72, font_size=None, font_path=None):
    img = Image.new("RGBA", (panel_w, panel_h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    cell_h = panel_h // 2
    fpath = font_path or get_font_path()

    def resolve_size(s):
        if font_size is not None:
            return font_size
        if len(s) <= 1:
            return 42
        if s == "11":
            return 31
        return 26

    top_size = resolve_size(top_str)
    bot_size = resolve_size(bot_str)

    # Top number centered in top half
    font_top = ImageFont.truetype(fpath, top_size)
    b1 = font_top.getbbox(top_str)
    w1 = b1[2] - b1[0]
    h1 = b1[3] - b1[1]
    x1 = (panel_w - w1) // 2 - b1[0]
    y1 = (cell_h - h1) // 2 - b1[1]
    draw.text((x1, y1), top_str, font=font_top, fill=top_color)

    # Bottom number centered in bottom half
    font_bot = ImageFont.truetype(fpath, bot_size)
    b2 = font_bot.getbbox(bot_str)
    w2 = b2[2] - b2[0]
    h2 = b2[3] - b2[1]
    x2 = (panel_w - w2) // 2 - b2[0]
    y2 = cell_h + (cell_h - h2) // 2 - b2[1]
    draw.text((x2, y2), bot_str, font=font_bot, fill=bot_color)
    return img

def save_atomic(img, out_path):
    tmp = f"{out_path}.tmp"
    img.save(tmp, "PNG")
    os.replace(tmp, out_path)

def refresh_panel():
    """Trigger an immediate refresh of the genmon panel plugin via DBus."""
    plugin_id = "19"
    try:
        out = subprocess.check_output(
            ["xfconf-query", "-c", "xfce4-panel", "-p", "/plugins", "-lv"],
            text=True, stderr=subprocess.DEVNULL, timeout=1
        )
        for line in out.splitlines():
            m = re.search(r"/plugins/plugin-(\d+)/command\s+.*bball-genmon", line)
            if m:
                plugin_id = m.group(1)
                break
    except Exception:
        pass

    try:
        res = subprocess.run(
            [
                "gdbus", "call", "--session", "--dest", "org.xfce.Panel",
                "--object-path", "/org/xfce/Panel",
                "--method", "org.xfce.Panel.PluginEvent",
                f"genmon-{plugin_id}", "refresh", "<true>"
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            timeout=1
        )
        if res.returncode != 0:
            log_event("WARN", f"gdbus refresh genmon-{plugin_id} failed rc={res.returncode} err={res.stderr.strip()}")
    except Exception as exc:
        log_event("WARN", f"gdbus refresh genmon-{plugin_id} raised: {exc}")

def make_basketball(panel_w=32, panel_h=34):
    noto_font_path = "/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf"
    if os.path.exists(noto_font_path):
        try:
            # Native strike size for NotoColorEmoji bitmap font is 109
            font = ImageFont.truetype(noto_font_path, 109)
            img = Image.new("RGBA", (140, 140), (0, 0, 0, 0))
            draw = ImageDraw.Draw(img)
            draw.text((0, 0), "🏀", font=font, embedded_color=True)
            bbox = img.getbbox()
            if bbox:
                cropped = img.crop(bbox)
                target_size = min(panel_w - 4, panel_h - 4)
                cropped.thumbnail((target_size, target_size), Image.Resampling.LANCZOS)
                final = Image.new("RGBA", (panel_w, panel_h), (0, 0, 0, 0))
                x = (panel_w - cropped.width) // 2
                y = (panel_h - cropped.height) // 2
                final.paste(cropped, (x, y), cropped)
                return final
        except Exception:
            pass

    scale = 4
    sw = panel_w * scale
    sh = panel_h * scale
    pad_x = 2 * scale
    d = sw - 2 * pad_x
    cx = sw / 2
    cy = sh / 2
    r = d / 2

    ball_color = (255, 130, 0, 255)  # #FF8200
    line_color = (28, 28, 28, 255)
    line_w = int(2.4 * scale)

    # Base ball image
    ball = Image.new('RGBA', (sw, sh), (0, 0, 0, 0))
    b_draw = ImageDraw.Draw(ball)
    b_draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=ball_color)

    # Details layer
    details = Image.new('RGBA', (sw, sh), (0, 0, 0, 0))
    d_draw = ImageDraw.Draw(details)

    # Vertical seam
    d_draw.line([(cx, cy - r), (cx, cy + r)], fill=line_color, width=line_w)

    # Horizontal seam
    d_draw.line([(cx - r, cy), (cx + r, cy)], fill=line_color, width=line_w)

    # Left and right arc seams
    seam_offset = 0.48
    R = r * 1.3
    X = R + r * seam_offset
    d_draw.arc([cx - X - R, cy - R, cx - X + R, cy + R], start=-60, end=60, fill=line_color, width=line_w)
    d_draw.arc([cx + X - R, cy - R, cx + X + R, cy + R], start=180-60, end=180+60, fill=line_color, width=line_w)

    # Clip details to ball circle by masking with circle
    mask = Image.new('L', (sw, sh), 0)
    m_draw = ImageDraw.Draw(mask)
    m_draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    
    # Apply mask to details alpha
    d_r, d_g, d_b, d_a = details.split()
    d_a = ImageChops.multiply(d_a, mask)
    details.putalpha(d_a)

    # Composite details onto ball
    res = Image.alpha_composite(ball, details)

    # Outer border outline
    r_draw = ImageDraw.Draw(res)
    r_draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=line_color, width=line_w)

    return res.resize((panel_w, panel_h), Image.Resampling.LANCZOS)

def is_game_expired(call, now=None):
    """True if the call's info should no longer be shown.

    The expiry time is computed by the JS poller (lib/game_time.js) and stored
    as `expires_at` in status.json, so all date/time rules live in one place.
    A call without a valid `expires_at` is treated as expired.
    """
    if not call or not isinstance(call, dict):
        return True
    expires_str = call.get('expires_at')
    if not expires_str:
        return True
    try:
        expires_at = datetime.fromisoformat(expires_str.replace('Z', '+00:00'))
    except (TypeError, ValueError):
        return True
    if now is None:
        now = datetime.now().astimezone()
    elif now.tzinfo is None:
        now = now.astimezone()
    return now > expires_at

def has_auth_error(status):
    """True if the poller could not log in to Google for any space."""
    spaces = (status or {}).get("spaces") or {}
    return any(isinstance(s, dict) and s.get("auth_error") for s in spaces.values())

def is_space_stale_dim(space, status, now=None):
    """True if a space is serving cached data from a failed poll older than STALE_DIM_SECONDS."""
    if not isinstance(space, dict):
        return False
    if not (space.get("stale") or (space.get("error") and not space.get("auth_error"))):
        return False
    ts_str = space.get("last_success_at") or (status or {}).get("updated_at")
    if not ts_str:
        return True
    try:
        last_ok = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return True
    if now is None:
        now = datetime.now().astimezone()
    elif now.tzinfo is None:
        now = now.astimezone()
    return (now - last_ok).total_seconds() > STALE_DIM_SECONDS

def render():
    os.makedirs(CACHE_DIR, exist_ok=True)
    
    config = {}
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE) as f:
                config = json.load(f)
        except Exception as exc:
            log_event("WARN", f"failed to read config {CONFIG_FILE}: {exc}")

    if not os.path.exists(STATUS_FILE):
        log_event("WARN", f"status file missing at {STATUS_FILE}; skipping render to preserve any existing images")
        return

    try:
        with open(STATUS_FILE) as f:
            status = json.load(f)
    except Exception as exc:
        log_event("ERROR", f"failed to parse {STATUS_FILE}: {exc}; preserving existing images")
        return

    if not isinstance(status, dict) or not isinstance(status.get("spaces"), dict):
        log_event("ERROR", f"invalid status schema in {STATUS_FILE}; preserving existing images")
        return

    now = datetime.now().astimezone()
    spaces = status.get("spaces", {})
    mtv_space = spaces.get("mtv", {})
    moffett_space = spaces.get("moffett", {})
    mtv_call = mtv_space.get("active_call") or {}
    moffett_call = moffett_space.get("active_call") or {}

    mtv_count = str(mtv_call.get("basketball_count", "-"))
    moffett_count = str(moffett_call.get("basketball_count", "-"))

    mtv_past = is_game_expired(mtv_call, now)
    moffett_past = is_game_expired(moffett_call, now)

    mtv_dim = is_space_stale_dim(mtv_space, status, now)
    moffett_dim = is_space_stale_dim(moffett_space, status, now)
    mtv_color = COLOR_STALE if mtv_dim else COLOR_MTV
    moffett_color = COLOR_STALE if moffett_dim else COLOR_MOFFETT

    fpath = get_font_path(config)

    # Login broken: counts are unknown, so show a red "L" everywhere instead
    # of "-", which would look like a quiet day with no games.
    if has_auth_error(status):
        img_login = draw_single_num("L", COLOR_AUTH_ERROR, font_path=fpath)
        for out in (OUTPUT_MAIN, OUTPUT_MTV, OUTPUT_MOFFETT):
            save_atomic(img_login, out)
        log_event("WARN", "rendered auth_error=True (red L) -> widget.png")
        if "--no-refresh" not in sys.argv:
            refresh_panel()
        return

    # Ball icon for idle/past games
    img_ball = make_basketball(32, 34)

    # Always generate dedicated MTV image (or ball if expired)
    if mtv_past:
        save_atomic(img_ball, OUTPUT_MTV)
    else:
        img_mtv = draw_single_num(mtv_count, mtv_color, font_path=fpath)
        save_atomic(img_mtv, OUTPUT_MTV)

    # Always generate dedicated Moffett image (or ball if expired)
    if moffett_past:
        save_atomic(img_ball, OUTPUT_MOFFETT)
    else:
        img_moffett = draw_single_num(moffett_count, moffett_color, font_path=fpath)
        save_atomic(img_moffett, OUTPUT_MOFFETT)

    # Generate the main widget image based on active mode
    mode = config.get("mode", "all")
    pos_args = [a for a in sys.argv[1:] if a and not a.startswith("-")]
    if pos_args:
        mode = pos_args[0].lower()

    if mode == "moffett":
        if moffett_past:
            save_atomic(img_ball, OUTPUT_MAIN)
            main_kind = "idle_ball"
        else:
            save_atomic(img_moffett, OUTPUT_MAIN)
            main_kind = f"single({moffett_count})"
    elif mode == "mtv":
        if mtv_past:
            save_atomic(img_ball, OUTPUT_MAIN)
            main_kind = "idle_ball"
        else:
            save_atomic(img_mtv, OUTPUT_MAIN)
            main_kind = f"single({mtv_count})"
    else:  # "all"
        if mtv_past and moffett_past:
            save_atomic(img_ball, OUTPUT_MAIN)
            main_kind = "idle_ball"
        elif mtv_past and not moffett_past:
            img_stacked = draw_stacked("-", mtv_color, moffett_count, moffett_color, font_path=fpath)
            save_atomic(img_stacked, OUTPUT_MAIN)
            main_kind = f"stacked(-/{moffett_count})"
        elif not mtv_past and moffett_past:
            img_stacked = draw_stacked(mtv_count, mtv_color, "-", moffett_color, font_path=fpath)
            save_atomic(img_stacked, OUTPUT_MAIN)
            main_kind = f"stacked({mtv_count}/-)"
        else:
            img_stacked = draw_stacked(mtv_count, mtv_color, moffett_count, moffett_color, font_path=fpath)
            save_atomic(img_stacked, OUTPUT_MAIN)
            main_kind = f"stacked({mtv_count}/{moffett_count})"

    log_event(
        "INFO",
        f"rendered mode={mode} main={main_kind} mtv={mtv_count}(expired={mtv_past},stale={bool(mtv_space.get('stale'))},dim={mtv_dim}) "
        f"moffett={moffett_count}(expired={moffett_past},stale={bool(moffett_space.get('stale'))},dim={moffett_dim})"
    )

    if "--no-refresh" not in sys.argv:
        refresh_panel()

if __name__ == "__main__":
    render()
