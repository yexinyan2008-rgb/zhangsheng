import sys
from statistics import median
from collections import deque
from PIL import Image, ImageChops, ImageFilter

single = sys.argv[1:] == ["single"]
Image.MAX_IMAGE_PIXELS = 8_500_000
with Image.open(sys.stdin.buffer) as source:
    if not single and source.width != 2 * source.height:
        sys.exit("Expected a sprite sheet")
    sprite = source.convert("RGBA")

columns, rows = (1, 1) if single else (4, 1)
for index in range(columns * rows):
    column, row = index % columns, index // columns
    box = (column * sprite.width // columns, row * sprite.height // rows,
           (column + 1) * sprite.width // columns, (row + 1) * sprite.height // rows)
    cell = sprite.crop(box)
    width, height = cell.size
    edge = [(a, b) for a in range(0, width, 4) for b in (0, height - 1)]
    edge += [(a, b) for a in (0, width - 1) for b in range(0, height, 4)]
    background = tuple(median(channel) for channel in zip(*(cell.getpixel(point) for point in edge)))
    red_bg, green_bg, blue_bg, alpha_bg = background
    pixels = []
    for red, green, blue, alpha in cell.get_flattened_data():
        distance = max(abs(red-red_bg), abs(green-green_bg), abs(blue-blue_bg))
        opacity = min(1, max(0, (distance - 28) / 16)) if alpha_bg > 0 else 1
        pixels.append((red, green, blue, round(alpha * opacity)))
    cell.putdata(pixels)
    sprite.paste(cell, box)
    cell = cell.getchannel("A")
    counts = cell.histogram()
    if counts[0] < width * height * .12 or not cell.getbbox():
        sys.exit("Could not isolate every pose on a transparent background")

if single:
    # Isolate the main silhouette so chroma-key speckles do not influence framing.
    width, height = sprite.size
    alpha = sprite.getchannel("A")
    opaque = bytearray(alpha.point(lambda value: 1 if value >= 96 else 0).tobytes())
    largest = []
    for start, pixel in enumerate(opaque):
        if not pixel:
            continue
        pending = deque([start])
        opaque[start] = 0
        component = []
        while pending:
            index = pending.popleft()
            component.append(index)
            x, y = index % width, index // width
            for neighbor in (
                index - 1 if x else -1,
                index + 1 if x < width - 1 else -1,
                index - width if y else -1,
                index + width if y < height - 1 else -1,
            ):
                if neighbor >= 0 and opaque[neighbor]:
                    opaque[neighbor] = 0
                    pending.append(neighbor)
        if len(component) > len(largest):
            largest = component
    if len(largest) < width * height * .02:
        sys.exit("No full character silhouette found")
    mask = bytearray(width * height)
    for index in largest:
        mask[index] = 255
    border = Image.frombytes("L", (width, height), bytes(mask)).filter(ImageFilter.MaxFilter(5))
    sprite.putalpha(ImageChops.multiply(alpha, border))

alpha = sprite.getchannel("A").point(lambda value: 255 if value > 36 else 0)
pitch = sprite.width / 4
for index in range(1, columns):
    center = round(index * pitch)
    spread = round(pitch * .35)
    if not any(alpha.crop((x - 1, 0, x + 2, sprite.height)).getbbox() is None
               for x in range(center - spread, center + spread + 1)):
        sys.exit("Missing a transparent gap between poses")

sprite.save(sys.stdout.buffer, format="PNG")
