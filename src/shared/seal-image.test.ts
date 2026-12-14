import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import sharp from 'sharp';
import {removeWhiteBackground} from './seal-image.ts';

const pixel = (image: Uint8ClampedArray, w: number, x: number, y: number) =>
  [...image.slice((y * w + x) * 4, (y * w + x + 1) * 4)];

for (const [file, paper] of [
  ['white.jpg', [255, 255, 255]], ['gray.png', [224, 224, 224]], ['yellow.png', [240, 230, 210]],
] as const) {
  test(`color-to-alpha keeps red tones and reconstructs the original on ${file}`, async () => {
    const source = readFileSync(new URL(`../../specs/008-electronic-seal/fixtures/${file}`, import.meta.url));
    const {data, info: {width: w, height: h}} = await sharp(source).ensureAlpha().raw().toBuffer({resolveWithObject: true});
    const rgba = new Uint8ClampedArray(data);
    const output = removeWhiteBackground(rgba, w, h);
    assert.equal(pixel(output, w, 2, 2)[3], 0, 'paper');
    const core = pixel(output, w, 31, 22);
    assert.ok(core[3] >= (file === 'white.jpg' ? 250 : 255) && core[0] > core[1] && core[0] > core[2], 'saturated ink');
    const edge = pixel(output, w, 31, 14);
    assert.ok(edge[3] > 0 && edge[3] < 255 && edge[0] > edge[1] && edge[0] > edge[2], 'pale edge');
    const pale = pixel(output, w, 30, 30);
    assert.ok(pale[3] > 0 && pale[3] < 255, 'light ink in the interior');
    if (file === 'yellow.png') assert.deepEqual(pixel(output, w, 23, 32), [255, 200, 180, 255]);
    for (let i = 0; i < data.length; i += 4) {
      const alpha = output[i + 3] / 255;
      if (!alpha && file === 'white.jpg') continue; // JPEG ringing outside the stamp can be removed as noise.
      for (let c = 0; c < 3; c++)
        assert.ok(Math.abs(output[i + c] * alpha + paper[c] * (1 - alpha) - data[i + c]) <= 3, `${i / 4} channel ${c}`);
    }
  });
}

test('a transparent PNG keeps its original subtle red edge and alpha', async () => {
  const source = readFileSync(new URL('../../specs/008-electronic-seal/fixtures/transparent.png', import.meta.url));
  const {data, info: {width: w, height: h}} = await sharp(source).raw().toBuffer({resolveWithObject: true});
  const rgba = new Uint8ClampedArray(data);
  const output = removeWhiteBackground(rgba, w, h);
  assert.deepEqual(pixel(output, w, 31, 14), [255, 245, 245, 96]);
  assert.deepEqual(output, rgba);
});

test('isolated pale noise disappears while a pale red edge two pixels from ink stays', () => {
  const w = 16, rgba = new Uint8ClampedArray(w * w * 4).fill(255);
  const at = (x: number, y: number) => (y * w + x) * 4;
  rgba.set([255, 100, 100, 255], at(8, 8));
  rgba.set([255, 248, 248, 255], at(10, 8));
  rgba.set([249, 249, 249, 255], at(3, 12));
  const output = removeWhiteBackground(rgba, w, w);
  assert.deepEqual(pixel(output, w, 10, 8), [255, 0, 0, 7]);
  assert.equal(pixel(output, w, 11, 8)[3], 0, 'adjacent pure white');
  assert.equal(pixel(output, w, 3, 12)[3], 0, 'isolated gray');
});

test('noise and ink thresholds include exact 0.03 and 0.10 values', () => {
  const w = 16, rgba = new Uint8ClampedArray(w * w * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([200, 200, 200, 255], i);
  const at = (x: number, y: number) => (y * w + x) * 4;
  rgba.set([200, 194, 194, 255], at(5, 5));
  rgba.set([200, 180, 180, 255], at(8, 10));
  rgba.set([200, 195, 195, 255], at(10, 10));
  const output = removeWhiteBackground(rgba, w, w);
  assert.equal(pixel(output, w, 5, 5)[3], 8, 'exactly 0.03 is not discarded');
  assert.equal(pixel(output, w, 10, 10)[3], 6, '0.10 qualifies as nearby ink');
});
