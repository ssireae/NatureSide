import { useEffect, useRef } from 'react';

// Zero-rerender Lusion ambient trailing pointer ring (desktop fine pointers only)
export default function LusionCursor() {
  const ringRef = useRef(null);

  useEffect(() => {
    const isFinePointer =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(pointer: fine)').matches;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!isFinePointer || prefersReduced || !ringRef.current) return;

    const el = ringRef.current;
    let targetX = -100;
    let targetY = -100;
    let curX = -100;
    let curY = -100;
    let scale = 1;
    let curScale = 1;
    let visible = false;
    let rafId = null;

    const onMove = (e) => {
      targetX = e.clientX;
      targetY = e.clientY;
      if (!visible) {
        visible = true;
        curX = targetX;
        curY = targetY;
        el.style.opacity = '1';
      }
      const interactive = e.target?.closest?.('button, a, input, [role="tab"]');
      scale = interactive ? 1.55 : 1;
    };

    const onLeave = () => {
      visible = false;
      el.style.opacity = '0';
    };

    const loop = () => {
      curX += (targetX - curX) * 0.18;
      curY += (targetY - curY) * 0.18;
      curScale += (scale - curScale) * 0.16;
      el.style.transform = `translate3d(${curX}px, ${curY}px, 0) translate(-50%, -50%) scale(${curScale.toFixed(3)})`;
      rafId = requestAnimationFrame(loop);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('mouseleave', onLeave);
    rafId = requestAnimationFrame(loop);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('mouseleave', onLeave);
    };
  }, []);

  return (
    <div
      ref={ringRef}
      aria-hidden="true"
      style={{ opacity: 0 }}
      className="hidden lg:block fixed top-0 left-0 w-7 h-7 rounded-full border border-white/25 bg-white/[0.03] shadow-[0_0_24px_rgba(59,130,246,0.22)] pointer-events-none z-[9998] transition-opacity duration-300 will-change-transform"
    />
  );
}
