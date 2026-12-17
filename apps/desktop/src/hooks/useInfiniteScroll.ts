import { useEffect, useRef } from 'react';

/** Calls onReach when the returned element scrolls within `margin` of the viewport. */
export function useInfiniteScroll(enabled: boolean, onReach: () => void, margin = '600px') {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onReach);
  callback.current = onReach;
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) callback.current();
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, margin]);
  return ref;
}
