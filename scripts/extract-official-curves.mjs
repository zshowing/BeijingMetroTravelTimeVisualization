import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const IMG_PATH = path.join(ROOT, 'data', 'beijing', 'maps', 'official.jpg');
const DATA_PATH = path.join(ROOT, 'src', 'data', 'metroData.json');
const OUT_CURVES_PATH = path.join(ROOT, 'src', 'data', 'officialCurves.json');

// Working resolution for centerline tracing (exact 4:3 matching 1600x1200 & 9450x7087)
const W = 2400;
const H = 1800;
const VIRTUAL_W = 1600;
const VIRTUAL_H = 1200;
const SX_TO_PX = W / VIRTUAL_W; // 1.5
const SY_TO_PX = H / VIRTUAL_H; // 1.5

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function rgbSaturation(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

/**
 * Min-heap for fast Dijkstra on flat pixel indices.
 */
class MinHeap {
  constructor() {
    this.keys = [];
    this.vals = [];
  }
  get size() {
    return this.keys.length;
  }
  push(key, val) {
    const keys = this.keys;
    const vals = this.vals;
    let i = keys.length;
    keys.push(key);
    vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= keys[i]) break;
      const tk = keys[p]; keys[p] = keys[i]; keys[i] = tk;
      const tv = vals[p]; vals[p] = vals[i]; vals[i] = tv;
      i = p;
    }
  }
  pop() {
    const keys = this.keys;
    const vals = this.vals;
    const topK = keys[0];
    const topV = vals[0];
    const lastK = keys.pop();
    const lastV = vals.pop();
    if (keys.length > 0) {
      keys[0] = lastK;
      vals[0] = lastV;
      let i = 0;
      const n = keys.length;
      while (true) {
        let s = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < n && keys[l] < keys[s]) s = l;
        if (r < n && keys[r] < keys[s]) s = r;
        if (s === i) break;
        const tk = keys[s]; keys[s] = keys[i]; keys[i] = tk;
        const tv = vals[s]; vals[s] = vals[i]; vals[i] = tv;
        i = s;
      }
    }
    return [topK, topV];
  }
}

function decodeImageRgb() {
  console.log(`Decoding ${IMG_PATH} to ${W}x${H} RGB...`);
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-i', IMG_PATH,
      '-vf', `scale=${W}:${H}:flags=lanczos`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      'pipe:1',
    ],
    { maxBuffer: W * H * 3 + 1024 * 1024 }
  );
  if (buf.length !== W * H * 3) {
    throw new Error(`Unexpected RGB buffer length: ${buf.length}`);
  }
  return buf;
}

/**
 * Sample pixels just outside a line's non-transfer stations to find the exact printed RGB
 * of that line on official.jpg (eliminating CMYK/JPEG color shift).
 */
