export function motionAllowed() {
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Keep scroll, focus and rendering synchronous. Only animate the committed content.
export function reveal(element: HTMLElement | null, direction = 0) {
  if (!element?.animate || !motionAllowed()) return;
  const animation = element.animate(
    [{ opacity: 0.48, translate: direction ? `${direction * 9}px 0` : 'none' },
     { opacity: 1, translate: 'none' }],
    { duration: direction ? 200 : 165, easing: 'cubic-bezier(.2,.7,.2,1)' },
  );
  return () => animation.cancel();
}
