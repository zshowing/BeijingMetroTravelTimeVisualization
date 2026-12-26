import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Compass,
  Maximize2,
  Minus,
  Navigation,
  Plus,
} from 'lucide-react';
import type {
  DisplayOptions,
  DualCombineMode,
  MetroDataset,
  MetroStation,
  PlannedRoute,
  ProjectionMode,
  ShortestPathResult,
} from '../types/metro';
import { getLevelColor, type IsochroneField } from '../lib/isochroneEngine';
import type { CompiledNetwork } from '../lib/officialCurvePaths';
import {
  exportAnnotatedPng,
  renderMetroMapFrame,
  type CanvasRenderCaches,
} from '../lib/canvasRenderer';
import { useMapViewport } from '../hooks/useMapViewport';

interface MetroMapCanvasProps {
  dataset: MetroDataset;
  compiledNetwork: CompiledNetwork;
  stationMap: Map<string, MetroStation>;
  lineColorMap: Map<string, string>;
  projection: ProjectionMode;
  isDark: boolean;
  displayOptions: DisplayOptions;
  originStation: string | null;
  originStationB: string | null;
  dualCombineMode: DualCombineMode;
  destinationStation: string | null;
  plannedRoute: PlannedRoute | null;
  activeLineFilter: string | null;
  hoveredStationFromList: string | null;
  stationTimes: Map<string, number> | null;
  stationTimesA: Map<string, number> | null;
  stationTimesB: Map<string, number> | null;
  dijkstraResult: ShortestPathResult | null;
  isochroneField: IsochroneField | null;
  currentMinute: number;
  currentMinuteRef: React.MutableRefObject<number>;
  isAnimating: boolean;
  focusTarget: { station: string; nonce: number } | null;
  onStationClick: (stationName: string) => void;
  onSelectDestination: (stationName: string) => void;
  onClearSelection: () => void;
  stationPickerOpenRef: React.MutableRefObject<boolean>;
  closeStationPickerRef: React.MutableRefObject<(() => void) | null>;
}

