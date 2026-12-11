#!/usr/bin/env python3
"""vidkit: 把几张配图（SVG 或 PNG）和每个场景一句字幕合成一段短视频。

  python3 vidkit.py video.json -o video [--gif]

产出：
  video/video.mp4        H.264，字幕烧进画面
  video/video.srt        同样的字幕，给要另挂字幕的平台
  video/storyboard.png   分镜表，每个场景一格
  video/video.gif        加 --gif 时才有：800 px 宽、15 fps，给不能放视频的地方

需要 Pillow 和 ffmpeg。SVG 先用 check.py 里的渲染器转 PNG。规则见 references/video.md。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from figkit import TOKENS  # noqa: E402

# 每种风格的场景时长、总时长、转场秒数（推断，见 video.md 第 2 节）
STYLE_VIDEO = {
    "claude": {"scene": (4, 6), "total": (15, 30), "transition": 0.4},
    "openai": {"scene": (4, 8), "total": (20, 45), "transition": 0.3},
    "cursor": {"scene": (3, 5), "total": (5, 15), "transition": 0.0},
    "devin": {"scene": (4, 8), "total": (20, 45), "transition": 0.3},
}
# 字幕上限（Netflix 简体中文字幕规范，见 video.md 第 3 节）
SUB_LINE_CHARS, SUB_LINES, SUB_CPS, SUB_MIN_S, SUB_MAX_S = 16, 2, 9, 5 / 6, 7

FONT_FILES = [
    "/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc", r"C:\Windows\Fonts\msyh.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
]


def font_file():
    for f in FONT_FILES:
        if os.path.exists(f):
            return f
    if shutil.which("fc-match"):
        r = subprocess.run(["fc-match", "-f", "%{file}", ":lang=zh"], capture_output=True, text=True)
        if r.stdout and os.path.exists(r.stdout):
            return r.stdout
    return None


def wrap(text, n):
    """按字数折行；英文单词按 0.5 个字算，不在单词中间断开。"""
    lines, cur, w = [], "", 0.0
    for tok in _tokens(text):
        tw = sum(0.5 if ord(c) < 128 else 1 for c in tok)
        if w + tw > n and cur:
            lines.append(cur.strip())
            cur, w = "", 0.0
        cur += tok
        w += tw
    if cur.strip():
        lines.append(cur.strip())
    return lines


def _tokens(text):
    out, buf = [], ""
    for c in text:
        if ord(c) < 128 and not c.isspace():
            buf += c
            continue
        if buf:
            out.append(buf)
            buf = ""
        out.append(c)
    if buf:
        out.append(buf)
    return out


def caption_width(text):
    return sum(0.5 if ord(c) < 128 else 1 for c in text if not c.isspace())


def load_scene_image(path, tmpdir, i):
    if path.lower().endswith(".svg"):
        import check
        png = os.path.join(tmpdir, f"scene-{i}.png")
        if not check.render(path, png, scale=2):
            sys.exit(f"渲染失败：{path}。先装一个渲染器（见 render-check.md），或直接给 PNG。")
        return png
    return path


def compose(img_path, caption, tok, size, font_path):
    from PIL import Image, ImageDraw, ImageFont
    W, H = size
    canvas = Image.new("RGB", (W, H), tok["bg"])
    band = int(H * 0.2) if caption else int(H * 0.06)
    pad = int(min(W, H) * 0.05)
    fig = Image.open(img_path).convert("RGBA")
    under = Image.new("RGBA", fig.size, tok["bg"])
    fig = Image.alpha_composite(under, fig).convert("RGB")   # 透明处铺底色，否则会出黑边
    box_w, box_h = W - 2 * pad, H - band - pad
    r = min(box_w / fig.width, box_h / fig.height)
    fig = fig.resize((max(1, int(fig.width * r)), max(1, int(fig.height * r))), Image.LANCZOS)
    canvas.paste(fig, ((W - fig.width) // 2, pad + (box_h - fig.height) // 2))
    if caption:
        d = ImageDraw.Draw(canvas)
        fs = int(H * 0.045)
        font = ImageFont.truetype(font_path, fs) if font_path else ImageFont.load_default()
        lines = wrap(caption, SUB_LINE_CHARS)[:SUB_LINES]
        y = H - band + (band - len(lines) * fs * 1.35) / 2
        for ln in lines:
            tw = d.textlength(ln, font=font)
            d.text(((W - tw) / 2, y), ln, fill=tok["text"], font=font)
            y += fs * 1.35
    return canvas


def srt_time(t):
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


def build(spec_path, out, gif=False):
    spec = json.load(open(spec_path, encoding="utf-8"))
    base = os.path.dirname(os.path.abspath(spec_path))
    style = spec.get("style", "claude")
    tok = TOKENS[style]
    size = tuple(spec.get("size", [1280, 720]))
    fps = int(spec.get("fps", 30))
    trans = float(spec.get("transition", STYLE_VIDEO.get(style, {}).get("transition", 0.3)))
    if not shutil.which("ffmpeg"):
        sys.exit("没有 ffmpeg：按 video.md 第 4 节交付分镜表，告诉用户视频没有合成。")
    os.makedirs(out, exist_ok=True)
    font_path = font_file()
    tmp = os.path.join(out, ".frames")
    os.makedirs(tmp, exist_ok=True)
    frames = []
    for i, sc in enumerate(spec["scenes"], 1):
        p = load_scene_image(os.path.join(base, sc["fig"]), tmp, i)
        frames.append(compose(p, sc.get("caption", ""), tok, size, font_path))
    # 原始帧直接写进 ffmpeg 的标准输入，不落盘
    mp4 = os.path.join(out, "video.mp4")
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "-",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    from PIL import Image
    nt = int(round(trans * fps))
    srt, t = [], 0.0
    for i, (sc, im) in enumerate(zip(spec["scenes"], frames)):
        n = int(round(float(sc["seconds"]) * fps))
        hold = n - (nt if i + 1 < len(frames) else 0)
        raw = im.tobytes()
        for _ in range(max(hold, 0)):
            proc.stdin.write(raw)
        if i + 1 < len(frames) and nt:
            nxt = frames[i + 1]
            for k in range(1, nt + 1):
                proc.stdin.write(Image.blend(im, nxt, k / (nt + 1)).tobytes())
        if sc.get("caption"):
            srt.append((t, t + float(sc["seconds"]), sc["caption"]))
        t += float(sc["seconds"])
    proc.stdin.close()
    if proc.wait() != 0:
        sys.exit("ffmpeg 合成失败")
    with open(os.path.join(out, "video.srt"), "w", encoding="utf-8") as f:
        for k, (a, b, c) in enumerate(srt, 1):
            f.write(f"{k}\n{srt_time(a)} --> {srt_time(b)}\n" + "\n".join(wrap(c, SUB_LINE_CHARS)) + "\n\n")
    sheet = storyboard(frames, [s["seconds"] for s in spec["scenes"]], tok, font_path)
    sheet.save(os.path.join(out, "storyboard.png"))
    shutil.rmtree(tmp, ignore_errors=True)
    if gif:
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", mp4, "-vf",
                        "fps=15,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse",
                        os.path.join(out, "video.gif")], check=True)
    print(f"写出 {mp4}（{t:.1f} 秒，{len(frames)} 个场景）、video.srt、storyboard.png" + ("、video.gif" if gif else ""))


def storyboard(frames, seconds, tok, font_path, cols=3):
    from PIL import Image, ImageDraw, ImageFont
    tw = 400
    th = int(tw * frames[0].height / frames[0].width)
    lab = 28
    rows = (len(frames) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * (tw + 16) + 16, rows * (th + lab + 16) + 16), "#ffffff")
    d = ImageDraw.Draw(sheet)
    font = ImageFont.truetype(font_path, 16) if font_path else ImageFont.load_default()
    for i, im in enumerate(frames):
        x = 16 + (i % cols) * (tw + 16)
        y = 16 + (i // cols) * (th + lab + 16)
        sheet.paste(im.resize((tw, th)), (x, y + lab))
        d.text((x, y + 4), f"场景 {i + 1} · {seconds[i]} 秒", fill=tok["text2"], font=font)
    return sheet


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec")
    ap.add_argument("-o", "--out", default="video")
    ap.add_argument("--gif", action="store_true", help="另出一份 GIF")
    a = ap.parse_args()
    build(a.spec, a.out, a.gif)


if __name__ == "__main__":
    main()
