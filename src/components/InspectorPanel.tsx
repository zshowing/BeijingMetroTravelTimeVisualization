import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  MetroDataset,
  MetroStation,
  ModelParams,
} from '../types/metro';
import { ISOCHRONE_PALETTE, getLevelColor } from '../lib/isochroneEngine';

interface InspectorPanelProps {
  dataset: MetroDataset;
  isDark: boolean;
  originStation: string | null;
  stationTimes: Map<string, number> | null;
  stationTransfers: Map<string, number> | null;
  currentMinute: number;
  modelParams: ModelParams;
  onMinuteJump: (minute: number) => void;
  onSelectOrigin: (name: string) => void;
  onHoverStationFromList: (name: string | null) => void;
  onModelParamsChange: (params: ModelParams) => void;
}

const MODEL_PRESETS: { label: string; params: ModelParams }[] = [
  { label: '标准平峰', params: { speedFactor: 0.62, dwellMinutes: 0.5, transferScale: 1.0 } },
  { label: '早晚高峰', params: { speedFactor: 0.54, dwellMinutes: 0.65, transferScale: 1.35 } },
  { label: '畅行快节奏', params: { speedFactor: 0.72, dwellMinutes: 0.35, transferScale: 0.85 } },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  dataset,
  isDark,
  originStation,
  stationTimes,
  stationTransfers,
  currentMinute,
  modelParams,
  onMinuteJump,
  onSelectOrigin,
  onHoverStationFromList,
  onModelParamsChange,
}) => {
  const [listFilter, setListFilter] = useState('');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [showCalibration, setShowCalibration] = useState(false);

  const lineColors = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of dataset.lines) m.set(l.name, l.color);
    return m;
  }, [dataset.lines]);

  const originObj = useMemo(
    () => dataset.stations.find((s) => s.name === originStation) || null,
    [dataset.stations, originStation]
  );

  // Detect same-name out-of-station virtual transfer siblings (e.g. 大钟寺(12号线) <-> 大钟寺(13号线))
  const originVirtualHallSiblings = useMemo(() => {
    if (!originObj || !originObj.name.includes('(')) return null;
    const baseName = originObj.name.replace(/\([^)]*\)/g, '');
    const siblings = dataset.stations
      .filter((s) => s.name.replace(/\([^)]*\)/g, '') === baseName)
      .sort((a, b) => {
        const n1 = parseInt(a.lines[0]?.match(/\d+/)?.[0] || '999', 10);
        const n2 = parseInt(b.lines[0]?.match(/\d+/)?.[0] || '999', 10);
        return n1 - n2 || a.name.localeCompare(b.name);
      });
    if (siblings.length < 2) return null;
    const vt = dataset.virtualTransfers.find(
      (v) =>
        (v.fromStation === siblings[0].name && v.toStation === siblings[1].name) ||
        (v.toStation === siblings[0].name && v.fromStation === siblings[1].name)
    );
    return { siblings, walkMinutes: vt?.minutes };
  }, [dataset.stations, dataset.virtualTransfers, originObj]);

  // Reachability statistics for Isochrone Mode
  const stats = useMemo(() => {
    if (!stationTimes) {
      return {
        reachableNow: 0,
        within30: 0,
        within60: 0,
        avgTime: 0,
        maxTime: 0,
        farthestStation: '',
        buckets: [] as {
          label: string;
          level: number;
          count: number;
          color: string;
          contrast: number;
        }[],
      };
    }
    let reachableNow = 0;
    let within30 = 0;
    let within60 = 0;
    let sum = 0;
    let count = 0;
    let maxTime = 0;
    let farthestStation = '';

    const bandCounts = new Array(ISOCHRONE_PALETTE.length).fill(0);

    for (const [name, t] of stationTimes.entries()) {
      if (!Number.isFinite(t)) continue;
      count++;
      sum += t;
      if (t <= currentMinute) reachableNow++;
      if (t <= 30) within30++;
      if (t <= 60) within60++;
      if (t > maxTime) {
        maxTime = t;
        farthestStation = name;
      }
      for (let i = 0; i < ISOCHRONE_PALETTE.length; i++) {
        if (t <= ISOCHRONE_PALETTE[i].level) {
          bandCounts[i]++;
          break;
        }
      }
    }

    const buckets = ISOCHRONE_PALETTE.map((band, i) => ({
      label: i === 0 ? `≤${band.level}m` : `${ISOCHRONE_PALETTE[i - 1].level}-${band.level}m`,
      level: band.level,
      count: bandCounts[i],
      color: isDark ? band.darkHex : band.hex,
      contrast: band.networkContrast,
    }));

    return {
      reachableNow,
      within30,
      within60,
      avgTime: count > 0 ? sum / count : 0,
      maxTime,
      farthestStation,
      buckets,
    };
  }, [stationTimes, currentMinute, isDark]);

  // Filtered reachable stations list
  const reachableList = useMemo(() => {
    if (!stationTimes) return [];
    const q = listFilter.trim().toLowerCase();
    const list: { station: MetroStation; time: number; transfers: number }[] = [];
    for (const s of dataset.stations) {
      if (s.name === originStation) continue;
      const t = stationTimes.get(s.name);
      if (t === undefined || t > currentMinute) continue;
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.lines.some((l) => l.toLowerCase().includes(q)) &&
        !s.aliases.some((a) => a.toLowerCase().includes(q))
      ) {
        continue;
      }
      list.push({
        station: s,
        time: t,
        transfers: stationTransfers?.get(s.name) ?? 0,
      });
    }
    list.sort((a, b) => (sortOrder === 'asc' ? a.time - b.time : b.time - a.time));
    return list;
  }, [dataset.stations, originStation, stationTimes, stationTransfers, currentMinute, listFilter, sortOrder]);

  const maxBucketCount = Math.max(1, ...stats.buckets.map((b) => b.count));

  return (
    <aside className="w-full lg:w-[368px] shrink-0 h-full flex flex-col bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto metro-scroll">
        {/* ================= EMPTY STATE ================= */}
        {!originObj && (
          <div className="px-5 py-8 space-y-6">
            <div>
              <div className="text-xs text-slate-400 dark:text-slate-500">当前出发站点</div>
              <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 mt-1">
                未选择站点
              </h2>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                点击地图上任意地铁站，或使用上方搜索框检索站名，即可生成 10–120 分钟动态等时圈与全网可达性分析。点击地图空白处可随时清空视图。
              </p>
            </div>

            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2.5">
                快速选择热门枢纽
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {['西单', '国贸', '西二旗', '中关村', '西直门', '北京南站'].map((hub) => (
                  <button
                    key={hub}
                    type="button"
                    onClick={() => onSelectOrigin(hub)}
                    className="px-2.5 py-2 rounded-md text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 hover:border-sky-500 dark:hover:border-sky-400 hover:text-sky-700 dark:hover:text-sky-300 transition-colors cursor-pointer truncate"
                  >
                    {hub}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ================= ISOCHRONE INSPECTOR ================= */}
        {originObj && (
          <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
            {/* Origin Summary Header */}
            <section className="px-5 py-4">
              <div className="min-w-0">
                <div className="text-xs text-slate-400 dark:text-slate-500">当前出发站点</div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                  {originObj.name}
                </h2>
              </div>

              {/* Lines metadata - unboxed clean typography with square color markers */}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                {originObj.lines.map((lineName) => (
                  <span key={lineName} className="inline-flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: lineColors.get(lineName) || '#64748B' }}
                    />
                    <span>{lineName}</span>
                  </span>
                ))}
                {originObj.isTransfer && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {originObj.lines.length}线换乘枢纽
                    </span>
                  </>
                )}
              </div>

              {/* One-click hall switcher for out-of-station virtual transfer hubs (大钟寺 / 木樨地) */}
              {originVirtualHallSiblings && (
                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                    <span>出站换乘站 · 切换出发站厅</span>
                    {originVirtualHallSiblings.walkMinutes && (
                      <span className="font-mono tabular-nums">
                        换乘步行约 {originVirtualHallSiblings.walkMinutes} 分钟
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {originVirtualHallSiblings.siblings.map((sib) => {
                      const active = sib.name === originObj.name;
                      const lineName = sib.lines[0] || sib.name;
                      return (
                        <button
                          key={sib.name}
                          type="button"
                          onClick={() => !active && onSelectOrigin(sib.name)}
                          className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{ backgroundColor: lineColors.get(lineName) || '#64748B' }}
                          />
                          <span>{lineName}站厅</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* 3-Column Reachability KPI Strip */}
            <section className="px-5 py-4 grid grid-cols-3 gap-3">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {Math.round(currentMinute)}分内可达
                </div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.reachableNow}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    /{dataset.meta.stationCount}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5">
                  {Math.round((stats.reachableNow / dataset.meta.stationCount) * 100)}% 覆盖
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">30分钟圈</div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.within30}
                  </span>
                  <span className="text-[11px] text-slate-400">站</span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5">
                  {Math.round((stats.within30 / dataset.meta.stationCount) * 100)}% 全网
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">全网均耗</div>
                <div className="mt-1 flex items-baseline gap-1">
                  <span className="text-xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {stats.avgTime.toFixed(1)}
                  </span>
                  <span className="text-[11px] text-slate-400">分</span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5 truncate">
                  最远 {Math.round(stats.maxTime)}m
                </div>
              </div>
            </section>

            {/* Time Band Distribution Histogram */}
            <section className="px-5 py-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  各时段可达站点分布
                </h3>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">
                  点击时段定位等时线
                </span>
              </div>
              <div className="space-y-1.5">
                {stats.buckets.map((bucket) => {
                  const pct = (bucket.count / maxBucketCount) * 100;
                  const isActive = currentMinute >= bucket.level - 0.5;
                  return (
                    <button
                      key={bucket.level}
                      type="button"
                      onClick={() => onMinuteJump(bucket.level)}
                      className="w-full flex items-center gap-2.5 group py-0.5 text-left cursor-pointer"
                    >
                      <span className="w-14 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 group-hover:text-slate-900 dark:group-hover:text-slate-100 shrink-0">
                        {bucket.label}
                      </span>
                      <div className="flex-1 h-2 rounded-xs bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-xs transition-opacity"
                          style={{
                            width: `${Math.max(bucket.count > 0 ? 3 : 0, pct)}%`,
                            backgroundColor: bucket.color,
                            opacity: isActive ? 0.35 + 0.6 * bucket.contrast : 0.16,
                          }}
                        />
                      </div>
                      <span className="w-8 text-right text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                        {bucket.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Reachable Stations Explorer */}
            <section className="px-5 py-4">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  可达站点清单
                  <span className="ml-1.5 font-mono font-normal tabular-nums text-slate-400">
                    ({reachableList.length})
                  </span>
                </h3>
                <button
                  type="button"
                  onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  {sortOrder === 'asc' ? '由近及远 ↑' : '由远及近 ↓'}
                </button>
              </div>

              <div className="relative mb-2.5">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={listFilter}
                  onChange={(e) => setListFilter(e.target.value)}
                  placeholder="筛选可达站点或线路..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-sky-500"
                />
              </div>

              <div className="max-h-64 overflow-y-auto metro-scroll -mx-2 px-2 divide-y divide-slate-100 dark:divide-slate-800/70">
                {reachableList.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">
                    当前时间范围内暂无匹配站点，试试拖动底部滑块延长时间。
                  </div>
                ) : (
                  reachableList.slice(0, 80).map(({ station, time, transfers }) => (
                    <div
                      key={station.name}
                      onMouseEnter={() => onHoverStationFromList(station.name)}
                      onMouseLeave={() => onHoverStationFromList(null)}
                      onClick={() => onSelectOrigin(station.name)}
                      className="flex items-center justify-between gap-2 py-2 px-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: lineColors.get(station.lines[0]) || '#64748B' }}
                        />
                        <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                          {station.name}
                        </span>
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                          {transfers === 0 ? '直达' : `${transfers}次换乘`}
                        </span>
                      </div>
                      <span
                        className="text-xs font-mono font-semibold tabular-nums shrink-0"
                        style={{ color: getLevelColor(time, isDark) }}
                      >
                        {Math.round(time)}m
                      </span>
                    </div>
                  ))
                )}
                {reachableList.length > 80 && (
                  <div className="py-2 text-center text-[11px] text-slate-400">
                    已显示前 80 站，输入站名可快速定位其余 {reachableList.length - 80} 站
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Collapsible Model Calibration + Attribution Footer */}
      <div className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60">
        <button
          type="button"
          onClick={() => setShowCalibration((prev) => !prev)}
          className="w-full px-5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
            速度与换乘模型校准
          </span>
          {showCalibration ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
        </button>

        {showCalibration && (
          <div className="px-5 pb-3.5 pt-1 space-y-3 border-t border-slate-200/70 dark:border-slate-800/80">
            <div className="grid grid-cols-3 gap-1">
              {MODEL_PRESETS.map((preset) => {
                const isSelected =
                  Math.abs(modelParams.speedFactor - preset.params.speedFactor) < 0.01 &&
                  Math.abs(modelParams.transferScale - preset.params.transferScale) < 0.05;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onModelParamsChange(preset.params)}
                    className={`py-1 px-2 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950'
                        : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-2 text-[11px]">
              <div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400 mb-1">
                  <span>旅行速度系数 (设计时速比例)</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {Math.round(modelParams.speedFactor * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.45}
                  max={0.85}
                  step={0.01}
                  value={modelParams.speedFactor}
                  onChange={(e) =>
                    onModelParamsChange({ ...modelParams, speedFactor: Number(e.target.value) })
                  }
                  className="w-full accent-sky-600 dark:accent-sky-400 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400 mb-1">
                  <span>每站停站加减速耗时</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {modelParams.dwellMinutes.toFixed(2)} 分
                  </span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  value={modelParams.dwellMinutes}
                  onChange={(e) =>
                    onModelParamsChange({ ...modelParams, dwellMinutes: Number(e.target.value) })
                  }
                  className="w-full accent-sky-600 dark:accent-sky-400 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400 mb-1">
                  <span>换乘步行及候车权重</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {modelParams.transferScale.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.8}
                  step={0.05}
                  value={modelParams.transferScale}
                  onChange={(e) =>
                    onModelParamsChange({ ...modelParams, transferScale: Number(e.target.value) })
                  }
                  className="w-full accent-sky-600 dark:accent-sky-400 cursor-pointer"
                />
              </div>
            </div>
          </div>
        )}

        <div className="px-5 py-2.5 border-t border-slate-200/70 dark:border-slate-800/80 text-[11px] text-slate-400 dark:text-slate-500 flex items-center justify-between gap-2">
          <span>
            数据源自{' '}
            <a
              href="https://github.com/Mick235711/Beijing-Subway-Tools"
              target="_blank"
              rel="noreferrer"
              className="underline decoration-slate-300 dark:decoration-slate-700 hover:text-slate-700 dark:hover:text-slate-300"
            >
              Beijing-Subway-Tools
            </a>{' '}
            (MIT)
          </span>
          <span className="font-mono tabular-nums shrink-0">
            {dataset.meta.lineCount} 线 · {dataset.meta.stationCount} 站
          </span>
        </div>
      </div>
    </aside>
  );
};
