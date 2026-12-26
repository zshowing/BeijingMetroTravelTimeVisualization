import type { DualCombineMode, MetroStation, ProjectionMode } from '../types/metro';

export interface IsochroneLevelStyle {
  level: number;
  hex: string;
  rgb: [number, number, number];
  darkHex: string;
  darkRgb: [number, number, number];
  /** Fill alpha (0-255) on light canvas — highest at core, progressively softer outward */
  fillAlphaLight: number;
  /** Fill alpha (0-255) on dark canvas — highest at core, progressively softer outward */
  fillAlphaDark: number;
  /** Contour line opacity (0-1) on light canvas */
  contourAlphaLight: number;
  /** Contour line opacity (0-1) on dark canvas */
  contourAlphaDark: number;
  /** Base contour stroke width before zoom compensation */
  contourWidth: number;
  /** Network contrast multiplier (1.0 = full original contrast at core, fading outward per ring) */
  networkContrast: number;
}

// Cohesive cartographic ink-wash sequence: luminous cerulean core -> ocean teal -> misty steel slate.
// Band 0 (<=10m) preserves 100% full original contrast; each outward ring gently steps down in contrast.
export const ISOCHRONE_PALETTE: IsochroneLevelStyle[] = [
  {
    level: 10,
    hex: '#0284C7',
    rgb: [2, 132, 199],
    darkHex: '#38BDF8',
    darkRgb: [56, 189, 248],
    fillAlphaLight: 70,
    fillAlphaDark: 82,
    contourAlphaLight: 0.88,
    contourAlphaDark: 0.9,
    contourWidth: 1.95,
    networkContrast: 1.0,
  },
  {
    level: 20,
    hex: '#0891B2',
    rgb: [8, 145, 178],
    darkHex: '#22D3EE',
    darkRgb: [34, 211, 238],
    fillAlphaLight: 52,
    fillAlphaDark: 62,
    contourAlphaLight: 0.68,
    contourAlphaDark: 0.72,
    contourWidth: 1.55,
    networkContrast: 0.83,
  },
  {
    level: 30,
    hex: '#0D9488',
    rgb: [13, 148, 136],
    darkHex: '#2DD4BF',
    darkRgb: [45, 212, 191],
    fillAlphaLight: 38,
    fillAlphaDark: 46,
    contourAlphaLight: 0.52,
    contourAlphaDark: 0.56,
    contourWidth: 1.35,
    networkContrast: 0.67,
  },
  {
    level: 40,
    hex: '#22878A',
    rgb: [34, 135, 138],
    darkHex: '#4EC2B4',
    darkRgb: [78, 194, 180],
    fillAlphaLight: 28,
    fillAlphaDark: 34,
    contourAlphaLight: 0.38,
    contourAlphaDark: 0.42,
    contourWidth: 1.15,
    networkContrast: 0.53,
  },
  {
    level: 50,
    hex: '#3A7993',
    rgb: [58, 121, 147],
    darkHex: '#67A8C4',
    darkRgb: [103, 168, 196],
    fillAlphaLight: 20,
    fillAlphaDark: 25,
    contourAlphaLight: 0.28,
    contourAlphaDark: 0.31,
    contourWidth: 1.0,
    networkContrast: 0.42,
  },
  {
    level: 60,
    hex: '#4E6F90',
    rgb: [78, 111, 144],
    darkHex: '#7B9BBF',
    darkRgb: [123, 155, 191],
    fillAlphaLight: 14,
    fillAlphaDark: 18,
    contourAlphaLight: 0.22,
    contourAlphaDark: 0.25,
    contourWidth: 0.95,
    networkContrast: 0.33,
  },
  {
    level: 75,
    hex: '#5D708A',
    rgb: [93, 112, 138],
    darkHex: '#8C9FB8',
    darkRgb: [140, 159, 184],
    fillAlphaLight: 10,
    fillAlphaDark: 13,
    contourAlphaLight: 0.15,
    contourAlphaDark: 0.18,
    contourWidth: 0.8,
    networkContrast: 0.25,
  },
  {
    level: 90,
    hex: '#69788F',
    rgb: [105, 120, 143],
    darkHex: '#98A6BA',
    darkRgb: [152, 166, 186],
    fillAlphaLight: 7,
    fillAlphaDark: 9,
    contourAlphaLight: 0.11,
    contourAlphaDark: 0.13,
    contourWidth: 0.7,
    networkContrast: 0.2,
  },
  {
    level: 120,
    hex: '#738094',
    rgb: [115, 128, 148],
    darkHex: '#A2AFC2',
    darkRgb: [162, 175, 194],
    fillAlphaLight: 4,
    fillAlphaDark: 6,
    contourAlphaLight: 0.08,
    contourAlphaDark: 0.1,
    contourWidth: 0.65,
    networkContrast: 0.15,
  },
];

