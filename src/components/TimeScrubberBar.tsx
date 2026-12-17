import React from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { ISOCHRONE_PALETTE, getLevelColor } from '../lib/isochroneEngine';

interface TimeScrubberBarProps {
  currentMinute: number;
  maxMinute: number;
  isAnimating: boolean;
  playbackSpeed: 1 | 2 | 4;
  isDark: boolean;
  reachableCount: number;
  totalStations: number;
  onMinuteChange: (minute: number) => void;
  onTogglePlay: () => void;
  onReplay: () => void;
  onCycleSpeed: () => void;
}

const PRESET_TICKS = [15, 30, 45, 60, 90, 120];

export const TimeScrubberBar: React.FC<TimeScrubberBarProps> = ({
  currentMinute,
  maxMinute,
  isAnimating,
  playbackSpeed,
  isDark,
  reachableCount,
  totalStations,
  onMinuteChange,
  onTogglePlay,
  onReplay,
  onCycleSpeed,
}) => {
  const activeColor = getLevelColor(currentMinute, isDark);
  const progressPct = Math.min(100, Math.max(0, (currentMinute / maxMinute) * 100));

  return (
    <div className="absolute left-3 right-3 md:left-4 md:right-16 bottom-3 z-20 pointer-events-auto">
      <div className="max-w-3xl mx-auto bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg px-3.5 py-2.5">
        <div className="flex items-center gap-3">
          {/* Play / Pause & Replay Controls */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onTogglePlay}
              title={isAnimating ? '暂停扩散动画 (Space)' : '播放等时线扩散动画 (Space)'}
              aria-label={isAnimating ? '暂停动画' : '播放动画'}
              className="w-8 h-8 rounded-lg flex items-center justify-center bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950 hover:opacity-90 transition-opacity cursor-pointer"
            >
              {isAnimating ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={onReplay}
              title="重新播放 (R)"
              aria-label="重新播放动画"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onCycleSpeed}
              title="切换动画倍速"
              className="h-8 px-2 rounded-lg text-xs font-mono font-medium tabular-nums text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {playbackSpeed}x
            </button>
          </div>

          {/* Minute Readout */}
          <div className="shrink-0 min-w-[74px]">
            <div className="flex items-baseline gap-1">
              <span
                className="text-lg font-mono font-semibold tabular-nums leading-none"
                style={{ color: activeColor }}
              >
                {Math.round(currentMinute)}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">分钟</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5">
              {reachableCount}/{totalStations} 站
            </div>
          </div>

          {/* Continuous Scrubber Slider + Quick Ticks */}
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <div className="relative flex items-center">
              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden pointer-events-none absolute">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${progressPct}%`,
                    background: `linear-gradient(90deg, ${isDark ? '#38BDF8' : '#0284C7'} 0%, ${activeColor} 100%)`,
                  }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={maxMinute}
                step={0.5}
                value={currentMinute}
                onChange={(e) => onMinuteChange(Number(e.target.value))}
                aria-label="调整等时线时间范围（分钟）"
                className="metro-slider relative w-full z-10"
              />
            </div>

            {/* Interactive Color Legend / Time Band Presets */}
            <div className="flex items-center justify-between gap-1">
              <div className="hidden sm:flex items-center gap-1">
                {ISOCHRONE_PALETTE.map((band) => {
                  const active = currentMinute >= band.level - 0.5;
                  const hex = isDark ? band.darkHex : band.hex;
                  const swatchOpacity = active
                    ? Math.max(0.32, band.networkContrast)
                    : 0.16;
                  return (
                    <button
                      key={band.level}
                      type="button"
                      onClick={() => onMinuteChange(band.level)}
                      title={`定位到 ${band.level} 分钟等时圈`}
                      className="group flex items-center gap-1 px-1 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span
                        className="w-2 h-2 rounded-xs transition-opacity"
                        style={{ backgroundColor: hex, opacity: swatchOpacity }}
                      />
                      <span
                        className={`text-[10px] font-mono tabular-nums ${
                          Math.abs(currentMinute - band.level) < 1
                            ? 'font-semibold text-slate-900 dark:text-slate-100'
                            : 'text-slate-400 dark:text-slate-500 group-hover:text-slate-700 dark:group-hover:text-slate-300'
                        }`}
                      >
                        {band.level}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex sm:hidden items-center justify-between w-full">
                {PRESET_TICKS.map((tick) => (
                  <button
                    key={tick}
                    type="button"
                    onClick={() => onMinuteChange(tick)}
                    className={`text-[10px] font-mono tabular-nums px-1 py-0.5 rounded cursor-pointer ${
                      Math.abs(currentMinute - tick) < 1
                        ? 'font-semibold text-slate-900 dark:text-slate-100'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {tick}m
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
