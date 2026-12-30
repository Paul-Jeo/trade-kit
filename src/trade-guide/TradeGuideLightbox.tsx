import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {createPortal} from 'react-dom';
import {Minus, Plus, X} from '@phosphor-icons/react';

export interface TradeGuideLightboxState {
  src: string;
  alt: string;
  caption: string;
}

const MIN_SCALE = 0.4;
const MAX_SCALE = 3;
const WHEEL_STEP = 0.15;
const KEY_PAN_STEP = 48;
const DRAG_THRESHOLD_PX = 4;

type ZoomPreset = 'fit' | '1' | '1.5' | '2';

export function TradeGuideLightbox({
  image,
  onClose,
}: {
  image: TradeGuideLightboxState;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const [preset, setPreset] = useState<ZoomPreset | null>('fit');
  const [scale, setScale] = useState(1);
  const [fitScale, setFitScale] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{width: number; height: number} | null>(null);
  const [pan, setPan] = useState({x: 0, y: 0});
  const [isPanning, setIsPanning] = useState(false);
  const [zoomAnimated, setZoomAnimated] = useState(false);

  const panStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
    startedOnBackdrop: boolean;
  } | null>(null);

  const computeFitScale = useCallback((natW: number, natH: number) => {
    const stage = stageRef.current;
    if (!stage || natW <= 0 || natH <= 0) return 1;
    const availW = Math.max(240, stage.clientWidth - 48);
    const availH = Math.max(200, stage.clientHeight - 48);
    return Math.min(1, availW / natW, availH / natH);
  }, []);

  const syncFit = useCallback(
    (natW: number, natH: number, resetToFit: boolean) => {
      const nextFit = computeFitScale(natW, natH);
      setFitScale(nextFit);
      if (resetToFit) {
        setZoomAnimated(false);
        setPreset('fit');
        setScale(nextFit);
        setPan({x: 0, y: 0});
      }
    },
    [computeFitScale],
  );

  const applyPreset = useCallback(
    (next: ZoomPreset) => {
      setZoomAnimated(true);
      setPreset(next);
      setPan({x: 0, y: 0});
      if (next === 'fit') {
        setScale(fitScale);
      } else {
        setScale(Number(next));
      }
    },
    [fitScale],
  );

  const adjustScale = useCallback(
    (delta: number) => {
      setZoomAnimated(true);
      setPreset(null);
      const minScale = Math.min(MIN_SCALE, fitScale);
      setScale(prev => {
        const candidate = delta < 0 ? Math.min(prev, prev + delta) : prev + delta;
        const clamped = Math.max(minScale, Math.min(MAX_SCALE, candidate));
        const next = clamped === minScale ? minScale : Math.round(clamped * 1000) / 1000;
        if (next <= fitScale) setPan({x: 0, y: 0});
        return next;
      });
    },
    [fitScale],
  );

  const clearPan = useCallback(() => {
    panStateRef.current = null;
    setIsPanning(false);
  }, []);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setNaturalSize({width: img.naturalWidth, height: img.naturalHeight});
      syncFit(img.naturalWidth, img.naturalHeight, true);
    }
  }, [image.src, syncFit]);

  useEffect(() => {
    if (!naturalSize) return;
    const onResize = () => {
      const nextFit = computeFitScale(naturalSize.width, naturalSize.height);
      setFitScale(nextFit);
      if (preset === 'fit') {
        setScale(nextFit);
        setPan({x: 0, y: 0});
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [naturalSize, preset, computeFitScale]);

  // Native wheel listener with passive: false so zooming never scrolls the page underneath.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      adjustScale(event.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP);
    };
    stage.addEventListener('wheel', onWheel, {passive: false});
    return () => stage.removeEventListener('wheel', onWheel);
  }, [adjustScale]);

  const adjustScaleRef = useRef(adjustScale);
  adjustScaleRef.current = adjustScale;
  const applyPresetRef = useRef(applyPreset);
  applyPresetRef.current = applyPreset;
  const clearPanRef = useRef(clearPan);
  clearPanRef.current = clearPan;

  // Focus trap, body scroll lock, Escape/zoom/pan shortcuts, and blur pan cleanup (mount-only).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const getFocusable = () =>
      [...dialog.querySelectorAll<HTMLElement>('button:enabled, [tabindex="0"]')]
        .filter(item => item.tabIndex >= 0 && item.getClientRects().length > 0);
    const initial = dialog.querySelector<HTMLElement>('[data-tg-lb-close]') ?? getFocusable()[0] ?? dialog;
    initial.focus({preventScroll: true});

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const items = getFocusable();
        const first = items[0];
        const last = items.at(-1);
        if (!first || !last) {
          event.preventDefault();
          return;
        }
        const active = document.activeElement;
        if (active === dialog || !dialog.contains(active) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        adjustScaleRef.current(WHEEL_STEP);
      } else if (event.key === '-') {
        event.preventDefault();
        adjustScaleRef.current(-WHEEL_STEP);
      } else if (event.key === '0') {
        event.preventDefault();
        applyPresetRef.current('fit');
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setPan(p => ({x: p.x + KEY_PAN_STEP, y: p.y}));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setPan(p => ({x: p.x - KEY_PAN_STEP, y: p.y}));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setPan(p => ({x: p.x, y: p.y + KEY_PAN_STEP}));
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setPan(p => ({x: p.x, y: p.y - KEY_PAN_STEP}));
      }
    };

    const onWindowBlur = () => clearPanRef.current();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      document.body.style.overflow = prevOverflow;
      previousFocus?.focus({preventScroll: true});
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (panStateRef.current) return;
    const startedOnBackdrop = event.target === event.currentTarget;
    event.currentTarget.setPointerCapture(event.pointerId);
    panStateRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
      startedOnBackdrop,
    };
    setIsPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = panStateRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    if (!active.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      active.moved = true;
    }
    if (active.moved) {
      setPan({x: active.originX + dx, y: active.originY + dy});
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = panStateRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const wasBackdropClick = !active.moved && active.startedOnBackdrop;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    clearPan();
    if (wasBackdropClick) {
      onClose();
    }
  };

  const displayPercent = Math.round(scale * 100);
  const title = image.caption || image.alt || '大图预览';

  return createPortal(
    <div
      ref={dialogRef}
      className="tg-lb-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      data-tg-lightbox="true"
      data-tg-lb-ready={naturalSize ? 'true' : 'false'}
    >
      <div className="tg-lb-bar">
        <strong className="tg-lb-title">{title}</strong>
        <div className="tg-lb-controls" role="toolbar" aria-label="缩放控制">
          <button
            type="button"
            className="tg-lb-btn tg-lb-icon-btn"
            aria-label="缩小"
            data-tg-lb-zoom="out"
            onClick={() => adjustScale(-WHEEL_STEP)}
          >
            <Minus size={14} aria-hidden="true"/>
          </button>
          <button
            type="button"
            className={`tg-lb-btn${preset === 'fit' ? ' is-active' : ''}`}
            data-tg-lb-zoom="fit"
            onClick={() => applyPreset('fit')}
          >
            适应窗口
          </button>
          <button
            type="button"
            className={`tg-lb-btn tg-tabular${preset === '1' ? ' is-active' : ''}`}
            data-tg-lb-zoom="1"
            onClick={() => applyPreset('1')}
          >
            100%
          </button>
          <button
            type="button"
            className={`tg-lb-btn tg-tabular${preset === '1.5' ? ' is-active' : ''}`}
            data-tg-lb-zoom="1.5"
            onClick={() => applyPreset('1.5')}
          >
            150%
          </button>
          <button
            type="button"
            className={`tg-lb-btn tg-tabular${preset === '2' ? ' is-active' : ''}`}
            data-tg-lb-zoom="2"
            onClick={() => applyPreset('2')}
          >
            200%
          </button>
          <button
            type="button"
            className="tg-lb-btn tg-lb-icon-btn"
            aria-label="放大"
            data-tg-lb-zoom="in"
            onClick={() => adjustScale(WHEEL_STEP)}
          >
            <Plus size={14} aria-hidden="true"/>
          </button>
          <span className="tg-lb-pct tg-tabular" data-tg-lb-pct="true" aria-live="polite">
            {displayPercent}%
          </span>
          <button
            type="button"
            className="tg-lb-btn tg-lb-close"
            data-tg-lb-close="true"
            aria-label="关闭大图预览"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true"/>
            <span>关闭</span>
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className={`tg-lb-stage${isPanning ? ' is-panning' : ''}`}
        data-tg-lb-stage="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={clearPan}
        onLostPointerCapture={clearPan}
      >
        <div
          className={`tg-lb-content${zoomAnimated && !isPanning ? ' is-animated' : ''}`}
          data-tg-lb-content="true"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
          }}
        >
          <img
            ref={imgRef}
            src={image.src}
            alt={image.alt}
            draggable={false}
            onDragStart={event => event.preventDefault()}
            className="tg-lb-img"
            style={
              naturalSize
                ? {width: naturalSize.width, height: naturalSize.height}
                : undefined
            }
            onLoad={event => {
              const el = event.currentTarget;
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNaturalSize({width: el.naturalWidth, height: el.naturalHeight});
                syncFit(el.naturalWidth, el.naturalHeight, true);
              }
            }}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