function calibrateLineColor(buf, line, stationMap) {
  const [nr, ng, nb] = hexToRgb(line.color);
  // Prefer non-transfer stations first; fall back to all stations
  let sampleStations = line.stations
    .map((name) => stationMap.get(name))
    .filter((s) => s && !s.isTransfer);
  if (sampleStations.length < 2) {
    sampleStations = line.stations.map((name) => stationMap.get(name)).filter(Boolean);
  }

  const matches = [];
  for (const st of sampleStations) {
    const cx = Math.round(st.sx * SX_TO_PX);
    const cy = Math.round(st.sy * SY_TO_PX);
    const rMin = Math.round(st.sr * SX_TO_PX) + 4;
    const rMax = rMin + 12;

    for (let dy = -rMax; dy <= rMax; dy++) {
      for (let dx = -rMax; dx <= rMax; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 < rMin * rMin || d2 > rMax * rMax) continue;
        const px = cx + dx;
        const py = cy + dy;
        if (px < 0 || px >= W || py < 0 || py >= H) continue;
        const idx = (py * W + px) * 3;
        const r = buf[idx], g = buf[idx + 1], b = buf[idx + 2];
        // Ignore near-white paper and dark gray/black text
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        if (minC > 215 || maxC < 45) continue;
        if (rgbSaturation(r, g, b) < 0.14 && rgbDist(nr, ng, nb, 128, 128, 128) > 40) continue;

        const dist = rgbDist(r, g, b, nr, ng, nb);
        if (dist < 110) {
          matches.push([dist, r, g, b]);
        }
      }
    }
  }

  if (matches.length < 20) {
    return { rgb: [nr, ng, nb], sampleCount: matches.length, nominal: [nr, ng, nb] };
  }

  // Take the closest 35% of matching ring pixels and compute their median RGB
  matches.sort((a, b) => a[0] - b[0]);
  const topN = Math.max(20, Math.floor(matches.length * 0.35));
  const rs = [], gs = [], bs = [];
  for (let i = 0; i < topN; i++) {
    rs.push(matches[i][1]);
    gs.push(matches[i][2]);
    bs.push(matches[i][3]);
  }
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = topN >> 1;
  return {
    rgb: [rs[mid], gs[mid], bs[mid]],
    sampleCount: matches.length,
    nominal: [nr, ng, nb],
  };
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 */
function rdpSimplify(pts, eps) {
  if (pts.length <= 2) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;

  let maxD = -1;
  let maxI = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i];
    let d;
    if (len2 < 1e-9) {
      d = Math.hypot(px - ax, py - ay);
    } else {
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }
    if (d > maxD) {
      maxD = d;
      maxI = i;
    }
  }

  if (maxD > eps && maxI > 0) {
    const left = rdpSimplify(pts.slice(0, maxI + 1), eps);
    const right = rdpSimplify(pts.slice(maxI), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
}

/**
 * Gentle smoothing that removes pixel stair-stepping while keeping endpoints pinned.
 */
function smoothPoints(pts, iterations = 3) {
  if (pts.length <= 2) return pts;
  let cur = pts.map((p) => [p[0], p[1]]);
  for (let it = 0; it < iterations; it++) {
    const next = cur.map((p) => [p[0], p[1]]);
    for (let i = 1; i < cur.length - 1; i++) {
      next[i][0] = cur[i - 1][0] * 0.25 + cur[i][0] * 0.5 + cur[i + 1][0] * 0.25;
      next[i][1] = cur[i - 1][1] * 0.25 + cur[i][1] * 0.5 + cur[i + 1][1] * 0.25;
    }
    cur = next;
  }
  return cur;
}

/**
 * Trace exact centerline curve between station A and station B along line's calibrated RGB.
 */
function traceSegment(buf, stA, stB, lineRgb, tolerance = 48, avoidStations = []) {
  const ax = Math.round(stA.sx * SX_TO_PX);
  const ay = Math.round(stA.sy * SY_TO_PX);
  const bx = Math.round(stB.sx * SX_TO_PX);
  const by = Math.round(stB.sy * SY_TO_PX);

  const straightDist = Math.hypot(bx - ax, by - ay);
  if (straightDist < 3) {
    return {
      points: [
        [stA.sx, stA.sy],
        [stB.sx, stB.sy],
      ],
      onColorRatio: 1,
    };
  }

  const pad = Math.min(280, Math.max(90, Math.round(straightDist * 0.72)));
  const x0 = Math.max(0, Math.min(ax, bx) - pad);
  const y0 = Math.max(0, Math.min(ay, by) - pad);
  const x1 = Math.min(W - 1, Math.max(ax, bx) + pad);
  const y1 = Math.min(H - 1, Math.max(ay, by) + pad);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const size = bw * bh;

  const [tr, tg, tb] = lineRgb;
  const tol2 = tolerance * tolerance;

  // 1. Build color-match mask inside ROI
  const mask = new Uint8Array(size);
  for (let y = 0; y < bh; y++) {
    const imgRow = (y0 + y) * W + x0;
    const rowOff = y * bw;
    for (let x = 0; x < bw; x++) {
      const p = (imgRow + x) * 3;
      const dr = buf[p] - tr;
      const dg = buf[p + 1] - tg;
      const db = buf[p + 2] - tb;
      if (dr * dr + dg * dg + db * db <= tol2) {
        mask[rowOff + x] = 1;
      }
    }
  }

  // 2. Compute 2-pass Chamfer distance from non-mask edge to favor exact stroke centerline
  const distEdge = new Uint8Array(size);
  for (let y = 0; y < bh; y++) {
    const row = y * bw;
    for (let x = 0; x < bw; x++) {
      const idx = row + x;
      if (mask[idx] === 0) {
        distEdge[idx] = 0;
      } else {
        const up = y > 0 ? distEdge[idx - bw] : 0;
        const left = x > 0 ? distEdge[idx - 1] : 0;
        distEdge[idx] = Math.min(255, Math.min(up, left) + 1);
      }
    }
  }
  for (let y = bh - 1; y >= 0; y--) {
    const row = y * bw;
    for (let x = bw - 1; x >= 0; x--) {
      const idx = row + x;
      if (distEdge[idx] > 0) {
        const dn = y < bh - 1 ? distEdge[idx + bw] : 0;
        const rt = x < bw - 1 ? distEdge[idx + 1] : 0;
        const m = Math.min(dn, rt) + 1;
        if (m < distEdge[idx]) distEdge[idx] = m;
      }
    }
  }

  // Also check 2-3px neighborhood for hollow double-rail strokes (e.g. Xijiao / Airport Express)
  const nearMask = new Uint8Array(size);
  for (let y = 2; y < bh - 2; y++) {
    const row = y * bw;
    for (let x = 2; x < bw - 2; x++) {
      const idx = row + x;
      if (mask[idx]) {
        nearMask[idx] = 2;
      } else if (
        (mask[idx - 2] && mask[idx + 2]) ||
        (mask[idx - 2 * bw] && mask[idx + 2 * bw]) ||
        (mask[idx - 3] && mask[idx + 3]) ||
        (mask[idx - 3 * bw] && mask[idx + 3 * bw])
      ) {
        nearMask[idx] = 1;
      }
    }
  }

  // 3. Per-pixel traversal cost
  const pixelCost = new Float32Array(size);
  const startR = Math.round(stA.sr * SX_TO_PX) + 4;
  const endR = Math.round(stB.sr * SX_TO_PX) + 4;
  const startR2 = startR * startR;
  const endR2 = endR * endR;
  const sax = ax - x0;
  const say = ay - y0;
  const sbx = bx - x0;
  const sby = by - y0;

  for (let y = 0; y < bh; y++) {
    const row = y * bw;
    for (let x = 0; x < bw; x++) {
      const idx = row + x;
      const d = distEdge[idx];
      if (d > 0) {
        pixelCost[idx] = 1.0 + 1.8 / (d + 0.5);
      } else if (nearMask[idx] === 1) {
        pixelCost[idx] = 1.15;
      } else {
        const dA2 = (x - sax) * (x - sax) + (y - say) * (y - say);
        const dB2 = (x - sbx) * (x - sbx) + (y - sby) * (y - sby);
        if (dA2 <= startR2 || dB2 <= endR2) {
          pixelCost[idx] = 2.0;
        } else {
          pixelCost[idx] = 28.0;
        }
      }
    }
  }

  // Penalize passing through explicit avoid stations (e.g. T2 when tracing Sanyuanqiao -> T3)
  for (const av of avoidStations) {
    const avx = Math.round(av.sx * SX_TO_PX) - x0;
    const avy = Math.round(av.sy * SY_TO_PX) - y0;
    const avR = Math.round(av.sr * SX_TO_PX) + 18;
    const avR2 = avR * avR;
    const minY = Math.max(0, avy - avR);
    const maxY = Math.min(bh - 1, avy + avR);
    const minX = Math.max(0, avx - avR);
    const maxX = Math.min(bw - 1, avx + avR);
    for (let y = minY; y <= maxY; y++) {
      const row = y * bw;
      for (let x = minX; x <= maxX; x++) {
        if ((x - avx) * (x - avx) + (y - avy) * (y - avy) <= avR2) {
          pixelCost[row + x] = 200.0;
        }
      }
    }
  }

  // 4. 8-directional A* / Dijkstra
  const startIdx = say * bw + sax;
  const goalIdx = sby * bw + sbx;
  const gScore = new Float32Array(size);
  gScore.fill(1e15);
  const closed = new Uint8Array(size);
  const prev = new Int32Array(size);
  prev.fill(-1);

  const heap = new MinHeap();
  gScore[startIdx] = 0;
  heap.push(Math.hypot(sbx - sax, sby - say), startIdx);

  const dirs = [
    [1, 0, 1.0],
    [-1, 0, 1.0],
    [0, 1, 1.0],
    [0, -1, 1.0],
    [1, 1, 1.41421356],
    [-1, 1, 1.41421356],
    [1, -1, 1.41421356],
    [-1, -1, 1.41421356],
  ];

  while (heap.size > 0) {
    const [, cur] = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goalIdx) break;
    const cy = Math.floor(cur / bw);
    const cx = cur - cy * bw;
    const curG = gScore[cur];

    for (let k = 0; k < 8; k++) {
      const nx = cx + dirs[k][0];
      const ny = cy + dirs[k][1];
      if (nx < 0 || nx >= bw || ny < 0 || ny >= bh) continue;
      const nIdx = ny * bw + nx;
      if (closed[nIdx]) continue;
      const stepCost = dirs[k][2] * pixelCost[nIdx];
      const candG = curG + stepCost;
      if (candG < gScore[nIdx]) {
        gScore[nIdx] = candG;
        prev[nIdx] = cur;
        const h = Math.hypot(sbx - nx, sby - ny);
        heap.push(candG + h, nIdx);
      }
    }
  }

  // Reconstruct pixel path
  const rawPx = [];
  let onColor = 0;
  let outsideCircles = 0;
  let cur = goalIdx;
  while (cur !== -1) {
    const cy = Math.floor(cur / bw);
    const cx = cur - cy * bw;
    rawPx.push([cx + x0, cy + y0]);

    const dA2 = (cx - sax) * (cx - sax) + (cy - say) * (cy - say);
    const dB2 = (cx - sbx) * (cx - sbx) + (cy - sby) * (cy - sby);
    if (dA2 > startR2 && dB2 > endR2) {
      outsideCircles++;
      if (mask[cur] || nearMask[cur] > 0) onColor++;
    }
    cur = prev[cur];
  }
  rawPx.reverse();

  const onColorRatio = outsideCircles > 0 ? onColor / outsideCircles : 1;

  // Convert back to 1600x1200 virtual coordinates with exact pinned station centers
  const virtualPts = rawPx.map(([px, py]) => [px / SX_TO_PX, py / SY_TO_PX]);
  virtualPts[0] = [stA.sx, stA.sy];
  virtualPts[virtualPts.length - 1] = [stB.sx, stB.sy];

  // Smooth pixel stair-stepping & simplify with RDP
  const smoothed = smoothPoints(virtualPts, 4);
  const simplified = rdpSimplify(smoothed, 0.4).map(([x, y]) => [
    Math.round(x * 10) / 10,
    Math.round(y * 10) / 10,
  ]);

  // Pin exact start/end station coords
  simplified[0] = [stA.sx, stA.sy];
  simplified[simplified.length - 1] = [stB.sx, stB.sy];

  return { points: simplified, onColorRatio };
}

