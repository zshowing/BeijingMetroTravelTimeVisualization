import type {
  DisplayOptions,
  DualCombineMode,
  MetroDataset,
  MetroStation,
  PlannedRoute,
  ProjectionMode,
  ShortestPathResult,
} from '../types/metro';
import {
  ISOCHRONE_LEVELS,
  ISOCHRONE_PALETTE,
  getBandIndex,
  getBandNetworkContrast,
  getLevelColor,
  getUnreachedWaveAlpha,
  marchingSquares,
  renderHeatmapToCanvas,
  sampleIsochroneField,
  type IsochroneField,
} from './isochroneEngine';
import {
  lookupOfficialSegment,
  samplePolylinePoint,
  slicePolylineRange,
  traceOfficialPolyline,
  type CompiledNetwork,
  type Point2D,
} from './officialCurvePaths';

export interface ViewTransform {
  x: number;
  y: number;
  scale: number;
}

interface ScreenBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CanvasRenderCaches {
  heatmapCanvas: HTMLCanvasElement | null;
  heatmapField: IsochroneField | null;
  heatmapCacheKey: string;
  textWidthCache: Map<string, number>;
}

export interface RenderFrameParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  transform: ViewTransform;
  dataset: MetroDataset;
  compiledNetwork: CompiledNetwork;
  stationMap: Map<string, MetroStation>;
  lineColorMap: Map<string, string>;
  colocatedSecondary: Set<string>;
  coLocatedGroups: Map<string, MetroStation[]>;
  projection: ProjectionMode;
  isDark: boolean;
  displayOptions: DisplayOptions;
  originStation: string | null;
  originStationB: string | null;
  dualCombineMode: DualCombineMode;
  destinationStation: string | null;
  plannedRoute: PlannedRoute | null;
  activeLineFilter: string | null;
  activeHover: string | null;
  stationTimes: Map<string, number> | null;
  dijkstraResult: ShortestPathResult | null;
  isochroneField: IsochroneField | null;
  currentMinute: number;
  isAnimating: boolean;
  caches: CanvasRenderCaches;
}

function overlaps(a: ScreenBox, b: ScreenBox): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getCoords(st: MetroStation, projection: ProjectionMode): [number, number] {
  return projection === 'schematic' ? [st.sx, st.sy] : [st.rx, st.ry];
}