export const ISOCHRONE_LEVELS = ISOCHRONE_PALETTE.map((p) => p.level);

export function getLevelColor(minutes: number, isDark: boolean): string {
  for (let i = 0; i < ISOCHRONE_PALETTE.length; i++) {
    if (minutes <= ISOCHRONE_PALETTE[i].level) {
      return isDark ? ISOCHRONE_PALETTE[i].darkHex : ISOCHRONE_PALETTE[i].hex;
    }
  }
  const last = ISOCHRONE_PALETTE[ISOCHRONE_PALETTE.length - 1];
  return isDark ? last.darkHex : last.hex;
}

export function getBandIndex(minutes: number): number {
  for (let i = 0; i < ISOCHRONE_LEVELS.length; i++) {
    if (minutes <= ISOCHRONE_LEVELS[i]) return i;
  }
  return ISOCHRONE_LEVELS.length - 1;
}

/**
 * Returns the progressive network contrast (1.0 at innermost 10m band, gently stepping down
 * each ring outward) so the map breathes with spatial depth around the selected origin.
 */
export function getBandNetworkContrast(minutes: number): number {
  return ISOCHRONE_PALETTE[getBandIndex(minutes)].networkContrast;
}

/**
 * Returns the contrast (1.0 -> 0.14) for unreached areas ahead of the expanding wavefront.
 */
export function getUnreachedWaveAlpha(currentMinute: number): number {
  const t = Math.max(0, Math.min(1, currentMinute / 75));
  const ease = 1 - Math.pow(1 - t, 2.2);
  return 1 - ease * 0.86;
}

export interface IsochroneField {
  cols: number;
  rows: number;
  width: number;
  height: number;
  stepX: number;
  stepY: number;
  values: Float32Array;
  contours: Map<number, Float32Array>; // flat [x1, y1, x2, y2, ...] in map coordinate space
}

const GRID_COLS = 280;
const GRID_ROWS = 210;

// Walking speed for geographic-mode physical calibration: ~4.8 km/h = 80 meters/minute
const WALK_METERS_PER_MIN = 80;

function interp(p1: number, p2: number, v1: number, v2: number, threshold: number): number {
  const denom = v2 - v1;
  if (Math.abs(denom) < 1e-7) return (p1 + p2) * 0.5;
  const t = (threshold - v1) / denom;
  return p1 + t * (p2 - p1);
}

export function marchingSquares(
  values: Float32Array,
  cols: number,
  rows: number,
  stepX: number,
  stepY: number,
  threshold: number
): Float32Array {
  const out: number[] = [];

  for (let y = 0; y < rows - 1; y++) {
    const row = y * cols;
    const nextRow = row + cols;
    for (let x = 0; x < cols - 1; x++) {
      const v0 = values[row + x];
      const v1 = values[row + x + 1];
      const v2 = values[nextRow + x + 1];
      const v3 = values[nextRow + x];

      const code =
        (v0 >= threshold ? 1 : 0) |
        (v1 >= threshold ? 2 : 0) |
        (v2 >= threshold ? 4 : 0) |
        (v3 >= threshold ? 8 : 0);
      if (code === 0 || code === 15) continue;

      const top = interp(x, x + 1, v0, v1, threshold) * stepX;
      const right = interp(y, y + 1, v1, v2, threshold) * stepY;
      const bottom = interp(x, x + 1, v3, v2, threshold) * stepX;
      const left = interp(y, y + 1, v0, v3, threshold) * stepY;

      const x0 = x * stepX;
      const x1 = (x + 1) * stepX;
      const y0 = y * stepY;
      const y1 = (y + 1) * stepY;

      const add = (ax: number, ay: number, bx: number, by: number) => {
        out.push(ax, ay, bx, by);
      };

      switch (code) {
        case 1:
        case 14:
          add(x0, left, top, y0);
          break;
        case 2:
        case 13:
          add(top, y0, x1, right);
          break;
        case 3:
        case 12:
          add(x0, left, x1, right);
          break;
        case 4:
        case 11:
          add(x1, right, bottom, y1);
          break;
        case 5: {
          const c = (v0 + v1 + v2 + v3) * 0.25;
          if (c >= threshold) {
            add(x0, left, bottom, y1);
            add(top, y0, x1, right);
          } else {
            add(x0, left, top, y0);
            add(bottom, y1, x1, right);
          }
          break;
        }
        case 6:
        case 9:
          add(top, y0, bottom, y1);
          break;
        case 7:
        case 8:
          add(x0, left, bottom, y1);
          break;
        case 10: {
          const c = (v0 + v1 + v2 + v3) * 0.25;
          if (c >= threshold) {
            add(x0, left, top, y0);
            add(bottom, y1, x1, right);
          } else {
            add(x0, left, bottom, y1);
            add(top, y0, x1, right);
          }
          break;
        }
      }
    }
  }

  return new Float32Array(out);
}

