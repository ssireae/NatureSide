import { useLayoutEffect, useRef, useState } from 'react';

// Both queue layouts use 40px covers with 8px padding above and below.
// Window the rows, keeping the original indices for selection and removal.
export default function QueueWindow({ queue, children, className, gap }) {
  const viewport = useRef(null);
  const stride = 56 + gap;
  const [first, setFirst] = useState(0);
  const [height, setHeight] = useState(720);

  useLayoutEffect(() => {
    const el = viewport.current;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const count = Math.ceil(height / stride) + 1;
  const anchor = Math.min(first, Math.max(0, queue.length - count));
  const start = Math.max(0, anchor - 3);
  const end = Math.min(queue.length, anchor + count + 3);
  return (
    <div ref={viewport} className={className}
      onScroll={event => setFirst(Math.floor(event.currentTarget.scrollTop / stride))}>
      <div style={{ height: Math.max(0, queue.length * stride - gap), position: 'relative' }}>
        <div style={{ position: 'absolute', insetInline: 0, top: start * stride, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridAutoRows: 56, gap }}>
          {queue.slice(start, end).map((song, offset) => children(song, start + offset))}
        </div>
      </div>
    </div>
  );
}
