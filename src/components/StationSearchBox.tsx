import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { MetroStation } from '../types/metro';

interface StationSearchBoxProps {
  stations: MetroStation[];
  lineColors: Map<string, string>;
  value: string | null;
  placeholder: string;
  accentDotColor?: string;
  labelPrefix?: string;
  onSelect: (stationName: string) => void;
  onClear?: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export const StationSearchBox: React.FC<StationSearchBoxProps> = ({
  stations,
  lineColors,
  value,
  placeholder,
  accentDotColor,
  labelPrefix,
  onSelect,
  onClear,
  inputRef,
}) => {
  const [query, setQuery] = useState(value ?? '');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value ?? '');
  }, [value]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setQuery(value ?? '');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [value]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Popular hubs first when empty
      const hubs = ['国贸', '西二旗', '中关村', '西单', '西直门', '三元桥', '北京南站', '望京', '大兴机场'];
      const hubList = hubs
        .map((n) => stations.find((s) => s.name === n))
        .filter((s): s is MetroStation => Boolean(s));
      return hubList;
    }
    const exact: MetroStation[] = [];
    const prefix: MetroStation[] = [];
    const partial: MetroStation[] = [];

    for (const s of stations) {
      const lower = s.name.toLowerCase();
      const aliasMatch = s.aliases.some((a) => a.toLowerCase().includes(q));
      const lineMatch = s.lines.some((l) => l.toLowerCase().includes(q));
      if (lower === q) exact.push(s);
      else if (lower.startsWith(q)) prefix.push(s);
      else if (lower.includes(q) || aliasMatch || lineMatch) partial.push(s);
    }
    return [...exact, ...prefix, ...partial].slice(0, 12);
  }, [query, stations]);

  const handleSelect = (name: string) => {
    setQuery(name);
    setIsOpen(false);
    onSelect(name);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      setIsOpen(true);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(matches.length - 1, prev + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Enter' && matches[activeIndex]) {
      e.preventDefault();
      handleSelect(matches[activeIndex].name);
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setQuery(value ?? '');
    }
  };

  return (
    <div ref={wrapRef} className="relative flex-1 min-w-0">
      <div className="flex items-center gap-2 px-3 h-10 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 focus-within:border-sky-500 dark:focus-within:border-sky-400 transition-colors">
        {accentDotColor ? (
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: accentDotColor }}
          />
        ) : (
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
        )}
        {labelPrefix && (
          <span className="text-xs font-medium text-slate-400 dark:text-slate-500 whitespace-nowrap shrink-0">
            {labelPrefix}
          </span>
        )}
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder={placeholder}
          onFocus={() => {
            setIsOpen(true);
            setActiveIndex(0);
            if (value && query === value) {
              // Select text on focus so typing immediately searches
              setQuery('');
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          className="w-full min-w-0 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none"
        />
        {(query || (value && onClear)) && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              if (onClear) onClear();
              else setIsOpen(true);
            }}
            aria-label="清除"
            className="p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {isOpen && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 max-h-72 overflow-y-auto metro-scroll rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl py-1">
          {!query.trim() && (
            <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 dark:text-slate-500">
              热门枢纽站点
            </div>
          )}
          {matches.length === 0 ? (
            <div className="px-3 py-4 text-xs text-center text-slate-400">
              未找到匹配的站点，试试输入中文站名、英文名或线路号
            </div>
          ) : (
            matches.map((st, idx) => (
              <button
                key={st.name}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelect(st.name);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                  idx === activeIndex
                    ? 'bg-slate-100 dark:bg-slate-800/90'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {st.name}
                  </div>
                  {st.aliases.length > 0 && (
                    <div className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                      {st.aliases[0]}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {st.lines.slice(0, 3).map((l) => (
                    <span
                      key={l}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400"
                    >
                      <span
                        className="w-2 h-2 rounded-xs"
                        style={{ backgroundColor: lineColors.get(l) || '#64748B' }}
                      />
                      <span className="hidden sm:inline">{l.replace('号线', '')}</span>
                    </span>
                  ))}
                  {st.lines.length > 3 && (
                    <span className="text-[11px] text-slate-400">+{st.lines.length - 3}</span>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};
