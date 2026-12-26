import rawCurves from '../data/officialCurves.json';
import type { MetroDataset, MetroLine, MetroStation, ProjectionMode } from '../types/metro';

export type Point2D = [number, number];
export type OfficialCurvesMap = Record<string, Record<string, Point2D[]>>;

const OFFICIAL_CURVES = rawCurves as unknown as OfficialCurvesMap;

export interface LineTerminalBadge {
  x: number;
  y: number;
  label: string;
  color: string;
}

export interface CompiledTrackSegment {
  from: string;
  to: string;
  directed: boolean;
  points: Point2D[];
  cumLen: number[];
  totalLen: number;
}

export interface CompiledNetwork {
  lines: CompiledVectorLine[];
  bounds: NetworkBounds;
  stationTrackAxes: Map<string, 'h' | 'v' | 'd'>;
}

export interface CompiledVectorLine {
  line: MetroLine;
  polylines: Array<{ points: Point2D[]; closed: boolean }>;
  segments: CompiledTrackSegment[];
  style: 'solid' | 'express' | 'tram' | 'maglev';
  badges: LineTerminalBadge[];
}

export interface NetworkBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
}

export function getShortLineLabel(lineName: string): string {
  const numMatch = lineName.match(/^(\d+)号线/);
  if (numMatch) return numMatch[1];
  if (lineName.includes('亦庄T1')) return 'T1';
  if (lineName.includes('首都机场')) return '首都机场';
  if (lineName.includes('大兴机场')) return '大兴机场';
  if (lineName.includes('S1')) return 'S1';
  return lineName.replace(/线$/, '');
}

function getLineTrackStyle(lineName: string): 'solid' | 'express' | 'tram' | 'maglev' {
  if (lineName.includes('机场')) return 'express';
  if (lineName.includes('西郊') || lineName.includes('T1')) return 'tram';
  if (lineName.includes('S1')) return 'maglev';
  return 'solid';
}

/**
 * Looks up the exact official curve vertices between station A and station B on a given line,
 * supporting both forward (A|B) and reverse (B|A) traversal.
 */
export function lookupOfficialSegment(
  lineName: string,
  stA: string,
  stB: string,
  stationMap: Map<string, MetroStation>,
  projection: ProjectionMode
): Point2D[] {
  const a = stationMap.get(stA);
  const b = stationMap.get(stB);
  if (!a || !b) return [];

  if (projection !== 'schematic') {
    return [
      [a.rx, a.ry],
      [b.rx, b.ry],
    ];
  }

  const lineCurves = OFFICIAL_CURVES[lineName];
  if (lineCurves) {
    const fwd = lineCurves[`${stA}|${stB}`];
    if (fwd && fwd.length >= 2) return fwd;
    const rev = lineCurves[`${stB}|${stA}`];
    if (rev && rev.length >= 2) return [...rev].reverse();
  }

  return [
    [a.sx, a.sy],
    [b.sx, b.sy],
  ];
}

/**
 * Joins an ordered chain of consecutive stations into one continuous curve polyline.
 */
function buildJoinedChain(
  lineName: string,
  stations: string[],
  closed: boolean,
  stationMap: Map<string, MetroStation>,
  projection: ProjectionMode
): Point2D[] {
  const out: Point2D[] = [];
  const count = closed ? stations.length : stations.length - 1;

  for (let i = 0; i < count; i++) {
    const aName = stations[i];
    const bName = stations[(i + 1) % stations.length];
    const seg = lookupOfficialSegment(lineName, aName, bName, stationMap, projection);
    if (seg.length < 2) continue;
    if (out.length === 0) {
      for (const p of seg) out.push(p);
    } else {
      // Skip duplicate join vertex
      for (let k = 1; k < seg.length; k++) out.push(seg[k]);
    }
  }

  if (closed && out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.5) {
      out.pop();
    }
  }
  return out;
}

/**
 * Computes a clean outward offset point from a polyline endpoint along its real official tangent.
 */
