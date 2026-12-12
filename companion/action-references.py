import io
import json
import sys

from PIL import Image

with Image.open(sys.stdin.buffer) as source:
    sheet = source.convert("RGBA")

def encode(image):
    import base64
    output = io.BytesIO()
    image.save(output, format="PNG")
    return base64.b64encode(output.getvalue()).decode("ascii")

if sys.argv[1] == "idle":
    if sheet.width == 2 * sheet.height:
        alpha = sheet.getchannel("A").point(lambda value: 255 if value > 36 else 0)
        pitch = sheet.width / 4
        expected = round(pitch)
        cut = next(
            (x for x in sorted(range(round(.65 * pitch), round(1.35 * pitch)),
                               key=lambda x: abs(x - expected))
             if alpha.crop((x - 1, 0, x + 2, sheet.height)).getbbox() is None),
            None,
        )
        if cut is None:
            sys.exit("No transparent gap after the standing frame")
        sheet = sheet.crop((0, 0, cut, sheet.height))
    sheet = sheet.crop(sheet.getbbox())
    sheet.thumbnail((640, 640))
    result = encode(sheet)
else:
    height = sheet.height // 5
    result = [encode(sheet.crop((0, row * height, sheet.width, (row + 1) * height)))
              for row in range(5)]
print(json.dumps(result))
