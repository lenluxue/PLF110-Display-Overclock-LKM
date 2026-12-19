/*
 * scrub-dock.js — PLF110 Display Overclock WebUI
 * Scrub（擦选）底栏：长按 dock 220ms 进入擦选模式，左右拖动 pill 跟随手指，
 * 松手提交切换到最近 item；短按（<220ms 且移动 <8px）走原生 click，无 scrub UI。
 *
 * 行为：
 *  - 进入 scrub：dock 加 .is-lifted + .is-scrubbing，vibrate(15)（try/catch），
 *    指针捕获到 dock 容器；tooltip 移除 hidden、下一帧加 .is-visible，显示当前
 *    目标项 .dock-label 文本与「松手切换」提示；pill 立即定位到当前激活项
 *    （同 filter-gesture 惯例：长按不跳 thumb，从当前选择位置激活）。
 *  - 拖动：以手指 x 相对各 item 中心的最近距离定 target（clamp 首尾），
 *    rAF 单帧合并写入 --dock-x（pill 偏移，用 nav-pill 实测宽度）、
 *    --rail-progress（0–100，首/末 item 中心区间映射手指位置）、
 *    --tooltip-x（target 中心相对 dock 的 x）；.is-target 只挂当前 target，
 *    跨到新 item 时更新 tooltip label、onPreview(newPane)、vibrate(10)；
 *    cancelable 时全程 preventDefault。
 *  - 松手：commit 最近 item → onSelect(pane)（与当前激活页相同时跳过）+ vibrate(10)；
 *    移除 .is-scrubbing 与 .is-target，tooltip 加回 hidden（下一帧移除 .is-visible），
 *    .is-lifted 保留约 500ms 让 pill 弹簧回弹（CSS transition 处理）；
 *    ignoreClickUntil = now + 700 吞掉手势结束的合成 click。
 *  - pointercancel / 丢失捕获：回退 —— pill/tooltip 回到当前激活项（paintActive），
 *    清理所有 scrub 类；resize / blur 同样中断回退。
 *  - 键盘：roving tabindex，ArrowLeft/ArrowRight 移焦相邻 item，Enter/Space 由原生
 *    button click 处理（click 处理器统一触发 onSelect）。
 *
 * 纯 UI 逻辑：无 root 调用、无网络、无后台循环。
 * 降级：window.PointerEvent 不存在或关键 DOM 缺失时，attach 返回仅支持
 *       click 切页 + setActive 更新的控制器。
 */