export const MetroMapCanvas: React.FC<MetroMapCanvasProps> = ({
  dataset,
  compiledNetwork,
  stationMap,
  lineColorMap,
  projection,
  isDark,
  displayOptions,
  originStation,
  originStationB,
  dualCombineMode,
  destinationStation,
  plannedRoute,
  activeLineFilter,
  hoveredStationFromList,
  stationTimes,
  stationTimesA,
  stationTimesB,
  dijkstraResult,
  isochroneField,
  currentMinute,
  currentMinuteRef,
  isAnimating,
  focusTarget,
  onStationClick,
  onSelectDestination,
  onClearSelection,
  stationPickerOpenRef,
  closeStationPickerRef,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderCachesRef = useRef<CanvasRenderCaches>({
    heatmapCanvas: null,
    heatmapField: null,
    heatmapCacheKey: '',
    textWidthCache: new Map(),
  });

  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [stationPicker, setStationPicker] = useState<{
    baseName: string;
    stations: MetroStation[];
    screenX: number;
    screenY: number;
    walkMinutes?: number;
    forDestination?: boolean;
  } | null>(null);

  // Touch preview card when tapping on touch devices (no hover available)
  const [touchPreview, setTouchPreview] = useState<{
    station: MetroStation;
    screenX: number;
    screenY: number;
  } | null>(null);

  const dismissPopovers = useCallback(() => {
    setStationPicker(null);
    setTouchPreview(null);
  }, []);

  useEffect(() => {
    stationPickerOpenRef.current = Boolean(stationPicker || touchPreview);
    closeStationPickerRef.current = dismissPopovers;
  }, [stationPicker, touchPreview, stationPickerOpenRef, closeStationPickerRef, dismissPopovers]);

  const {
    size,
    transform,
    transformRef,
    isDragging,
    fitToView,
    zoomAt,
    handlePointerDown,
    handlePointerMove: viewportPointerMove,
    handlePointerUpOrCancel,
    resetPointers,
  } = useMapViewport({
    containerRef,
    dataset,
    networkBounds: compiledNetwork.bounds,
    stationMap,
    projection,
    focusTarget,
    onViewportInteract: dismissPopovers,
  });

  // Group co-located out-of-station virtual transfer stations (大钟寺 12/13, 木樨地 1/16)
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

  // Dismiss popovers on projection change
  useEffect(() => {
    dismissPopovers();
  }, [projection, dismissPopovers]);

  const hitTestStation = useCallback(
    (screenX: number, screenY: number): MetroStation | null => {
      const t = transformRef.current;
      const mapX = (screenX - t.x) / t.scale;
      const mapY = (screenY - t.y) / t.scale;
      const baseMapRadius = 15 / t.scale;

      let best: MetroStation | null = null;
      let bestD2 = Infinity;
      for (const st of dataset.stations) {
        const sx = projection === 'schematic' ? st.sx : st.rx;
        const sy = projection === 'schematic' ? st.sy : st.ry;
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
    },
    [dataset.stations, projection, transformRef]
  );

  // Store latest non-minute render inputs in a ref so the 60fps animation rAF draws directly
  // without forcing React to re-render the whole component tree every 16ms.
  const drawFrame = useCallback(
    (minuteOverride?: number) => {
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

      renderMetroMapFrame({
        ctx,
        width: size.width,
        height: size.height,
        dpr,
        transform,
        dataset,
        compiledNetwork,
        stationMap,
        lineColorMap,
        colocatedSecondary,
        coLocatedGroups,
        projection,
        isDark,
        displayOptions,
        originStation,
        originStationB,
        dualCombineMode,
        destinationStation,
        plannedRoute,
        activeLineFilter,
        activeHover: hoveredName || hoveredStationFromList,
        stationTimes,
        dijkstraResult,
        isochroneField,
        currentMinute: minuteOverride ?? currentMinuteRef.current,
        isAnimating,
        caches: renderCachesRef.current,
      });
    },
    [
      size,
      transform,
      dataset,
      compiledNetwork,
      stationMap,
      lineColorMap,
      colocatedSecondary,
      coLocatedGroups,
      projection,
      isDark,
      displayOptions,
      originStation,
      originStationB,
      dualCombineMode,
      destinationStation,
      plannedRoute,
      activeLineFilter,
      hoveredName,
      hoveredStationFromList,
      stationTimes,
      dijkstraResult,
      isochroneField,
      currentMinuteRef,
      isAnimating,
    ]
  );

  // Render on any React state update (including non-animating scrubber drags)
  useEffect(() => {
    drawFrame(currentMinute);
  }, [drawFrame, currentMinute]);

  // Smooth 60fps canvas-only render loop during playback (reads currentMinuteRef directly)
  useEffect(() => {
    if (!isAnimating) return;
    let rafId = 0;
    const loop = () => {
      drawFrame(currentMinuteRef.current);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isAnimating, drawFrame, currentMinuteRef]);

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, handledByGesture } = viewportPointerMove(e);
    if (e.pointerType !== 'touch') {
      setPointerPos({ x, y });
    }
    if (handledByGesture) return;

    const hit = hitTestStation(x, y);
    const nextName = hit ? hit.name : null;
    if (nextName !== hoveredName) {
      setHoveredName(nextName);
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wasClick, x, y } = handlePointerUpOrCancel(e);
    if (!wasClick) return;

    const hit = hitTestStation(x, y);
    if (!hit) {
      dismissPopovers();
      onClearSelection();
      return;
    }

    const group = coLocatedGroups.get(hit.name);
    const wantsDest = e.shiftKey && Boolean(originStation) && hit.name !== originStation;

    if (group && group.length > 1) {
      const baseName = hit.name.replace(/\([^)]*\)/g, '');
      const walkMinutes = virtualWalkMinutes.get(`${group[0].name}|${group[1].name}`);
      setTouchPreview(null);
      setStationPicker({
        baseName,
        stations: group,
        screenX: x,
        screenY: y,
        walkMinutes,
        forDestination: wantsDest,
      });
      return;
    }

    // Touch devices have no hover: when an origin is already selected, tapping another station
    // opens a compact action popover showing travel time + "设为起点" / "查看路线"
    if (e.pointerType === 'touch' && originStation && hit.name !== originStation) {
      setStationPicker(null);
      setTouchPreview({ station: hit, screenX: x, screenY: y });
      return;
    }

    dismissPopovers();
    if (wantsDest) {
      onSelectDestination(hit.name);
    } else {
      onStationClick(hit.name);
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const hit = hitTestStation(px, py);
    if (!hit || !originStation || hit.name === originStation) return;

    e.preventDefault();
    const group = coLocatedGroups.get(hit.name);
    if (group && group.length > 1) {
      const baseName = hit.name.replace(/\([^)]*\)/g, '');
      const walkMinutes = virtualWalkMinutes.get(`${group[0].name}|${group[1].name}`);
      setTouchPreview(null);
      setStationPicker({
        baseName,
        stations: group,
        screenX: px,
        screenY: py,
        walkMinutes,
        forDestination: true,
      });
    } else {
      dismissPopovers();
      onSelectDestination(hit.name);
    }
  };

  const handlePointerLeave = () => {
    resetPointers();
    setHoveredName(null);
    setPointerPos(null);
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

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = exportAnnotatedPng(canvas, {
      originStation,
      originStationB,
      dualCombineMode,
      plannedRoute,
      currentMinute: currentMinuteRef.current,
      projection,
      isDark,
    });
    const link = document.createElement('a');
    link.download = originStation
      ? `beijing-metro-${originStation}${originStationB ? `-${originStationB}` : ''}-${Math.round(
          currentMinuteRef.current
        )}min.png`
      : 'beijing-metro-map.png';
    link.href = dataUrl;
    link.click();
  };

  const hoveredStation = hoveredName ? stationMap.get(hoveredName) : null;
  const hoveredGroup = hoveredStation ? coLocatedGroups.get(hoveredStation.name) : undefined;
  const hoveredTime = hoveredName && stationTimes ? stationTimes.get(hoveredName) : undefined;
  const hoveredTimeA = hoveredName && stationTimesA ? stationTimesA.get(hoveredName) : undefined;
  const hoveredTimeB = hoveredName && stationTimesB ? stationTimesB.get(hoveredName) : undefined;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none bg-[#F8FAFC] dark:bg-[#0B101B]"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
        onDoubleClick={handleDoubleClick}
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
          title="导出带图例的高清地图截图 PNG"
          aria-label="导出带图例的高清地图截图"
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

      {/* Co-located Out-of-Station Transfer Hall Picker Popover */}
      {stationPicker && (
        <div
          role="dialog"
          aria-label={`${stationPicker.baseName} 站厅选择`}
          className="absolute z-40 w-[244px] rounded-xl bg-white/98 dark:bg-slate-900/98 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-xl p-2.5"
          style={{
            left: Math.min(size.width - 256, Math.max(12, stationPicker.screenX + 14)),
            top: Math.min(size.height - 190, Math.max(64, stationPicker.screenY - 20)),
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
              {stationPicker.forDestination
                ? '选择路线终点站厅'
                : '两线独立进出站，请选择具体站厅'}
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
                    if (stationPicker.forDestination) {
                      onSelectDestination(st.name);
                    } else {
                      onStationClick(st.name);
                    }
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

      {/* Touch Tap Action Preview Card */}
      {touchPreview && !stationPicker && (
        <div
          role="dialog"
          aria-label={`${touchPreview.station.name} 站点操作`}
          className="absolute z-40 w-[236px] rounded-xl bg-white/98 dark:bg-slate-900/98 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-xl p-3"
          style={{
            left: Math.min(size.width - 248, Math.max(12, touchPreview.screenX - 118)),
            top: Math.min(size.height - 165, Math.max(72, touchPreview.screenY - 120)),
          }}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {touchPreview.station.name}
            </span>
            {stationTimes?.get(touchPreview.station.name) !== undefined && (
              <span
                className="text-xs font-mono font-semibold tabular-nums shrink-0"
                style={{
                  color: getLevelColor(stationTimes.get(touchPreview.station.name)!, isDark),
                }}
              >
                {Math.round(stationTimes.get(touchPreview.station.name)!)} 分钟
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {touchPreview.station.lines.map((lineName) => (
              <span
                key={lineName}
                className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300"
              >
                <span
                  className="w-2 h-2 rounded-xs"
                  style={{ backgroundColor: lineColorMap.get(lineName) || '#64748B' }}
                />
                {lineName}
              </span>
            ))}
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                onStationClick(touchPreview.station.name);
                setTouchPreview(null);
              }}
              className="py-1.5 px-2 rounded-lg text-xs font-medium bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950 cursor-pointer"
            >
              设为出发站
            </button>
            <button
              type="button"
              onClick={() => {
                onSelectDestination(touchPreview.station.name);
                setTouchPreview(null);
              }}
              className="inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-medium bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 cursor-pointer"
            >
              <Navigation className="w-3 h-3" />
              查路线票价
            </button>
          </div>
        </div>
      )}

      {/* Floating Desktop Hover Tooltip */}
      {hoveredStation && pointerPos && !isDragging && !stationPicker && !touchPreview && (
        <div
          className="pointer-events-none absolute z-30 min-w-[200px] max-w-[280px] px-3 py-2.5 rounded-lg bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 shadow-lg"
          style={{
            left: Math.min(size.width - 256, Math.max(12, pointerPos.x + 16)),
            top: Math.max(12, pointerPos.y - 16),
            transform: pointerPos.y > size.height - 160 ? 'translateY(-100%)' : undefined,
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
                左键选站厅 · 右键查路线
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
                    {hoveredTime < 0.1 && !originStationB ? '起点' : `${Math.round(hoveredTime)} 分钟`}
                  </span>
                )}
              </div>

              {originStationB && hoveredTimeA !== undefined && hoveredTimeB !== undefined && (
                <div className="mt-1 flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span className="text-sky-600 dark:text-sky-400">
                    A: {Math.round(hoveredTimeA)}m
                  </span>
                  <span>·</span>
                  <span className="text-orange-600 dark:text-orange-400">
                    B: {Math.round(hoveredTimeB)}m
                  </span>
                </div>
              )}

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
                {originStation && hoveredStation.name !== originStation
                  ? '左键设起点 · 右键/Shift+点击查路线票价'
                  : '点击设为出发站点'}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