function measureTextCached(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string,
  cache: Map<string, number>
): number {
  const key = `${font}|${text}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  ctx.font = font;
  const w = ctx.measureText(text).width;
  if (cache.size > 4000) cache.clear();
  cache.set(key, w);
  return w;
}

interface ActiveTrainHead {
  x: number;
  y: number;
  dx: number;
  dy: number;
  color: string;
  contrast: number;
}

interface ActiveBeamTrail {
  points: Point2D[];
  color: string;
  contrast: number;
  tailWeight: number;
}

interface TrackSegmentDrawItem {
  points: Point2D[];
  color: string;
  style: 'solid' | 'express' | 'tram' | 'maglev';
  frontierFade: number;
}

function drawBackdropAndGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  transform: ViewTransform,
  isDark: boolean
): void {
  ctx.fillStyle = isDark ? '#0B101B' : '#F8FAFC';
  ctx.fillRect(0, 0, width, height);

  const gridSpacing = 80 * transform.scale;
  if (gridSpacing >= 18) {
    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.05)' : 'rgba(15, 23, 42, 0.036)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const startX = ((transform.x % gridSpacing) + gridSpacing) % gridSpacing;
    const startY = ((transform.y % gridSpacing) + gridSpacing) % gridSpacing;
    for (let x = startX; x < width; x += gridSpacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = startY; y < height; y += gridSpacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }
}

function drawIsochroneLayers(params: RenderFrameParams): void {
  const {
    ctx,
    transform,
    dataset,
    isDark,
    displayOptions,
    isochroneField,
    currentMinute,
    isAnimating,
    caches,
  } = params;

  if (!isochroneField) return;
  const mapW = dataset.meta.width;
  const mapH = dataset.meta.height;

  // Heatmap Band Fill
  if (displayOptions.showHeatmap) {
    if (!caches.heatmapCanvas) {
      caches.heatmapCanvas = document.createElement('canvas');
    }
    const cacheKey = `${currentMinute.toFixed(2)}_${isDark ? 1 : 0}`;
    if (caches.heatmapField !== isochroneField || caches.heatmapCacheKey !== cacheKey) {
      renderHeatmapToCanvas(caches.heatmapCanvas, isochroneField, currentMinute, isDark);
      caches.heatmapField = isochroneField;
      caches.heatmapCacheKey = cacheKey;
    }
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(caches.heatmapCanvas, 0, 0, mapW, mapH);
    ctx.restore();
  }

  // Marching Squares Contour Lines
  if (displayOptions.showContours) {
    const invScale = 1 / Math.sqrt(Math.max(0.5, transform.scale));

    for (let i = ISOCHRONE_LEVELS.length - 1; i >= 0; i--) {
      const level = ISOCHRONE_LEVELS[i];
      if (level > currentMinute) continue;
      const segs = isochroneField.contours.get(level);
      if (!segs || segs.length === 0) continue;

      const style = ISOCHRONE_PALETTE[i];
      const ringFade = Math.min(1, Math.max(0.15, (currentMinute - level + 1.5) / 2.2));
      ctx.strokeStyle = isDark ? style.darkHex : style.hex;
      ctx.lineWidth = style.contourWidth * invScale;
      ctx.globalAlpha = (isDark ? style.contourAlphaDark : style.contourAlphaLight) * ringFade;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let j = 0; j < segs.length; j += 4) {
        ctx.moveTo(segs[j], segs[j + 1]);
        ctx.lineTo(segs[j + 2], segs[j + 3]);
      }
      ctx.stroke();
    }

    // Live expanding frontier contour
    if (currentMinute > 0.1 && currentMinute < 120) {
      const isExactLevel = ISOCHRONE_LEVELS.some((lv) => Math.abs(lv - currentMinute) < 0.2);
      if (!isExactLevel || isAnimating) {
        const liveSegs = marchingSquares(
          isochroneField.values,
          isochroneField.cols,
          isochroneField.rows,
          isochroneField.stepX,
          isochroneField.stepY,
          currentMinute
        );
        if (liveSegs.length > 0) {
          const band = getBandIndex(currentMinute);
          const style = ISOCHRONE_PALETTE[band];
          ctx.strokeStyle = isDark ? style.darkHex : style.hex;
          ctx.lineWidth = Math.max(1.2, style.contourWidth * 1.12) * invScale;
          ctx.globalAlpha = Math.max(
            0.32,
            (isDark ? style.contourAlphaDark : style.contourAlphaLight) * 1.05
          );
          ctx.setLineDash([5.5 * invScale, 4 * invScale]);
          ctx.beginPath();
          for (let j = 0; j < liveSegs.length; j += 4) {
            ctx.moveTo(liveSegs[j], liveSegs[j + 1]);
            ctx.lineTo(liveSegs[j + 2], liveSegs[j + 3]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }
    ctx.globalAlpha = 1;
  }
}

function drawNetworkAndWaves(params: RenderFrameParams): {
  activeTrainHeads: ActiveTrainHead[];
  useDepthAttenuation: boolean;
  unreachedAlpha: number;
  waveFadeProgress: number;
} {
  const {
    ctx,
    transform,
    dataset,
    compiledNetwork,
    stationMap,
    projection,
    isDark,
    originStationB,
    activeLineFilter,
    stationTimes,
    dijkstraResult,
    isochroneField,
    currentMinute,
  } = params;

  const showIsochroneOverlay = isochroneField !== null;
  const baseLineWidth = Math.max(2.6, Math.min(5.2, 4.15 / Math.pow(transform.scale, 0.35)));
  const orderedLines = activeLineFilter
    ? [
        ...compiledNetwork.lines.filter((c) => c.line.name !== activeLineFilter),
        ...compiledNetwork.lines.filter((c) => c.line.name === activeLineFilter),
      ]
    : compiledNetwork.lines;

  const useDepthAttenuation = showIsochroneOverlay && !activeLineFilter && stationTimes !== null;
  const unreachedAlpha = useDepthAttenuation ? getUnreachedWaveAlpha(currentMinute) : 1;
  const waveFadeProgress = 1 - unreachedAlpha;

  const activeTrainHeads: ActiveTrainHead[] = [];
  const activeBeamTrails: ActiveBeamTrail[] = [];

  if (useDepthAttenuation && stationTimes) {
    if (waveFadeProgress > 0.01) {
      const underlayOpacity = Math.min(1, waveFadeProgress / 0.86) * (isDark ? 0.36 : 0.38);
      ctx.strokeStyle = isDark
        ? `rgba(71, 85, 105, ${underlayOpacity.toFixed(3)})`
        : `rgba(148, 163, 184, ${underlayOpacity.toFixed(3)})`;
      ctx.lineWidth = baseLineWidth * 0.78;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const compiled of orderedLines) {
        for (const poly of compiled.polylines) {
          traceOfficialPolyline(ctx, poly.points, poly.closed);
        }
      }
      ctx.stroke();
    }

    const unreachedSegments: TrackSegmentDrawItem[] = [];
    const bandBuckets: TrackSegmentDrawItem[][] = Array.from(
      { length: ISOCHRONE_PALETTE.length },
      () => []
    );

    const TAIL_WINDOW_MIN = 2.8;
    const isSingleOriginWave = !originStationB && dijkstraResult !== null;
    const nodeTimes = isSingleOriginWave ? dijkstraResult?.nodeTimes : undefined;
    const segDurations = isSingleOriginWave ? dijkstraResult?.segmentDurations : undefined;

    for (const compiled of orderedLines) {
      const { line, segments, style } = compiled;
      for (const seg of segments) {
        const tA = nodeTimes?.get(`${seg.from}@@${line.name}`) ?? stationTimes.get(seg.from);
        const tB = nodeTimes?.get(`${seg.to}@@${line.name}`) ?? stationTimes.get(seg.to);

        if (tA === undefined || tB === undefined) {
          unreachedSegments.push({ points: seg.points, color: line.color, style, frontierFade: 0 });
          continue;
        }

        // In dual-origin comparison mode, color segments cleanly by combined arrival time without directional train sparks
        if (!isSingleOriginWave) {
          const midT = Math.max(tA, tB);
          if (currentMinute <= Math.min(tA, tB)) {
            unreachedSegments.push({ points: seg.points, color: line.color, style, frontierFade: 0 });
          } else {
            const avgT = (tA + tB) * 0.5;
            const fade = Math.min(1, Math.max(0.25, (currentMinute - avgT) / 2.0));
            bandBuckets[getBandIndex(midT)].push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: fade,
            });
          }
          continue;
        }

        const rawDur =
          segDurations?.get(`${line.name}||${seg.from}||${seg.to}`) ??
          segDurations?.get(`${line.name}||${seg.to}||${seg.from}`) ??
          Math.max(0.4, Math.abs(tB - tA));
        const dur = Math.max(0.25, rawDur);

        const emitTrainRun = (
          startTime: number,
          endTime: number,
          fracStart: number,
          fracEnd: number
        ) => {
          const spanT = endTime - startTime;
          if (spanT <= 1e-4) return;

          if (currentMinute > 0.05) {
            const w0 = Math.max(startTime, currentMinute - TAIL_WINDOW_MIN);
            const w1 = Math.min(endTime, currentMinute);
            if (w1 > w0 + 0.015) {
              const u0 = (w0 - startTime) / spanT;
              const u1 = (w1 - startTime) / spanT;
              const p0 = fracStart + (fracEnd - fracStart) * u0;
              const p1 = fracStart + (fracEnd - fracStart) * u1;
              const trailPts = slicePolylineRange(
                seg.points,
                seg.cumLen,
                seg.totalLen,
                Math.min(p0, p1),
                Math.max(p0, p1)
              );
              if (trailPts.length >= 2) {
                const midAge = (currentMinute - (w0 + w1) * 0.5) / TAIL_WINDOW_MIN;
                activeBeamTrails.push({
                  points: trailPts,
                  color: line.color,
                  contrast: getBandNetworkContrast(w1),
                  tailWeight: Math.max(0.14, 1 - midAge * 0.9),
                });
              }
            }
          }

          if (startTime < currentMinute && currentMinute < endTime) {
            const u = (currentMinute - startTime) / spanT;
            const headFrac = fracStart + (fracEnd - fracStart) * u;
            const sample = samplePolylinePoint(seg.points, seg.cumLen, seg.totalLen, headFrac);
            const dirSign = fracEnd >= fracStart ? 1 : -1;
            activeTrainHeads.push({
              x: sample.x,
              y: sample.y,
              dx: sample.dx * dirSign,
              dy: sample.dy * dirSign,
              color: line.color,
              contrast: getBandNetworkContrast(currentMinute),
            });
          }
        };

        // Directed one-way segments (e.g. Capital Airport Express terminal loop) ONLY propagate from -> to
        if (seg.directed) {
          if (currentMinute <= tA) {
            unreachedSegments.push({ points: seg.points, color: line.color, style, frontierFade: 0 });
            continue;
          }
          const tEnd = tA + dur;
          emitTrainRun(tA, tEnd, 0, 1);
          if (currentMinute >= tEnd) {
            const midTime = (tA + tEnd) * 0.5;
            bandBuckets[getBandIndex(midTime)].push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: Math.min(1, Math.max(0, (currentMinute - midTime) / 2.0)),
            });
          } else {
            const u = Math.max(0, Math.min(1, (currentMinute - tA) / dur));
            const sweptPts = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, 0, u);
            if (sweptPts.length >= 2) {
              bandBuckets[getBandIndex(tA + u * dur * 0.5)].push({
                points: sweptPts,
                color: line.color,
                style,
                frontierFade: Math.min(1, Math.max(0.4, (currentMinute - tA) / 1.4)),
              });
            }
            const unsweptPts = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, u, 1);
            if (unsweptPts.length >= 2) {
              unreachedSegments.push({ points: unsweptPts, color: line.color, style, frontierFade: 0 });
            }
          }
          continue;
        }

        // Bidirectional segments
        const minT = Math.min(tA, tB);
        if (currentMinute <= minT) {
          unreachedSegments.push({ points: seg.points, color: line.color, style, frontierFade: 0 });
          continue;
        }

        const forwardFirst = tA <= tB;
        const tFirst = forwardFirst ? tA : tB;
        const tSecond = forwardFirst ? tB : tA;
        const hasOpposing = tSecond < tFirst + dur - 0.04;

        if (hasOpposing) {
          const tMeet = (tA + tB + dur) * 0.5;
          const meetFracFromA = Math.max(0.02, Math.min(0.98, (tMeet - tA) / dur));
          emitTrainRun(tA, tMeet, 0, meetFracFromA);
          emitTrainRun(tB, tMeet, 1, meetFracFromA);

          if (currentMinute >= tMeet) {
            const midTime = (tA + tB) * 0.5;
            bandBuckets[getBandIndex(midTime)].push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: Math.min(1, Math.max(0, (currentMinute - tMeet) / 1.8)),
            });
          } else {
            const progA = currentMinute > tA ? Math.min(meetFracFromA, (currentMinute - tA) / dur) : 0;
            const progB =
              currentMinute > tB ? Math.max(meetFracFromA, 1 - (currentMinute - tB) / dur) : 1;

            if (progA > 0.01) {
              const ptsA = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, 0, progA);
              if (ptsA.length >= 2) {
                bandBuckets[getBandIndex(tA + progA * dur * 0.5)].push({
                  points: ptsA,
                  color: line.color,
                  style,
                  frontierFade: Math.min(1, Math.max(0.35, (currentMinute - tA) / 1.5)),
                });
              }
            }
            if (progB < 0.99) {
              const ptsB = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, progB, 1);
              if (ptsB.length >= 2) {
                bandBuckets[getBandIndex(tB + (1 - progB) * dur * 0.5)].push({
                  points: ptsB,
                  color: line.color,
                  style,
                  frontierFade: Math.min(1, Math.max(0.35, (currentMinute - tB) / 1.5)),
                });
              }
            }
            if (progB - progA > 0.01) {
              const midPts = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, progA, progB);
              if (midPts.length >= 2) {
                unreachedSegments.push({ points: midPts, color: line.color, style, frontierFade: 0 });
              }
            }
          }
        } else {
          const tEnd = tFirst + dur;
          const fracStart = forwardFirst ? 0 : 1;
          const fracEnd = forwardFirst ? 1 : 0;
          emitTrainRun(tFirst, tEnd, fracStart, fracEnd);

          if (currentMinute >= tEnd) {
            const midTime = (tFirst + tEnd) * 0.5;
            bandBuckets[getBandIndex(midTime)].push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: Math.min(1, Math.max(0, (currentMinute - midTime) / 2.0)),
            });
          } else {
            const u = Math.max(0, Math.min(1, (currentMinute - tFirst) / dur));
            const sweptLo = forwardFirst ? 0 : 1 - u;
            const sweptHi = forwardFirst ? u : 1;
            const unsweptLo = forwardFirst ? u : 0;
            const unsweptHi = forwardFirst ? 1 : 1 - u;

            const sweptPts = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, sweptLo, sweptHi);
            if (sweptPts.length >= 2) {
              bandBuckets[getBandIndex(tFirst + u * dur * 0.5)].push({
                points: sweptPts,
                color: line.color,
                style,
                frontierFade: Math.min(1, Math.max(0.4, (currentMinute - tFirst) / 1.4)),
              });
            }
            const unsweptPts = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, unsweptLo, unsweptHi);
            if (unsweptPts.length >= 2) {
              unreachedSegments.push({ points: unsweptPts, color: line.color, style, frontierFade: 0 });
            }
          }
        }
      }
    }

    const casingColor = isDark ? 'rgba(11, 16, 27, 0.86)' : 'rgba(248, 250, 252, 0.94)';
    const casingExtra = 2.1 / Math.pow(transform.scale, 0.35);

    const drawSegmentGroup = (
      items: TrackSegmentDrawItem[],
      baseContrast: number,
      drawCasing: boolean,
      blendFromUnreached: boolean
    ) => {
      if (items.length === 0) return;
      const strokeW = baseLineWidth * (0.78 + 0.22 * baseContrast);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (drawCasing && baseContrast > 0.35) {
        ctx.strokeStyle = casingColor;
        ctx.lineWidth = strokeW + casingExtra;
        ctx.globalAlpha = baseContrast * 0.92;
        ctx.beginPath();
        for (const item of items) traceOfficialPolyline(ctx, item.points, false);
        ctx.stroke();
      }

      for (const item of items) {
        const effectiveContrast = blendFromUnreached
          ? unreachedAlpha + (baseContrast - unreachedAlpha) * item.frontierFade
          : baseContrast;
        const segAlpha = (isDark ? 0.95 : 0.96) * effectiveContrast;
        if (segAlpha <= 0.01) continue;
        const itemW = baseLineWidth * (0.78 + 0.22 * effectiveContrast);

        ctx.strokeStyle = item.color;
        ctx.lineWidth = itemW;
        ctx.globalAlpha = segAlpha;
        ctx.beginPath();
        traceOfficialPolyline(ctx, item.points, false);
        ctx.stroke();

        if (item.style !== 'solid') {
          ctx.strokeStyle = isDark ? '#0B101B' : '#FFFFFF';
          ctx.lineWidth = itemW * 0.34;
          ctx.globalAlpha = segAlpha * 0.95;
          if (item.style === 'tram') {
            const dashLen = Math.max(3.5, 5.5 / Math.pow(transform.scale, 0.35));
            ctx.setLineDash([dashLen, dashLen]);
          } else if (item.style === 'maglev') {
            const dashLen = Math.max(6, 9 / Math.pow(transform.scale, 0.35));
            ctx.setLineDash([dashLen, dashLen * 0.65]);
          }
          ctx.beginPath();
          traceOfficialPolyline(ctx, item.points, false);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    };

    drawSegmentGroup(unreachedSegments, unreachedAlpha, unreachedAlpha > 0.45, false);
    for (let b = ISOCHRONE_PALETTE.length - 1; b >= 0; b--) {
      drawSegmentGroup(bandBuckets[b], ISOCHRONE_PALETTE[b].networkContrast, b <= 2, true);
    }

    if (activeBeamTrails.length > 0) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (isDark) ctx.globalCompositeOperation = 'lighter';
      for (const trail of activeBeamTrails) {
        const beamVis = Math.max(0.28, 0.2 + 0.8 * trail.contrast) * trail.tailWeight;
        ctx.strokeStyle = trail.color;
        ctx.lineWidth = baseLineWidth * (isDark ? 2.6 : 2.15);
        ctx.globalAlpha = (isDark ? 0.34 : 0.24) * beamVis;
        ctx.beginPath();
        traceOfficialPolyline(ctx, trail.points, false);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      for (const trail of activeBeamTrails) {
        const beamVis = Math.max(0.32, 0.22 + 0.78 * trail.contrast) * trail.tailWeight;
        ctx.strokeStyle = isDark ? '#F0F9FF' : '#FFFFFF';
        ctx.lineWidth = Math.max(1.2, baseLineWidth * 0.5);
        ctx.globalAlpha = (isDark ? 0.9 : 0.88) * beamVis;
        ctx.beginPath();
        traceOfficialPolyline(ctx, trail.points, false);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  } else {
    ctx.strokeStyle = isDark ? 'rgba(11, 16, 27, 0.84)' : 'rgba(248, 250, 252, 0.94)';
    ctx.lineWidth = baseLineWidth + 2.2 / Math.pow(transform.scale, 0.35);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const compiled of orderedLines) {
      if (activeLineFilter && compiled.line.name !== activeLineFilter) continue;
      ctx.beginPath();
      for (const poly of compiled.polylines) traceOfficialPolyline(ctx, poly.points, poly.closed);
      ctx.stroke();
    }

    for (const compiled of orderedLines) {
      const { line, polylines, style } = compiled;
      const isLineDimmed = activeLineFilter !== null && line.name !== activeLineFilter;
      const isLineFocused = activeLineFilter === line.name;
      const strokeW = isLineFocused ? baseLineWidth * 1.4 : baseLineWidth;

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = line.color;
      ctx.lineWidth = strokeW;
      ctx.globalAlpha = isLineDimmed ? (isDark ? 0.18 : 0.2) : isDark ? 0.94 : 0.95;

      ctx.beginPath();
      for (const poly of polylines) traceOfficialPolyline(ctx, poly.points, poly.closed);
      ctx.stroke();

      if (!isLineDimmed && style !== 'solid') {
        ctx.strokeStyle = isDark ? '#0B101B' : '#FFFFFF';
        ctx.lineWidth = strokeW * 0.34;
        if (style === 'tram') {
          const dashLen = Math.max(3.5, 5.5 / Math.pow(transform.scale, 0.35));
          ctx.setLineDash([dashLen, dashLen]);
        } else if (style === 'maglev') {
          const dashLen = Math.max(6, 9 / Math.pow(transform.scale, 0.35));
          ctx.setLineDash([dashLen, dashLen * 0.65]);
        }
        ctx.beginPath();
        for (const poly of polylines) traceOfficialPolyline(ctx, poly.points, poly.closed);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Out-of-Station Virtual Transfer Dashed Connectors
  const drawnPairs = new Set<string>();
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.65)' : 'rgba(71, 85, 105, 0.6)';
  ctx.lineWidth = Math.max(1.2, 1.8 / Math.pow(transform.scale, 0.35));
  ctx.setLineDash([3.2, 2.8]);
  for (const vt of dataset.virtualTransfers) {
    const key = [vt.fromStation, vt.toStation].sort().join('||');
    if (drawnPairs.has(key)) continue;
    drawnPairs.add(key);
    const a = stationMap.get(vt.fromStation);
    const b = stationMap.get(vt.toStation);
    if (!a || !b) continue;
    const [ax, ay] = getCoords(a, projection);
    const [bx, by] = getCoords(b, projection);
    if (Math.hypot(ax - bx, ay - by) < 2) continue;

    if (useDepthAttenuation && stationTimes) {
      const tA = stationTimes.get(vt.fromStation);
      const tB = stationTimes.get(vt.toStation);
      const midT = tA !== undefined && tB !== undefined ? (tA + tB) * 0.5 : Infinity;
      if (midT <= currentMinute) {
        const fade = Math.min(1, Math.max(0, (currentMinute - midT) / 2.0));
        const target = getBandNetworkContrast(midT);
        ctx.globalAlpha = unreachedAlpha + (target - unreachedAlpha) * fade;
      } else {
        ctx.globalAlpha = unreachedAlpha;
      }
    } else {
      ctx.globalAlpha = 1;
    }

    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  return { activeTrainHeads, useDepthAttenuation, unreachedAlpha, waveFadeProgress };
}

function drawPlannedRouteOverlay(params: RenderFrameParams): void {
  const { ctx, transform, plannedRoute, stationMap, lineColorMap, projection, isDark } = params;
  if (!plannedRoute || plannedRoute.legs.length === 0) return;

  const baseW = Math.max(4.6, Math.min(7.5, 6.2 / Math.pow(transform.scale, 0.35)));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const leg of plannedRoute.legs) {
    if (leg.kind === 'ride' && leg.stations.length >= 2) {
      const legColor = lineColorMap.get(leg.line) || (isDark ? '#38BDF8' : '#0284C7');
      const segPolys: Point2D[][] = [];
      for (let i = 0; i < leg.stations.length - 1; i++) {
        const pts = lookupOfficialSegment(
          leg.line,
          leg.stations[i],
          leg.stations[i + 1],
          stationMap,
          projection
        );
        if (pts.length >= 2) segPolys.push(pts);
      }

      // Outer luminous halo
      ctx.strokeStyle = hexToRgba(legColor, isDark ? 0.42 : 0.28);
      ctx.lineWidth = baseW * 2.15;
      ctx.beginPath();
      for (const pts of segPolys) traceOfficialPolyline(ctx, pts, false);
      ctx.stroke();

      // High-contrast casing
      ctx.strokeStyle = isDark ? '#0B101B' : '#FFFFFF';
      ctx.lineWidth = baseW * 1.38;
      ctx.beginPath();
      for (const pts of segPolys) traceOfficialPolyline(ctx, pts, false);
      ctx.stroke();

      // Solid vivid route ribbon
      ctx.strokeStyle = legColor;
      ctx.lineWidth = baseW;
      ctx.beginPath();
      for (const pts of segPolys) traceOfficialPolyline(ctx, pts, false);
      ctx.stroke();

      // Crisp inner highlight filament
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.lineWidth = Math.max(1.1, baseW * 0.26);
      ctx.beginPath();
      for (const pts of segPolys) traceOfficialPolyline(ctx, pts, false);
      ctx.stroke();
    } else if (leg.kind === 'virtual-transfer' && leg.stations.length === 2) {
      const a = stationMap.get(leg.stations[0]);
      const b = stationMap.get(leg.stations[1]);
      if (a && b) {
        const [ax, ay] = getCoords(a, projection);
        const [bx, by] = getCoords(b, projection);
        ctx.strokeStyle = isDark ? '#F8FAFC' : '#0F172A';
        ctx.lineWidth = Math.max(2.2, baseW * 0.55);
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  ctx.restore();
}

function drawStationsAndEffects(
  params: RenderFrameParams,
  waveState: {
    activeTrainHeads: ActiveTrainHead[];
    useDepthAttenuation: boolean;
    unreachedAlpha: number;
  }
): void {
  const {
    ctx,
    transform,
    dataset,
    stationMap,
    lineColorMap,
    colocatedSecondary,
    coLocatedGroups,
    projection,
    isDark,
    originStation,
    originStationB,
    destinationStation,
    plannedRoute,
    activeLineFilter,
    activeHover,
    stationTimes,
    dijkstraResult,
    currentMinute,
  } = params;
  const { activeTrainHeads, useDepthAttenuation, unreachedAlpha } = waveState;

  const nodeBaseR = Math.max(2.3, Math.min(4.6, 3.45 / Math.pow(transform.scale, 0.35)));
  const routeStationSet = new Set<string>();
  const routeTransferSet = new Set<string>();
  if (plannedRoute) {
    for (const leg of plannedRoute.legs) {
      for (const st of leg.stations) routeStationSet.add(st);
      if (leg.kind === 'transfer' || leg.kind === 'virtual-transfer') {
        for (const st of leg.stations) routeTransferSet.add(st);
      }
    }
  }

  // Draw normal stations first, then highlighted route/hover/origin/destination stations on top (no O(N log N) sort per frame!)
  const topStations: MetroStation[] = [];
  const drawStationNode = (st: MetroStation) => {
    const [sx, sy] = getCoords(st, projection);
    const isOriginA = st.name === originStation;
    const isOriginB = st.name === originStationB;
    const isDest = st.name === destinationStation;
    const isHovered = st.name === activeHover;
    const isOnRoute = routeStationSet.has(st.name);
    const isRouteTransfer = routeTransferSet.has(st.name);
    const group = coLocatedGroups.get(st.name);
    const isCoLocatedVirtual = Boolean(group && group.length > 1);
    const effectiveTransfer = st.isTransfer || isCoLocatedVirtual;

    if (
      isCoLocatedVirtual &&
      !isOriginA &&
      !isOriginB &&
      !isDest &&
      !isHovered &&
      !isOnRoute &&
      colocatedSecondary.has(st.name)
    ) {
      return;
    }

    const lineMatchesFilter =
      !activeLineFilter ||
      st.lines.includes(activeLineFilter) ||
      Boolean(group?.some((g) => g.lines.includes(activeLineFilter)));
    const dimmed = !lineMatchesFilter && !isOriginA && !isOriginB && !isDest && !isHovered && !isOnRoute;

    const time = stationTimes?.get(st.name);
    const reached = time !== undefined && time <= currentMinute;

    let stationAlpha = dimmed ? 0.24 : 1;
    let depthScale = 1;
    if (useDepthAttenuation && !isOriginA && !isOriginB && !isDest && !isHovered && !isOnRoute) {
      const unreachedNodeAlpha = Math.max(0.18, unreachedAlpha);
      if (reached && time !== undefined) {
        const contrast = getBandNetworkContrast(time);
        const targetAlpha = 0.14 + 0.86 * contrast;
        const frontierFade = Math.min(1, Math.max(0, (currentMinute - time) / 1.8));
        stationAlpha = unreachedNodeAlpha + (targetAlpha - unreachedNodeAlpha) * frontierFade;
        const effContrast = unreachedAlpha + (contrast - unreachedAlpha) * frontierFade;
        depthScale = 0.82 + 0.18 * effContrast;
      } else {
        stationAlpha = unreachedNodeAlpha;
        depthScale = 0.82 + 0.18 * unreachedAlpha;
      }
    }

    let r = (effectiveTransfer ? nodeBaseR * 1.52 : nodeBaseR) * depthScale;
    if (isOnRoute) r = (isRouteTransfer ? nodeBaseR * 1.68 : nodeBaseR * 1.25);
    if (isHovered) r = (effectiveTransfer ? nodeBaseR * 1.52 : nodeBaseR) * 1.4;
    if (isOriginA || isOriginB || isDest) r = nodeBaseR * 2.1;

    ctx.globalAlpha = stationAlpha;

    if (isCoLocatedVirtual && !dimmed && stationAlpha > 0.28) {
      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.72)' : 'rgba(51, 65, 85, 0.65)';
      ctx.lineWidth = Math.max(1.0, 1.35 / Math.pow(transform.scale, 0.35));
      ctx.setLineDash([2.4, 2.0]);
      ctx.beginPath();
      ctx.arc(sx, sy, r + Math.max(2.2, 2.8 / Math.pow(transform.scale, 0.35)), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (isOriginA || isOriginB || isDest) {
      const beaconColor = isDest
        ? isDark
          ? '#F43F5E'
          : '#E11D48'
        : isOriginB
          ? isDark
            ? '#FB923C'
            : '#EA580C'
          : isDark
            ? '#38BDF8'
            : '#0284C7';

      ctx.fillStyle = hexToRgba(beaconColor, isDark ? 0.18 : 0.13);
      ctx.beginPath();
      ctx.arc(sx, sy, r * 2.65, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hexToRgba(beaconColor, isDark ? 0.58 : 0.48);
      ctx.lineWidth = Math.max(1.0, 1.4 / Math.pow(transform.scale, 0.4));
      ctx.beginPath();
      ctx.arc(sx, sy, r * 1.65, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = beaconColor;
      ctx.strokeStyle = isDark ? '#0B101B' : '#FFFFFF';
      ctx.lineWidth = Math.max(1.6, 2.4 / Math.pow(transform.scale, 0.4));
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (isOnRoute) {
      ctx.fillStyle = isDark ? '#0B101B' : '#FFFFFF';
      ctx.strokeStyle = isRouteTransfer
        ? isDark
          ? '#FDE047'
          : '#CA8A04'
        : isDark
          ? '#F8FAFC'
          : '#0F172A';
      ctx.lineWidth = Math.max(1.4, (isRouteTransfer ? 2.4 : 1.7) / Math.pow(transform.scale, 0.35));
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (reached && time !== undefined) {
      const bandHex = getLevelColor(time, isDark);
      ctx.fillStyle = isDark ? '#0B101B' : '#FFFFFF';
      ctx.strokeStyle = bandHex;
      ctx.lineWidth = Math.max(
        1.1,
        (effectiveTransfer ? 2.05 : 1.45) / Math.pow(transform.scale, 0.35)
      );
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (effectiveTransfer) {
        ctx.fillStyle = bandHex;
        ctx.beginPath();
        ctx.arc(sx, sy, r * 0.36, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      const primaryLineColor = lineColorMap.get(st.lines[0]) || '#64748B';
      ctx.fillStyle = isDark ? '#0F172A' : '#FFFFFF';
      ctx.strokeStyle = effectiveTransfer
        ? isDark
          ? '#E2E8F0'
          : '#1E293B'
        : primaryLineColor;
      ctx.lineWidth = Math.max(
        1.0,
        (effectiveTransfer ? 1.85 : 1.35) / Math.pow(transform.scale, 0.35)
      );
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (effectiveTransfer) {
        ctx.fillStyle = isDark ? '#94A3B8' : '#334155';
        ctx.beginPath();
        ctx.arc(sx, sy, r * 0.34, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  for (const st of dataset.stations) {
    if (
      st.name === originStation ||
      st.name === originStationB ||
      st.name === destinationStation ||
      st.name === activeHover ||
      routeStationSet.has(st.name)
    ) {
      topStations.push(st);
    } else {
      drawStationNode(st);
    }
  }
  // Ensure origins & destination render last among elevated nodes
  topStations.sort((a, b) => {
    const score = (s: MetroStation) =>
      s.name === originStation ? 5 : s.name === destinationStation ? 4 : s.name === originStationB ? 4 : s.name === activeHover ? 3 : 1;
    return score(a) - score(b);
  });
  for (const st of topStations) drawStationNode(st);

  // Transfer Ripples, Exact Shortest-Path Virtual Walk Pulses, and Train Head Sparks
  if (useDepthAttenuation && !originStationB && dijkstraResult && currentMinute > 0.05) {
    const invPow = 1 / Math.pow(transform.scale, 0.38);

    for (const pulse of dijkstraResult.transferPulses) {
      if (currentMinute < pulse.startTime || currentMinute >= pulse.endTime) continue;
      const st = stationMap.get(pulse.station);
      if (!st) continue;
      const [sx, sy] = getCoords(st, projection);
      const p = (currentMinute - pulse.startTime) / Math.max(0.25, pulse.endTime - pulse.startTime);
      const toColor = lineColorMap.get(pulse.toLine) || (isDark ? '#38BDF8' : '#0284C7');
      const vis = Math.max(0.32, 0.22 + 0.78 * getBandNetworkContrast(currentMinute));

      ctx.strokeStyle = toColor;
      ctx.lineWidth = Math.max(1.0, 1.65 * invPow);
      ctx.globalAlpha = (1 - p) * 0.76 * vis;
      ctx.beginPath();
      ctx.arc(sx, sy, nodeBaseR * (1.5 + p * 2.5), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Exact shortest-path-tree virtual transfer walk pulses (parentKind === 3)
    for (const walk of dijkstraResult.virtualTransferPulses) {
      if (currentMinute < walk.startTime || currentMinute >= walk.endTime) continue;
      const fromSt = stationMap.get(walk.fromStation);
      const toSt = stationMap.get(walk.toStation);
      if (!fromSt || !toSt) continue;
      const [ax, ay] = getCoords(fromSt, projection);
      const [bx, by] = getCoords(toSt, projection);
      const u = (currentMinute - walk.startTime) / Math.max(0.25, walk.endTime - walk.startTime);
      const vis = Math.max(0.35, 0.25 + 0.75 * getBandNetworkContrast(currentMinute));

      ctx.globalAlpha = 0.85 * vis;
      ctx.fillStyle = isDark ? '#E0F2FE' : '#0284C7';
      ctx.beginPath();
      ctx.arc(ax + (bx - ax) * u, ay + (by - ay) * u, Math.max(2.0, 2.8 * invPow), 0, Math.PI * 2);
      ctx.fill();
    }

    if (activeTrainHeads.length > 0) {
      const headHaloBase = Math.max(6.2, 11.0 * invPow);
      const capLen = Math.max(3.6, 5.8 * invPow);
      const capWid = Math.max(1.8, 2.7 * invPow);

      for (const head of activeTrainHeads) {
        const vis = Math.max(0.32, 0.24 + 0.76 * head.contrast);
        const haloR = headHaloBase * (0.76 + 0.24 * head.contrast);

        const grad = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, haloR);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(0.95 * vis).toFixed(3)})`);
        grad.addColorStop(
          0.34,
          hexToRgba(head.color, Number(((isDark ? 0.72 : 0.56) * vis).toFixed(3)))
        );
        grad.addColorStop(1, hexToRgba(head.color, 0));

        ctx.globalAlpha = 1;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(head.x, head.y, haloR, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.translate(head.x, head.y);
        ctx.rotate(Math.atan2(head.dy, head.dx));
        ctx.globalAlpha = Math.min(1, 0.96 * vis);
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = head.color;
        ctx.lineWidth = Math.max(0.9, 1.2 * invPow);
        ctx.beginPath();
        ctx.roundRect(-capLen * 0.5, -capWid * 0.5, capLen, capWid, capWid * 0.5);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
  }
  ctx.globalAlpha = 1;
}

