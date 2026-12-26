import { useCallback, useEffect, useRef, useState } from 'react';
import type { MetroDataset, MetroStation, ProjectionMode } from '../types/metro';
import type { NetworkBounds } from '../lib/officialCurvePaths';
import type { ViewTransform } from '../lib/canvasRenderer';

interface UseMapViewportArgs {
  containerRef: React.RefObject<HTMLDivElement | null>;
  dataset: MetroDataset;
  networkBounds: NetworkBounds;
  stationMap: Map<string, MetroStation>;
  projection: ProjectionMode;
  focusTarget: { station: string; nonce: number } | null;
  onViewportInteract?: () => void;
}

interface ActivePointer {
  x: number;
  y: number;
}

/**
 * Unified map viewport controller using Pointer Events for smooth mouse pan,
 * wheel zoom, smooth camera focus animation, and true 2-finger pinch-zoom + pan
 * (with zero jump when transitioning between 1 and 2 fingers).
 */
export function useMapViewport({
  containerRef,
  dataset,
  networkBounds,
  stationMap,
  projection,
  focusTarget,
  onViewportInteract,
}: UseMapViewportArgs) {
  const [size, setSize] = useState({ width: 1000, height: 700 });
  const [transform, setTransform] = useState<ViewTransform>({ x: 0, y: 0, scale: 1 });
  const [isDragging, setIsDragging] = useState(false);

  const transformRef = useRef(transform);
  transformRef.current = transform;

  const sizeRef = useRef(size);
  sizeRef.current = size;

  const hasInitializedRef = useRef(false);
  const pointersRef = useRef<Map<number, ActivePointer>>(new Map());
  const gestureRef = useRef<{
    mode: 'none' | 'pan' | 'pinch';
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    pinchStartDist: number;
    pinchStartScale: number;
    pinchStartMidX: number;
    pinchStartMidY: number;
    pinchOrigX: number;
    pinchOrigY: number;
  }>({
    mode: 'none',
    moved: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    pinchStartDist: 1,
    pinchStartScale: 1,
    pinchStartMidX: 0,
    pinchStartMidY: 0,
    pinchOrigX: 0,
    pinchOrigY: 0,
  });

  const clampScale = useCallback(
    (rawScale: number, w = sizeRef.current.width, h = sizeRef.current.height) => {
      const minScale = Math.min(w / dataset.meta.width, h / dataset.meta.height) * 0.72;
      return Math.max(minScale, Math.min(7.0, rawScale));
    },
    [dataset.meta.width, dataset.meta.height]
  );

  const fitToView = useCallback(
    (containerW = sizeRef.current.width, containerH = sizeRef.current.height) => {
      if (containerW <= 0 || containerH <= 0) return;
      const padX = containerW < 640 ? 24 : 56;
      const padTop = containerW < 640 ? 116 : 74;
      const padBottom = 92;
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
    },
    [networkBounds]
  );

  const zoomAt = useCallback(
    (factor: number, cx: number, cy: number) => {
      setTransform((prev) => {
        const nextScale = clampScale(prev.scale * factor);
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: cx - (cx - prev.x) * ratio,
          y: cy - (cy - prev.y) * ratio,
        };
      });
    },
    [clampScale]
  );

  // Observe container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w > 0 && h > 0) {
          setSize({ width: w, height: h });
          if (!hasInitializedRef.current) {
            hasInitializedRef.current = true;
            fitToView(w, h);
          }
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [containerRef, fitToView]);

  // Re-fit smoothly on projection switch
  useEffect(() => {
    if (hasInitializedRef.current) {
      fitToView(sizeRef.current.width, sizeRef.current.height);
    }
  }, [projection, fitToView]);

  // Smooth camera pan/zoom to focus target station
  useEffect(() => {
    if (!focusTarget) return;
    const st = stationMap.get(focusTarget.station);
    if (!st) return;
    const mx = projection === 'schematic' ? st.sx : st.rx;
    const my = projection === 'schematic' ? st.sy : st.ry;
    const cur = transformRef.current;
    const targetScale = Math.max(
      cur.scale,
      Math.min(2.4, (sizeRef.current.width / networkBounds.width) * 1.9)
    );
    const targetX = sizeRef.current.width * 0.5 - mx * targetScale;
    const targetY = sizeRef.current.height * 0.48 - my * targetScale;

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
  }, [focusTarget, stationMap, projection, networkBounds.width]);

  // Non-passive wheel listener
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      onViewportInteract?.();
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomAt(factor, cx, cy);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [containerRef, zoomAt, onViewportInteract]);

  const initPinchFromPointers = () => {
    const pts = Array.from(pointersRef.current.values());
    if (pts.length < 2) return;
    const [p1, p2] = pts;
    const cur = transformRef.current;
    gestureRef.current = {
      ...gestureRef.current,
      mode: 'pinch',
      moved: true,
      pinchStartDist: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
      pinchStartScale: cur.scale,
      pinchStartMidX: (p1.x + p2.x) * 0.5,
      pinchStartMidY: (p1.y + p2.y) * 0.5,
      pinchOrigX: cur.x,
      pinchOrigY: cur.y,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    pointersRef.current.set(e.pointerId, { x: px, y: py });
    e.currentTarget.setPointerCapture(e.pointerId);

    if (pointersRef.current.size >= 2) {
      initPinchFromPointers();
      onViewportInteract?.();
      setIsDragging(true);
    } else {
      const cur = transformRef.current;
      gestureRef.current = {
        ...gestureRef.current,
        mode: 'pan',
        moved: false,
        startX: px,
        startY: py,
        origX: cur.x,
        origY: cur.y,
      };
      setIsDragging(true);
    }
  };

  const handlePointerMove = (
    e: React.PointerEvent<HTMLCanvasElement>
  ): { x: number; y: number; handledByGesture: boolean } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: px, y: py });
    }

    const g = gestureRef.current;
    if (g.mode === 'pinch' && pointersRef.current.size >= 2) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const nextScale = clampScale(g.pinchStartScale * (dist / g.pinchStartDist));
      const ratio = nextScale / g.pinchStartScale;
      // Simultaneous zoom around initial midpoint + smooth translation as midpoint moves
      setTransform({
        scale: nextScale,
        x: midX - (g.pinchStartMidX - g.pinchOrigX) * ratio,
        y: midY - (g.pinchStartMidY - g.pinchOrigY) * ratio,
      });
      return { x: px, y: py, handledByGesture: true };
    }

    if (g.mode === 'pan') {
      const dx = px - g.startX;
      const dy = py - g.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        g.moved = true;
      }
      if (g.moved) {
        onViewportInteract?.();
        setTransform((prev) => ({
          ...prev,
          x: g.origX + dx,
          y: g.origY + dy,
        }));
      }
      return { x: px, y: py, handledByGesture: true };
    }

    return { x: px, y: py, handledByGesture: false };
  };

  const handlePointerUpOrCancel = (
    e: React.PointerEvent<HTMLCanvasElement>
  ): { wasClick: boolean; x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    const wasClick = gestureRef.current.mode === 'pan' && !gestureRef.current.moved;
    pointersRef.current.delete(e.pointerId);

    if (pointersRef.current.size >= 2) {
      initPinchFromPointers();
    } else if (pointersRef.current.size === 1) {
      // Smoothly re-anchor single-finger pan after lifting one pinch finger (zero jump!)
      const remaining = Array.from(pointersRef.current.values())[0];
      const cur = transformRef.current;
      gestureRef.current = {
        ...gestureRef.current,
        mode: 'pan',
        moved: true,
        startX: remaining.x,
        startY: remaining.y,
        origX: cur.x,
        origY: cur.y,
      };
    } else {
      gestureRef.current.mode = 'none';
      setIsDragging(false);
    }

    return { wasClick, x: px, y: py };
  };

  const resetPointers = () => {
    pointersRef.current.clear();
    gestureRef.current.mode = 'none';
    setIsDragging(false);
  };

  return {
    size,
    transform,
    transformRef,
    isDragging,
    fitToView,
    zoomAt,
    handlePointerDown,
    handlePointerMove,
    handlePointerUpOrCancel,
    resetPointers,
  };
}
