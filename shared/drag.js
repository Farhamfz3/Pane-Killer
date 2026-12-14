/* Shared by the bar (tray icons) and the dock (pinned apps). */

/* Drag to reorder. Items follow the cursor, the others slide out of
   the way, and onReorder(from, to) is called on drop. Works from the
   items' layout positions, so it copes with icons changing size. */
let suppressClickUntil = 0;
export const clickAllowed = () => Date.now() > suppressClickUntil;
// (a drag that isn't startDragReorder's: the click after it doesn't count either)
export const markDragged = () => (suppressClickUntil = Date.now() + 250);
export function startDragReorder(e, { container, selector, index, onReorder, onStart, onEnd }) {
  if (e.button !== 0) return;
  const items = [...container.querySelectorAll(selector)];
  const el = items[index];
  if (!el) return;
  const startX = e.clientX;
  let moved = false;
  let target = index;
  // layout position (ignores the drag offsets we apply)
  const center = n => {
    const it = items[n];
    const parent = it.offsetParent || container;
    return parent.getBoundingClientRect().left + it.offsetLeft + it.offsetWidth / 2;
  };
  const grab = startX - center(index);
  const move = ev => {
    const dx = ev.clientX - startX;
    if (!moved) {
      if (Math.abs(dx) < 6) return;
      moved = true;
      el.classList.add('drag-item');
      items.forEach(it => (it.style.transition = 'translate 220ms cubic-bezier(0.22, 1, 0.36, 1)'));
      el.style.transition = 'none';
      onStart?.();
    }
    const cur = ev.clientX - grab;
    el.style.translate = cur - center(index) + 'px 0';
    // where would it land?
    let t = 0;
    for (let n = 0; n < items.length; n++) if (n !== index && center(n) < cur) t++;
    target = t;
    const gap = items.length > 1 ? Math.max(0, items[1].offsetLeft - items[0].offsetLeft - items[0].offsetWidth) : 0;
    const w = el.offsetWidth + gap;
    items.forEach((it, n) => {
      if (n === index) return;
      let shift = 0;
      if (index < target && n > index && n <= target) shift = -w;
      if (index > target && n >= target && n < index) shift = w;
      it.style.translate = shift + 'px 0';
    });
  };
  let ended = false;
  const up = () => {
    if (ended) return;
    ended = true;
    window.removeEventListener('pointermove', guard);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('blur', up);
    if (!moved) return;
    suppressClickUntil = Date.now() + 250;
    items.forEach(it => {
      it.style.transition = 'none';
      it.style.translate = '';
    });
    el.classList.remove('drag-item');
    requestAnimationFrame(() => items.forEach(it => (it.style.transition = '')));
    onEnd?.();
    if (target !== index) onReorder(index, target);
  };
  // a release outside the window never arrives: a move with no button
  // held, a cancel or losing focus also ends the drag
  const guard = e => (e.buttons === 0 ? up() : move(e));
  window.addEventListener('pointermove', guard);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('blur', up);
}

export const moveItem = (list, from, to) => {
  const a = [...list];
  const [x] = a.splice(from, 1);
  a.splice(to, 0, x);
  return a;
};
