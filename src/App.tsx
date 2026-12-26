import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Shuffle,
  Sun,
} from 'lucide-react';
import rawMetroData from './data/metroData.json';
import type {
  DisplayOptions,
  DualCombineMode,
  MetroDataset,
  ModelParams,
  ProjectionMode,
  ShortestPathResult,
} from './types/metro';
import { buildTransitGraph, reconstructRoute, runDijkstra } from './lib/metroEngine';
import {
  combineIsochroneFields,
  computeIsochroneField,
  type RailTimeSample,
} from './lib/isochroneEngine';
import {
  compileVectorLines,
  samplePolylinePoint,
  type CompiledNetwork,
} from './lib/officialCurvePaths';
import { MetroMapCanvas } from './components/MetroMapCanvas';
import { StationSearchBox } from './components/StationSearchBox';
import { TimeScrubberBar } from './components/TimeScrubberBar';
import { InspectorPanel } from './components/InspectorPanel';

const DATASET = rawMetroData as unknown as MetroDataset;
const MAX_MINUTE = 120;

const STATION_NAME_SET = new Set(DATASET.stations.map((s) => s.name));
const DEFAULT_ORIGIN = STATION_NAME_SET.has('西单') ? '西单' : DATASET.stations[0]?.name || '';

interface InitialUrlState {
  origin: string | null;
  originB: string | null;
  dest: string | null;
  combine: DualCombineMode;
  projection: ProjectionMode;
  minute: number | null;
  params: ModelParams;
}

function parseInitialUrlState(): InitialUrlState {
  const defaults: InitialUrlState = {
    origin: DEFAULT_ORIGIN,
    originB: null,
    dest: null,
    combine: 'max',
    projection: 'schematic',
    minute: null,
    params: {
      speedFactor: DATASET.meta.defaultSpeedFactor,
      dwellMinutes: DATASET.meta.defaultDwellMinutes,
      transferScale: 1.0,
      waitFactor: DATASET.meta.defaultWaitFactor ?? 0.5,
      usePeakHeadway: false,
    },
  };

  if (typeof window === 'undefined') return defaults;
  try {
    const sp = new URLSearchParams(window.location.search);
    const originParam = sp.get('origin');
    const originBParam = sp.get('originB');
    const destParam = sp.get('dest');
    const combineParam = sp.get('combine');
    const projParam = sp.get('proj');
    const tParam = sp.get('t');
    const speedParam = sp.get('speed');
    const dwellParam = sp.get('dwell');
    const transferParam = sp.get('transfer');
    const waitParam = sp.get('wait');

    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

    return {
      origin: originParam && STATION_NAME_SET.has(originParam) ? originParam : defaults.origin,
      originB: originBParam && STATION_NAME_SET.has(originBParam) ? originBParam : null,
      dest: destParam && STATION_NAME_SET.has(destParam) ? destParam : null,
      combine: combineParam === 'avg' ? 'avg' : 'max',
      projection: projParam === 'geographic' ? 'geographic' : 'schematic',
      minute:
        tParam !== null && Number.isFinite(Number(tParam))
          ? clamp(Number(tParam), 0, MAX_MINUTE)
          : null,
      params: {
        speedFactor:
          speedParam !== null && Number.isFinite(Number(speedParam))
            ? clamp(Number(speedParam), 0.45, 0.85)
            : defaults.params.speedFactor,
        dwellMinutes:
          dwellParam !== null && Number.isFinite(Number(dwellParam))
            ? clamp(Number(dwellParam), 0.2, 1.0)
            : defaults.params.dwellMinutes,
        transferScale:
          transferParam !== null && Number.isFinite(Number(transferParam))
            ? clamp(Number(transferParam), 0.6, 1.8)
            : defaults.params.transferScale,
        waitFactor:
          waitParam !== null && Number.isFinite(Number(waitParam))
            ? clamp(Number(waitParam), 0, 1.0)
            : defaults.params.waitFactor,
        usePeakHeadway: false,
      },
    };
  } catch {
    return defaults;
  }
}

