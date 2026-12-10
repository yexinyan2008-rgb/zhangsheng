import base64
import io
import json
import re
import wave
from pathlib import Path


def split(uri, cuts):
    clips = []
    with wave.open(io.BytesIO(base64.b64decode(uri.split(",", 1)[1])), "rb") as wav:
        params = wav.getparams()
        boundaries = [0, *(round(t * params.framerate) for t in cuts), params.nframes]
        for start, end in zip(boundaries, boundaries[1:]):
            data = wav.readframes(end - start)
            out = io.BytesIO()
            with wave.open(out, "wb") as piece:
                piece.setparams(params)
                piece.writeframes(data)
            clips.append(["data:audio/wav;base64," + base64.b64encode(out.getvalue()).decode(),
                          round(1000 * (end - start) / params.framerate)])
    return clips


for filename in ("安心学堂/wechat.html", "微信教程-双语版-第一课更新.html"):
    path = Path("outputs") / filename
    html = path.read_text()
    key = re.search(r'const WELCOME_TEXT = "([^"]+)";', html)[1]
    tracks = {}
    for lang, var, cuts in (
        ("mandarin", "var VOICE", (2.65, 7.30)),
        ("taigi", "const TAIGI_VOICE", (3.45, 7.70)),
    ):
        match = re.search(re.escape(var) + r" = (\{.*?\});", html, re.S)
        tracks[lang] = split(json.loads(match[1])[key], cuts)
    old = html[html.index("let wEpoch = 0;"):html.index("setupTeachingLanguage();", html.index("let wEpoch = 0;"))]
    new = "const WELCOME_LINES = " + json.dumps(tracks) + ";\n" + Path("work/welcome-sequences.js").read_text()
    html = html.replace(old, new + "\n")
    html = re.sub(r"function armWelcomeDeadline\(\) \{.*?\n\}\n", "", html, flags=re.S)
    path.write_text(html)
