import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';

const template = await readFile(new URL('local-standing.png', import.meta.url));
const sourceMarker = Buffer.from('ZhangshengSource\0local-standing');
const paletteOffset = template.indexOf('PLTE');
const paletteLength = template.readUInt32BE(paletteOffset - 4);
const paletteEnd = paletteOffset + 4 + paletteLength;
const firstClothingColor = 224;

export function makeLocalStanding(id, color) {
  const image = Buffer.from(template);
  const seed = Buffer.from(id, 'hex');
  // Vary the outfit for each job even when the local color sampler is unavailable.
  const base = color ?? [
    58 + seed[0] % 126, 58 + seed[1] % 126, 58 + seed[2] % 126,
  ];
  for (let shade = 0; shade < 32; shade++) {
    const offset = paletteOffset + 4 + (firstClothingColor + shade) * 3;
    for (let channel = 0; channel < 3; channel++) {
      const adjustment = seed[channel + 3] % 23 - 11;
      const brightness = .50 + shade * .032;
      image[offset + channel] = Math.max(0, Math.min(255,
        Math.round((base[channel] + adjustment) * brightness)));
    }
  }
  image.writeUInt32BE(crc32(image.subarray(paletteOffset, paletteEnd)), paletteEnd);
  return image;
}

export const isLocalStanding = image => image.includes(sourceMarker);
