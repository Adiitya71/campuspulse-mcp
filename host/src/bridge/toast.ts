/** Toasts: bottom-right stack, auto-dismiss (paused while hovered or focused), announced politely. */
import { button, el, icon } from './dom.js';

type Kind = 'info' | 'success' | 'error';
const MAX = 4;

export function toast(message: string, kind: Kind = 'info', ms = 4000): void {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = el('div', `toast toast-${kind}`);
  if (kind === 'error') t.setAttribute('role', 'alert');
  const close = button('toast-close', 'Dismiss', icon('x', 14));
  t.append(
    icon(kind === 'success' ? 'circle-check' : kind === 'error' ? 'circle-alert' : 'info', 16),
    el('span', 'toast-text', message),
    close,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dismiss = () => {
    clearTimeout(timer);
    t.classList.add('leaving');
    setTimeout(() => t.remove(), 200);
  };
  const arm = () => (timer = setTimeout(dismiss, ms));
  t.addEventListener('mouseenter', () => clearTimeout(timer));
  t.addEventListener('mouseleave', arm);
  t.addEventListener('focusin', () => clearTimeout(timer));
  t.addEventListener('focusout', arm);
  close.addEventListener('click', dismiss);
  box.append(t);
  while (box.childElementCount > MAX) box.firstElementChild?.remove();
  arm();
}
