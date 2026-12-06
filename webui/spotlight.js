// Spotlight that follows the pointer. Rows are rendered dynamically, so this
// uses event delegation: pointer position goes into CSS variables and the
// stylesheet paints the spot.
(() => {
  const list = document.getElementById('app-list');
  if (!list) return;
  const rowFrom = (node) => (node instanceof Element ? node.closest('.app-row') : null);

  // Writing CSS variables on every pointermove forces a style recalculation per
  // event. Coalesce to one write per animation frame.
  let pending = null;
  let frame = 0;
  function flush() {
    frame = 0;
    const job = pending;
    pending = null;
    if (!job) return;
    const rect = job.row.getBoundingClientRect();
    job.row.style.setProperty('--spot-x', `${job.x - rect.left}px`);
    job.row.style.setProperty('--spot-y', `${job.y - rect.top}px`);
  }
  function place(row, event) {
    pending = { row, x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(flush);
  }

  list.addEventListener('pointerdown', (event) => {
    const row = rowFrom(event.target);
    if (!row) return;
    place(row, event);
    row.classList.add('is-lit');
  });

  list.addEventListener('pointermove', (event) => {
    const row = rowFrom(event.target);
    if (!row) return;
    place(row, event);
    // Stay lit while dragging or hovering with a mouse; touch scrolling is left
    // alone so the spot does not flicker during a scroll.
    if (row.classList.contains('is-lit') || event.pointerType === 'mouse') {
      row.classList.add('is-lit');
    }
  });

  const dim = (event) => {
    const row = rowFrom(event.target);
    if (row) row.classList.remove('is-lit');
  };
  list.addEventListener('pointerup', dim);
  list.addEventListener('pointercancel', dim);
  list.addEventListener('pointerleave', (event) => {
    const row = rowFrom(event.target);
    if (row && event.pointerType === 'mouse') row.classList.remove('is-lit');
  });
})();
