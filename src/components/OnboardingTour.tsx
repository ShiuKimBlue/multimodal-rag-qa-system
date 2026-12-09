import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight, MousePointerClick, X } from 'lucide-react';
import { Button } from './ui/button';
import { cn } from './ui/utils';

export interface TourStep {
  id: string;
  target: string;
  title: string;
  description: string;
  interactiveHint?: string;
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

  const computedRadius = Number.parseFloat(window.getComputedStyle(el).borderRadius || '12');
  const radius = Number.isFinite(computedRadius) ? Math.min(computedRadius + padding, 999) : 14;

  const left = clamp(raw.left - padding, 4, vw - 12);
  const top = clamp(raw.top - padding, 4, vh - 12);
  const right = clamp(raw.right + padding, left + 8, vw - 4);
  const bottom = clamp(raw.bottom + padding, top + 8, vh - 4);

  return {
    el,
    layout: {
      hole: {
        left,
        top,
        width: right - left,
        height: bottom - top,
        radius,
      },
      vw,
      vh,
    },
  };
}

/**
 * 分段式聚光灯新手引导组件。
 * 通过 SVG Mask 镂空 + 4 块四周点击遮罩保留高亮目标的原生可点击性，并保持视口尺寸与目标框原子同步。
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
  const [cardSize, setCardSize] = useState({ width: 316, height: 210 });

  const currentStep = steps[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;

  const syncMeasurement = useCallback(() => {
    if (!open || !currentStep) return;
    const { layout } = measureTourLayout(currentStep.target, currentStep.padding ?? 6);
    if (layout) {
      setTourLayout(layout);
    } else {
      // 目标短暂挂载动画期间至少保持视口尺寸最新，防止跨断点缩放卡片越界
      setTourLayout((prev) =>
        prev
          ? { ...prev, vw: window.innerWidth, vh: window.innerHeight }
          : null
      );
    }
  }, [open, currentStep]);

  // 首次打开或切步时在绘制前同步测量目标位置，消除从视口中心闪跳的问题
  useLayoutEffect(() => {
    if (!open || !currentStep) {
      setTourLayout(null);
      return;
    }
    syncMeasurement();
  }, [open, currentStep, syncMeasurement]);

  // 持续追踪高度展开/滚动/窗口缩放（约 460ms 帧循环 + ResizeObserver）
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

  // 动态测量引导卡片实际宽高用于精准避让
  useLayoutEffect(() => {
    if (!open || !tourLayout || !cardRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const box = entry.target.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) {
          setCardSize({ width: box.width, height: box.height });
        }
      }
    });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [open, stepIndex, tourLayout]);

  // 键盘导航与 Esc 退出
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

  // 计算引导卡片位置：优先避开遮挡，水平居中对齐高亮目标且严格钳位在 [12, vw - width - 12]
  const maxCardWidth = Math.min(316, vw - 24);
  const actualCardWidth = Math.min(cardSize.width || maxCardWidth, maxCardWidth);
  const actualCardHeight = cardSize.height || 210;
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
    ? { duration: 0.16 }
    : { type: 'spring' as const, bounce: 0, duration: 0.34 };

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

          {/* SVG 镂空遮罩：高亮框坐标弹簧平滑过渡 */}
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

          {/* 目标高亮边框环 */}
          <motion.div
            initial={false}
            animate={{
              left: hole.left,
              top: hole.top,
              width: hole.width,
              height: hole.height,
              borderRadius: hole.radius,
            }}
            transition={springTransition}
            className="fixed pointer-events-none border-2 border-blue-500/90 shadow-[0_0_0_4px_rgba(59,130,246,0.2)]"
          />

          {/* 引导说明浮动气泡卡片 */}
          <motion.div
            ref={cardRef}
            role="dialog"
            aria-label={`功能引导 第 ${stepIndex + 1} 步：${currentStep.title}`}
            initial={{ opacity: 0, scale: 0.96, x: cardLeft, y: cardTop }}
            animate={{ opacity: 1, scale: 1, x: cardLeft, y: cardTop }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={springTransition}
            style={{ width: maxCardWidth, left: 0, top: 0 }}
            className="fixed z-[61] pointer-events-auto rounded-2xl border border-border/80 bg-popover/95 backdrop-blur-xl text-popover-foreground shadow-2xl p-4"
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

            <div className="flex items-start justify-between gap-2 mb-2">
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
                onClick={() => onClose('skip')}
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

            {currentStep.interactiveHint && (
              <div className="mt-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/20 text-[11px] text-blue-700 dark:text-blue-300">
                <MousePointerClick className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{currentStep.interactiveHint}</span>
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-border/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                {steps.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    tabIndex={-1}
                    onClick={() => onStepChange(idx)}
                    className={cn(
                      'h-1.5 rounded-full transition-all',
                      idx === stepIndex
                        ? 'w-4 bg-blue-600 dark:bg-blue-500'
                        : 'w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/50'
                    )}
                  />
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {!isFirst ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onStepChange(stepIndex - 1)}
                    className="h-7 px-2 text-xs"
                  >
                    <ChevronLeft className="w-3.5 h-3.5 mr-0.5" />
                    上一步
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onClose('skip')}
                    className="h-7 px-2 text-xs text-muted-foreground"
                  >
                    跳过
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (isLast) onClose('complete');
                    else onStepChange(stepIndex + 1);
                  }}
                  className="h-7 px-3 text-xs bg-blue-600 hover:bg-blue-700 text-white active:scale-95 transition-transform"
                >
                  {isLast ? '完成体验' : '下一步'}
                  {!isLast && <ChevronRight className="w-3.5 h-3.5 ml-0.5" />}
                </Button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}