((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PlfDock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const VERSION = '1.0.0';
  const HOLD_MS = 220, SLOP = 8, CLICK_SUPPRESS_MS = 700, LIFTED_MS = 500;

  let singleton = null;

  function vibrate(pattern) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch (_) { /* 无振动或受限时静默跳过 */ }
  }

  function attach(opts = {}) {
    if (singleton) return singleton;

    const { getActive, onSelect, onPreview, win = window } = opts;
    const hasPointers = typeof win.PointerEvent === 'function';

    const doc = typeof win.document !== 'undefined' ? win.document : null;
    const dock = doc ? doc.getElementById('navbar') : null;
    const pill = doc ? doc.getElementById('nav-pill') : null;
    const tooltip = doc ? doc.getElementById('dock-tooltip') : null;
    const label = tooltip ? tooltip.querySelector('.dock-tooltip-label') : null;
    const items = dock ? Array.from(dock.querySelectorAll('.dock-item[data-pane]')) : [];

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const paneOf = item => (item ? item.getAttribute('data-pane') : null);
    const activeIndex = () => {
      const pane = typeof getActive === 'function' ? getActive() : null;
      const found = items.findIndex(item => paneOf(item) === pane);
      if (found >= 0) return found;
      return items.findIndex(item => item.classList.contains('active'));
    };

    // 钳制 tooltip 锚点：tooltip 是 dock 子元素，CSS 用 left:var(--tooltip-x) +
    // translateX(-50%)，所以锚点即 tooltip 中心相对 dock 的 x。保证其可见范围
    // [anchor - W/2, anchor + W/2] 落在 dock 左右边界内，320px 窄屏首/末项不溢出。
    // 宽度优先实测（label 变化后自适应），不足 140 时按 140 估算兜底。
    function tooltipAnchorX(centerX, dockBox) {
      const raw = centerX - dockBox.left;
      const measured = tooltip.getBoundingClientRect().width;
      const tooltipW = Math.max(measured, 140);
      const half = tooltipW / 2;
      // dock 极端窄于 tooltip 时 min > max，clamp 会恒定取 min（保左侧可见）。
      return clamp(raw, half - 2, Math.max(half - 2, dockBox.width - half + 2));
    }

    function paintActive() {
      if (!pill || !items.length) return;
      const index = activeIndex();
      const active = items[index];
      if (!active) return;
      const dockBox = dock.getBoundingClientRect();
      const itemBox = active.getBoundingClientRect();
      const measured = pill.getBoundingClientRect().width;
      const pillWidth = measured > 0 ? measured : dockBox.width / items.length;
      const dockX = itemBox.left + itemBox.width / 2 - dockBox.left - pillWidth / 2;
      if (dock.style.getPropertyValue('--dock-x') !== `${dockX}px`) {
        dock.style.setProperty('--dock-x', `${dockX}px`);
      }
      dock.style.setProperty('--rail-progress', `${(index / (items.length - 1)) * 100}`);
      dock.style.setProperty('--tooltip-x', `${itemBox.left + itemBox.width / 2 - dockBox.left}px`);
    }

    function setActive(pane) {
      items.forEach(item => {
        const is = paneOf(item) === pane;
        item.classList.toggle('active', is);
        item.setAttribute('aria-selected', is ? 'true' : 'false');
        item.tabIndex = is ? 0 : -1;
      });
      paintActive();
    }

    // ---- 降级：无 PointerEvent 或关键 DOM 缺失 —— 仅 click 切页 + setActive ----
    if (!hasPointers || !dock || !pill || !tooltip || !label || items.length < 2) {
      const onItemClick = event => {
        const item = event.target && typeof event.target.closest === 'function'
          ? event.target.closest('.dock-item[data-pane]') : null;
        if (item && typeof onSelect === 'function') onSelect(paneOf(item));
      };
      const onKey = event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = clamp(activeIndex() + (event.key === 'ArrowRight' ? 1 : -1), 0, items.length - 1);
        if (items[next]) items[next].focus();
      };
      items.forEach(item => { item.tabIndex = item.classList.contains('active') ? 0 : -1; });
      if (dock) {
        dock.addEventListener('click', onItemClick);
        dock.addEventListener('keydown', onKey);
      }
      paintActive();
      const controller = {
        setActive,
        dispose() {
          if (dock) {
            dock.removeEventListener('click', onItemClick);
            dock.removeEventListener('keydown', onKey);
          }
          singleton = null;
        },
      };
      singleton = controller;
      return controller;
    }

    // ---- 完整 scrub 实现 ----
    let gesture = null, frame = null, ignoreClickUntil = 0, liftedTimer = null;

    const queuePaint = () => { if (frame === null) frame = win.requestAnimationFrame(paint); };

    function paint() {
      frame = null;
      if (!gesture || !gesture.active) return;
      const dockBox = dock.getBoundingClientRect();
      const target = items[gesture.target];
      const targetBox = target.getBoundingClientRect();
      const measured = pill.getBoundingClientRect().width;
      const pillWidth = measured > 0 ? measured : dockBox.width / items.length;
      const centerX = targetBox.left + targetBox.width / 2;
      dock.style.setProperty('--dock-x', `${centerX - dockBox.left - pillWidth / 2}px`);
      dock.style.setProperty('--rail-progress',
        `${clamp(((gesture.x - gesture.firstCenter) / gesture.travel) * 100, 0, 100)}`);
      dock.style.setProperty('--tooltip-x', `${tooltipAnchorX(centerX, dockBox)}px`);
    }

    // 拖到边界时也重算一次锚点：tooltip 内容随 label 变化，宽度可能改变。
    function refreshTooltip() {
      if (!gesture || !gesture.active) return;
      const target = items[gesture.target];
      const dockBox = dock.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      dock.style.setProperty('--tooltip-x',
        `${tooltipAnchorX(box.left + box.width / 2, dockBox)}px`);
    }

    function refreshTarget(clientX) {
      const current = gesture;
      if (!current) return;
      let nearest = 0, best = Infinity;
      items.forEach((item, index) => {
        const box = item.getBoundingClientRect();
        const dist = Math.abs(clientX - (box.left + box.width / 2));
        if (dist < best) { best = dist; nearest = index; }
      });
      nearest = clamp(nearest, 0, items.length - 1);
      if (nearest === current.target) return;
      current.target = nearest;
      items.forEach(item => item.classList.remove('is-target'));
      items[nearest].classList.add('is-target');
      const itemLabel = items[nearest].querySelector('.dock-label');
      if (label && itemLabel) label.textContent = itemLabel.textContent;
      if (typeof onPreview === 'function') onPreview(paneOf(items[nearest]));
      vibrate(10);
      refreshTooltip(); // label 换新后 tooltip 宽度可能变化，重新钳制锚点
    }

    function enterScrub(current) {
      try { dock.setPointerCapture(current.id); }
      catch (_) { clearGesture(current); dock.classList.remove('is-lifted'); return; }
      current.active = true;
      // 同 filter-gesture 惯例：从当前选择位置激活，长按不跳 thumb。
      current.target = clamp(activeIndex(), 0, items.length - 1);
      items.forEach(item => item.classList.remove('is-target'));
      items[current.target].classList.add('is-target');
      const itemLabel = items[current.target].querySelector('.dock-label');
      if (label && itemLabel) label.textContent = itemLabel.textContent;
      dock.classList.add('is-lifted');
      dock.classList.add('is-scrubbing');
      vibrate(15);
      tooltip.hidden = false;
      win.requestAnimationFrame(() => {
        if (gesture !== current) return;
        tooltip.classList.add('is-visible');
      });
      paint();
    }

    function releaseCapture(previous) {
      if (previous && dock.hasPointerCapture(previous.id)) {
        try { dock.releasePointerCapture(previous.id); } catch (_) {}
      }
    }

    function clearGesture(previous) {
      gesture = null;
      if (previous) {
        if (previous.active) ignoreClickUntil = Date.now() + CLICK_SUPPRESS_MS;
        win.clearTimeout(previous.timer);
      }
      if (frame !== null) { win.cancelAnimationFrame(frame); frame = null; }
      dock.classList.remove('is-scrubbing');
      items.forEach(item => item.classList.remove('is-target'));
      tooltip.classList.remove('is-visible');
      tooltip.hidden = true;
      releaseCapture(previous);
    }

    function abort(previous) {
      clearGesture(previous);
      dock.classList.remove('is-lifted');
      if (liftedTimer !== null) { win.clearTimeout(liftedTimer); liftedTimer = null; }
      paintActive();
    }

    function finish(previous) {
      clearGesture(previous);
      // 保留 .is-lifted 一瞬让 pill 弹簧回弹（CSS transition 处理），随后摘除。
      if (liftedTimer !== null) win.clearTimeout(liftedTimer);
      liftedTimer = win.setTimeout(() => {
        liftedTimer = null;
        if (!dock.classList.contains('is-scrubbing')) dock.classList.remove('is-lifted');
      }, LIFTED_MS);
    }

    function down(event) {
      if (gesture || event.isPrimary === false || event.button !== 0) return;
      ignoreClickUntil = 0;
      const boxes = items.map(item => item.getBoundingClientRect());
      if (boxes.length < 2) return;
      const firstCenter = boxes[0].left + boxes[0].width / 2;
      const travel = boxes[boxes.length - 1].left + boxes[boxes.length - 1].width / 2 - firstCenter;
      if (!(travel > 0)) return;
      const current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        firstCenter, travel, active: false, target: 0, timer: null,
      };
      gesture = current;
      current.timer = win.setTimeout(() => {
        if (gesture !== current) return;
        enterScrub(current);
      }, HOLD_MS);
    }

    function move(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.id) return;
      if (!current.active) {
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > SLOP) {
          gesture = null;
          win.clearTimeout(current.timer); // 回到普通滚动/点击路径
        }
        return;
      }
      current.x = event.clientX;
      if (event.cancelable) event.preventDefault();
      refreshTarget(current.x);
      queuePaint();
    }

    function up(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.id) return;
      if (current.active) {
        current.x = event.clientX;
        if (event.cancelable) event.preventDefault();
        refreshTarget(current.x);
        const pane = paneOf(items[current.target]);
        vibrate(10);
        try {
          if (pane && typeof onSelect === 'function' && pane !== paneOf(items[activeIndex()])) {
            onSelect(pane);
          }
        } finally {
          finish(current);
        }
      } else {
        gesture = null;
        win.clearTimeout(current.timer); // 短按：不 commit，让 click 走
      }
    }

    function interrupted(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.id) return;
      abort(current);
    }

    function click(event) {
      // 手势结束的合成 click 在此被吞掉；新的 pointerdown 已清掉该守卫。
      if (event.detail !== 0 && Date.now() < ignoreClickUntil) {
        ignoreClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const item = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.dock-item[data-pane]') : null;
      if (item && typeof onSelect === 'function') onSelect(paneOf(item));
    }

    function contextMenu(event) { event.preventDefault(); }

    function keydown(event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = clamp(activeIndex() + (event.key === 'ArrowRight' ? 1 : -1), 0, items.length - 1);
      if (items[next]) items[next].focus();
    }

    function blurred() { if (gesture) abort(gesture); }
    function resized() { if (gesture) abort(gesture); paintActive(); }

    items.forEach(item => { item.tabIndex = item.classList.contains('active') ? 0 : -1; });
    paintActive();

    dock.addEventListener('pointerdown', down);
    dock.addEventListener('pointermove', move, { passive: false });
    dock.addEventListener('pointerup', up, { passive: false });
    dock.addEventListener('pointercancel', interrupted);
    dock.addEventListener('lostpointercapture', interrupted);
    dock.addEventListener('click', click, true);
    dock.addEventListener('contextmenu', contextMenu);
    dock.addEventListener('keydown', keydown);
    win.addEventListener('blur', blurred);
    win.addEventListener('resize', resized);

    const controller = {
      setActive,
      dispose() {
        if (gesture) abort(gesture);
        if (liftedTimer !== null) { win.clearTimeout(liftedTimer); liftedTimer = null; }
        dock.removeEventListener('pointerdown', down);
        dock.removeEventListener('pointermove', move);
        dock.removeEventListener('pointerup', up);
        dock.removeEventListener('pointercancel', interrupted);
        dock.removeEventListener('lostpointercapture', interrupted);
        dock.removeEventListener('click', click, true);
        dock.removeEventListener('contextmenu', contextMenu);
        dock.removeEventListener('keydown', keydown);
        win.removeEventListener('blur', blurred);
        win.removeEventListener('resize', resized);
        singleton = null;
      },
    };
    singleton = controller;
    return controller;
  }

  return { attach, version: VERSION };
});
