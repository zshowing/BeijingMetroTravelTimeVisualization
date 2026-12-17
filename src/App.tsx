import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MetroDataset,
  ModelParams,
  ProjectionMode,
} from './types/metro';
import { buildTransitGraph, runDijkstra } from './lib/metroEngine';
import { computeIsochroneField, type RailTimeSample } from './lib/isochroneEngine';
import { compileVectorLines, samplePolylinePoint } from './lib/officialCurvePaths';
import { MetroMapCanvas } from './components/MetroMapCanvas';
import { StationSearchBox } from './components/StationSearchBox';
import { TimeScrubberBar } from './components/TimeScrubberBar';
import { InspectorPanel } from './components/InspectorPanel';

const DATASET = rawMetroData as unknown as MetroDataset;
const MAX_MINUTE = 120;

const DEFAULT_ORIGIN = DATASET.stations.some((s) => s.name === '西单')
  ? '西单'
  : DATASET.stations[0]?.name || '';

export function App() {
  const [projection, setProjection] = useState<ProjectionMode>('schematic');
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

  const [originStation, setOriginStation] = useState<string | null>(DEFAULT_ORIGIN);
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

  const [modelParams, setModelParams] = useState<ModelParams>({
    speedFactor: DATASET.meta.defaultSpeedFactor,
    dwellMinutes: DATASET.meta.defaultDwellMinutes,
    transferScale: 1.0,
  });

  const [currentMinute, setCurrentMinute] = useState<number>(0);
  const [isAnimating, setIsAnimating] = useState<boolean>(true);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 4>(1);
  const [animationNonce, setAnimationNonce] = useState<number>(1);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const layerMenuRef = useRef<HTMLDivElement>(null);

  // Sync theme class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('bj-metro-theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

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

  // Build weighted graph whenever commute model params change
  const graph = useMemo(() => buildTransitGraph(DATASET, modelParams), [modelParams]);

  // Dijkstra from origin
  const dijkstraA = useMemo(
    () => (originStation ? runDijkstra(graph, originStation) : null),
    [graph, originStation]
  );
  const activeStationTimes = dijkstraA?.stationTimes ?? null;

  const stationMap = useMemo(() => {
    const map = new Map(DATASET.stations.map((s) => [s.name, s]));
    return map;
  }, []);

  const compiledNetwork = useMemo(
    () => compileVectorLines(DATASET, stationMap, projection),
    [stationMap, projection]
  );

  // Compute smooth scalar field & marching-squares contours locked to moving train trajectories
  const isochroneField = useMemo(() => {
    if (!dijkstraA || !activeStationTimes) return null;

    const railSamples: RailTimeSample[] = [];
    for (const compiled of compiledNetwork.lines) {
      const lineName = compiled.line.name;
      for (const seg of compiled.segments) {
        const tA =
          dijkstraA.nodeTimes.get(`${seg.from}@@${lineName}`) ??
          activeStationTimes.get(seg.from);
        const tB =
          dijkstraA.nodeTimes.get(`${seg.to}@@${lineName}`) ??
          activeStationTimes.get(seg.to);
        if (tA === undefined || tB === undefined) continue;
        const dur = Math.max(
          0.25,
          dijkstraA.segmentDurations.get(`${lineName}||${seg.from}||${seg.to}`) ??
            Math.max(0.4, Math.abs(tB - tA))
        );

        const steps = Math.max(2, Math.min(28, Math.ceil(seg.totalLen / 7)));
        for (let k = 1; k < steps; k++) {
          const frac = k / steps;
          const tPassage = Math.min(tA + frac * dur, tB + (1 - frac) * dur);
          const pt = samplePolylinePoint(seg.points, seg.cumLen, seg.totalLen, frac);
          railSamples.push({ x: pt.x, y: pt.y, time: tPassage });
        }
      }
    }

    return computeIsochroneField(
      DATASET.stations,
      activeStationTimes,
      projection,
      DATASET.meta.width,
      DATASET.meta.height,
      railSamples
    );
  }, [dijkstraA, activeStationTimes, compiledNetwork, projection]);

  // Smooth expansion animation loop (respecting prefers-reduced-motion)
  const currentMinuteRef = useRef(currentMinute);
  currentMinuteRef.current = currentMinute;

  useEffect(() => {
    if (!isAnimating || !originStation) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setCurrentMinute(MAX_MINUTE);
      setIsAnimating(false);
      return;
    }

    let startMinute = currentMinuteRef.current;
    if (startMinute >= MAX_MINUTE - 0.5) {
      startMinute = 0;
      setCurrentMinute(0);
    }

    const baseDurationMs = 18000 / playbackSpeed;
    const remainingFraction = (MAX_MINUTE - startMinute) / MAX_MINUTE;
    const duration = Math.max(140, baseDurationMs * remainingFraction);
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      // Calm slow-start progression so initial train departures, transfers & core rings are crystal-clear,
      // then gently accelerates across distant outer suburban branches
      const eased = 0.65 * t + 0.35 * t * t;
      const next = startMinute + (MAX_MINUTE - startMinute) * eased;
      setCurrentMinute(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setCurrentMinute(MAX_MINUTE);
        setIsAnimating(false);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isAnimating, playbackSpeed, animationNonce, originStation]);

  const triggerReplay = useCallback(() => {
    setCurrentMinute(0);
    setIsAnimating(true);
    setAnimationNonce((n) => n + 1);
  }, []);

  const handleSelectOrigin = useCallback((name: string, shouldFocus = false) => {
    if (!name) return;
    setOriginStation(name);
    if (shouldFocus) {
      setFocusTarget({ station: name, nonce: Date.now() });
    }
    setCurrentMinute(0);
    setIsAnimating(true);
    setAnimationNonce((n) => n + 1);
  }, []);

  const handleClearSelection = useCallback(() => {
    setOriginStation(null);
    setIsAnimating(false);
    setCurrentMinute(0);
  }, []);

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

  // Global keyboard shortcuts (Space = play/pause, / = search, R = replay, Esc = clear)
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
        handleClearSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [originStation, triggerReplay, handleClearSelection]);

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
      {/* ================= TOP BAR (Strict 3-Zone Contract) ================= */}
      <header className="h-14 shrink-0 px-4 lg:px-6 flex items-center justify-between gap-8 bg-white dark:bg-[#111827] border-b border-slate-200 dark:border-slate-800 z-30">
        {/* Zone 1: Single-line Brand Wordmark */}
        <div className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          北京地铁等时线
        </div>

        {/* Zone 3: Primary Action + Theme Utility */}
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
            type="button"
            onClick={() => setMobileDrawerOpen((prev) => !prev)}
            aria-label="切换详情面板"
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
            <div className="pointer-events-auto flex items-center gap-1.5 w-full sm:w-auto sm:min-w-[260px] max-w-sm bg-white/95 dark:bg-slate-900/95 backdrop-blur-md p-1.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
              <StationSearchBox
                stations={DATASET.stations}
                lineColors={lineColors}
                value={originStation}
                placeholder="搜索出发站点（按 / 快速聚焦）"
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
                  <div className="absolute left-0 sm:left-auto sm:right-0 top-[calc(100%+6px)] z-50 w-64 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl p-3 space-y-3">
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
            projection={projection}
            isDark={isDark}
            displayOptions={displayOptions}
            originStation={originStation}
            activeLineFilter={activeLineFilter}
            hoveredStationFromList={hoveredFromList}
            stationTimes={activeStationTimes}
            dijkstraResult={dijkstraA}
            isochroneField={isochroneField}
            currentMinute={currentMinute}
            isAnimating={isAnimating}
            focusTarget={focusTarget}
            onStationClick={handleStationClick}
            onClearSelection={handleClearSelection}
            onHoverStation={() => {}}
          />

          {/* Bottom Interactive Time Scrubber (when a station is selected) */}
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
                setCurrentMinute(m);
              }}
              onTogglePlay={() => setIsAnimating((prev) => !prev)}
              onReplay={triggerReplay}
              onCycleSpeed={() =>
                setPlaybackSpeed((prev) => (prev === 1 ? 2 : prev === 2 ? 4 : 1))
              }
            />
          )}
        </main>

        {/* Desktop Fixed Right Sidebar / Mobile Slide-over Drawer */}
        <div
          className={`fixed lg:static inset-y-14 right-0 z-30 w-full max-w-[368px] lg:w-[368px] lg:inset-y-auto transition-transform duration-200 ease-out ${
            mobileDrawerOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'
          }`}
        >
          <InspectorPanel
            dataset={DATASET}
            isDark={isDark}
            originStation={originStation}
            stationTimes={activeStationTimes}
            stationTransfers={dijkstraA?.stationTransfers ?? null}
            currentMinute={currentMinute}
            modelParams={modelParams}
            onMinuteJump={(m) => {
              setIsAnimating(false);
              setCurrentMinute(m);
            }}
            onSelectOrigin={(name) => {
              handleSelectOrigin(name, true);
              setMobileDrawerOpen(false);
            }}
            onHoverStationFromList={setHoveredFromList}
            onModelParamsChange={setModelParams}
          />
        </div>
      </div>
    </div>
  );
}

export default App;