export interface RailTimeSample {
  x: number;
  y: number;
  time: number;
}

/**
 * Computes an exact, zero-lag travel-time scalar field across the map using dense Euclidean
 * rail-trajectory stamping followed by 4-pass 2D Godunov Eikonal Fast Sweeping (|∇T| = walkMinPerPx).
 * In geographic projection, `walkMinPerPx` is physically calibrated from `realMetersPerPx` (~4.8 km/h walk).
 */
export function computeIsochroneField(
  stations: MetroStation[],
  stationTimes: Map<string, number>,
  projection: ProjectionMode,
  width: number,
  height: number,
  railSamples: RailTimeSample[] = [],
  realMetersPerPx = 80
): IsochroneField {
  const cols = GRID_COLS;
  const rows = GRID_ROWS;
  const stepX = width / (cols - 1);
  const stepY = height / (rows - 1);
  const h = (stepX + stepY) * 0.5;

  // Access penalty in minutes per map-pixel away from the transit rail corridor.
  // In geographic mode, calibrate physically from meters/px at ~4.8 km/h (80 m/min).
  const walkMinPerPx =
    projection === 'schematic' ? 0.26 : Math.max(0.35, Math.min(1.3, realMetersPerPx / WALK_METERS_PER_MIN));
  const railRadiusPx = projection === 'schematic' ? 5.2 : 3.2;
  const stampRangeCells = 2;

  const values = new Float32Array(cols * rows);
  values.fill(999);

  const stampPoint = (px: number, py: number, t: number) => {
    const cx = Math.round(px / stepX);
    const cy = Math.round(py / stepY);
    const xMin = Math.max(0, cx - stampRangeCells);
    const xMax = Math.min(cols - 1, cx + stampRangeCells);
    const yMin = Math.max(0, cy - stampRangeCells);
    const yMax = Math.min(rows - 1, cy + stampRangeCells);

    for (let y = yMin; y <= yMax; y++) {
      const dy = y * stepY - py;
      const rowOff = y * cols;
      for (let x = xMin; x <= xMax; x++) {
        const dx = x * stepX - px;
        const dist = Math.hypot(dx, dy);
        const eff = t + Math.max(0, dist - railRadiusPx) * walkMinPerPx;
        const idx = rowOff + x;
        if (eff < values[idx]) {
          values[idx] = eff;
        }
      }
    }
  };

  for (let i = 0; i < stations.length; i++) {
    const s = stations[i];
    const t = stationTimes.get(s.name);
    if (t === undefined || !Number.isFinite(t)) continue;
    const px = projection === 'schematic' ? s.sx : s.rx;
    const py = projection === 'schematic' ? s.sy : s.ry;
    stampPoint(px, py, t);
  }

  for (let i = 0; i < railSamples.length; i++) {
    const r = railSamples[i];
    if (!Number.isFinite(r.time)) continue;
    stampPoint(r.x, r.y, r.time);
  }

  // Exact 2D Godunov upwind Eikonal solver: 4 directional sweeps
  const sh = walkMinPerPx * h;
  const twoSh2 = 2 * sh * sh;

  const relaxCell = (x: number, y: number) => {
    const idx = y * cols + x;
    const cur = values[idx];
    const left = x > 0 ? values[idx - 1] : 999;
    const right = x < cols - 1 ? values[idx + 1] : 999;
    const up = y > 0 ? values[idx - cols] : 999;
    const down = y < rows - 1 ? values[idx + cols] : 999;

    const tx = left < right ? left : right;
    const ty = up < down ? up : down;
    const minT = tx < ty ? tx : ty;
    if (minT >= cur) return;

    const diff = tx - ty;
    let cand: number;
    if (Math.abs(diff) >= sh) {
      cand = minT + sh;
    } else {
      const disc = twoSh2 - diff * diff;
      cand = disc > 0 ? 0.5 * (tx + ty + Math.sqrt(disc)) : minT + sh;
    }

    if (cand < cur) {
      values[idx] = cand;
    }
  };

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) relaxCell(x, y);
  }
  for (let y = 0; y < rows; y++) {
    for (let x = cols - 1; x >= 0; x--) relaxCell(x, y);
  }
  for (let y = rows - 1; y >= 0; y--) {
    for (let x = cols - 1; x >= 0; x--) relaxCell(x, y);
  }
  for (let y = rows - 1; y >= 0; y--) {
    for (let x = 0; x < cols; x++) relaxCell(x, y);
  }

  // Dual Priority-Flood (max-heap from perimeter inward) eliminates enclosed interior holes
  const totalCells = cols * rows;
  const filled = new Float32Array(totalCells);
  filled.fill(-1);

  const heapVal = new Float32Array(totalCells);
  const heapIdx = new Int32Array(totalCells);
  let heapSize = 0;

  const heapPush = (v: number, i: number) => {
    let k = heapSize++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapVal[p] >= v) break;
      heapVal[k] = heapVal[p];
      heapIdx[k] = heapIdx[p];
      k = p;
    }
    heapVal[k] = v;
    heapIdx[k] = i;
  };

  const seedBorder = (idx: number) => {
    if (filled[idx] >= 0) return;
    const v = values[idx];
    filled[idx] = v;
    heapPush(v, idx);
  };

  for (let x = 0; x < cols; x++) {
    seedBorder(x);
    seedBorder((rows - 1) * cols + x);
  }
  for (let y = 1; y < rows - 1; y++) {
    const rowOff = y * cols;
    seedBorder(rowOff);
    seedBorder(rowOff + cols - 1);
  }

  while (heapSize > 0) {
    const curVal = heapVal[0];
    const curIdx = heapIdx[0];
    heapSize--;
    if (heapSize > 0) {
      const lastVal = heapVal[heapSize];
      const lastIdx = heapIdx[heapSize];
      let k = 0;
      while (true) {
        const l = (k << 1) + 1;
        const r = l + 1;
        let big = k;
        if (l < heapSize && heapVal[l] > lastVal) big = l;
        if (r < heapSize && heapVal[r] > (big === k ? lastVal : heapVal[big])) big = r;
        if (big === k) break;
        heapVal[k] = heapVal[big];
        heapIdx[k] = heapIdx[big];
        k = big;
      }
      heapVal[k] = lastVal;
      heapIdx[k] = lastIdx;
    }

    const x = curIdx % cols;
    const y = (curIdx / cols) | 0;

    if (x > 0) {
      const nb = curIdx - 1;
      if (filled[nb] < 0) {
        const nv = curVal < values[nb] ? curVal : values[nb];
        filled[nb] = nv;
        heapPush(nv, nb);
      }
    }
    if (x < cols - 1) {
      const nb = curIdx + 1;
      if (filled[nb] < 0) {
        const nv = curVal < values[nb] ? curVal : values[nb];
        filled[nb] = nv;
        heapPush(nv, nb);
      }
    }
    if (y > 0) {
      const nb = curIdx - cols;
      if (filled[nb] < 0) {
        const nv = curVal < values[nb] ? curVal : values[nb];
        filled[nb] = nv;
        heapPush(nv, nb);
      }
    }
    if (y < rows - 1) {
      const nb = curIdx + cols;
      if (filled[nb] < 0) {
        const nv = curVal < values[nb] ? curVal : values[nb];
        filled[nb] = nv;
        heapPush(nv, nb);
      }
    }
  }

  const contours = new Map<number, Float32Array>();
  for (const level of ISOCHRONE_LEVELS) {
    contours.set(level, marchingSquares(filled, cols, rows, stepX, stepY, level));
  }

  return { cols, rows, width, height, stepX, stepY, values: filled, contours };
}