function drawBadgesAndLabels(
  params: RenderFrameParams,
  waveState: {
    useDepthAttenuation: boolean;
    unreachedAlpha: number;
    waveFadeProgress: number;
  }
): void {
  const {
    ctx,
    width,
    height,
    transform,
    dataset,
    compiledNetwork,
    colocatedSecondary,
    projection,
    isDark,
    displayOptions,
    originStation,
    originStationB,
    destinationStation,
    plannedRoute,
    activeLineFilter,
    activeHover,
    stationTimes,
    isochroneField,
    currentMinute,
    caches,
  } = params;
  const { useDepthAttenuation, unreachedAlpha, waveFadeProgress } = waveState;
  const showIsochroneOverlay = isochroneField !== null;

  const placedBoxes: ScreenBox[] = [];
  const badgeFont = '700 10px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif';
  ctx.font = badgeFont;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  for (const compiled of compiledNetwork.lines) {
    if (activeLineFilter && compiled.line.name !== activeLineFilter) continue;
    for (const badge of compiled.badges) {
      const sx = badge.x * transform.scale + transform.x;
      const sy = badge.y * transform.scale + transform.y;
      if (sx < -40 || sx > width + 40 || sy < -20 || sy > height + 20) continue;

      const textW = measureTextCached(ctx, badgeFont, badge.label, caches.textWidthCache);
      const badgeW = Math.max(18, textW + 9);
      const badgeH = 16;
      const box: ScreenBox = {
        x1: sx - badgeW / 2 - 2,
        y1: sy - badgeH / 2 - 2,
        x2: sx + badgeW / 2 + 2,
        y2: sy + badgeH / 2 + 2,
      };

      let collides = false;
      for (let k = 0; k < placedBoxes.length; k++) {
        if (overlaps(box, placedBoxes[k])) {
          collides = true;
          break;
        }
      }
      if (collides) continue;
      placedBoxes.push(box);

      let badgeAlpha = 1;
      if (useDepthAttenuation && isochroneField) {
        const t = sampleIsochroneField(isochroneField, badge.x, badge.y);
        const baseAhead = Math.max(0.16, unreachedAlpha);
        if (t <= currentMinute) {
          const target = 0.18 + 0.82 * getBandNetworkContrast(t);
          const fade = Math.min(1, Math.max(0, (currentMinute - t) / 2.2));
          badgeAlpha = baseAhead + (target - baseAhead) * fade;
        } else {
          badgeAlpha = baseAhead;
        }
      }
      ctx.globalAlpha = badgeAlpha;

      ctx.fillStyle = badge.color;
      ctx.beginPath();
      ctx.roundRect(sx - badgeW / 2, sy - badgeH / 2, badgeW, badgeH, 4);
      ctx.fill();

      const upper = badge.color.toUpperCase();
      const isLightBadge = upper === '#F4E636' || upper === '#ECC475';
      ctx.fillStyle = isLightBadge ? '#0F172A' : '#FFFFFF';
      ctx.font = badgeFont;
      ctx.fillText(badge.label, sx, sy + 0.5);
    }
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'left';

  // Route transfer stations get boosted priority so the route is immediately readable
  const routeTransferSet = new Set<string>();
  if (plannedRoute) {
    for (const leg of plannedRoute.legs) {
      if (leg.kind === 'transfer' || leg.kind === 'virtual-transfer') {
        for (const st of leg.stations) routeTransferSet.add(st);
      }
    }
  }

  if (
    displayOptions.showLabels ||
    displayOptions.showTimes ||
    activeHover ||
    originStation ||
    originStationB ||
    destinationStation
  ) {
    interface LabelCandidate {
      st: MetroStation;
      priority: number;
      force: boolean;
      tag?: string;
      accentColor?: string;
    }

    const candidates: LabelCandidate[] = [];
    for (const st of dataset.stations) {
      const isOriginA = st.name === originStation;
      const isOriginB = st.name === originStationB;
      const isDest = st.name === destinationStation;
      const isHovered = st.name === activeHover;
      const isRouteXfer = routeTransferSet.has(st.name);

      if (
        colocatedSecondary.has(st.name) &&
        !isOriginA &&
        !isOriginB &&
        !isDest &&
        !isHovered &&
        !isRouteXfer
      ) {
        continue;
      }

      const lineMatchesFilter = !activeLineFilter || st.lines.includes(activeLineFilter);
      if (!lineMatchesFilter && !isOriginA && !isOriginB && !isDest && !isHovered && !isRouteXfer) {
        continue;
      }

      let priority = 10;
      let force = false;
      let tag: string | undefined;
      let accentColor: string | undefined;

      const stTime = stationTimes?.get(st.name);
      const stReached = stTime !== undefined && stTime <= currentMinute;

      if (isHovered) {
        priority = 1000;
        force = true;
      } else if (isOriginA) {
        priority = 960;
        force = true;
        tag = originStationB ? '起点A' : '起点';
        accentColor = isDark ? '#38BDF8' : '#0284C7';
      } else if (isDest) {
        priority = 955;
        force = true;
        tag = '终点';
        accentColor = isDark ? '#F43F5E' : '#E11D48';
      } else if (isOriginB) {
        priority = 950;
        force = true;
        tag = '起点B';
        accentColor = isDark ? '#FB923C' : '#EA580C';
      } else if (isRouteXfer) {
        priority = 900;
        force = true;
        tag = '换乘';
        accentColor = isDark ? '#FDE047' : '#CA8A04';
      } else {
        if (st.badge) priority = 320;
        else if (st.isTransfer) priority = 220 + st.lines.length * 15;
        else priority = 50;

        if (useDepthAttenuation && stReached && stTime !== undefined && waveFadeProgress > 0.05) {
          const ramp = Math.min(1, waveFadeProgress / 0.45);
          if (stTime <= 10) priority += Math.round(260 * ramp);
          else if (stTime <= 20) priority += Math.round(180 * ramp);
          else if (stTime <= 30) priority += Math.round(110 * ramp);
          else if (stTime <= 45) priority += Math.round(45 * ramp);
        }
      }

      candidates.push({ st, priority, force, tag, accentColor });
    }

    candidates.sort((a, b) => b.priority - a.priority);

    const zoomFactor = transform.scale;
    const baseFontSize = zoomFactor > 1.9 ? 12 : zoomFactor > 1.1 ? 11 : 10.5;
    const timeFontSize = zoomFactor > 1.9 ? 10.5 : 9.5;
    const forceFont = `600 ${baseFontSize + 1}px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif`;
    const transferFont = `600 ${baseFontSize}px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif`;
    const normalFont = `500 ${baseFontSize}px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif`;
    const timeFont = `600 ${timeFontSize}px "JetBrains Mono", ui-monospace, monospace`;

    for (const item of candidates) {
      const { st, force, tag, accentColor } = item;
      const [mx, my] = getCoords(st, projection);
      const sx = mx * transform.scale + transform.x;
      const sy = my * transform.scale + transform.y;

      if (sx < -60 || sx > width + 60 || sy < -30 || sy > height + 30) continue;

      const time = stationTimes?.get(st.name);
      const reached = time !== undefined && time <= currentMinute;
      const isAnchorOrigin = st.name === originStation || st.name === originStationB;
      const showTimeStr =
        displayOptions.showTimes &&
        time !== undefined &&
        (reached || st.name === destinationStation) &&
        !isAnchorOrigin;

      const showName = displayOptions.showLabels || force;
      if (!showName && !showTimeStr) continue;

      const cleanName =
        !force && st.name.includes('(') ? st.name.replace(/\([^)]*\)/g, '') : st.name;
      const labelText = tag ? `${tag} · ${st.name}` : cleanName;
      const timeText = showTimeStr ? `${Math.round(time!)}m` : '';

      const labelFont = force ? forceFont : st.isTransfer ? transferFont : normalFont;
      const nameW = showName
        ? measureTextCached(ctx, labelFont, labelText, caches.textWidthCache)
        : 0;
      const timeW = showTimeStr
        ? measureTextCached(ctx, timeFont, timeText, caches.textWidthCache) + (showName ? 5 : 2)
        : 0;

      const totalW = nameW + timeW + (force ? 12 : 4);
      const totalH = force ? baseFontSize + 9 : baseFontSize + 4;

      const axis = compiledNetwork.stationTrackAxes.get(st.name) || 'd';
      const dotGap = force ? 11 : 8;
      const anchorCandidates: Array<[number, number]> = force
        ? [
            [sx + dotGap, sy - totalH / 2],
            [sx - dotGap - totalW, sy - totalH / 2],
            [sx - totalW / 2, sy - dotGap - totalH],
          ]
        : axis === 'h'
          ? [
              [sx - totalW / 2, sy - dotGap - totalH + 1],
              [sx - totalW / 2, sy + dotGap - 1],
              [sx + dotGap, sy - totalH / 2],
              [sx - dotGap - totalW, sy - totalH / 2],
            ]
          : [
              [sx + dotGap, sy - totalH / 2],
              [sx - dotGap - totalW, sy - totalH / 2],
              [sx - totalW / 2, sy - dotGap - totalH + 1],
              [sx - totalW / 2, sy + dotGap - 1],
            ];

      if (!force && !st.isTransfer && !st.badge && zoomFactor < 0.78 && !showTimeStr) continue;

      let chosenPos: [number, number] | null = null;
      let chosenBox: ScreenBox | null = null;

      for (const [bx, by] of anchorCandidates) {
        const box: ScreenBox = {
          x1: bx - 2,
          y1: by - 1.5,
          x2: bx + totalW + 2,
          y2: by + totalH + 1.5,
        };
        let collides = false;
        for (let k = 0; k < placedBoxes.length; k++) {
          if (overlaps(box, placedBoxes[k])) {
            collides = true;
            break;
          }
        }
        if (!collides) {
          chosenPos = [bx, by];
          chosenBox = box;
          break;
        }
      }

      if (!chosenPos || !chosenBox) {
        if (!force) continue;
        const [bx, by] = anchorCandidates[0];
        chosenPos = [bx, by];
        chosenBox = { x1: bx - 2, y1: by - 1.5, x2: bx + totalW + 2, y2: by + totalH + 1.5 };
      }

      placedBoxes.push(chosenBox);
      const [bx, by] = chosenPos;

      if (force) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.94)' : 'rgba(255, 255, 255, 0.96)';
        ctx.strokeStyle =
          accentColor || (isDark ? 'rgba(148,163,184,0.4)' : 'rgba(15,23,42,0.18)');
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.roundRect(bx, by, totalW, totalH, 5);
        ctx.fill();
        ctx.stroke();

        ctx.font = forceFont;
        ctx.fillStyle = isDark ? '#F8FAFC' : '#0F172A';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, bx + 6, by + totalH / 2 + 0.5);

        if (showTimeStr) {
          ctx.font = timeFont;
          ctx.fillStyle = getLevelColor(time!, isDark);
          ctx.fillText(timeText, bx + 6 + nameW + 5, by + totalH / 2 + 0.5);
        }
      } else {
        let labelAlpha = 1;
        if (useDepthAttenuation) {
          const aheadAlpha = Math.max(0.18, unreachedAlpha);
          if (reached && time !== undefined) {
            const contrast = getBandNetworkContrast(time);
            const targetAlpha = 0.2 + 0.8 * contrast;
            const fade = Math.min(1, Math.max(0, (currentMinute - time) / 1.8));
            labelAlpha = aheadAlpha + (targetAlpha - aheadAlpha) * fade;
          } else {
            labelAlpha = aheadAlpha;
          }
        }
        ctx.globalAlpha = labelAlpha;

        const tx = bx + 2;
        const ty = by + totalH / 2;
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3.4;
        ctx.strokeStyle = isDark ? 'rgba(11, 16, 27, 0.9)' : 'rgba(248, 250, 252, 0.94)';

        if (showName) {
          ctx.font = labelFont;
          ctx.fillStyle = isDark
            ? st.isTransfer
              ? '#E2E8F0'
              : '#94A3B8'
            : st.isTransfer
              ? '#0F172A'
              : '#475569';
          ctx.strokeText(labelText, tx, ty);
          ctx.fillText(labelText, tx, ty);
        }

        if (showTimeStr) {
          const timeX = showName ? tx + nameW + 4 : tx;
          ctx.font = timeFont;
          ctx.fillStyle = getLevelColor(time!, isDark);
          ctx.strokeText(timeText, timeX, ty);
          ctx.fillText(timeText, timeX, ty);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  // Topographic Contour Ring Labels (10分, 20分, 30分, 60分)
  if (showIsochroneOverlay && displayOptions.showContours && isochroneField) {
    const milestoneIndices = [0, 1, 2, 5];
    const contourFont = '600 10px "JetBrains Mono", "Noto Sans SC", monospace';
    ctx.font = contourFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4.2;
    ctx.strokeStyle = isDark ? 'rgba(11, 16, 27, 0.92)' : 'rgba(248, 250, 252, 0.96)';

    for (const idx of milestoneIndices) {
      const style = ISOCHRONE_PALETTE[idx];
      const level = style.level;
      if (level > currentMinute - 0.5) continue;
      const segs = isochroneField.contours.get(level);
      if (!segs || segs.length < 16) continue;

      const label = `${level}分`;
      const w = measureTextCached(ctx, contourFont, label, caches.textWidthCache) + 8;
      const h = 14;
      const stride = Math.max(4, Math.floor(segs.length / 4 / 24) * 4);

      let placed = false;
      for (let j = 0; j < segs.length && !placed; j += stride) {
        const mx = (segs[j] + segs[j + 2]) * 0.5;
        const my = (segs[j + 1] + segs[j + 3]) * 0.5;
        const sx = mx * transform.scale + transform.x;
        const sy = my * transform.scale + transform.y;
        if (sx < 72 || sx > width - 72 || sy < 78 || sy > height - 96) continue;

        const box: ScreenBox = {
          x1: sx - w / 2 - 4,
          y1: sy - h / 2 - 4,
          x2: sx + w / 2 + 4,
          y2: sy + h / 2 + 4,
        };
        let collides = false;
        for (let k = 0; k < placedBoxes.length; k++) {
          if (overlaps(box, placedBoxes[k])) {
            collides = true;
            break;
          }
        }
        if (collides) continue;

        placedBoxes.push(box);
        ctx.globalAlpha = Math.min(
          0.95,
          (isDark ? style.contourAlphaDark : style.contourAlphaLight) + 0.14
        );
        ctx.fillStyle = isDark ? style.darkHex : style.hex;
        ctx.strokeText(label, sx, sy);
        ctx.fillText(label, sx, sy);
        placed = true;
      }
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }
}

/**
 * Main entry point to render one HiDPI frame of the vector metro isochrone map.
 */
export function renderMetroMapFrame(params: RenderFrameParams): void {
  const { ctx, width, height, dpr, transform, isDark } = params;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  drawBackdropAndGrid(ctx, width, height, transform, isDark);

  ctx.save();
  ctx.translate(transform.x, transform.y);
  ctx.scale(transform.scale, transform.scale);

  drawIsochroneLayers(params);
  const waveState = drawNetworkAndWaves(params);
  drawPlannedRouteOverlay(params);
  drawStationsAndEffects(params, waveState);

  ctx.restore();

  drawBadgesAndLabels(params, waveState);
  ctx.restore();
}

/**
 * Composites the live canvas onto an offscreen canvas with title card, legend, and attribution
 * so exported PNGs are immediately self-explanatory when shared.
 */
export function exportAnnotatedPng(
  sourceCanvas: HTMLCanvasElement,
  options: {
    originStation: string | null;
    originStationB: string | null;
    dualCombineMode: DualCombineMode;
    plannedRoute: PlannedRoute | null;
    currentMinute: number;
    projection: ProjectionMode;
    isDark: boolean;
  }
): string {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas.toDataURL('image/png');

  ctx.drawImage(sourceCanvas, 0, 0);

  const dpr = Math.max(1, sourceCanvas.width / Math.max(1, sourceCanvas.clientWidth || sourceCanvas.width));
  const w = sourceCanvas.width / dpr;
  const h = sourceCanvas.height / dpr;

  ctx.save();
  ctx.scale(dpr, dpr);

  const panelBg = options.isDark ? 'rgba(15, 23, 42, 0.90)' : 'rgba(255, 255, 255, 0.92)';
  const borderCol = options.isDark ? 'rgba(51, 65, 85, 0.85)' : 'rgba(226, 232, 240, 0.95)';
  const textPrimary = options.isDark ? '#F8FAFC' : '#0F172A';
  const textMuted = options.isDark ? '#94A3B8' : '#475569';

  // Top-left title & summary badge
  const titleText = options.originStation
    ? options.originStationB
      ? `${options.originStation} & ${options.originStationB} · ${
          options.dualCombineMode === 'max' ? '共同可达' : '平均耗时'
        }等时图`
      : `${options.originStation}出发 · ${Math.round(options.currentMinute)}分钟地铁等时图`
    : '北京地铁矢量线网图';

  const subParts: string[] = [
    options.projection === 'schematic' ? '官方线网投影' : '真实地理比例',
  ];
  if (options.plannedRoute) {
    subParts.push(
      `路线: ${options.plannedRoute.origin} → ${options.plannedRoute.destination} (${Math.round(
        options.plannedRoute.totalMinutes
      )}分 · ¥${options.plannedRoute.fare.totalFare})`
    );
  }
  const subText = subParts.join('  ·  ');

  ctx.font = '700 14px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif';
  const titleW = ctx.measureText(titleText).width;
  ctx.font = '500 11px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif';
  const subW = ctx.measureText(subText).width;
  const cardW = Math.min(w - 32, Math.max(titleW, subW) + 28);
  const cardH = 52;

  ctx.fillStyle = panelBg;
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(16, 16, cardW, cardH, 10);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = textPrimary;
  ctx.font = '700 14px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText(titleText, 30, 26);

  ctx.fillStyle = textMuted;
  ctx.font = '500 11px "Plus Jakarta Sans", "Noto Sans SC", -apple-system, sans-serif';
  ctx.fillText(subText, 30, 46);

  // Bottom-left color band legend (when origin selected)
  if (options.originStation) {
    const legendPadX = 12;
    const itemW = 36;
    const legendW = legendPadX * 2 + ISOCHRONE_PALETTE.length * itemW;
    const legendH = 38;
    const lx = 16;
    const ly = h - legendH - 16;

    ctx.fillStyle = panelBg;
    ctx.strokeStyle = borderCol;
    ctx.beginPath();
    ctx.roundRect(lx, ly, legendW, legendH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    ISOCHRONE_PALETTE.forEach((band, i) => {
      const ix = lx + legendPadX + i * itemW;
      const active = options.currentMinute >= band.level - 0.5;
      ctx.fillStyle = options.isDark ? band.darkHex : band.hex;
      ctx.globalAlpha = active ? 0.92 : 0.22;
      ctx.beginPath();
      ctx.roundRect(ix + 2, ly + 8, itemW - 4, 8, 2);
      ctx.fill();

      ctx.globalAlpha = active ? 0.95 : 0.45;
      ctx.fillStyle = textMuted;
      ctx.fillText(`${band.level}m`, ix + itemW / 2, ly + 20);
    });
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }

  // Bottom-right subtle attribution watermark
  ctx.font = '500 10.5px "Plus Jakarta Sans", "Noto Sans SC", sans-serif';
  ctx.fillStyle = textMuted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText('北京地铁等时线 · 数据源自 Beijing-Subway-Tools', w - 16, h - 14);

  ctx.restore();
  return out.toDataURL('image/png');
}
