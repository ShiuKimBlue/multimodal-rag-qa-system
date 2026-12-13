import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { MousePointerClick, X } from 'lucide-react';
import { cn } from './ui/utils';

export interface TourStep {
  id: string;
  target: string;
  title: string;
  description: string;
  interactiveHint?: string;
  allowCardClickAdvance?: boolean;
  placement?: 'top' | 'bottom' | 'auto';
  padding?: number;
}

interface OnboardingTourProps {
  open: boolean;
  stepIndex: number;
  steps: TourStep[];
  onStepChange: (nextIndex: number) => void;
  onClose: (reason: 'skip' | 'complete') => void;
}

interface TargetRect {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

interface TourLayout {
  hole: TargetRect;
  vw: number;
  vh: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function resolveBorderRadius(el: HTMLElement): number {
  const own = Number.parseFloat(window.getComputedStyle(el).borderRadius || '0');
  if (Number.isFinite(own) && own > 0) return own;
  const firstChild = el.firstElementChild as HTMLElement | null;
  if (firstChild) {
    const childRadius = Number.parseFloat(window.getComputedStyle(firstChild).borderRadius || '0');
    if (Number.isFinite(childRadius) && childRadius > 0) return childRadius;
  }
  return 12;
}

function measureTourLayout(
  targetName: string,
  padding: number
): { el: HTMLElement | null; layout: TourLayout | null } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const el = document.querySelector<HTMLElement>(`[data-tour="${targetName}"]`);
  if (!el) return { el: null, layout: null };

  const raw = el.getBoundingClientRect();
  if (raw.width <= 0 || raw.height <= 0) {
    return { el, layout: null };
  }

  const left = clamp(raw.left - padding, 4, vw - 12);
  const top = clamp(raw.top - padding, 4, vh - 12);
  const right = clamp(raw.right + padding, left + 8, vw - 4);
  const bottom = clamp(raw.bottom + padding, top + 8, vh - 4);
  const holeWidth = right - left;
  const holeHeight = bottom - top;

  // SVG <rect rx ry> 对超界值会按宽高独立夹紧成椭圆；用短边一半上限保持与 CSS 同心圆弧一致
  const baseRadius = Math.min(resolveBorderRadius(el), Math.min(raw.width, raw.height) / 2);
  const radius = Math.min(baseRadius + padding, Math.min(holeWidth, holeHeight) / 2);

