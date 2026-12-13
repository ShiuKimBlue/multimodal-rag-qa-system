import { useEffect, useRef } from 'react';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  opacity: number;
  pulsePhase: number;
}

export function ParticleBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let animationId = 0;
    let particles: Particle[] = [];
    let viewWidth = 0;
    let viewHeight = 0;
    let lastGenWidth = 0;
    let lastGenHeight = 0;

    const resize = () => {
      const nextWidth = window.innerWidth;
      const nextHeight = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(nextWidth * dpr);
      canvas.height = Math.round(nextHeight * dpr);
      canvas.style.width = `${nextWidth}px`;
      canvas.style.height = `${nextHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      viewWidth = nextWidth;
      viewHeight = nextHeight;

      const shouldRegenerate =
        particles.length === 0 ||
        nextWidth !== lastGenWidth ||
        Math.abs(nextHeight - lastGenHeight) > 140;

      if (shouldRegenerate) {
        lastGenWidth = nextWidth;
        lastGenHeight = nextHeight;
        const count = Math.min(48, Math.floor((nextWidth * nextHeight) / 22000));
        particles = Array.from({ length: count }, () => ({
          x: Math.random() * nextWidth,
          y: Math.random() * nextHeight,
          vx: (Math.random() - 0.5) * 0.35,
          vy: (Math.random() - 0.5) * 0.35,
          size: Math.random() * 2 + 0.6,
          opacity: Math.random() * 0.14 + 0.05,
          pulsePhase: Math.random() * Math.PI * 2,
        }));
      }
      if (prefersReducedMotion) {
        drawFrame();
      }
    };

    const drawFrame = () => {
      ctx.clearRect(0, 0, viewWidth, viewHeight);

      // 柔和网格背景
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
      ctx.lineWidth = 0.6;
      const grid = 96;
      for (let x = 0; x <= viewWidth; x += grid) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, viewHeight);
        ctx.stroke();
      }
      for (let y = 0; y <= viewHeight; y += grid) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(viewWidth, y);
        ctx.stroke();
      }
      ctx.restore();

      for (const p of particles) {
        if (!prefersReducedMotion) {
          p.x += p.vx;
          p.y += p.vy;
          p.pulsePhase += 0.015;
          if (p.x < 0) p.x = viewWidth;
          if (p.x > viewWidth) p.x = 0;
          if (p.y < 0) p.y = viewHeight;
          if (p.y > viewHeight) p.y = 0;
        }
        const alpha = prefersReducedMotion ? p.opacity : p.opacity + Math.sin(p.pulsePhase) * 0.04;
        ctx.fillStyle = `rgba(100, 116, 139, ${Math.max(0.03, alpha)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!prefersReducedMotion) {
        animationId = requestAnimationFrame(drawFrame);
      }
    };

    resize();
    if (!prefersReducedMotion) {
      drawFrame();
    }
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      if (animationId) cancelAnimationFrame(animationId);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0"
    />
  );
}