function buildRailSamples(
  compiledNetwork: CompiledNetwork,
  dijkstra: ShortestPathResult
): RailTimeSample[] {
  const railSamples: RailTimeSample[] = [];
  for (const compiled of compiledNetwork.lines) {
    const lineName = compiled.line.name;
    for (const seg of compiled.segments) {
      const tA = dijkstra.nodeTimes.get(`${seg.from}@@${lineName}`) ?? dijkstra.stationTimes.get(seg.from);
      const tB = dijkstra.nodeTimes.get(`${seg.to}@@${lineName}`) ?? dijkstra.stationTimes.get(seg.to);
      if (tA === undefined || tB === undefined) continue;
      const dur = Math.max(
        0.25,
        dijkstra.segmentDurations.get(`${lineName}||${seg.from}||${seg.to}`) ??
          dijkstra.segmentDurations.get(`${lineName}||${seg.to}||${seg.from}`) ??
          Math.max(0.4, Math.abs(tB - tA))
      );

      const steps = Math.max(2, Math.min(28, Math.ceil(seg.totalLen / 7)));
      for (let k = 1; k < steps; k++) {
        const frac = k / steps;
        const tPassage = seg.directed
          ? tA + frac * dur
          : Math.min(tA + frac * dur, tB + (1 - frac) * dur);
        const pt = samplePolylinePoint(seg.points, seg.cumLen, seg.totalLen, frac);
        railSamples.push({ x: pt.x, y: pt.y, time: tPassage });
      }
    }
  }
  return railSamples;
}

