/**
 * The weather sky: an animated background that changes with a sample condition (clear, cloudy, rain).
 * It is pure decoration (aria-hidden), built from CSS layers that cross-fade, and it cycles on a timer so a
 * visitor sees all three. With reduced motion it stays on the first condition. `skyBadge` keeps a small
 * label in sync ("Clear, 24 C", "Rain 70%") so the idea is readable: the weather is what this app plans around.
 */
export type Condition = 'clear' | 'cloudy' | 'rain';
const SAMPLES: Array<{ c: Condition; label: string }> = [
  { c: 'clear', label: 'Clear · 27°C · 0% rain' },
  { c: 'cloudy', label: 'Cloudy · 24°C · 30% rain' },
  { c: 'rain', label: 'Rain · 22°C · 80% rain' },
];

function layer(cls: string): HTMLElement {
  const d = document.createElement('div');
  d.className = cls;
  d.setAttribute('aria-hidden', 'true');
  return d;
}

/** Turns `host` into a sky and starts cycling. Returns a stop function. */
export function mountSky(host: HTMLElement, badge?: HTMLElement): () => void {
  host.classList.add('sky');
  host.prepend(
    layer('sky-layer sky-clear'),
    layer('sky-layer sky-cloudy'),
    layer('sky-layer sky-rain'),
    layer('sky-cloud'),
    layer('sky-cloud'),
    layer('sky-streaks'),
  );
  let i = Math.floor((new Date().getHours() / 24) * SAMPLES.length) % SAMPLES.length;
  const show = () => {
    const s = SAMPLES[i]!;
    host.dataset.sky = s.c;
    if (badge) badge.textContent = s.label;
  };
  show();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => undefined;
  const t = setInterval(() => {
    i = (i + 1) % SAMPLES.length;
    show();
  }, 7000);
  return () => clearInterval(t);
}
