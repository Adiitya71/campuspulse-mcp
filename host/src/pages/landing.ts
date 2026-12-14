/**
 * Landing page script: loads the shared stylesheet and tokens, applies the saved theme, and reveals the
 * "Try the demo" link only when the host runs in demo mode (the page itself is static HTML).
 */
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/pages.css';
import '../styles/design.css';
import { initTheme } from '../bridge/theme.js';
import { mountSky } from './sky.js';

initTheme();
void fetch('/api/config')
  .then((r) => r.json() as Promise<{ demoMode?: boolean }>)
  .then((c) => {
    if (c.demoMode) document.getElementById('demo-link')?.removeAttribute('hidden');
  })
  .catch(() => undefined);

const sky = document.getElementById('sky');
if (sky) mountSky(sky, document.getElementById('sky-badge') ?? undefined);

// Sections fade up as they scroll into view (no observer support or reduced motion: show everything now).
const blocks = document.querySelectorAll('.reveal-on-scroll');
if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches)
  blocks.forEach((b) => b.classList.add('in'));
else {
  const io = new IntersectionObserver(
    (entries) =>
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          io.unobserve(e.target);
        }
      }),
    { threshold: 0.12 },
  );
  blocks.forEach((b) => io.observe(b));
}