function outwardEndpointAnchor(
  pts: Point2D[],
  atStart: boolean,
  distance: number
): Point2D | null {
  if (pts.length < 2) return null;
  const end = atStart ? pts[0] : pts[pts.length - 1];
  // Pick a point at least 10px away along the curve for a stable tangent
  let ref = atStart ? pts[1] : pts[pts.length - 2];
  if (atStart) {
    for (let i = 1; i < pts.length; i++) {
      ref = pts[i];
      if (Math.hypot(ref[0] - end[0], ref[1] - end[1]) >= 10) break;
    }
  } else {
    for (let i = pts.length - 2; i >= 0; i--) {
      ref = pts[i];
      if (Math.hypot(ref[0] - end[0], ref[1] - end[1]) >= 10) break;
    }
  }
  const dx = end[0] - ref[0];
  const dy = end[1] - ref[1];
  const len = Math.hypot(dx, dy) || 1;
  return [end[0] + (dx / len) * distance, end[1] + (dy / len) * distance];
}

/**
 * Compiles all 28 lines into continuous official-curve vector polylines & terminal badge anchors.
 */
export function compileVectorLines(
  dataset: MetroDataset,
  stationMap: Map<string, MetroStation>,
  projection: ProjectionMode
): CompiledNetwork {
  const compiled: CompiledVectorLine[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const updateBounds = (pts: Point2D[]) => {
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  };

  // Track horizontal vs vertical tangent accumulator per station for smart perpendicular labeling
  const axisAccum = new Map<string, { dx: number; dy: number }>();
  const addAxis = (stName: string, p1: Point2D, p2: Point2D) => {
    const dx = Math.abs(p2[0] - p1[0]);
    const dy = Math.abs(p2[1] - p1[1]);
    const prev = axisAccum.get(stName) || { dx: 0, dy: 0 };
    prev.dx += dx;
    prev.dy += dy;
    axisAccum.set(stName, prev);
  };

  for (const line of dataset.lines) {
    const polylines: Array<{ points: Point2D[]; closed: boolean }> = [];
    const segments: CompiledTrackSegment[] = [];
    const badges: LineTerminalBadge[] = [];
    const label = getShortLineLabel(line.name);
    const style = getLineTrackStyle(line.name);

    const directedSet = new Set<string>();
    for (const seg of line.segments) {
      if (seg[3] === 1) {
        directedSet.add(`${seg[0]}->${seg[1]}`);
      }
    }

    const pushChainSegments = (stations: string[], closed: boolean) => {
      const count = closed ? stations.length : stations.length - 1;
      for (let i = 0; i < count; i++) {
        const from = stations[i];
        const to = stations[(i + 1) % stations.length];
        const pts = lookupOfficialSegment(line.name, from, to, stationMap, projection);
        if (pts.length >= 2) {
          const cumLen: number[] = [0];
          let acc = 0;
          for (let k = 1; k < pts.length; k++) {
            acc += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
            cumLen.push(acc);
          }
          const isDirectedFwd = directedSet.has(`${from}->${to}`);
          const isDirectedRev = directedSet.has(`${to}->${from}`);
          if (isDirectedRev && !isDirectedFwd) {
            const revPts = [...pts].reverse();
            const revCum: number[] = [0];
            let rAcc = 0;
            for (let k = 1; k < revPts.length; k++) {
              rAcc += Math.hypot(revPts[k][0] - revPts[k - 1][0], revPts[k][1] - revPts[k - 1][1]);
              revCum.push(rAcc);
            }
            segments.push({ from: to, to: from, directed: true, points: revPts, cumLen: revCum, totalLen: rAcc });
          } else {
            segments.push({ from, to, directed: isDirectedFwd, points: pts, cumLen, totalLen: acc });
          }
        }
      }
    };

    if (line.name.includes('首都机场')) {
      // Exact official Capital Airport Express topology: trunk + terminal loop
      const trunkStations = ['北新桥', '东直门', '三元桥'];
      const loopStations = ['三元桥', '3号航站楼', '2号航站楼'];
      const trunk = buildJoinedChain(line.name, trunkStations, false, stationMap, projection);
      const loop = buildJoinedChain(line.name, loopStations, true, stationMap, projection);
      pushChainSegments(trunkStations, false);
      pushChainSegments(loopStations, true);
      if (trunk.length >= 2) {
        polylines.push({ points: trunk, closed: false });
        updateBounds(trunk);
      }
      if (loop.length >= 3) {
        polylines.push({ points: loop, closed: true });
        updateBounds(loop);
      }
      const t3 = stationMap.get('3号航站楼');
      if (t3) {
        const [x, y] = projection === 'schematic' ? [t3.sx, t3.sy] : [t3.rx, t3.ry];
        badges.push({ x: x + 16, y: y - 16, label, color: line.color });
      }
    } else if (line.loop) {
      const pts = buildJoinedChain(line.name, line.stations, true, stationMap, projection);
      pushChainSegments(line.stations, true);
      if (pts.length >= 3) {
        polylines.push({ points: pts, closed: true });
        updateBounds(pts);
        // Place one clean badge on the upper-right arc of each loop line
        const anchorName = line.name === '2号线' ? '东直门' : '三元桥';
        const st = stationMap.get(anchorName);
        if (st) {
          const [x, y] = projection === 'schematic' ? [st.sx, st.sy] : [st.rx, st.ry];
          badges.push({ x: x + 18, y: y - 16, label, color: line.color });
        }
      }
    } else {
      const pts = buildJoinedChain(line.name, line.stations, false, stationMap, projection);
      pushChainSegments(line.stations, false);
      if (pts.length >= 2) {
        polylines.push({ points: pts, closed: false });
        updateBounds(pts);

        const badgeDist = label.length > 2 ? 22 : 17;
        const startAnchor = outwardEndpointAnchor(pts, true, badgeDist);
        const endAnchor = outwardEndpointAnchor(pts, false, badgeDist);
        if (startAnchor) {
          badges.push({ x: startAnchor[0], y: startAnchor[1], label, color: line.color });
        }
        if (endAnchor) {
          badges.push({ x: endAnchor[0], y: endAnchor[1], label, color: line.color });
        }
      }
    }

    // Record local track tangents around each station for smart label orientation
    const sts = line.stations;
    for (let i = 0; i < sts.length; i++) {
      const a = stationMap.get(sts[i]);
      if (!a) continue;
      const pa: Point2D = projection === 'schematic' ? [a.sx, a.sy] : [a.rx, a.ry];
      if (i > 0) {
        const prevSt = stationMap.get(sts[i - 1]);
        if (prevSt) {
          addAxis(sts[i], pa, projection === 'schematic' ? [prevSt.sx, prevSt.sy] : [prevSt.rx, prevSt.ry]);
        }
      }
      if (i < sts.length - 1) {
        const nextSt = stationMap.get(sts[i + 1]);
        if (nextSt) {
          addAxis(sts[i], pa, projection === 'schematic' ? [nextSt.sx, nextSt.sy] : [nextSt.rx, nextSt.ry]);
        }
      }
    }

    compiled.push({ line, polylines, segments, style, badges });
  }

  // Fallback bounds if empty
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = dataset.meta.width;
    minY = 0;
    maxY = dataset.meta.height;
  }

  const stationTrackAxes = new Map<string, 'h' | 'v' | 'd'>();
  for (const [name, { dx, dy }] of axisAccum.entries()) {
    if (dx > dy * 1.45) stationTrackAxes.set(name, 'h');
    else if (dy > dx * 1.45) stationTrackAxes.set(name, 'v');
    else stationTrackAxes.set(name, 'd');
  }

  return {
    lines: compiled,
    bounds: {
      minX,
      maxX,
      minY,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    },
    stationTrackAxes,
  };
}