export function App() {
  const initialState = useMemo(() => parseInitialUrlState(), []);

  const [projection, setProjection] = useState<ProjectionMode>(initialState.projection);
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('bj-metro-theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
    } catch {
      // ignore storage errors
    }
    return false;
  });

  const [originStation, setOriginStation] = useState<string | null>(initialState.origin);
  const [originStationB, setOriginStationB] = useState<string | null>(initialState.originB);
  const [dualCombineMode, setDualCombineMode] = useState<DualCombineMode>(initialState.combine);
  const [destinationStation, setDestinationStation] = useState<string | null>(initialState.dest);

  const [activeLineFilter, setActiveLineFilter] = useState<string | null>(null);
  const [hoveredFromList, setHoveredFromList] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ station: string; nonce: number } | null>(null);
  const [showLayerMenu, setShowLayerMenu] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [displayOptions, setDisplayOptions] = useState<DisplayOptions>({
    showContours: true,
    showHeatmap: true,
    showLabels: true,
    showTimes: true,
  });

  const [modelParams, setModelParams] = useState<ModelParams>(initialState.params);
  // Defer heavy graph + Eikonal recomputation while user drags calibration sliders
  const deferredModelParams = useDeferredValue(modelParams);

  const [currentMinute, setCurrentMinute] = useState<number>(initialState.minute ?? 0);
  const [isAnimating, setIsAnimating] = useState<boolean>(initialState.minute === null);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 4>(1);
  const [animationNonce, setAnimationNonce] = useState<number>(1);

  const currentMinuteRef = useRef<number>(currentMinute);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const layerMenuRef = useRef<HTMLDivElement>(null);
  const mobileDrawerBtnRef = useRef<HTMLButtonElement>(null);
  const stationPickerOpenRef = useRef<boolean>(false);
  const closeStationPickerRef = useRef<(() => void) | null>(null);

  // Sync theme class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('bj-metro-theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

  // Sync key state to URL query parameters (debounced when animating)
  const buildShareUrl = useCallback(() => {
    const url = new URL(window.location.href);
    const sp = url.searchParams;
    sp.delete('origin');
    sp.delete('originB');
    sp.delete('dest');
    sp.delete('combine');
    sp.delete('proj');
    sp.delete('t');
    sp.delete('speed');
    sp.delete('dwell');
    sp.delete('transfer');
    sp.delete('wait');

    if (originStation) sp.set('origin', originStation);
    if (originStationB) {
      sp.set('originB', originStationB);
      if (dualCombineMode !== 'max') sp.set('combine', dualCombineMode);
    }
    if (destinationStation) sp.set('dest', destinationStation);
    if (projection !== 'schematic') sp.set('proj', projection);
    if (!isAnimating && originStation) {
      sp.set('t', String(Math.round(currentMinuteRef.current)));
    }
    if (Math.abs(modelParams.speedFactor - DATASET.meta.defaultSpeedFactor) > 0.005) {
      sp.set('speed', modelParams.speedFactor.toFixed(2));
    }
    if (Math.abs(modelParams.dwellMinutes - DATASET.meta.defaultDwellMinutes) > 0.01) {
      sp.set('dwell', modelParams.dwellMinutes.toFixed(2));
    }
    if (Math.abs(modelParams.transferScale - 1.0) > 0.01) {
      sp.set('transfer', modelParams.transferScale.toFixed(2));
    }
    if (Math.abs(modelParams.waitFactor - (DATASET.meta.defaultWaitFactor ?? 0.5)) > 0.01) {
      sp.set('wait', modelParams.waitFactor.toFixed(2));
    }
    return url.toString();
  }, [
    originStation,
    originStationB,
    dualCombineMode,
    destinationStation,
    projection,
    isAnimating,
    modelParams,
  ]);

  useEffect(() => {
    if (isAnimating) return;
    try {
      const nextUrl = buildShareUrl();
      if (nextUrl !== window.location.href) {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch {
      // ignore history errors in restricted origins
    }
  }, [buildShareUrl, currentMinute, isAnimating]);

  const handleCopyShareLink = useCallback(async () => {
    const shareUrl = (() => {
      const url = new URL(buildShareUrl());
      if (originStation) url.searchParams.set('t', String(Math.round(currentMinuteRef.current)));
      return url.toString();
    })();
    try {
      await navigator.clipboard.writeText(shareUrl);
      return true;
    } catch {
      try {
        window.history.replaceState(null, '', shareUrl);
      } catch {
        // ignore
      }
      return false;
    }
  }, [buildShareUrl, originStation]);

  // Close layer popover on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (layerMenuRef.current && !layerMenuRef.current.contains(e.target as Node)) {
        setShowLayerMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const lineColors = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of DATASET.lines) map.set(l.name, l.color);
    return map;
  }, []);

  const stationMap = useMemo(() => {
    return new Map(DATASET.stations.map((s) => [s.name, s]));
  }, []);

  // Compiled once per projection and shared between App & MetroMapCanvas (zero duplicate compilation)
  const compiledNetwork = useMemo(
    () => compileVectorLines(DATASET, stationMap, projection),
    [stationMap, projection]
  );

  // Build weighted directed graph whenever commute model params change
  const graph = useMemo(
    () => buildTransitGraph(DATASET, deferredModelParams),
    [deferredModelParams]
  );

  // Dijkstra from Origin A & optional Origin B
  const dijkstraA = useMemo(
    () => (originStation ? runDijkstra(graph, originStation) : null),
    [graph, originStation]
  );
  const dijkstraB = useMemo(
    () => (originStation && originStationB ? runDijkstra(graph, originStationB) : null),
    [graph, originStation, originStationB]
  );

  // Combined station arrival times (single origin or dual-origin intersection/average)
  const activeStationTimes = useMemo(() => {
    if (!dijkstraA) return null;
    if (!dijkstraB) return dijkstraA.stationTimes;
    const merged = new Map<string, number>();
    for (const [name, tA] of dijkstraA.stationTimes.entries()) {
      const tB = dijkstraB.stationTimes.get(name);
      if (tB === undefined) continue;
      merged.set(name, dualCombineMode === 'max' ? Math.max(tA, tB) : (tA + tB) * 0.5);
    }
    return merged;
  }, [dijkstraA, dijkstraB, dualCombineMode]);

  // Planned A -> B shortest route with official fare estimate
  const plannedRoute = useMemo(() => {
    if (!dijkstraA || !destinationStation) return null;
    return reconstructRoute(graph, dijkstraA, destinationStation);
  }, [graph, dijkstraA, destinationStation]);

  // Smooth Eikonal isochrone scalar field(s)
  const isochroneFieldA = useMemo(() => {
    if (!dijkstraA) return null;
    const samples = buildRailSamples(compiledNetwork, dijkstraA);
    return computeIsochroneField(
      DATASET.stations,
      dijkstraA.stationTimes,
      projection,
      DATASET.meta.width,
      DATASET.meta.height,
      samples,
      DATASET.meta.realMetersPerPx
    );
  }, [dijkstraA, compiledNetwork, projection]);

  const isochroneFieldB = useMemo(() => {
    if (!dijkstraB) return null;
    const samples = buildRailSamples(compiledNetwork, dijkstraB);
    return computeIsochroneField(
      DATASET.stations,
      dijkstraB.stationTimes,
      projection,
      DATASET.meta.width,
      DATASET.meta.height,
      samples,
      DATASET.meta.realMetersPerPx
    );
  }, [dijkstraB, compiledNetwork, projection]);

  const isochroneField = useMemo(() => {
    if (!isochroneFieldA) return null;
    if (!isochroneFieldB) return isochroneFieldA;
    return combineIsochroneFields(isochroneFieldA, isochroneFieldB, dualCombineMode);
  }, [isochroneFieldA, isochroneFieldB, dualCombineMode]);

  // Sync ref when user manually scrubs or jumps time
  const setMinuteImmediate = useCallback((m: number) => {
    currentMinuteRef.current = m;
    setCurrentMinute(m);
  }, []);

  // Smooth 60fps canvas animation via currentMinuteRef, with throttled React UI updates (~12fps)
  // so InspectorPanel does not re-sort 425 stations 60 times per second.
  useEffect(() => {
    if (!isAnimating || !originStation) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setMinuteImmediate(MAX_MINUTE);
      setIsAnimating(false);
      return;
    }

    let startMinute = currentMinuteRef.current;
    if (startMinute >= MAX_MINUTE - 0.5) {
      startMinute = 0;
      setMinuteImmediate(0);
    }

    const baseDurationMs = 18000 / playbackSpeed;
    const remainingFraction = (MAX_MINUTE - startMinute) / MAX_MINUTE;
    const duration = Math.max(140, baseDurationMs * remainingFraction);
    const startTime = performance.now();
    let lastReactSync = startTime;
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 0.65 * t + 0.35 * t * t;
      const next = startMinute + (MAX_MINUTE - startMinute) * eased;
      currentMinuteRef.current = next;

      if (t >= 1) {
        currentMinuteRef.current = MAX_MINUTE;
        setCurrentMinute(MAX_MINUTE);
        setIsAnimating(false);
        return;
      }

      if (now - lastReactSync >= 85) {
        lastReactSync = now;
        setCurrentMinute(next);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isAnimating, playbackSpeed, animationNonce, originStation, setMinuteImmediate]);

  const triggerReplay = useCallback(() => {
    setMinuteImmediate(0);
    setIsAnimating(true);
    setAnimationNonce((n) => n + 1);
  }, [setMinuteImmediate]);

  const handleSelectOrigin = useCallback(
    (name: string, shouldFocus = false) => {
      if (!name) return;
      setOriginStation(name);
      if (name === destinationStation) setDestinationStation(null);
      if (shouldFocus) {
        setFocusTarget({ station: name, nonce: Date.now() });
      }
      setMinuteImmediate(0);
      setIsAnimating(true);
      setAnimationNonce((n) => n + 1);
    },
    [destinationStation, setMinuteImmediate]
  );

  const handleSelectOriginB = useCallback(
    (name: string | null) => {
      setOriginStationB(name);
      if (name) {
        setDestinationStation(null);
        setMinuteImmediate(0);
        setIsAnimating(true);
        setAnimationNonce((n) => n + 1);
      }
    },
    [setMinuteImmediate]
  );

  const handleSelectDestination = useCallback(
    (name: string | null) => {
      if (!name || name === originStation) {
        setDestinationStation(null);
        return;
      }
      setOriginStationB(null);
      setDestinationStation(name);
      // Ensure the destination is visible inside the current time cutoff
      const t = dijkstraA?.stationTimes.get(name);
      if (t !== undefined && currentMinuteRef.current < t) {
        setIsAnimating(false);
        setMinuteImmediate(Math.min(MAX_MINUTE, Math.ceil(t + 2)));
      }
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobileDrawerOpen(true);
      }
    },
    [originStation, dijkstraA, setMinuteImmediate]
  );

  const handleSwapOriginDestination = useCallback(() => {
    if (!originStation || !destinationStation) return;
    const prevOrigin = originStation;
    const prevDest = destinationStation;
    setOriginStation(prevDest);
    setDestinationStation(prevOrigin);
    setIsAnimating(false);
    setMinuteImmediate(MAX_MINUTE);
  }, [originStation, destinationStation, setMinuteImmediate]);

  const handleClearSelection = useCallback(() => {
    setOriginStation(null);
    setOriginStationB(null);
    setDestinationStation(null);
    setIsAnimating(false);
    setMinuteImmediate(0);
  }, [setMinuteImmediate]);

  const handleStationClick = useCallback(
    (stationName: string) => {
      handleSelectOrigin(stationName, false);
    },
    [handleSelectOrigin]
  );

  const handleRandomStation = useCallback(() => {
    const pool = DATASET.stations;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (!pick) return;
    handleSelectOrigin(pick.name, true);
  }, [handleSelectOrigin]);

  const closeMobileDrawer = useCallback(() => {
    setMobileDrawerOpen(false);
    mobileDrawerBtnRef.current?.focus();
  }, []);

  // Layered Global Keyboard Shortcuts (Escape dismisses top-most popover/drawer/route before clearing origin)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space' && originStation) {
        e.preventDefault();
        setIsAnimating((prev) => !prev);
      } else if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.key === 'r' || e.key === 'R') && originStation) {
        e.preventDefault();
        triggerReplay();
      } else if (e.key === 'Escape') {
        if (stationPickerOpenRef.current) {
          closeStationPickerRef.current?.();
        } else if (showLayerMenu) {
          setShowLayerMenu(false);
        } else if (mobileDrawerOpen) {
          closeMobileDrawer();
        } else if (destinationStation) {
          setDestinationStation(null);
        } else if (originStationB) {
          setOriginStationB(null);
        } else {
          handleClearSelection();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    originStation,
    originStationB,
    destinationStation,
    showLayerMenu,
    mobileDrawerOpen,
    triggerReplay,
    closeMobileDrawer,
    handleClearSelection,
  ]);

  const reachableCount = useMemo(() => {
    if (!activeStationTimes) return 0;
    let c = 0;
    for (const t of activeStationTimes.values()) {
      if (t <= currentMinute) c++;
    }
    return c;
  }, [activeStationTimes, currentMinute]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#F8FAFC] dark:bg-[#0B101B] text-slate-900 dark:text-slate-100">
      {/* ================= TOP BAR ================= */}
      <header className="h-14 shrink-0 px-4 lg:px-6 flex items-center justify-between gap-8 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 z-30">
        <div className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          北京地铁等时线
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRandomStation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">随机探索</span>
          </button>

          <button
            type="button"
            onClick={() => setIsDark((prev) => !prev)}
            title={isDark ? '切换浅色纸面模式' : '切换深色夜间模式'}
            aria-label={isDark ? '切换浅色模式' : '切换深色模式'}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            ref={mobileDrawerBtnRef}
            type="button"
            onClick={() => setMobileDrawerOpen((prev) => !prev)}
            aria-label="切换详情面板"
            aria-expanded={mobileDrawerOpen}
            aria-controls="metro-inspector-drawer"
            className="lg:hidden w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            {mobileDrawerOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* ================= MAIN WORKSPACE ================= */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Dominant Map Stage */}
        <main className="flex-1 min-w-0 h-full relative">
          {/* Top-Left Floating Map Control Bar */}
          <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center gap-2 pointer-events-none">
            <div className="relative z-30 pointer-events-auto flex items-center gap-1.5 w-full sm:w-auto sm:min-w-[260px] max-w-sm bg-white/95 dark:bg-slate-900/95 backdrop-blur-md p-1.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
              <StationSearchBox
                stations={DATASET.stations}
                lineColors={lineColors}
                value={originStation}
                placeholder="搜索出发站 / 拼音首字母（按 / 聚焦）"
                accentDotColor={isDark ? '#38BDF8' : '#0284C7'}
                onSelect={(name) => handleSelectOrigin(name, true)}
                onClear={handleClearSelection}
                inputRef={searchInputRef}
              />
            </div>

            {/* Projection Switcher & Layers Popover */}
            <div className="pointer-events-auto flex items-center gap-1.5">
              <div className="flex items-center p-1 rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 shadow-sm">
                <button
                  type="button"
                  onClick={() => setProjection('schematic')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    projection === 'schematic'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  官方线网图
                </button>
                <button
                  type="button"
                  onClick={() => setProjection('geographic')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    projection === 'geographic'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  真实比例
                </button>
              </div>

              <div ref={layerMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setShowLayerMenu((prev) => !prev)}
                  aria-expanded={showLayerMenu}
                  aria-haspopup="true"
                  className={`inline-flex items-center gap-1.5 px-3 h-10 rounded-xl text-xs font-medium bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border shadow-sm transition-colors whitespace-nowrap cursor-pointer ${
                    showLayerMenu || activeLineFilter
                      ? 'border-sky-500 text-sky-700 dark:text-sky-300'
                      : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{activeLineFilter ? activeLineFilter : '图层与线路'}</span>
                </button>

                {showLayerMenu && (
                  <div
                    role="dialog"
                    aria-label="图层与线路筛选"
                    className="absolute left-0 sm:left-auto sm:right-0 top-[calc(100%+6px)] z-50 w-64 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-3 space-y-3"
                  >
                    <div>
                      <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-2">
                        地图显示图层
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { key: 'showContours', label: '等时轮廓线' },
                            { key: 'showHeatmap', label: '色带热力填色' },
                            { key: 'showLabels', label: '站点名称' },
                            { key: 'showTimes', label: '到达分钟数' },
                          ] as const
                        ).map((opt) => {
                          const enabled = displayOptions[opt.key];
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              aria-pressed={enabled}
                              onClick={() =>
                                setDisplayOptions((prev) => ({ ...prev, [opt.key]: !prev[opt.key] }))
                              }
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium text-left transition-colors cursor-pointer ${
                                enabled
                                  ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                                  : 'bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border border-transparent'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                          按线路高亮筛选
                        </span>
                        {activeLineFilter && (
                          <button
                            type="button"
                            onClick={() => setActiveLineFilter(null)}
                            className="text-[11px] text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                          >
                            显示全部
                          </button>
                        )}
                      </div>
                      <div className="max-h-48 overflow-y-auto metro-scroll grid grid-cols-2 gap-1">
                        {DATASET.lines.map((line) => {
                          const selected = activeLineFilter === line.name;
                          return (
                            <button
                              key={line.id}
                              type="button"
                              onClick={() =>
                                setActiveLineFilter((prev) =>
                                  prev === line.name ? null : line.name
                                )
                              }
                              className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left transition-colors cursor-pointer truncate ${
                                selected
                                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-medium'
                                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              <span
                                className="w-2 h-2 rounded-xs shrink-0"
                                style={{ backgroundColor: line.color }}
                              />
                              <span className="truncate">{line.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Interactive HiDPI Vector Map */}
          <MetroMapCanvas
            dataset={DATASET}
            compiledNetwork={compiledNetwork}
            stationMap={stationMap}
            lineColorMap={lineColors}
            projection={projection}
            isDark={isDark}
            displayOptions={displayOptions}
            originStation={originStation}
            originStationB={originStationB}
            dualCombineMode={dualCombineMode}
            destinationStation={destinationStation}
            plannedRoute={plannedRoute}
            activeLineFilter={activeLineFilter}
            hoveredStationFromList={hoveredFromList}
            stationTimes={activeStationTimes}
            stationTimesA={dijkstraA?.stationTimes ?? null}
            stationTimesB={dijkstraB?.stationTimes ?? null}
            dijkstraResult={dijkstraA}
            isochroneField={isochroneField}
            currentMinute={currentMinute}
            currentMinuteRef={currentMinuteRef}
            isAnimating={isAnimating}
            focusTarget={focusTarget}
            onStationClick={handleStationClick}
            onSelectDestination={handleSelectDestination}
            onClearSelection={handleClearSelection}
            stationPickerOpenRef={stationPickerOpenRef}
            closeStationPickerRef={closeStationPickerRef}
          />

          {/* Bottom Interactive Time Scrubber */}
          {originStation && (
            <TimeScrubberBar
              currentMinute={currentMinute}
              maxMinute={MAX_MINUTE}
              isAnimating={isAnimating}
              playbackSpeed={playbackSpeed}
              isDark={isDark}
              reachableCount={reachableCount}
              totalStations={DATASET.meta.stationCount}
              onMinuteChange={(m) => {
                setIsAnimating(false);
                setMinuteImmediate(m);
              }}
              onTogglePlay={() => setIsAnimating((prev) => !prev)}
              onReplay={triggerReplay}
              onCycleSpeed={() =>
                setPlaybackSpeed((prev) => (prev === 1 ? 2 : prev === 2 ? 4 : 1))
              }
            />
          )}
        </main>

        {/* Mobile Drawer Backdrop (tap outside to dismiss) */}
        {mobileDrawerOpen && (
          <div
            aria-hidden="true"
            onClick={closeMobileDrawer}
            className="fixed inset-x-0 bottom-0 top-14 z-20 bg-slate-950/45 backdrop-blur-[1px] lg:hidden transition-opacity"
          />
        )}

        {/* Desktop Fixed Right Sidebar / Mobile Slide-over Drawer */}
        <div
          id="metro-inspector-drawer"
          role={mobileDrawerOpen ? 'dialog' : undefined}
          aria-modal={mobileDrawerOpen ? true : undefined}
          aria-label="等时线与路线详情面板"
          className={`fixed lg:static inset-y-14 right-0 z-30 w-[min(368px,88vw)] lg:w-[368px] lg:inset-y-auto transition-transform duration-200 ease-out ${
            mobileDrawerOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'
          }`}
        >
          <InspectorPanel
            dataset={DATASET}
            lineColors={lineColors}
            isDark={isDark}
            originStation={originStation}
            originStationB={originStationB}
            dualCombineMode={dualCombineMode}
            destinationStation={destinationStation}
            plannedRoute={plannedRoute}
            stationTimes={activeStationTimes}
            stationTimesA={dijkstraA?.stationTimes ?? null}
            stationTimesB={dijkstraB?.stationTimes ?? null}
            stationTransfers={dijkstraA?.stationTransfers ?? null}
            currentMinute={currentMinute}
            modelParams={modelParams}
            onMinuteJump={(m) => {
              setIsAnimating(false);
              setMinuteImmediate(m);
            }}
            onSelectOrigin={(name) => {
              handleSelectOrigin(name, true);
              setMobileDrawerOpen(false);
            }}
            onSelectOriginB={handleSelectOriginB}
            onDualCombineModeChange={setDualCombineMode}
            onSelectDestination={handleSelectDestination}
            onSwapOriginDestination={handleSwapOriginDestination}
            onHoverStationFromList={setHoveredFromList}
            onModelParamsChange={setModelParams}
            onCopyShareLink={handleCopyShareLink}
          />
        </div>
      </div>
    </div>
  );
}

export default App;
