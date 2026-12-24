/**
 * When the control someone just used goes away or is switched off, the browser forgets where they were, and a screen reader
 * starts again at the top. This moves them to the part of the page that held it: a card's section, a form, a sheet or the page.
 */
const PART = 'section, form, [role=group], [role=dialog], main';
let path: Element[] = [];
const gone = (e: Element) => !e.isConnected || !!e.closest('[inert]') || (e as HTMLButtonElement).disabled;

function rescue() {
  if (!path.length || document.activeElement !== document.body || !gone(path[0])) return;
  const next = path.slice(1).find(e => e.matches(PART) && !gone(e)) as HTMLElement | undefined;
  path = [];
  if (!next) return;
  if (!next.hasAttribute('tabindex')) next.tabIndex = -1;
  next.focus({ preventScroll: true });
}

export function keepFocus() {
  document.addEventListener('focusin', e => {
    path = [];
    for (let at = e.target as Element | null; at; at = at.parentElement) path.push(at);
  });
  // Leaving on purpose, such as a tap on an empty place, is not a loss.
  document.addEventListener('focusout', e => { const was = path; if (!e.relatedTarget) setTimeout(() => { if (path === was && was.length && !gone(was[0])) path = []; }, 60); });
  let asked = false;
  new MutationObserver(() => {
    if (asked || !path.length || document.activeElement !== document.body) return;
    asked = true;
    // A little later, so a sheet that closes can first give the focus back itself.
    setTimeout(() => { asked = false; rescue(); }, 50);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'inert'] });
}