/**
 * Combines two scalar fields for dual-origin meeting/housing analysis:
 * - 'max': exact joint reachability (both origins reach point within T minutes)
 * - 'avg': mean commute time from both origins
 */
export function combineIsochroneFields(
  fieldA: IsochroneField,
  fieldB: IsochroneField,
  mode: DualCombineMode
): IsochroneField {
  const { cols, rows, width, height, stepX, stepY } = fieldA;
  const total = cols * rows;
  const combined = new Float32Array(total);
  const a = fieldA.values;
  const b = fieldB.values;

  if (mode === 'max') {
    for (let i = 0; i < total; i++) {
      combined[i] = a[i] > b[i] ? a[i] : b[i];
    }
  } else {
    for (let i = 0; i < total; i++) {
      combined[i] = (a[i] + b[i]) * 0.5;
    }
  }

  const contours = new Map<number, Float32Array>();
  for (const level of ISOCHRONE_LEVELS) {
    contours.set(level, marchingSquares(combined, cols, rows, stepX, stepY, level));
  }

  return { cols, rows, width, height, stepX, stepY, values: combined, contours };
}

/**
 * Fast bilinear sample of the travel-time scalar field at any map coordinate (x, y).
 */
export function sampleIsochroneField(field: IsochroneField, mapX: number, mapY: number): number {
  const gx = mapX / field.stepX;
  const gy = mapY / field.stepY;
  const x0 = Math.max(0, Math.min(field.cols - 2, Math.floor(gx)));
  const y0 = Math.max(0, Math.min(field.rows - 2, Math.floor(gy)));
  const fx = Math.max(0, Math.min(1, gx - x0));
  const fy = Math.max(0, Math.min(1, gy - y0));

  const row0 = y0 * field.cols;
  const row1 = row0 + field.cols;
  const v00 = field.values[row0 + x0];
  const v10 = field.values[row0 + x0 + 1];
  const v01 = field.values[row1 + x0];
  const v11 = field.values[row1 + x0 + 1];

  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

// Reusable ImageData cache keyed by canvas to eliminate per-frame 235KB Uint8ClampedArray allocations
const heatmapImageDataCache = new WeakMap<HTMLCanvasElement, ImageData>();

/**
 * Renders the isochrone heatmap into a reusable offscreen HTMLCanvasElement via ImageData.
 */
export function renderHeatmapToCanvas(
  targetCanvas: HTMLCanvasElement,
  field: IsochroneField,
  cutoffMinute: number,
  isDark: boolean
): void {
  const { cols, rows, values } = field;
  if (targetCanvas.width !== cols || targetCanvas.height !== rows) {
    targetCanvas.width = cols;
    targetCanvas.height = rows;
  }
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  let img = heatmapImageDataCache.get(targetCanvas);
  if (!img || img.width !== cols || img.height !== rows) {
    img = ctx.createImageData(cols, rows);
    heatmapImageDataCache.set(targetCanvas, img);
  }
  const data = img.data;
  data.fill(0);
  const bandFeatherMin = 0.35;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v > cutoffMinute) continue;

    let band = ISOCHRONE_PALETTE.length - 1;
    for (let b = 0; b < ISOCHRONE_PALETTE.length; b++) {
      if (v <= ISOCHRONE_PALETTE[b].level) {
        band = b;
        break;
      }
    }
    const style = ISOCHRONE_PALETTE[band];
    let [r, g, b] = isDark ? style.darkRgb : style.rgb;
    let baseAlpha = isDark ? style.fillAlphaDark : style.fillAlphaLight;

    const distToEdge = style.level - v;
    if (band < ISOCHRONE_PALETTE.length - 1 && distToEdge < bandFeatherMin) {
      const nextStyle = ISOCHRONE_PALETTE[band + 1];
      const [nr, ng, nb] = isDark ? nextStyle.darkRgb : nextStyle.rgb;
      const nextAlpha = isDark ? nextStyle.fillAlphaDark : nextStyle.fillAlphaLight;
      const blend = 0.5 * (1 - distToEdge / bandFeatherMin);
      r = Math.round(r + (nr - r) * blend);
      g = Math.round(g + (ng - g) * blend);
      b = Math.round(b + (nb - b) * blend);
      baseAlpha = baseAlpha + (nextAlpha - baseAlpha) * blend;
    }

    const edgeFade = Math.min(1, Math.max(0, (cutoffMinute - v) / 0.45));

    const p = i * 4;
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = Math.min(255, Math.round(baseAlpha * edgeFade));
  }

  ctx.putImageData(img, 0, 0);
}
