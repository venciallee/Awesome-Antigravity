// The interface around the device: tooltips, the overflow menu and zoom.

function setTip(el, text) {
  if (!el) return;
  el.dataset.tip = text;
  el.setAttribute('aria-label', text);
}
function setMenuLabel(button, text) {
  const label = button?.querySelector('.menu-label');
  if (label) label.textContent = text;
}

const moreBtn = document.getElementById('more-btn');
const moreMenu = document.getElementById('more-menu');
function toggleMore(open = !moreMenu.classList.contains('open')) {
  moreMenu.classList.toggle('open', open);
  moreBtn.classList.toggle('active', open);
  moreBtn.setAttribute('aria-expanded', String(open));
}
moreBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  closePicker();
  toggleMore();
});
document.addEventListener('click', (event) => {
  if (!moreMenu.contains(event.target)) toggleMore(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') toggleMore(false);
});

const stageZoom = (() => {
  const MIN = 0.4;
  const MAX = 3;
  const wrap = document.getElementById('bezel-wrap');
  const value = document.getElementById('zoom-fit');
  let zoom = 1;
  const set = (next) => {
    // Near 100% snaps to it, so a pinch can always find the fitted size again.
    zoom = Math.abs(next - 1) < 0.03 ? 1 : Math.max(MIN, Math.min(MAX, next));
    wrap.style.cssText = `--zoom:${zoom.toFixed(3)}`;
    wrap.dataset.zoomed = String(zoom > 1);
    value.textContent = `${Math.round(zoom * 100)}%`;
  };
  document.getElementById('zoom-in').addEventListener('click', () => set(zoom * 1.25));
  document.getElementById('zoom-out').addEventListener('click', () => set(zoom / 1.25));
  value.addEventListener('click', () => set(1));
  wrap.addEventListener('wheel', (event) => {
    if (!event.ctrlKey || event.defaultPrevented) return;
    event.preventDefault();
    set(zoom * Math.exp(-event.deltaY * 0.01));
  }, { passive: false });
  return { pinch: (deltaY) => set(zoom * Math.exp(-deltaY * 0.01)) };
})();