/**
 * Traces a polyline with C1-smooth quadratic corner fillets ONLY at curve bends,
 * while keeping straightaways 100% ruler-straight and pin-sharp at any zoom level.
 */
export function traceOfficialPolyline(
  ctx: CanvasRenderingContext2D,
  pts: Point2D[],
  closed: boolean
): void {
  const n = pts.length;
  if (n < 2) return;
  if (n === 2) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    return;
  }

  if (closed) {
    const startMidX = (pts[n - 1][0] + pts[0][0]) * 0.5;
    const startMidY = (pts[n - 1][1] + pts[0][1]) * 0.5;
    ctx.moveTo(startMidX, startMidY);

    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];

      const v1x = prev[0] - cur[0];
      const v1y = prev[1] - cur[1];
      const v2x = next[0] - cur[0];
      const v2y = next[1] - cur[1];
      const d1 = Math.hypot(v1x, v1y);
      const d2 = Math.hypot(v2x, v2y);

      if (d1 < 0.1 || d2 < 0.1) continue;
      // Gentle micro-fillet (up to 4px or half segment length) smooths RDP curve bends
      // without ever distorting straight segments or official arcs.
      const fillet = Math.min(4.5, d1 * 0.45, d2 * 0.45);
      const p1x = cur[0] + (v1x / d1) * fillet;
      const p1y = cur[1] + (v1y / d1) * fillet;
      const p2x = cur[0] + (v2x / d2) * fillet;
      const p2y = cur[1] + (v2y / d2) * fillet;

      ctx.lineTo(p1x, p1y);
      ctx.quadraticCurveTo(cur[0], cur[1], p2x, p2y);
    }
    ctx.closePath();
    return;
  }

  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < n - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];

    const v1x = prev[0] - cur[0];
    const v1y = prev[1] - cur[1];
    const v2x = next[0] - cur[0];
    const v2y = next[1] - cur[1];
    const d1 = Math.hypot(v1x, v1y);
    const d2 = Math.hypot(v2x, v2y);

    if (d1 < 0.1 || d2 < 0.1) {
      ctx.lineTo(cur[0], cur[1]);
      continue;
    }

    const fillet = Math.min(4.5, d1 * 0.45, d2 * 0.45);
    const p1x = cur[0] + (v1x / d1) * fillet;
    const p1y = cur[1] + (v1y / d1) * fillet;
    const p2x = cur[0] + (v2x / d2) * fillet;
    const p2y = cur[1] + (v2y / d2) * fillet;

    ctx.lineTo(p1x, p1y);
    ctx.quadraticCurveTo(cur[0], cur[1], p2x, p2y);
  }
  ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
}

