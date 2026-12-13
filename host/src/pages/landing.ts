/**
 * Landing page script: loads the shared stylesheet and tokens, applies the saved theme, and reveals the
 * "Try the demo" link only when the host runs in demo mode (the page itself is static HTML).
 */
import '../../../ui/src/styles/tokens.css';
import '../styles/fonts.css';
import '../styles/app.css';
import '../styles/pages.css';
import { initTheme } from '../bridge/theme.js';

initTheme();
void fetch('/api/config')
  .then((r) => r.json() as Promise<{ demoMode?: boolean }>)
  .then((c) => {
    if (c.demoMode) document.getElementById('demo-link')?.removeAttribute('hidden');
  })
  .catch(() => undefined);
