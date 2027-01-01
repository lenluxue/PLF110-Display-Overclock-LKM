/*
 * scrub-dock.js — PLF110 Display Overclock WebUI
 * Scrub（擦选）底栏：长按 dock 250ms 进入擦选模式，左右拖动 pill 跟随目标项，
 * 松手提交 onSelect 切换到目标页；短按（<250ms 且移动 <10px）走原生 click。
 *
 * 行为（状态机对齐 AppKeep tabbar-interaction.js 的 press → scrub → commit 三段）：
 *  - 按下：记录 pressIndex，dock 加 .is-pressing；press-rail 定位到按下 item 中心，
 *    以 --dock-press-ms（=HOLD_MS）启动 scaleX 填充动画（长按阈值时正好满）；
 *    tooltip 预填按下 item 的图标（克隆其 svg 到 .dock-tooltip-icon）与 label。
 *  - 长按超时（250ms）：进入 scrub —— dock 加 .is-lifted + .is-scrubbing，指针
 *    捕获到 dock 容器；目标初始化为手指所在 item（indexAtX(lastX)，不跳回当前
 *    激活项）；挂 .is-target（全亮）、左右邻 .is-near，onPreview + vibrate(10)；
 *    tooltip 先摘 hidden、下一帧加 .is-visible（visibility+opacity 双过渡防闪）。
 *  - 拖动：indexAtX 以最近 item 中心定目标（clamp 首尾），跨 item 时更新分层、
 *    图标/label、--dock-x（pill 位移）、--tooltip-x（气泡锚点钳制）、onPreview、
 *    vibrate(10)；cancelable 时全程 preventDefault。rail 保持按下位置与长按
 *    进度语义，不随拖动变化。
 *  - 松手：按最终目标提交 onSelect(pane)（与当前激活页相同时跳过）+ vibrate(10)；
 *    摘除 .is-scrubbing/.is-pressing/分层类，.is-lifted 保留 500ms 回落（pill 用
 *    CSS spring 回弹）；tooltip 淡出（约 350ms）后置 hidden；ignoreClickUntil 吞掉
 *    手势结束的合成 click。
 *  - 取消：按下后移动 >10px（SLOP，x/y 独立轴判定）取消长按，回普通点击路径；
 *    pointercancel / lostpointercapture / blur / resize / visibilitychange 中断
 *    回退 paintActive + 清理全部 scrub 类。
 *  - 鼠标 pointer 默认忽略（attach({ allowMouse:true }) 可开启），防桌面误触。
 *  - 键盘：roving tabindex，ArrowLeft/ArrowRight 移焦相邻 item，Enter/Space 由
 *    原生 button click 处理（click 处理器统一触发 onSelect）。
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
  const VERSION = '1.1.0';
  const HOLD_MS = 250, SLOP = 10, CLICK_SUPPRESS_MS = 700, LIFTED_MS = 500;
  const TOOLTIP_HIDE_MS = 350; // 略大于 CSS visibility 延迟（.32s），等淡出完成再置 hidden
  let hapticEnabled = true;

  let singleton = null;

  function vibrate(pattern) {
    if (!hapticEnabled) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch (_) { /* 无振动或受限时静默跳过 */ }
  }

  function attach(opts = {}) {
    if (singleton) return singleton;

    const { getActive, onSelect, onPreview, allowMouse = false, win = window } = opts;
    const hasPointers = typeof win.PointerEvent === 'function';

    const doc = typeof win.document !== 'undefined' ? win.document : null;
    const dock = doc ? doc.getElementById('navbar') : null;
    const pill = doc ? doc.getElementById('nav-pill') : null;
    const tooltip = doc ? doc.getElementById('dock-tooltip') : null;
    const label = tooltip ? tooltip.querySelector('.dock-tooltip-label') : null;
    const rail = dock ? dock.querySelector('.dock-rail') : null;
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
    // 宽度优先实测（label/图标变化后自适应），不足 140 时按 140 估算兜底。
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
      const dockX = itemBox.left + itemBox.width / 2 - dockBox.left - dock.clientLeft - pillWidth / 2;
      if (dock.style.getPropertyValue('--dock-x') !== `${dockX}px`) {
        dock.style.setProperty('--dock-x', `${dockX}px`);
      }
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
    let gesture = null, ignoreClickUntil = 0, liftedTimer = null, tooltipHideTimer = null;
    let tooltipIcon = null, tooltipIconSource = null;

    // tooltip 图标容器：HTML 未提供，由 JS 注入到 label 之前。
    function ensureTooltipIcon() {
      if (tooltipIcon && tooltipIcon.parentNode === tooltip) return tooltipIcon;
      tooltipIcon = doc.createElement('span');
      tooltipIcon.className = 'dock-tooltip-icon';
      tooltipIcon.setAttribute('aria-hidden', 'true');
      tooltip.insertBefore(tooltipIcon, label);
      return tooltipIcon;
    }

    // 克隆 item 内的 svg 到 tooltip 图标位；同一来源不重复克隆（避免反复重建）。
    function fillTooltipIcon(item) {
      const svg = item ? item.querySelector('svg') : null;
      if (svg === tooltipIconSource) return;
      tooltipIconSource = svg;
      const icon = ensureTooltipIcon();
      while (icon.firstChild) icon.removeChild(icon.firstChild);
      if (svg) {
        const clone = svg.cloneNode(true);
        clone.setAttribute('aria-hidden', 'true');
        icon.appendChild(clone);
      }
    }

    function fillTooltipLabel(item) {
      if (!label || !item) return;
      const itemLabel = item.querySelector('.dock-label');
      label.textContent = itemLabel ? itemLabel.textContent : '';
    }

    // 手指 x 对应的目标 item：落在矩形内直接命中，否则取中心最近者。
    function indexAtX(clientX) {
      let nearest = 0, best = Infinity;
      for (let i = 0; i < items.length; i++) {
        const box = items[i].getBoundingClientRect();
        if (clientX >= box.left && clientX <= box.right) return i;
        const dist = Math.abs(clientX - (box.left + box.width / 2));
        if (dist < best) { best = dist; nearest = i; }
      }
      return nearest;
    }

    // press-rail 定位：按下 item 中心，宽度 30–56px（item 宽的一半），
    // --dock-press-ms 与 HOLD_MS 同步，CSS scaleX 动画在长按阈值时正好满。
    function armRail(item) {
      if (!rail || !item) return;
      const dockBox = dock.getBoundingClientRect();
      const itemBox = item.getBoundingClientRect();
      const railWidth = Math.max(30, Math.min(56, Math.round(itemBox.width * 0.5)));
      const center = itemBox.left - dockBox.left + itemBox.width / 2;
      const maxLeft = dockBox.width - 4 - railWidth;
      const left = clamp(center - railWidth / 2, 4, Math.max(4, maxLeft));
      rail.style.left = `${Math.round(left)}px`;
      rail.style.width = `${Math.round(railWidth)}px`;
      rail.style.setProperty('--dock-press-ms', `${HOLD_MS}ms`);
    }

    function paintTarget() {
      const current = gesture;
      if (!current || !current.active) return;
      const target = items[current.target];
      if (!target) return;
      const dockBox = dock.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      const centerX = box.left + box.width / 2;
      const measured = pill.getBoundingClientRect().width;
      const pillWidth = measured > 0 ? measured : dockBox.width / items.length;
      dock.style.setProperty('--dock-x', `${centerX - dockBox.left - dock.clientLeft - pillWidth / 2}px`);
      dock.style.setProperty('--tooltip-x', `${tooltipAnchorX(centerX, dockBox)}px`);
    }

    // 预选目标：分层（is-target 全亮 / 左右邻 is-near）、tooltip 图标+label、
    // pill 与 tooltip 定位、onPreview、振动。initial=进入 scrub 的首次选择，
    // 即使与按下项重合也要通知一次（对齐 appkeep）。
    function preselect(index, initial) {
      const current = gesture;
      if (!current || !current.active) return;
      index = clamp(index, 0, items.length - 1);
      if (!initial && index === current.target) return;
      current.target = index;
      items.forEach((item, i) => {
        item.classList.toggle('is-target', i === index);
        item.classList.toggle('is-near', i === index - 1 || i === index + 1);
      });
      fillTooltipIcon(items[index]);
      fillTooltipLabel(items[index]);
      paintTarget();
      if (typeof onPreview === 'function') onPreview(paneOf(items[index]));
      vibrate(10);
    }

    function showTooltip() {
      if (tooltipHideTimer !== null) { win.clearTimeout(tooltipHideTimer); tooltipHideTimer = null; }
      tooltip.hidden = false;
      win.requestAnimationFrame(() => {
        if (!gesture || !gesture.active) return;
        tooltip.classList.add('is-visible');
      });
    }

    function hideTooltip() {
      tooltip.classList.remove('is-visible');
      if (tooltipHideTimer !== null) win.clearTimeout(tooltipHideTimer);
      tooltipHideTimer = win.setTimeout(() => {
        tooltipHideTimer = null;
        if (!tooltip.classList.contains('is-visible')) tooltip.hidden = true;
      }, TOOLTIP_HIDE_MS);
    }

    function activate(current) {
      if (gesture !== current || current.active) return;
      try { dock.setPointerCapture(current.id); }
      catch (_) {
        clearGesture(current);
        dock.classList.remove('is-lifted');
        paintActive();
        return;
      }
      current.active = true;
      dock.classList.add('is-lifted');
      dock.classList.add('is-scrubbing');
      showTooltip();
      preselect(indexAtX(current.lastX), true);
    }

    function releaseCapture(current) {
      if (current && dock.hasPointerCapture(current.id)) {
        try { dock.releasePointerCapture(current.id); } catch (_) {}
      }
    }

    function clearGesture(current) {
      if (!current || gesture !== current) return;
      gesture = null;
      win.clearTimeout(current.timer);
      if (current.active) ignoreClickUntil = Date.now() + CLICK_SUPPRESS_MS;
      dock.classList.remove('is-scrubbing');
      dock.classList.remove('is-pressing');
      items.forEach(item => {
        item.classList.remove('is-target');
        item.classList.remove('is-near');
      });
      hideTooltip();
      releaseCapture(current);
    }

    // 中断回退：pill/tooltip 回到当前激活项，清理全部 scrub 类。
    function abort(current) {
      clearGesture(current);
      dock.classList.remove('is-lifted');
      if (liftedTimer !== null) { win.clearTimeout(liftedTimer); liftedTimer = null; }
      paintActive();
    }

    // 正常结束：保留 .is-lifted 一瞬让 pill 弹簧回弹（CSS transition 处理），随后摘除。
    function finish(current) {
      clearGesture(current);
      if (liftedTimer !== null) win.clearTimeout(liftedTimer);
      liftedTimer = win.setTimeout(() => {
        liftedTimer = null;
        if (!dock.classList.contains('is-scrubbing')) dock.classList.remove('is-lifted');
      }, LIFTED_MS);
    }

    function down(event) {
      if (gesture || event.isPrimary === false || event.button !== 0) return;
      if (event.pointerType === 'mouse' && !allowMouse) return; // 默认忽略鼠标，防桌面误触
      const item = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('.dock-item[data-pane]') : null;
      if (!item) return;
      const pressIndex = items.indexOf(item);
      if (pressIndex < 0) return;
      ignoreClickUntil = 0;
      const current = {
        id: event.pointerId,
        startX: event.clientX, startY: event.clientY,
        lastX: event.clientX,
        pressIndex, target: pressIndex,
        active: false, timer: null,
      };
      gesture = current;
      armRail(item);
      dock.classList.add('is-pressing'); // 重新挂类：scaleX 动画从 0 重播
      fillTooltipIcon(item);
      fillTooltipLabel(item);
      current.timer = win.setTimeout(() => {
        if (gesture !== current || current.active) return;
        activate(current);
      }, HOLD_MS);
    }

    function move(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.id) return;
      current.lastX = event.clientX;
      if (!current.active) {
        // 独立轴 SLOP：任一轴超 10px 即视为滚动/滑动，取消长按，回普通点击路径。
        if (Math.abs(event.clientX - current.startX) > SLOP ||
            Math.abs(event.clientY - current.startY) > SLOP) {
          clearGesture(current);
        }
        return;
      }
      if (event.cancelable) event.preventDefault();
      preselect(indexAtX(event.clientX));
    }

    function up(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.id) return;
      if (!current.active) {
        clearGesture(current); // 短按：不 commit，让原生 click 走
        return;
      }
      if (event.cancelable) event.preventDefault();
      // 用「最后拖动的 target」提交，不用松手位置重新计算：
      // 手指抬起瞬间的轻微回移不该把目标退回上一页。
      const pane = paneOf(items[current.target]);
      vibrate(10);
      try {
        if (pane && typeof onSelect === 'function' && pane !== paneOf(items[activeIndex()])) {
          onSelect(pane);
        }
      } finally {
        finish(current);
      }
    }

    function interrupted(event) {
      const current = gesture;
      if (!current || (event && event.pointerId !== undefined && event.pointerId !== current.id)) return;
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
    function visibilityChanged() { if (doc.hidden && gesture) abort(gesture); }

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
    doc.addEventListener('visibilitychange', visibilityChanged);

    const controller = {
      setActive,
      dispose() {
        if (gesture) abort(gesture);
        if (liftedTimer !== null) { win.clearTimeout(liftedTimer); liftedTimer = null; }
        if (tooltipHideTimer !== null) { win.clearTimeout(tooltipHideTimer); tooltipHideTimer = null; }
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
        doc.removeEventListener('visibilitychange', visibilityChanged);
        dock.classList.remove('is-lifted', 'is-scrubbing', 'is-pressing');
        items.forEach(item => item.classList.remove('is-target', 'is-near'));
        tooltip.classList.remove('is-visible');
        tooltip.hidden = true;
        if (tooltipIcon && tooltipIcon.parentNode) tooltipIcon.parentNode.removeChild(tooltipIcon);
        tooltipIcon = null;
        tooltipIconSource = null;
        if (rail) {
          rail.style.left = '';
          rail.style.width = '';
          rail.style.removeProperty('--dock-press-ms');
        }
        singleton = null;
      },
    };
    singleton = controller;
    return controller;
  }

  return {
    attach,
    version: VERSION,
    setHaptic(enabled) { hapticEnabled = !!enabled; },
  };
});
