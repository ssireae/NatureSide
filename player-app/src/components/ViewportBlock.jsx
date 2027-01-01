import { useLayoutEffect, useRef, useState } from 'react';

// content-visibility alone still builds the entire React tree and its images.
// Retain the measured space and horizontal position while a block is far away.
export default function ViewportBlock({ estimate, children }) {
  const container = useRef(null);
  const horizontal = useRef(0);
  const [height, setHeight] = useState(estimate);
  const [near, setNear] = useState(false);

  useLayoutEffect(() => {
    const el = container.current;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry.isIntersecting) {
        setNear(true);
      } else if (el.firstElementChild && !el.contains(document.activeElement)) {
        horizontal.current = el.querySelector('[data-shelf-scroll]')?.scrollLeft || 0;
        setHeight(el.offsetHeight || estimate);
        setNear(false);
      }
    }, { root: el.closest('.overflow-y-auto'), rootMargin: '220px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [estimate]);

  useLayoutEffect(() => {
    if (near && horizontal.current) {
      container.current.querySelector('[data-shelf-scroll]')?.scrollTo({
        left: horizontal.current, behavior: 'instant',
      });
    }
  }, [near]);

  return (
    <div ref={container} style={near ? undefined : { height }}>
      {near && children()}
    </div>
  );
}
