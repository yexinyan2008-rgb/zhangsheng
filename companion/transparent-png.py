import sys
from collections import deque
from statistics import median

from PIL import Image, ImageChops, ImageFilter, ImageOps

if sys.argv[1:] == ["--check"]:
    sys.exit(0)

Image.MAX_IMAGE_PIXELS = 8_500_000
mode = sys.argv[1] if len(sys.argv) > 1 else "jump"
with Image.open(sys.stdin.buffer) as source:
    if mode == "clothing-color":
        # Sample only the central lower half, without retaining image data or facial detail.
        photo = ImageOps.exif_transpose(source).convert("RGB")
        width, height = photo.size
        sample = photo.crop((width * .32, height * .52, width * .68, height * .83))
        if not all(sample.size):
            sys.exit("Photo is too small to sample")
        sample.thumbnail((32, 32))
        indexed = sample.quantize(colors=6)
        _, color = max(indexed.getcolors())
        palette = indexed.getpalette()
        print(*palette[color * 3:color * 3 + 3])
        sys.exit()
    sprite = source.convert("RGBA")
if mode == "standing":
    if sprite.width != 2 * sprite.height or sprite.width % 4:
        sys.exit("Expected a normalized jump strip")
    standing = sprite.crop((0, 0, sprite.width // 4, sprite.height))
    bounds = standing.getchannel("A").getbbox()
    if not bounds:
        sys.exit("Missing the standing pose")
    standing = standing.crop(bounds)
    standing.thumbnail((640, 640))
    standing.save(sys.stdout.buffer, format="PNG")
    sys.exit()

if mode == "single":
    columns, rows = 1, 1
elif mode == "pose" and sprite.width == sprite.height:
    columns, rows = 1, 1
elif mode == "jump" and sprite.width == sprite.height:
    columns, rows = 2, 2
elif mode == "jump" and sprite.width == 2 * sprite.height:
    columns, rows = 4, 1
else:
    sys.exit("Unexpected pose layout")

for index in range(rows * columns):
    column, row = index % columns, index // columns
    box = (column * sprite.width // columns, row * sprite.height // rows,
           (column + 1) * sprite.width // columns, (row + 1) * sprite.height // rows)
    cell = sprite.crop(box)
    width, height = cell.size
    edge = [(x, y) for x in range(0, width, 4) for y in (0, height - 1)]
    edge += [(x, y) for x in (0, width - 1) for y in range(0, height, 4)]
    red_bg, green_bg, blue_bg, alpha_bg = (
        median(channel) for channel in zip(*(cell.getpixel(point) for point in edge))
    )
    if alpha_bg > 0:
        pixels = []
        get_pixels = getattr(cell, "get_flattened_data", cell.getdata)
        for red, green, blue, alpha in get_pixels():
            distance = max(abs(red - red_bg), abs(green - green_bg), abs(blue - blue_bg))
            opacity = min(1, max(0, (distance - 28) / 16))
            pixels.append((red, green, blue, round(alpha * opacity)))
        cell.putdata(pixels)

    sprite.paste(cell, box)
    if mode == "single":
        alpha = cell.getchannel("A")
        if alpha.histogram()[0] < width * height * .12 or not alpha.getbbox():
            sys.exit("Could not isolate every pose on a transparent background")


if mode == "single":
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

    size = max(sprite.size)
    standing = ImageOps.pad(sprite, (size, size), color=(0, 0, 0, 0))
    standing.save(sys.stdout.buffer, format="PNG")
    sys.exit()


def cuts(alpha, count):
    pitch = alpha.width / count
    positions = [0]
    for index in range(1, count):
        center = round(index * pitch)
        spread = round(pitch * .3)
        candidates = sorted(range(center - spread, center + spread + 1),
                            key=lambda x: abs(x - center))
        cut = next((x for x in candidates
                    if alpha.crop((x - 1, 0, x + 2, alpha.height)).getbbox() is None), None)
        if cut is None:
            sys.exit("Missing a transparent gap between poses")
        positions.append(cut)
    return [*positions, alpha.width]


mask = sprite.getchannel("A").point(lambda value: 255 if value >= 96 else 0)
row_cuts = cuts(mask.transpose(Image.Transpose.TRANSPOSE), rows)
frames = []
silhouettes = []
for top, bottom in zip(row_cuts, row_cuts[1:]):
    row_mask = mask.crop((0, top, sprite.width, bottom))
    column_cuts = cuts(row_mask, columns)
    for left, right in zip(column_cuts, column_cuts[1:]):
        cell = sprite.crop((left, top, right, bottom))
        cell_mask = row_mask.crop((left, 0, right, bottom - top))
        width, height = cell.size
        bounds = cell_mask.getbbox()
        if not bounds or cell.getchannel("A").histogram()[0] < width * height * .12:
            sys.exit("Could not isolate every pose on a transparent background")
        x0, y0, x1, y1 = bounds
        if (x0 == 0 or y0 == 0 or x1 == width or y1 == height
                or x1 - x0 < width * .12 or y1 - y0 < height * .3
                or cell_mask.histogram()[255] < width * height * .02):
            sys.exit("Each pose must be a complete character inside its cell")

        # Compare silhouettes independently of their position and size in the source.
        shape = ImageOps.pad(cell_mask.crop(bounds), (48, 64), method=Image.Resampling.NEAREST)
        if silhouettes and sum(ImageChops.difference(silhouettes[-1], shape).histogram()[1:]) < 56:
            sys.exit("Consecutive frames need distinct poses")
        silhouettes.append(shape)
        frames.append(cell)

if mode == "pose":
    frames[0].save(sys.stdout.buffer, format="PNG")
    sys.exit()

# Pack both source arrangements into the horizontal format used by the browser.
pitch = max(max(frame.width, (frame.height + 1) // 2) for frame in frames) + 8
output = Image.new("RGBA", (4 * pitch, 2 * pitch))
for index, frame in enumerate(frames):
    x = index * pitch + (pitch - frame.width) // 2
    y = (output.height - frame.height) // 2
    output.paste(frame, (x, y))
output.save(sys.stdout.buffer, format="PNG")