/**
 * Samples the exact (x, y) position and unit tangent direction (dx, dy) along a polyline
 * at arc-length fraction `frac` in [0, 1].
 */
export function samplePolylinePoint(
  pts: Point2D[],
  cumLen: number[],
  totalLen: number,
  frac: number
): { x: number; y: number; dx: number; dy: number } {
  const n = pts.length;
  if (n === 0) return { x: 0, y: 0, dx: 1, dy: 0 };
  if (n === 1 || totalLen < 1e-4) return { x: pts[0][0], y: pts[0][1], dx: 1, dy: 0 };

  const clamped = Math.max(0, Math.min(1, frac));
  const target = clamped * totalLen;

  let idx = 0;
  while (idx < n - 2 && cumLen[idx + 1] < target) {
    idx++;
  }
  const segStart = cumLen[idx];
  const segLen = Math.max(1e-6, cumLen[idx + 1] - segStart);
  const localT = Math.max(0, Math.min(1, (target - segStart) / segLen));

  const a = pts[idx];
  const b = pts[idx + 1];
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const vLen = Math.hypot(vx, vy) || 1;

  return {
    x: a[0] + vx * localT,
    y: a[1] + vy * localT,
    dx: vx / vLen,
    dy: vy / vLen,
  };
}

/**
 * Slices an exact sub-polyline between arc-length fractions [startFrac, endFrac] in [0, 1].
 * Supports startFrac < endFrac (forward) cleanly.
 */
export function slicePolylineRange(
  pts: Point2D[],
  cumLen: number[],
  totalLen: number,
  startFrac: number,
  endFrac: number
): Point2D[] {
  const n = pts.length;
  if (n < 2 || totalLen < 1e-4) return [];
  const f0 = Math.max(0, Math.min(1, startFrac));
  const f1 = Math.max(0, Math.min(1, endFrac));
  if (f1 - f0 < 1e-4) return [];
  if (f0 <= 1e-4 && f1 >= 1 - 1e-4) return pts;

  const d0 = f0 * totalLen;
  const d1 = f1 * totalLen;
  const out: Point2D[] = [];

  for (let i = 0; i < n - 1; i++) {
    const s0 = cumLen[i];
    const s1 = cumLen[i + 1];
    if (s1 < d0 - 1e-6) continue;
    if (s0 > d1 + 1e-6) break;

    const segLen = Math.max(1e-6, s1 - s0);
    const a = pts[i];
    const b = pts[i + 1];

    const cStart = Math.max(d0, s0);
    const cEnd = Math.min(d1, s1);

    if (out.length === 0) {
      const t0 = (cStart - s0) / segLen;
      out.push([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0]);
    }

    const t1 = (cEnd - s0) / segLen;
    const endPt: Point2D = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
    const last = out[out.length - 1];
    if (Math.hypot(endPt[0] - last[0], endPt[1] - last[1]) > 0.05) {
      out.push(endPt);
    }
  }

  return out;
}