function getLineEdges(line) {
  const edges = [];
  const sts = line.stations;
  if (sts.length < 2) return edges;

  // Special topology: Capital Airport Express (北新桥 <-> 东直门 <-> 三元桥 -> T3 -> T2 -> 三元桥)
  if (line.name.includes('首都机场')) {
    return [
      { a: '北新桥', b: '东直门', avoid: [] },
      { a: '东直门', b: '三元桥', avoid: [] },
      { a: '三元桥', b: '3号航站楼', avoid: ['2号航站楼'] },
      { a: '3号航站楼', b: '2号航站楼', avoid: ['三元桥'] },
      { a: '2号航站楼', b: '三元桥', avoid: ['3号航站楼'] },
    ];
  }

  for (let i = 0; i < sts.length - 1; i++) {
    edges.push({ a: sts[i], b: sts[i + 1], avoid: [] });
  }
  if (line.loop) {
    edges.push({ a: sts[sts.length - 1], b: sts[0], avoid: [] });
  }
  return edges;
}

function main() {
  const dataset = JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'));
  const stationMap = new Map(dataset.stations.map((s) => [s.name, s]));
  const buf = decodeImageRgb();

  const curvesByLine = {};
  const lowQuality = [];
  let totalSegments = 0;
  let totalPoints = 0;

  for (const line of dataset.lines) {
    const cal = calibrateLineColor(buf, line, stationMap);
    const edges = getLineEdges(line);
    const segs = {};
    let lineSumRatio = 0;

    for (const edge of edges) {
      const stA = stationMap.get(edge.a);
      const stB = stationMap.get(edge.b);
      if (!stA || !stB) continue;
      const avoidStations = edge.avoid.map((n) => stationMap.get(n)).filter(Boolean);

      let res = traceSegment(buf, stA, stB, cal.rgb, 48, avoidStations);
      if (res.onColorRatio < 0.72) {
        const resNominal = traceSegment(buf, stA, stB, cal.nominal, 62, avoidStations);
        if (resNominal.onColorRatio > res.onColorRatio) res = resNominal;
      }
      if (res.onColorRatio < 0.72) {
        const resWide = traceSegment(buf, stA, stB, cal.rgb, 68, avoidStations);
        if (resWide.onColorRatio > res.onColorRatio) res = resWide;
      }

      const key = `${edge.a}|${edge.b}`;
      segs[key] = res.points;
      lineSumRatio += res.onColorRatio;
      totalSegments++;
      totalPoints += res.points.length;

      if (res.onColorRatio < 0.78) {
        lowQuality.push({
          line: line.name,
          a: edge.a,
          b: edge.b,
          ratio: Number(res.onColorRatio.toFixed(3)),
          pts: res.points.length,
        });
      }
    }

    const avgRatio = edges.length > 0 ? lineSumRatio / edges.length : 1;
    curvesByLine[line.name] = segs;
    console.log(
      `${line.name.padEnd(10)} | nom(${cal.nominal.join(',')}) -> cal(${cal.rgb.join(',')}) | segs=${String(edges.length).padStart(2)} | avgMatch=${(avgRatio * 100).toFixed(1)}%`
    );
  }

  console.log(`\nTotal segments traced: ${totalSegments}, total vertices: ${totalPoints}`);
  if (lowQuality.length > 0) {
    console.log(`\nSegments below 78% match (${lowQuality.length}):`);
    for (const item of lowQuality) {
      console.log(`  - ${item.line}: ${item.a} -> ${item.b} (match=${(item.ratio * 100).toFixed(1)}%, pts=${item.pts})`);
    }
  } else {
    console.log('\nALL segments matched > 78%!');
  }

  fs.writeFileSync(OUT_CURVES_PATH, JSON.stringify(curvesByLine));
  console.log(`Saved curves to ${OUT_CURVES_PATH} (${(fs.statSync(OUT_CURVES_PATH).size / 1024).toFixed(1)} KB)`);
}

main();