  return {
    el,
    layout: {
      hole: {
        left,
        top,
        width: holeWidth,
        height: holeHeight,
        radius,
      },
      vw,
      vh,
    },
  };
}

/**
 * 极简无翻页按钮分段聚光引导组件。
 * 去除「上一步/下一步」，高亮区域透传原生点击以自然推进；认知型步骤支持轻触气泡卡片直接继续。
 */
export function OnboardingTour({
  open,
  stepIndex,
  steps,
  onStepChange,
  onClose,
}: OnboardingTourProps) {
  const maskId = useId().replace(/:/g, '_');
  const prefersReducedMotion = useReducedMotion();
  const cardRef = useRef<HTMLDivElement>(null);

  const [tourLayout, setTourLayout] = useState<TourLayout | null>(null);
  const [cardSize, setCardSize] = useState({ width: 312, height: 150 });

  const currentStep = steps[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;

  const syncMeasurement = useCallback(() => {
    if (!open || !currentStep) return;
    const { layout } = measureTourLayout(currentStep.target, currentStep.padding ?? 6);
    if (layout) {
      setTourLayout(layout);
    } else {
      setTourLayout((prev) =>
        prev
          ? { ...prev, vw: window.innerWidth, vh: window.innerHeight }
          : null
      );
    }
  }, [open, currentStep]);

  useLayoutEffect(() => {
    if (!open || !currentStep) {
      setTourLayout(null);
      return;
    }
    syncMeasurement();
  }, [open, currentStep, syncMeasurement]);

  useEffect(() => {
    if (!open || !currentStep) return;

    let rafId = 0;
    let scrolledIntoView = false;
    const startAt = performance.now();

    const tick = (now: number) => {
      const { el, layout } = measureTourLayout(currentStep.target, currentStep.padding ?? 6);
      if (layout) {
        setTourLayout(layout);
        if (!scrolledIntoView && el && layout.hole.height > 20 && now - startAt > 140) {
          scrolledIntoView = true;
          const outOfComfortZone =
            layout.hole.top < 76 || layout.hole.top + layout.hole.height > layout.vh - 135;
          if (outOfComfortZone) {
            el.scrollIntoView({
              block: 'center',
              inline: 'nearest',
              behavior: prefersReducedMotion ? 'auto' : 'smooth',
            });
          }
        }
      }
      if (now - startAt < 460) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);

    const resizeObserver = new ResizeObserver(() => syncMeasurement());
    const targetEl = document.querySelector<HTMLElement>(`[data-tour="${currentStep.target}"]`);
    if (targetEl) resizeObserver.observe(targetEl);
    resizeObserver.observe(document.body);

    const handleScrollOrResize = () => syncMeasurement();
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, currentStep, prefersReducedMotion, syncMeasurement]);

  useLayoutEffect(() => {
    if (!open || !tourLayout || !cardRef.current) return;
    const el = cardRef.current;
    const syncCardBox = () => {
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      if (width > 0 && height > 0) {
        setCardSize((prev) =>
          prev.width === width && prev.height === height ? prev : { width, height }
        );
      }
    };
    syncCardBox();
    const observer = new ResizeObserver(syncCardBox);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, stepIndex, tourLayout]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose('skip');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (isLast) onClose('complete');
        else onStepChange(stepIndex + 1);
      } else if (e.key === 'ArrowLeft' && !isFirst) {
        e.preventDefault();
        onStepChange(stepIndex - 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isFirst, isLast, stepIndex, onStepChange, onClose]);

  if (typeof document === 'undefined') {
    return null;
  }

  const ready = Boolean(open && currentStep && tourLayout);
  const vw = tourLayout?.vw ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const vh = tourLayout?.vh ?? (typeof window !== 'undefined' ? window.innerHeight : 800);
  const hole = tourLayout?.hole ?? { left: 0, top: 0, width: 0, height: 0, radius: 14 };
  const holeRight = hole.left + hole.width;
  const holeBottom = hole.top + hole.height;

  const maxCardWidth = Math.min(312, vw - 24);
  const actualCardWidth = Math.min(cardSize.width || maxCardWidth, maxCardWidth);
  const actualCardHeight = cardSize.height || 150;
  const gap = 14;

  const spaceBelow = vh - holeBottom - 12;
  const spaceAbove = hole.top - 12;
  const preferTop =
    currentStep?.placement === 'top' ||
    (currentStep?.placement !== 'bottom' &&
      spaceBelow < actualCardHeight + gap &&
      spaceAbove > spaceBelow);

  const cardTop = preferTop
    ? clamp(hole.top - gap - actualCardHeight, 12, vh - actualCardHeight - 12)
    : clamp(holeBottom + gap, 12, vh - actualCardHeight - 12);

  const targetCenterX = hole.left + hole.width / 2;
  const cardLeft = clamp(
    targetCenterX - actualCardWidth / 2,
    12,
    vw - actualCardWidth - 12
  );
  const arrowOffsetX = clamp(targetCenterX - cardLeft, 24, actualCardWidth - 24);

  const springTransition = prefersReducedMotion
    ? { duration: 0.14 }
    : { type: 'spring' as const, stiffness: 460, damping: 38, mass: 0.85 };

  const canAdvanceByCard = Boolean(currentStep?.allowCardClickAdvance && !isLast);

  return createPortal(
    <AnimatePresence>
      {ready && currentStep ? (
        <motion.div
          key="onboarding-tour-root"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[60] pointer-events-none"
          aria-live="polite"
        >
          {/* 四周防误触拦截区，留出中央目标孔位透传原生点击 */}
          <div
            className="fixed left-0 top-0 right-0 pointer-events-auto"
            style={{ height: Math.max(0, hole.top) }}
            aria-hidden="true"
          />
          <div
            className="fixed left-0 pointer-events-auto"
            style={{
              top: Math.max(0, hole.top),
              width: Math.max(0, hole.left),
              height: Math.max(0, hole.height),
            }}
            aria-hidden="true"
          />
          <div
            className="fixed right-0 pointer-events-auto"
            style={{
              top: Math.max(0, hole.top),
              left: Math.min(vw, holeRight),
              height: Math.max(0, hole.height),
            }}
            aria-hidden="true"
          />
          <div
            className="fixed left-0 bottom-0 right-0 pointer-events-auto"
            style={{ top: Math.min(vh, holeBottom) }}
            aria-hidden="true"
          />

          {/* SVG 镂空遮罩 */}
          <svg
            className="fixed inset-0 w-full h-full pointer-events-none"
            width={vw}
            height={vh}
            viewBox={`0 0 ${vw} ${vh}`}
          >
            <defs>
              <mask id={maskId}>
                <rect x="0" y="0" width="100%" height="100%" fill="white" />
                <motion.rect
                  initial={false}
                  animate={{
                    x: hole.left,
                    y: hole.top,
                    width: hole.width,
                    height: hole.height,
                    rx: hole.radius,
                    ry: hole.radius,
                  }}
                  transition={springTransition}
                  fill="black"
                />
              </mask>
            </defs>
            <rect
              x="0"
              y="0"
              width="100%"
              height="100%"
              fill="rgba(15, 23, 42, 0.56)"
              mask={`url(#${maskId})`}
            />
          </svg>

          {/* 目标高亮边框环（与遮罩/卡片同频 GPU transform 驱动） */}
          <motion.div
            initial={false}
            animate={{
              x: hole.left,
              y: hole.top,
              width: hole.width,
              height: hole.height,
              borderRadius: hole.radius,
            }}
            transition={springTransition}
            style={{ left: 0, top: 0 }}
            className="fixed pointer-events-none border-[1.5px] border-blue-500/85 shadow-[0_0_0_3px_rgba(59,130,246,0.16)]"
          />

          {/* 极简浮动气泡卡片（禁用 CSS transition-transform，防止与 Framer Motion x/y 冲突拖慢速度） */}
          <motion.div
            ref={cardRef}
            role="dialog"
            aria-label={`功能引导 第 ${stepIndex + 1} 步：${currentStep.title}`}
            initial={{ opacity: 0, scale: 0.96, x: cardLeft, y: cardTop }}
            animate={{ opacity: 1, scale: 1, x: cardLeft, y: cardTop }}
            exit={{ opacity: 0, scale: 0.96 }}
            whileTap={canAdvanceByCard ? { scale: 0.985 } : undefined}
            transition={springTransition}
            onClick={() => {
              if (canAdvanceByCard) {
                onStepChange(stepIndex + 1);
              }
            }}
            style={{ width: maxCardWidth, left: 0, top: 0 }}
            className={cn(
              'fixed z-[61] pointer-events-auto rounded-2xl border border-border/80 bg-popover/95 backdrop-blur-xl text-popover-foreground shadow-2xl p-3.5',
              canAdvanceByCard && 'cursor-pointer'
            )}
          >
            {/* 指向锚点的小菱形指示器 */}
            <span
              aria-hidden="true"
              style={{ left: arrowOffsetX - 5 }}
              className={cn(
                'absolute w-2.5 h-2.5 rotate-45 bg-popover/95 border-border/80 pointer-events-none',
                preferTop
                  ? '-bottom-[6px] border-r border-b'
                  : '-top-[6px] border-l border-t'
              )}
            />

            <div className="flex items-start justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-600/12 text-blue-600 dark:text-blue-400 border border-blue-500/25 flex-shrink-0">
                  {stepIndex + 1} / {steps.length}
                </span>
                <h3 className="text-sm font-semibold tracking-tight truncate">
                  {currentStep.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose('skip');
                }}
                aria-label="跳过功能引导"
                title="跳过引导"
                className="w-6 h-6 -mr-1 -mt-0.5 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring flex-shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              {currentStep.description}
            </p>

            <div className="mt-2.5 flex items-center justify-between gap-2">
              {currentStep.interactiveHint ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/20 text-[11px] text-blue-700 dark:text-blue-300">
                  <MousePointerClick className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{currentStep.interactiveHint}</span>
                </div>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-1 flex-shrink-0" aria-hidden="true">
                {steps.map((s, idx) => (
                  <span
                    key={s.id}
                    className={cn(
                      'h-1.5 rounded-full transition-all',
                      idx === stepIndex
                        ? 'w-3.5 bg-blue-600 dark:bg-blue-500'
                        : idx < stepIndex
                          ? 'w-1.5 bg-blue-500/45'
                          : 'w-1.5 bg-muted-foreground/30'
                    )}
                  />
                ))}
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}
