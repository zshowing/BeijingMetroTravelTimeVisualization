import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Compass,
  Maximize2,
  Minus,
  Plus,
} from 'lucide-react';
import type {
  DisplayOptions,
  MetroDataset,
  MetroStation,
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
} from '../lib/isochroneEngine';
import {
  compileVectorLines,
  samplePolylinePoint,
  slicePolylineRange,
  traceOfficialPolyline,
} from '../lib/officialCurvePaths';

interface MetroMapCanvasProps {
  dataset: MetroDataset;
  projection: ProjectionMode;
  isDark: boolean;
  displayOptions: DisplayOptions;
  originStation: string | null;
  activeLineFilter: string | null;
  hoveredStationFromList: string | null;
  stationTimes: Map<string, number> | null;
  dijkstraResult: ShortestPathResult | null;
  isochroneField: IsochroneField | null;
  currentMinute: number;
  isAnimating: boolean;
  focusTarget: { station: string; nonce: number } | null;
  onStationClick: (stationName: string) => void;
  onClearSelection: () => void;
  onHoverStation: (stationName: string | null) => void;
}

interface ViewTransform {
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

export const MetroMapCanvas: React.FC<MetroMapCanvasProps> = ({
  dataset,
  projection,
  isDark,
  displayOptions,
  originStation,
  activeLineFilter,
  hoveredStationFromList,
  stationTimes,
  dijkstraResult,
  isochroneField,
  currentMinute,
  isAnimating,
  focusTarget,
  onStationClick,
  onClearSelection,
  onHoverStation,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const heatmapFieldRef = useRef<IsochroneField | null>(null);
  const heatmapCacheKeyRef = useRef<string>('');

  const [size, setSize] = useState({ width: 1000, height: 700 });
  const [transform, setTransform] = useState<ViewTransform>({ x: 0, y: 0, scale: 1 });
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [stationPicker, setStationPicker] = useState<{
    baseName: string;
    stations: MetroStation[];
    screenX: number;
    screenY: number;
    walkMinutes?: number;
  } | null>(null);

  const transformRef = useRef(transform);
  transformRef.current = transform;

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startScale: number;
    midX: number;
    midY: number;
  }>({ active: false, startDist: 0, startScale: 1, midX: 0, midY: 0 });

  const hasInitializedViewRef = useRef(false);

  const stationMap = useMemo(() => {
    const map = new Map<string, MetroStation>();
    for (const s of dataset.stations) map.set(s.name, s);
    return map;
  }, [dataset.stations]);

  const lineColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of dataset.lines) map.set(l.name, l.color);
    return map;
  }, [dataset.lines]);

  // Compile all 28 lines into crisp vector polylines following the exact official Beijing Subway curves
  const { lines: compiledLines, bounds: networkBounds, stationTrackAxes } = useMemo(
    () => compileVectorLines(dataset, stationMap, projection),
    [dataset, stationMap, projection]
  );

  // Group co-located out-of-station virtual transfer stations (e.g. 大钟寺 12/13号线, 木樨地 1/16号线)
  const { colocatedSecondary, coLocatedGroups, virtualWalkMinutes } = useMemo(() => {
    const groups = new Map<string, MetroStation[]>();
    const dupes = new Set<string>();
    const visited = new Set<string>();

    for (let i = 0; i < dataset.stations.length; i++) {
      const a = dataset.stations[i];
      if (visited.has(a.name)) continue;
      const [ax, ay] = projection === 'schematic' ? [a.sx, a.sy] : [a.rx, a.ry];
      const cluster: MetroStation[] = [a];
      for (let j = i + 1; j < dataset.stations.length; j++) {
        const b = dataset.stations[j];
        if (visited.has(b.name)) continue;
        const [bx, by] = projection === 'schematic' ? [b.sx, b.sy] : [b.rx, b.ry];
        if (Math.hypot(ax - bx, ay - by) < 6) {
          cluster.push(b);
          visited.add(b.name);
        }
      }
      visited.add(a.name);
      if (cluster.length > 1) {
        // Sort nicely by numeric line order (e.g. 1号线 before 16号线, 12号线 before 13号线)
        cluster.sort((s1, s2) => {
          const n1 = parseInt(s1.lines[0]?.match(/\d+/)?.[0] || '999', 10);
          const n2 = parseInt(s2.lines[0]?.match(/\d+/)?.[0] || '999', 10);
          return n1 - n2 || s1.name.localeCompare(s2.name);
        });
        for (let k = 1; k < cluster.length; k++) dupes.add(cluster[k].name);
        for (const st of cluster) groups.set(st.name, cluster);
      }
    }

    const walkMap = new Map<string, number>();
    for (const vt of dataset.virtualTransfers) {
      walkMap.set(`${vt.fromStation}|${vt.toStation}`, vt.minutes);
      walkMap.set(`${vt.toStation}|${vt.fromStation}`, vt.minutes);
    }

    return { colocatedSecondary: dupes, coLocatedGroups: groups, virtualWalkMinutes: walkMap };
  }, [dataset.stations, dataset.virtualTransfers, projection]);

  const getCoords = (st: MetroStation): [number, number] =>
    projection === 'schematic' ? [st.sx, st.sy] : [st.rx, st.ry];

  // Fit tightly to the actual vector subway network bounds with comfortable breathing margins
  const fitToView = (containerW = size.width, containerH = size.height) => {
    if (containerW <= 0 || containerH <= 0) return;
    const padX = 56;
    const padTop = 74; // Clear the top floating search bar
    const padBottom = 88; // Clear the bottom time scrubber
    const availW = Math.max(120, containerW - padX * 2);
    const availH = Math.max(120, containerH - padTop - padBottom);

    const netW = networkBounds.width + 64;
    const netH = networkBounds.height + 56;
    const scale = Math.min(availW / netW, availH / netH);
    const centerMapX = (networkBounds.minX + networkBounds.maxX) * 0.5;
    const centerMapY = (networkBounds.minY + networkBounds.maxY) * 0.5;
    const centerScreenX = containerW * 0.5;
    const centerScreenY = padTop + availH * 0.5;

    setTransform({
      scale,
      x: centerScreenX - centerMapX * scale,
      y: centerScreenY - centerMapY * scale,
    });
  };

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 0 && h > 0) {
          setSize({ width: w, height: h });
          if (!hasInitializedViewRef.current) {
            hasInitializedViewRef.current = true;
            fitToView(w, h);
          }
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fit smoothly & close picker when switching projection
  useEffect(() => {
    setStationPicker(null);
    if (hasInitializedViewRef.current) {
      fitToView(size.width, size.height);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projection]);

  // Close station hall picker on Escape
  useEffect(() => {
    if (!stationPicker) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStationPicker(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stationPicker]);

  // Smooth camera pan/zoom to focus target station when requested
  useEffect(() => {
    if (!focusTarget) return;
    const st = stationMap.get(focusTarget.station);
    if (!st) return;
    const [mx, my] = getCoords(st);
    const cur = transformRef.current;
    const targetScale = Math.max(cur.scale, Math.min(2.4, (size.width / networkBounds.width) * 1.9));
    const targetX = size.width * 0.5 - mx * targetScale;
    const targetY = size.height * 0.48 - my * targetScale;

    const startX = cur.x;
    const startY = cur.y;
    const startScale = cur.scale;
    const startTime = performance.now();
    const duration = 320;
    let rafId = 0;

    const animate = (now: number) => {
      const p = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      setTransform({
        x: startX + (targetX - startX) * ease,
        y: startY + (targetY - startY) * ease,
        scale: startScale + (targetScale - startScale) * ease,
      });
      if (p < 1) rafId = requestAnimationFrame(animate);
    };
    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTarget]);

  // Zoom around a viewport point
  const zoomAt = (factor: number, cx: number, cy: number) => {
    setTransform((prev) => {
      const minScale = Math.min(size.width / dataset.meta.width, size.height / dataset.meta.height) * 0.72;
      const maxScale = 7.0;
      const nextScale = Math.max(minScale, Math.min(maxScale, prev.scale * factor));
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      };
    });
  };

  // Hit-test nearest station in map & screen space
  const hitTestStation = (screenX: number, screenY: number): MetroStation | null => {
    const t = transformRef.current;
    const mapX = (screenX - t.x) / t.scale;
    const mapY = (screenY - t.y) / t.scale;
    const baseMapRadius = 15 / t.scale;

    let best: MetroStation | null = null;
    let bestD2 = Infinity;
    for (const st of dataset.stations) {
      const [sx, sy] = getCoords(st);
      const dx = sx - mapX;
      const dy = sy - mapY;
      const d2 = dx * dx + dy * dy;
      const hitRadius =
        projection === 'schematic' ? Math.max(baseMapRadius, st.sr * 1.45) : baseMapRadius;
      if (d2 <= hitRadius * hitRadius && d2 < bestD2) {
        bestD2 = d2;
        best = st;
      }
    }
    return best;
  };

  // Attach non-passive wheel listener for smooth zoom without page scroll
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      setStationPicker(null);
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomAt(factor, cx, cy);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height]);

  // Main HiDPI Pure-Vector Canvas Render Effect
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(size.width * dpr);
    const targetH = Math.round(size.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Cartographic canvas backdrop
    ctx.fillStyle = isDark ? '#0B101B' : '#F8FAFC';
    ctx.fillRect(0, 0, size.width, size.height);

    // 2. Subtle architectural coordinate grid
    const gridSpacing = 80 * transform.scale;
    if (gridSpacing >= 18) {
      ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.05)' : 'rgba(15, 23, 42, 0.036)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const startX = ((transform.x % gridSpacing) + gridSpacing) % gridSpacing;
      const startY = ((transform.y % gridSpacing) + gridSpacing) % gridSpacing;
      for (let x = startX; x < size.width; x += gridSpacing) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, size.height);
      }
      for (let y = startY; y < size.height; y += gridSpacing) {
        ctx.moveTo(0, y);
        ctx.lineTo(size.width, y);
      }
      ctx.stroke();
    }

    // Enter map world coordinate space
    ctx.save();
    ctx.translate(transform.x, transform.y);
    ctx.scale(transform.scale, transform.scale);

    const mapW = dataset.meta.width;
    const mapH = dataset.meta.height;
    const showIsochroneOverlay = isochroneField !== null;

    // 3. Isochrone Heatmap Band Fill (frame-exact lockstep with moving subway light-beams)
    if (showIsochroneOverlay && displayOptions.showHeatmap && isochroneField) {
      if (!heatmapCanvasRef.current) {
        heatmapCanvasRef.current = document.createElement('canvas');
      }
      const cacheKey = `${currentMinute.toFixed(2)}_${isDark ? 1 : 0}`;
      if (heatmapFieldRef.current !== isochroneField || heatmapCacheKeyRef.current !== cacheKey) {
        renderHeatmapToCanvas(heatmapCanvasRef.current, isochroneField, currentMinute, isDark);
        heatmapFieldRef.current = isochroneField;
        heatmapCacheKeyRef.current = cacheKey;
      }
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(heatmapCanvasRef.current, 0, 0, mapW, mapH);
      ctx.restore();
    }

    // 4. Marching Squares Isochrone Contour Lines (crisp at 10m core, progressively finer & softer outward)
    if (showIsochroneOverlay && displayOptions.showContours && isochroneField) {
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

      // Live expanding frontier contour riding directly on the leading tips of the moving train light-beams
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
            ctx.globalAlpha = Math.max(0.32, (isDark ? style.contourAlphaDark : style.contourAlphaLight) * 1.05);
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

    // 5. Pure-Vector Metro Network Lines (Strictly Following Official Beijing Subway Curves)
    const baseLineWidth = Math.max(2.6, Math.min(5.2, 4.15 / Math.pow(transform.scale, 0.35)));
    const orderedLines = activeLineFilter
      ? [
          ...compiledLines.filter((c) => c.line.name !== activeLineFilter),
          ...compiledLines.filter((c) => c.line.name === activeLineFilter),
        ]
      : compiledLines;

    const useDepthAttenuation = showIsochroneOverlay && !activeLineFilter && stationTimes !== null;
    const unreachedAlpha = useDepthAttenuation ? getUnreachedWaveAlpha(currentMinute) : 1;
    const waveFadeProgress = 1 - unreachedAlpha; // 0 at click (currentMinute=0) -> ~0.86 as wave expands

    interface ActiveTrainHead {
      x: number;
      y: number;
      dx: number;
      dy: number;
      color: string;
      contrast: number;
    }

    interface ActiveBeamTrail {
      points: [number, number][];
      color: string;
      contrast: number;
      tailWeight: number;
    }

    const activeTrainHeads: ActiveTrainHead[] = [];
    const activeBeamTrails: ActiveBeamTrail[] = [];
    const activeWalkPulses: Array<{ x: number; y: number; contrast: number }> = [];

    if (useDepthAttenuation && stationTimes) {
      // Pass 5a: Subtle architectural blueprint underlay fades IN gradually as the wave expands
      // (at currentMinute = 0, underlayAlpha = 0 so the map stays 100% original crisp contrast on click)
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

      // Pass 5b: Physically grounded subway-train wave propagation along every official curve.
      // Each track segment unrolls smoothly right behind the moving light-beam head,
      // while a multi-station luminous comet trail glides seamlessly along the rails.
      interface TrackSegmentDrawItem {
        points: [number, number][];
        color: string;
        style: 'solid' | 'express' | 'tram' | 'maglev';
        frontierFade: number;
      }

      const unreachedSegments: TrackSegmentDrawItem[] = [];
      const bandBuckets: TrackSegmentDrawItem[][] = Array.from(
        { length: ISOCHRONE_PALETTE.length },
        () => []
      );

      const TAIL_WINDOW_MIN = 2.8;
      const nodeTimes = dijkstraResult?.nodeTimes;
      const segDurations = dijkstraResult?.segmentDurations;

      for (const compiled of orderedLines) {
        const { line, segments, style } = compiled;
        for (const seg of segments) {
          const tA =
            nodeTimes?.get(`${seg.from}@@${line.name}`) ?? stationTimes.get(seg.from);
          const tB =
            nodeTimes?.get(`${seg.to}@@${line.name}`) ?? stationTimes.get(seg.to);

          if (tA === undefined || tB === undefined) {
            unreachedSegments.push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: 0,
            });
            continue;
          }

          const rawDur =
            segDurations?.get(`${line.name}||${seg.from}||${seg.to}`) ??
            Math.max(0.4, Math.abs(tB - tA));
          const dur = Math.max(0.25, rawDur);
          const minT = Math.min(tA, tB);

          // Helper to emit comet trail & active train head for one directional run along this segment
          const emitTrainRun = (
            startTime: number,
            endTime: number,
            fracStart: number,
            fracEnd: number
          ) => {
            const spanT = endTime - startTime;
            if (spanT <= 1e-4) return;

            // Comet tail overlap with [currentMinute - TAIL_WINDOW_MIN, currentMinute]
            if (currentMinute > 0.05) {
              const w0 = Math.max(startTime, currentMinute - TAIL_WINDOW_MIN);
              const w1 = Math.min(endTime, currentMinute);
              if (w1 > w0 + 0.015) {
                const u0 = (w0 - startTime) / spanT;
                const u1 = (w1 - startTime) / spanT;
                const p0 = fracStart + (fracEnd - fracStart) * u0;
                const p1 = fracStart + (fracEnd - fracStart) * u1;
                const lo = Math.min(p0, p1);
                const hi = Math.max(p0, p1);
                const trailPts = slicePolylineRange(
                  seg.points,
                  seg.cumLen,
                  seg.totalLen,
                  lo,
                  hi
                );
                if (trailPts.length >= 2) {
                  const midAge = (currentMinute - (w0 + w1) * 0.5) / TAIL_WINDOW_MIN;
                  const tailWeight = Math.max(0.14, 1 - midAge * 0.9);
                  activeBeamTrails.push({
                    points: trailPts,
                    color: line.color,
                    contrast: getBandNetworkContrast(w1),
                    tailWeight,
                  });
                }
              }
            }

            // Active moving train head spark right on the rail centerline
            if (startTime < currentMinute && currentMinute < endTime) {
              const u = (currentMinute - startTime) / spanT;
              const headFrac = fracStart + (fracEnd - fracStart) * u;
              const sample = samplePolylinePoint(
                seg.points,
                seg.cumLen,
                seg.totalLen,
                headFrac
              );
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

          // Case 1: Wave hasn't reached either end of this segment yet
          if (currentMinute <= minT) {
            unreachedSegments.push({
              points: seg.points,
              color: line.color,
              style,
              frontierFade: 0,
            });
            continue;
          }

          // Determine whether a single train sweeps this segment or two opposing trains meet mid-segment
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
              const frontierFade = Math.min(1, Math.max(0, (currentMinute - tMeet) / 1.8));
              bandBuckets[getBandIndex(midTime)].push({
                points: seg.points,
                color: line.color,
                style,
                frontierFade,
              });
            } else {
              const progA =
                currentMinute > tA
                  ? Math.min(meetFracFromA, ((currentMinute - tA) / dur))
                  : 0;
              const progB =
                currentMinute > tB
                  ? Math.max(meetFracFromA, 1 - (currentMinute - tB) / dur)
                  : 1;

              if (progA > 0.01) {
                const ptsA = slicePolylineRange(seg.points, seg.cumLen, seg.totalLen, 0, progA);
                if (ptsA.length >= 2) {
                  const tMid = tA + (progA * dur) * 0.5;
                  bandBuckets[getBandIndex(tMid)].push({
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
                  const tMid = tB + ((1 - progB) * dur) * 0.5;
                  bandBuckets[getBandIndex(tMid)].push({
                    points: ptsB,
                    color: line.color,
                    style,
                    frontierFade: Math.min(1, Math.max(0.35, (currentMinute - tB) / 1.5)),
                  });
                }
              }
              if (progB - progA > 0.01) {
                const midPts = slicePolylineRange(
                  seg.points,
                  seg.cumLen,
                  seg.totalLen,
                  progA,
                  progB
                );
                if (midPts.length >= 2) {
                  unreachedSegments.push({
                    points: midPts,
                    color: line.color,
                    style,
                    frontierFade: 0,
                  });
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
              const frontierFade = Math.min(1, Math.max(0, (currentMinute - midTime) / 2.0));
              bandBuckets[getBandIndex(midTime)].push({
                points: seg.points,
                color: line.color,
                style,
                frontierFade,
              });
            } else {
              const u = Math.max(0, Math.min(1, (currentMinute - tFirst) / dur));
              const sweptLo = forwardFirst ? 0 : 1 - u;
              const sweptHi = forwardFirst ? u : 1;
              const unsweptLo = forwardFirst ? u : 0;
              const unsweptHi = forwardFirst ? 1 : 1 - u;

              const sweptPts = slicePolylineRange(
                seg.points,
                seg.cumLen,
                seg.totalLen,
                sweptLo,
                sweptHi
              );
              if (sweptPts.length >= 2) {
                const tMid = tFirst + u * dur * 0.5;
                bandBuckets[getBandIndex(tMid)].push({
                  points: sweptPts,
                  color: line.color,
                  style,
                  frontierFade: Math.min(1, Math.max(0.4, (currentMinute - tFirst) / 1.4)),
                });
              }

              const unsweptPts = slicePolylineRange(
                seg.points,
                seg.cumLen,
                seg.totalLen,
                unsweptLo,
                unsweptHi
              );
              if (unsweptPts.length >= 2) {
                unreachedSegments.push({
                  points: unsweptPts,
                  color: line.color,
                  style,
                  frontierFade: 0,
                });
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
          for (const item of items) {
            traceOfficialPolyline(ctx, item.points, false);
          }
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

      // Draw unreached official tracks first (at full contrast on click, gently fading as wave expands)
      drawSegmentGroup(unreachedSegments, unreachedAlpha, unreachedAlpha > 0.45, false);

      // Draw reached concentric bands outermost -> innermost so core (<=10m) sits crisply on top
      for (let b = ISOCHRONE_PALETTE.length - 1; b >= 0; b--) {
        const contrast = ISOCHRONE_PALETTE[b].networkContrast;
        drawSegmentGroup(bandBuckets[b], contrast, b <= 2, true);
      }

      // Pass 5b.5: Luminous Subway Train Light Trails gliding seamlessly along the official curves
      if (activeBeamTrails.length > 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Soft colored atmospheric bloom around each moving rail light-beam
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

        // Crisp luminous white-core filament centered right along the rail track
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
      // Idle / Line-Filter Mode: Full-contrast official Beijing Subway vector map
      ctx.strokeStyle = isDark ? 'rgba(11, 16, 27, 0.84)' : 'rgba(248, 250, 252, 0.94)';
      ctx.lineWidth = baseLineWidth + 2.2 / Math.pow(transform.scale, 0.35);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const compiled of orderedLines) {
        if (activeLineFilter && compiled.line.name !== activeLineFilter) continue;
        ctx.beginPath();
        for (const poly of compiled.polylines) {
          traceOfficialPolyline(ctx, poly.points, poly.closed);
        }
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
        for (const poly of polylines) {
          traceOfficialPolyline(ctx, poly.points, poly.closed);
        }
        ctx.stroke();

        // Official map distinction: hollow double-rail inner core for Airport Express, Tram, and Maglev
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
          for (const poly of polylines) {
            traceOfficialPolyline(ctx, poly.points, poly.closed);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      ctx.globalAlpha = 1;
    }

    // Pass 5c: Out-of-Station Virtual Transfer Dashed Connectors (e.g., 复兴门↔太平桥, 大钟寺 12↔13)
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
      const [ax, ay] = getCoords(a);
      const [bx, by] = getCoords(b);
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

        // Capture active walking transfer pulse along virtual transfer connector
        if (tA !== undefined && tB !== undefined && Math.abs(tB - tA) > 0.3) {
          const loT = Math.min(tA, tB);
          const hiT = Math.max(tA, tB);
          if (loT < currentMinute && currentMinute < hiT) {
            const u = (currentMinute - loT) / (hiT - loT);
            const fromPt = tA <= tB ? [ax, ay] : [bx, by];
            const toPt = tA <= tB ? [bx, by] : [ax, ay];
            activeWalkPulses.push({
              x: fromPt[0] + (toPt[0] - fromPt[0]) * u,
              y: fromPt[1] + (toPt[1] - fromPt[1]) * u,
              contrast: getBandNetworkContrast(currentMinute),
            });
          }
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

    // 6. Crisp Vector Station Circles & Official Double-Ring Transfer Medallions
    const activeHover = hoveredName || hoveredStationFromList;
    const nodeBaseR = Math.max(2.3, Math.min(4.6, 3.45 / Math.pow(transform.scale, 0.35)));

    // Render selected/hovered stations LAST so co-located siblings (e.g. 大钟寺 12/13) never cover active beacons
    const orderedStations = [...dataset.stations].sort((a, b) => {
      const score = (s: MetroStation) =>
        s.name === originStation ? 4 : s.name === activeHover ? 2 : 0;
      return score(a) - score(b);
    });

    for (const st of orderedStations) {
      const [sx, sy] = getCoords(st);
      const isOrigin = st.name === originStation;
      const isHovered = st.name === activeHover;
      const group = coLocatedGroups.get(st.name);
      const isCoLocatedVirtual = Boolean(group && group.length > 1);
      const effectiveTransfer = st.isTransfer || isCoLocatedVirtual;

      // Skip unselected secondary co-located duplicate dot (its marker is represented by the active or primary dot)
      if (isCoLocatedVirtual && !isOrigin && !isHovered && colocatedSecondary.has(st.name)) {
        continue;
      }

      const lineMatchesFilter =
        !activeLineFilter ||
        st.lines.includes(activeLineFilter) ||
        Boolean(group?.some((g) => g.lines.includes(activeLineFilter)));
      const dimmed = !lineMatchesFilter && !isOrigin && !isHovered;

      const time = stationTimes?.get(st.name);
      const reached = time !== undefined && time <= currentMinute;

      // Continuous concentric contrast attenuation per station node:
      // starts at 1.0 on click and smoothly eases down as the wavefront spreads outward
      let stationAlpha = dimmed ? 0.24 : 1;
      let depthScale = 1;
      if (useDepthAttenuation && !isOrigin && !isHovered) {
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
      if (isHovered) r = (effectiveTransfer ? nodeBaseR * 1.52 : nodeBaseR) * 1.4;
      if (isOrigin) r = nodeBaseR * 2.1;

      ctx.globalAlpha = stationAlpha;

      // Subtle dashed outer ring signals an out-of-station virtual transfer hub (大钟寺 / 木樨地)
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

      if (isOrigin) {
        // Refined double-halo focal beacon anchoring the concentric isochrone field
        ctx.fillStyle = isDark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(2, 132, 199, 0.12)';
        ctx.beginPath();
        ctx.arc(sx, sy, r * 2.65, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.55)' : 'rgba(2, 132, 199, 0.45)';
        ctx.lineWidth = Math.max(1.0, 1.4 / Math.pow(transform.scale, 0.4));
        ctx.beginPath();
        ctx.arc(sx, sy, r * 1.65, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = isDark ? '#38BDF8' : '#0284C7';
        ctx.strokeStyle = isDark ? '#0B101B' : '#FFFFFF';
        ctx.lineWidth = Math.max(1.6, 2.4 / Math.pow(transform.scale, 0.4));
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
    }

    // Pass 6b: In-Station Transfer Ripples + Luminous Subway Train Head Sparks
    if (useDepthAttenuation && dijkstraResult && currentMinute > 0.05) {
      const invPow = 1 / Math.pow(transform.scale, 0.38);

      // Subtle expanding transfer rings while passengers change lines at interchanges
      for (const pulse of dijkstraResult.transferPulses) {
        if (currentMinute < pulse.startTime || currentMinute >= pulse.endTime) continue;
        const st = stationMap.get(pulse.station);
        if (!st) continue;
        const [sx, sy] = getCoords(st);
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

      // Soft walking pulse dots on out-of-station virtual transfers
      for (const walk of activeWalkPulses) {
        const vis = Math.max(0.35, 0.25 + 0.75 * walk.contrast);
        ctx.globalAlpha = 0.85 * vis;
        ctx.fillStyle = isDark ? '#E0F2FE' : '#0284C7';
        ctx.beginPath();
        ctx.arc(walk.x, walk.y, Math.max(2.0, 2.8 * invPow), 0, Math.PI * 2);
        ctx.fill();
      }

      // Crisp directional train head sparks gliding along the exact rail curves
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

          // Sleek directional luminous train capsule aligned to the track tangent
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
    ctx.restore(); // Exit world transform -> draw pixel-crisp screen-space badges & typography

    // 7a. Authentic Official Beijing Subway Colored Line Number Badges (progressively attenuated with wave)
    const placedBoxes: ScreenBox[] = [];
    ctx.font = '700 10px "Plus Jakarta Sans", "Noto Sans SC", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';

    for (const compiled of compiledLines) {
      if (activeLineFilter && compiled.line.name !== activeLineFilter) continue;
      for (const badge of compiled.badges) {
        const sx = badge.x * transform.scale + transform.x;
        const sy = badge.y * transform.scale + transform.y;
        if (sx < -40 || sx > size.width + 40 || sy < -20 || sy > size.height + 20) continue;

        const textW = ctx.measureText(badge.label).width;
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
        ctx.fillText(badge.label, sx, sy + 0.5);
      }
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';

    // 7b. Screen-Space Smart Track-Aware Collision-Free Station Labels & Arrival Times
    if (displayOptions.showLabels || displayOptions.showTimes || activeHover || originStation) {
      interface LabelCandidate {
        st: MetroStation;
        priority: number;
        force: boolean;
        tag?: string;
        accentColor?: string;
      }

      const candidates: LabelCandidate[] = [];
      for (const st of dataset.stations) {
        const isOrigin = st.name === originStation;
        const isHovered = st.name === activeHover;

        if (colocatedSecondary.has(st.name) && !isOrigin && !isHovered) continue;

        const lineMatchesFilter = !activeLineFilter || st.lines.includes(activeLineFilter);
        if (!lineMatchesFilter && !isOrigin && !isHovered) continue;

        let priority = 10;
        let force = false;
        let tag: string | undefined;
        let accentColor: string | undefined;

        const stTime = stationTimes?.get(st.name);
        const stReached = stTime !== undefined && stTime <= currentMinute;

        if (isHovered) {
          priority = 1000;
          force = true;
        } else if (isOrigin) {
          priority = 950;
          force = true;
          tag = '起点';
          accentColor = isDark ? '#38BDF8' : '#0284C7';
        } else {
          if (st.badge) {
            priority = 320;
          } else if (st.isTransfer) {
            priority = 220 + st.lines.length * 15;
          } else {
            priority = 50;
          }
          // Gradually prioritize inner-ring stations as the wave spreads without jarring frame-0 jumps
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

      for (const item of candidates) {
        const { st, force, tag, accentColor } = item;
        const [mx, my] = getCoords(st);
        const sx = mx * transform.scale + transform.x;
        const sy = my * transform.scale + transform.y;

        if (sx < -60 || sx > size.width + 60 || sy < -30 || sy > size.height + 30) continue;

        const time = stationTimes?.get(st.name);
        const reached = time !== undefined && time <= currentMinute;
        const showTimeStr =
          displayOptions.showTimes && reached && st.name !== originStation;

        const showName = displayOptions.showLabels || force;
        if (!showName && !showTimeStr) continue;

        const cleanName = !force && st.name.includes('(') ? st.name.replace(/\([^)]*\)/g, '') : st.name;
        const labelText = tag ? `${tag} · ${st.name}` : cleanName;
        const timeText = showTimeStr ? `${Math.round(time!)}m` : '';

        ctx.font = force
          ? `600 ${baseFontSize + 1}px "Plus Jakarta Sans", "Noto Sans SC", sans-serif`
          : `${st.isTransfer ? '600' : '500'} ${baseFontSize}px "Plus Jakarta Sans", "Noto Sans SC", sans-serif`;

        const nameW = showName ? ctx.measureText(labelText).width : 0;
        ctx.font = `600 ${timeFontSize}px "JetBrains Mono", monospace`;
        const timeW = showTimeStr ? ctx.measureText(timeText).width + (showName ? 5 : 2) : 0;

        const totalW = nameW + timeW + (force ? 12 : 4);
        const totalH = force ? baseFontSize + 9 : baseFontSize + 4;

        // Track-aware multi-anchor placement:
        // Horizontal tracks prefer above/below so text never sits on top of the line ribbon!
        // Vertical tracks prefer right/left!
        const axis = stationTrackAxes.get(st.name) || 'd';
        const dotGap = force ? 11 : 8;
        const anchorCandidates: Array<[number, number]> = force
          ? [
              [sx + dotGap, sy - totalH / 2],
              [sx - dotGap - totalW, sy - totalH / 2],
              [sx - totalW / 2, sy - dotGap - totalH],
            ]
          : axis === 'h'
            ? [
                [sx - totalW / 2, sy - dotGap - totalH + 1], // above
                [sx - totalW / 2, sy + dotGap - 1], // below
                [sx + dotGap, sy - totalH / 2], // right
                [sx - dotGap - totalW, sy - totalH / 2], // left
              ]
            : [
                [sx + dotGap, sy - totalH / 2], // right
                [sx - dotGap - totalW, sy - totalH / 2], // left
                [sx - totalW / 2, sy - dotGap - totalH + 1], // above
                [sx - totalW / 2, sy + dotGap - 1], // below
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
          chosenBox = {
            x1: bx - 2,
            y1: by - 1.5,
            x2: bx + totalW + 2,
            y2: by + totalH + 1.5,
          };
        }

        placedBoxes.push(chosenBox);
        const [bx, by] = chosenPos;

        if (force) {
          ctx.globalAlpha = 1;
          const rad = 5;
          ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.94)' : 'rgba(255, 255, 255, 0.96)';
          ctx.strokeStyle = accentColor || (isDark ? 'rgba(148,163,184,0.4)' : 'rgba(15,23,42,0.18)');
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.roundRect(bx, by, totalW, totalH, rad);
          ctx.fill();
          ctx.stroke();

          ctx.font = `600 ${baseFontSize + 1}px "Plus Jakarta Sans", "Noto Sans SC", sans-serif`;
          ctx.fillStyle = isDark ? '#F8FAFC' : '#0F172A';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, bx + 6, by + totalH / 2 + 0.5);

          if (showTimeStr) {
            ctx.font = `600 ${timeFontSize}px "JetBrains Mono", monospace`;
            ctx.fillStyle = getLevelColor(time!, isDark);
            ctx.fillText(timeText, bx + 6 + nameW + 5, by + totalH / 2 + 0.5);
          }
        } else {
          // Smooth progressive attenuation: stays 100% crisp at click and eases outward with the wave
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
            ctx.font = `${st.isTransfer ? '600' : '500'} ${baseFontSize}px "Plus Jakarta Sans", "Noto Sans SC", sans-serif`;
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
            ctx.font = `600 ${timeFontSize}px "JetBrains Mono", monospace`;
            ctx.fillStyle = getLevelColor(time!, isDark);
            ctx.strokeText(timeText, timeX, ty);
            ctx.fillText(timeText, timeX, ty);
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    // 7c. Collision-Free Swiss-Style Topographic Contour Ring Labels (10分, 20分, 30分, 60分)
    if (showIsochroneOverlay && displayOptions.showContours && isochroneField) {
      const milestoneIndices = [0, 1, 2, 5]; // 10m, 20m, 30m, 60m
      ctx.font = '600 10px "JetBrains Mono", "Noto Sans SC", sans-serif';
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
        const w = ctx.measureText(label).width + 8;
        const h = 14;
        const stride = Math.max(4, Math.floor(segs.length / 4 / 24) * 4);

        let placed = false;
        for (let j = 0; j < segs.length && !placed; j += stride) {
          const mx = (segs[j] + segs[j + 2]) * 0.5;
          const my = (segs[j + 1] + segs[j + 3]) * 0.5;
          const sx = mx * transform.scale + transform.x;
          const sy = my * transform.scale + transform.y;
          if (sx < 72 || sx > size.width - 72 || sy < 78 || sy > size.height - 96) continue;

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
          ctx.globalAlpha = Math.min(0.95, (isDark ? style.contourAlphaDark : style.contourAlphaLight) + 0.14);
          ctx.fillStyle = isDark ? style.darkHex : style.hex;
          ctx.strokeText(label, sx, sy);
          ctx.fillText(label, sx, sy);
          placed = true;
        }
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'left';
    }

    ctx.restore();
  }, [
    dataset,
    size,
    transform,
    projection,
    isDark,
    displayOptions,
    originStation,
    activeLineFilter,
    hoveredName,
    hoveredStationFromList,
    stationTimes,
    dijkstraResult,
    isochroneField,
    currentMinute,
    isAnimating,
    compiledLines,
    stationTrackAxes,
    colocatedSecondary,
    coLocatedGroups,
    stationMap,
    lineColorMap,
  ]);

  // Pointer event handlers for pan & click
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX - rect.left,
      startY: e.clientY - rect.top,
      origX: transformRef.current.x,
      origY: transformRef.current.y,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    setPointerPos({ x: px, y: py });

    if (dragRef.current.active) {
      const dx = px - dragRef.current.startX;
      const dy = py - dragRef.current.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        dragRef.current.moved = true;
      }
      if (dragRef.current.moved) {
        setStationPicker(null);
        setTransform((prev) => ({
          ...prev,
          x: dragRef.current.origX + dx,
          y: dragRef.current.origY + dy,
        }));
      }
      return;
    }

    const hit = hitTestStation(px, py);
    const nextName = hit ? hit.name : null;
    if (nextName !== hoveredName) {
      setHoveredName(nextName);
      onHoverStation(nextName);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    setIsDragging(false);

    if (!wasMoved) {
      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hit = hitTestStation(px, py);
      if (hit) {
        const group = coLocatedGroups.get(hit.name);
        if (group && group.length > 1) {
          const baseName = hit.name.replace(/\([^)]*\)/g, '');
          const walkMinutes = virtualWalkMinutes.get(`${group[0].name}|${group[1].name}`);
          setStationPicker({
            baseName,
            stations: group,
            screenX: px,
            screenY: py,
            walkMinutes,
          });
        } else {
          setStationPicker(null);
          onStationClick(hit.name);
        }
      } else {
        setStationPicker(null);
        onClearSelection();
      }
    }
  };

  const handlePointerLeave = () => {
    dragRef.current.active = false;
    setIsDragging(false);
    setHoveredName(null);
    setPointerPos(null);
    onHoverStation(null);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const hit = hitTestStation(px, py);
    if (!hit) {
      zoomAt(1.45, px, py);
    }
  };

  // Touch pinch-to-zoom support
  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches.length === 2) {
      dragRef.current.active = false;
      const rect = e.currentTarget.getBoundingClientRect();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dx = t2.clientX - t1.clientX;
      const dy = t2.clientY - t1.clientY;
      pinchRef.current = {
        active: true,
        startDist: Math.hypot(dx, dy),
        startScale: transformRef.current.scale,
        midX: (t1.clientX + t2.clientX) / 2 - rect.left,
        midY: (t1.clientY + t2.clientY) / 2 - rect.top,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (pinchRef.current.active && e.touches.length === 2) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const ratio = dist / Math.max(1, pinchRef.current.startDist);
      const targetScale = pinchRef.current.startScale * ratio;
      const cur = transformRef.current;
      const factor = targetScale / cur.scale;
      zoomAt(factor, pinchRef.current.midX, pinchRef.current.midY);
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current.active = false;
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = originStation
      ? `beijing-metro-${originStation}-${Math.round(currentMinute)}min.png`
      : 'beijing-metro-map.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const hoveredStation = hoveredName ? stationMap.get(hoveredName) : null;
  const hoveredGroup = hoveredStation ? coLocatedGroups.get(hoveredStation.name) : undefined;
  const hoveredTime = hoveredName && stationTimes ? stationTimes.get(hoveredName) : undefined;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none bg-[#F8FAFC] dark:bg-[#0B101B]"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onDoubleClick={handleDoubleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className={`block w-full h-full touch-none ${
          isDragging ? 'cursor-grabbing' : hoveredName ? 'cursor-pointer' : 'cursor-grab'
        }`}
      />

      {/* Right-Bottom Viewport Controls HUD */}
      <div className="absolute right-4 bottom-24 md:bottom-20 z-20 flex flex-col gap-1.5">
        <div className="flex flex-col bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden shadow-sm">
          <button
            type="button"
            onClick={() => zoomAt(1.3, size.width / 2, size.height / 2)}
            title="放大地图"
            aria-label="放大地图"
            className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
          <div className="h-px bg-slate-200 dark:bg-slate-800" />
          <button
            type="button"
            onClick={() => zoomAt(1 / 1.3, size.width / 2, size.height / 2)}
            title="缩小地图"
            aria-label="缩小地图"
            className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Minus className="w-4 h-4" />
          </button>
          <div className="h-px bg-slate-200 dark:bg-slate-800" />
          <button
            type="button"
            onClick={() => fitToView()}
            title="重置视图适应屏幕"
            aria-label="重置视图"
            className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleExportPng}
          title="导出高清地图截图 PNG"
          aria-label="导出高清地图截图"
          className="w-9 h-9 flex items-center justify-center bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer"
        >
          <Camera className="w-4 h-4" />
        </button>
      </div>

      {/* Subtle Projection & Zoom Indicator */}
      <div className="hidden sm:flex absolute left-4 bottom-24 md:bottom-20 z-10 items-center gap-2 text-xs text-slate-500 dark:text-slate-400 pointer-events-none">
        <Compass className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
        <span>{projection === 'schematic' ? '矢量官方线网图' : '真实地理比例'}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">{Math.round(transform.scale * 100)}%</span>
      </div>

      {/* Co-located Out-of-Station Transfer Hall Picker Popover (e.g. 大钟寺 12号线 / 13号线) */}
      {stationPicker && (
        <div
          className="absolute z-40 w-[236px] rounded-xl bg-white/98 dark:bg-slate-900/98 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-xl p-2.5"
          style={{
            left: Math.min(size.width - 252, Math.max(12, stationPicker.screenX + 14)),
            top: Math.min(size.height - 175, Math.max(64, stationPicker.screenY - 20)),
          }}
        >
          <div className="px-1 pb-2 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {stationPicker.baseName}
              </span>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                出站换乘
                {stationPicker.walkMinutes ? ` · 约${stationPicker.walkMinutes}分` : ''}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              两线独立进出站，请选择具体站厅
            </div>
          </div>

          <div className="mt-2 space-y-1">
            {stationPicker.stations.map((st) => {
              const lineName = st.lines[0] || '';
              const lineColor = lineColorMap.get(lineName) || '#64748B';
              const isSelectedOrigin = st.name === originStation;
              const t = stationTimes?.get(st.name);

              return (
                <button
                  key={st.name}
                  type="button"
                  onClick={() => {
                    onStationClick(st.name);
                    setStationPicker(null);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    isSelectedOrigin
                      ? 'bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800'
                      : 'hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: lineColor }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {st.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {lineName}站厅
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    {isSelectedOrigin ? (
                      <span className="text-[11px] font-medium text-sky-600 dark:text-sky-400">
                        当前起点
                      </span>
                    ) : t !== undefined ? (
                      <span
                        className="text-xs font-mono font-semibold tabular-nums"
                        style={{ color: getLevelColor(t, isDark) }}
                      >
                        {Math.round(t)}m
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Floating Hover Tooltip */}
      {hoveredStation && pointerPos && !isDragging && !stationPicker && (
        <div
          className="pointer-events-none absolute z-30 min-w-[190px] max-w-[270px] px-3 py-2.5 rounded-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-lg"
          style={{
            left: Math.min(size.width - 240, Math.max(12, pointerPos.x + 16)),
            top: Math.max(12, pointerPos.y - 16),
            transform: pointerPos.y > size.height - 150 ? 'translateY(-100%)' : undefined,
          }}
        >
          {hoveredGroup && hoveredGroup.length > 1 ? (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {hoveredStation.name.replace(/\([^)]*\)/g, '')}
                </span>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">
                  出站换乘
                  {virtualWalkMinutes.get(`${hoveredGroup[0].name}|${hoveredGroup[1].name}`)
                    ? ` · 约${virtualWalkMinutes.get(`${hoveredGroup[0].name}|${hoveredGroup[1].name}`)}分`
                    : ''}
                </span>
              </div>

              <div className="mt-1.5 space-y-1">
                {hoveredGroup.map((st) => {
                  const t = stationTimes?.get(st.name);
                  const lineName = st.lines[0] || '';
                  return (
                    <div key={st.name} className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: lineColorMap.get(lineName) || '#64748B' }}
                        />
                        {st.name}
                      </span>
                      {t !== undefined && (
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: getLevelColor(t, isDark) }}
                        >
                          {t < 0.1 ? '起点' : `${Math.round(t)} 分钟`}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                点击选择 {hoveredGroup.map((s) => s.lines[0]).join(' / ')} 站厅
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {hoveredStation.name}
                </span>
                {hoveredTime !== undefined && (
                  <span
                    className="text-xs font-mono font-semibold tabular-nums shrink-0"
                    style={{ color: getLevelColor(hoveredTime, isDark) }}
                  >
                    {hoveredTime < 0.1 ? '起点' : `${Math.round(hoveredTime)} 分钟`}
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {hoveredStation.lines.map((lineName) => (
                  <span
                    key={lineName}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 dark:text-slate-300"
                  >
                    <span
                      className="inline-block w-2 h-2 rounded-xs shrink-0"
                      style={{ backgroundColor: lineColorMap.get(lineName) || '#64748B' }}
                    />
                    {lineName}
                  </span>
                ))}
              </div>

              <div className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                点击设为出发站点
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
