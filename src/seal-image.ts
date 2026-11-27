import {readImageFile} from './image-client.ts';

function paperColor(rgba: Uint8ClampedArray, w: number, h: number) {
  const counts = Array.from({length: 3}, () => new Uint32Array(256));
  let total = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y >= 4 && y < h - 4 && x >= 4 && x < w - 4) continue;
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) counts[c][rgba[i + c]]++;
      total++;
    }
  }
  return counts.map(channel => {
    let n = 0, lower = -1;
    for (let c = 0; c < 256; c++) {
      n += channel[c];
      if (lower < 0 && n > Math.floor((total - 1) / 2)) lower = c;
      if (n > Math.floor(total / 2)) return (lower + c) / 2;
    }
    return 255;
  });
}

export function removeWhiteBackground(rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) return rgba;

  const paper = paperColor(rgba, w, h);
  const alpha = new Float64Array(w * h);
  for (let i = 0; i < alpha.length; i++) {
    let a = 0;
    for (let c = 0; c < 3; c++) {
      const value = rgba[i * 4 + c], background = paper[c];
      const d = value < background ? (background - value) / background
        : value > background ? (value - background) / (255 - background) : 0;
      a = Math.max(a, d);
    }
    alpha[i] = a;
  }

  function nearInk(x: number, y: number) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx * dx + dy * dy > 4 || x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue;
        if (alpha[(y + dy) * w + x + dx] >= 0.10) return true;
      }
    }
    return false;
  }

  const result = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i];
    if (!a || (a < 0.03 && !nearInk(i % w, Math.floor(i / w)))) continue;
    for (let c = 0; c < 3; c++) result[i * 4 + c] = Math.round((rgba[i * 4 + c] - paper[c] * (1 - a)) / a);
    result[i * 4 + 3] = Math.round(a * 255);
  }
  return result;
}

export async function processSealFile(file: File): Promise<string> {
  const image = new Image();
  image.src = await readImageFile(file);
  try { await image.decode(); }
  catch { throw new Error('图片打不开，请重新选择'); }

  const canvas = document.createElement('canvas');
  const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法处理图片，请重新选择');
  ctx.drawImage(image, 0, 0);
  const pixels = removeWhiteBackground(ctx.getImageData(0, 0, w, h).data, w, h);
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!pixels[(y * w + x) * 4 + 3]) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('图片里没有可用的印章，请重新选择');

  const width = right - left + 1, height = bottom - top + 1;
  const cropped = document.createElement('canvas');
  cropped.width = width; cropped.height = height;
  const crop = cropped.getContext('2d');
  if (!crop) throw new Error('无法处理图片，请重新选择');
  crop.putImageData(new ImageData(new Uint8ClampedArray(pixels), w, h), -left, -top);
  const scale = 1000 / Math.max(width, height);
  if (scale >= 1) return cropped.toDataURL('image/png');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cropped, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}
