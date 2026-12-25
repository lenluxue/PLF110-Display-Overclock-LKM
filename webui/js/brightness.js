/**
 * PLF110 Display Overclock · 亮度补偿页交互脚本
 *
 * 数据模型与校验规则与内核 src/brightness_gain.h / src/brightness_config.h 严格一致：
 *   - gain：70–100，最多 1 位小数（内核定点 scale=10）
 *   - sync：0/1
 *   - curve："0"（关闭）或 "1:pivot:low:mid:high[:lowExtra:highExtra]"
 *       pivot 整数 3–3514；low ≤ mid ≤ high；lowExtra ∈ {0,1}；highExtra 0–5.0 一位小数
 *   - 折线三点 (2,low) (pivot,mid) (3515,high)；x=系统亮度请求，y=gain
 *
 * 只依赖 #pane-brightness 已有 DOM 与 window.ksu 桥接，不依赖 app.js 等任何其他脚本。
 */
(() => {
  'use strict';

  /* ===================== 常量：后端契约与绘图区 ===================== */

  const API_PATH = '/data/adb/modules/plf110_display_oc/webroot/api.sh';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // 默认配置（与内核出厂值一致）：gain=92 sync=1 curve=1:2664:88.4:93:98.5:1:2.0
  const DEFAULTS = {
    gain: 92,
    sync: 1,
    curveEnabled: true,
    curve: { pivot: 2664, low: 88.4, mid: 93, high: 98.5, lowExtra: 1, highExtra: 2.0 },
  };

  // 绘图区：viewBox 0 0 360 224；x 10→350 对应请求 2→3515，y 18→204 对应 gain 100→70（反向）
  const PLOT = {
    width: 360, height: 224,
    x0: 10, x1: 350, reqMin: 2, reqMax: 3515,
    yTop: 18, yBottom: 204, gainTop: 100, gainBottom: 70,
  };

  /* ===================== 纯字符串校验（无 DOM 依赖，供测试/外部调用） =====================
   * 严格复刻内核 brightness_gain.h / brightness_config.h 的语法：
   * gain 整数位 1–5、可选单个小数位；pivot 整数 3–3514（≤4 位）；
   * low≤mid≤high；可选段 lowExtra∈{0,1}、highExtra 0–5.0（整数位 ≤2、单小数位）。
   */
  const STRICT_GAIN = /^[0-9]{1,5}(\.[0-9])?$/;
  const STRICT_EXTRA = /^[0-9]{1,2}(\.[0-9])?$/;
  const STRICT_PIVOT = /^[0-9]{1,4}$/;

  function validateText(gain, sync, curveStr) {
    const g = String(gain);
    if (!STRICT_GAIN.test(g)) return false;
    const gv = Number(g);
    if (!(gv >= 70 && gv <= 100)) return false;
    if (sync !== '0' && sync !== '1') return false;
    const c = String(curveStr);
    if (c === '0') return true;
    const m = c.match(/^1:(\d+):([^:]+):([^:]+):([^:]+)(?::([01]):([^:]+))?$/);
    if (!m) return false;
    if (!STRICT_PIVOT.test(m[1])) return false;
    const pivot = Number(m[1]);
    if (!(pivot >= 3 && pivot <= 3514)) return false;
    const lows = [m[2], m[3], m[4]].map(Number);
    for (let i = 0; i < 3; i++) {
      if (!STRICT_GAIN.test(m[2 + i])) return false;
      if (!(lows[i] >= 70 && lows[i] <= 100)) return false;
    }
    if (!(lows[0] <= lows[1] && lows[1] <= lows[2])) return false;
    if (m[5] !== undefined) {
      if (!STRICT_EXTRA.test(m[6])) return false;
      if (Number(m[6]) > 5) return false;
    }
    return true;
  }

  /* ===================== 元素（存在性 guard：缺任一直接返回） ===================== */

  const els = {
    workerBadge: document.getElementById('br-worker-badge'),
    workerText: document.getElementById('br-worker-text'),
    gain: document.getElementById('br-gain'),
    gainNote: document.getElementById('br-gain-note'),
    liveState: document.getElementById('br-live-state'),
    liveText: document.getElementById('br-live-text'),
    gainSlider: document.getElementById('br-gain-slider'),
    sync: document.getElementById('br-sync'),
    curveEnable: document.getElementById('br-curve-enable'),
    curveCard: document.getElementById('br-curve-card'),
    curveSvg: document.getElementById('br-curve-svg'),
    curveReset: document.getElementById('br-curve-reset'),
    curvePivot: document.getElementById('br-curve-pivot'),
    curveLow: document.getElementById('br-curve-low'),
    curveMid: document.getElementById('br-curve-mid'),
    curveHigh: document.getElementById('br-curve-high'),
    lowExtra: document.getElementById('br-low-extra'),
    highExtraRow: document.getElementById('br-high-extra-row'),
    highExtra: document.getElementById('br-high-extra'),
    highExtraValue: document.getElementById('br-high-extra-value'),
    dirtyDot: document.getElementById('br-dirty-dot'),
    saveStatus: document.getElementById('br-save-status'),
    defaultButton: document.getElementById('br-default'),
    save: document.getElementById('br-save'),
    toast: document.getElementById('toast'),
  };
  if (Object.values(els).some(el => !el)) return; // 亮度页骨架不完整：静默退出
  els.chips = Array.from(document.querySelectorAll('.preset-chip[data-gain]'));
  if (!els.chips.length) return;

  /* ===================== 状态 ===================== */

  // 与内核对齐的数据模型：highExtra 为浮点（0–5.0，最多 1 位小数）
  const model = {
    gain: DEFAULTS.gain,
    sync: DEFAULTS.sync,
    curveEnabled: DEFAULTS.curveEnabled,
    curve: { ...DEFAULTS.curve },
    dirty: false,
    gainScale: 10, // 后端报告的定点倍率（当前恒为 10）
  };
  const state = {
    saving: false,
    cleanStatus: '配置与内核一致', // 无修改时的文案（保存成功后短暂替换）
    lastValid: true, // 后端 valid 字段：conf 是否整体通过内核校验
    invalidNotified: false, // valid=0 的 toast 只提示一次
    toastTimer: null,
  };
  let dots = null; // 三个持久拖点（拖动期间不重建，避免指针捕获丢失）

  /* ===================== ksu 桥接（私有副本，与 app.js 同模式） ===================== */

  function shellQuote(value) {
    return `'${String(value).replace(/'/g, "'\\''")}'`;
  }

  let execSeq = 0;
  function execRoot(command, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!window.ksu || typeof window.ksu.exec !== 'function') {
        reject(new Error('未检测到 KernelSU WebUI 接口'));
        return;
      }
      const callbackName = `plf110_brightness_${Date.now()}_${++execSeq}_${Math.random().toString(36).slice(2)}`;
      // 防护：桥接异常（从未回调 / 双回调）不能悬挂 Promise。
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        try { delete window[callbackName]; } catch (_) {}
        reject(new Error('root 命令执行超时'));
      }, timeoutMs);
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try { delete window[callbackName]; } catch (_) {}
        fn(value);
      };
      window[callbackName] = (errno, stdout, stderr) => {
        if (Number(errno) !== 0) {
          settle(reject, new Error((stderr || stdout || `root 命令退出码 ${errno}`).trim()));
          return;
        }
        settle(resolve, stdout || '');
      };
      try {
        window.ksu.exec(command, '{}', callbackName);
      } catch (error) {
        settle(reject, error);
      }
    });
  }

  function runApi(...args) {
    const command = ['sh', shellQuote(`${API_PATH}`), ...args.map(shellQuote)].join(' ');
    return execRoot(command);
  }

  /* ===================== 工具：toast / 数值 ===================== */

  function showToast(message) {
    if (!els.toast) return;
    window.clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add('is-visible');
    state.toastTimer = window.setTimeout(() => els.toast.classList.remove('is-visible'), 2600);
  }

  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  // 四舍五入到 0.1（内核定点十分位）
  const round1 = v => Math.round(Number(v) * 10) / 10;

  // 增益显示：整数不带小数点，非整保留 1 位（88.4 / 93 / 98.5）
  function fmtGain(v) {
    const n = Number(v);
    const r = Math.round(n * 10);
    if (Math.abs(n * 10 - r) > 1e-6) return n.toFixed(1);
    return r % 10 === 0 ? String(r / 10) : (r / 10).toFixed(1);
  }

  // 高端额外修正显示：始终 1 位小数，带 + 前缀（+2.0）
  const fmtExtra = v => `+${round1(v).toFixed(1)}`;

  /* ===================== 校验（与内核 brightness_gain.h 一致） ===================== */

  // gain 字段：70–100，最多 1 位小数
  function gainValid(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 70 || n > 100) return false;
    return Math.abs(n * 10 - Math.round(n * 10)) < 1e-6;
  }

  // pivot：整数 3–3514
  const pivotValid = v => Number.isInteger(Number(v)) && v >= 3 && v <= 3514;

  // highExtra：0–5.0，最多 1 位小数（内核 PLF_HIGH_EXTRA_MAX=50 十分位）
  function extraValid(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 5) return false;
    return Math.abs(n * 10 - Math.round(n * 10)) < 1e-6;
  }

  // 保存前整体校验 model，返回错误文案或 null（规则同内核 plf_parse_curve）
  function validateModel() {
    if (!gainValid(model.gain)) return '增益必须在 70–100 之间，最多 1 位小数';
    if (model.sync !== 0 && model.sync !== 1) return '内核同步取值无效';
    if (model.curveEnabled) {
      const c = model.curve;
      if (!pivotValid(c.pivot)) return '拐点必须是 3–3514 的整数';
      if (!gainValid(c.low) || !gainValid(c.mid) || !gainValid(c.high)) {
        return '曲线增益必须在 70–100 之间，最多 1 位小数';
      }
      if (!(c.low <= c.mid && c.mid <= c.high)) return '曲线增益需满足 低段 ≤ 中段 ≤ 高段';
      if (c.lowExtra !== 0 && c.lowExtra !== 1) return '低端额外压暗取值无效';
      if (!extraValid(c.highExtra)) return '高端额外修正必须在 0–5.0 之间，最多 1 位小数';
    }
    return null;
  }

  /* ===================== curve 字符串解析/构造 ===================== */

  const defaultCurve = () => ({ ...DEFAULTS.curve });

  // 解析后端 curve 字段；关闭态（"0"/"-"/空）→ enabled=false；畸形 → null（调用方回退）
  function parseCurveStr(raw) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (s === '' || s === '0' || s === '-') return { enabled: false, curve: defaultCurve() };
    if (!s.startsWith('1:')) return null;
    const parts = s.split(':');
    if (parts.length < 5 || parts.length > 7) return null;
    const pivot = parseInt(parts[1], 10);
    const low = parseFloat(parts[2]);
    const mid = parseFloat(parts[3]);
    const high = parseFloat(parts[4]);
    const lowExtra = parts.length >= 6 ? (parts[5] === '1' ? 1 : parts[5] === '0' ? 0 : -1) : 0;
    const highExtra = parts.length >= 7 ? parseFloat(parts[6]) : 0;
    if (!pivotValid(pivot) || !gainValid(low) || !gainValid(mid) || !gainValid(high)) return null;
    if (!(low <= mid && mid <= high)) return null;
    if (lowExtra !== 0 && lowExtra !== 1) return null;
    if (!extraValid(highExtra)) return null;
    return {
      enabled: true,
      curve: { pivot, low: round1(low), mid: round1(mid), high: round1(high), lowExtra, highExtra: round1(highExtra) },
    };
  }

  // 构造 brightness-set 的 curve 参数：整数无小数点，非整保留 1 位，highExtra 恒 1 位
  function buildCurveStr() {
    if (!model.curveEnabled) return '0';
    const c = model.curve;
    return ['1', String(c.pivot), fmtGain(c.low), fmtGain(c.mid), fmtGain(c.high),
      String(c.lowExtra), round1(c.highExtra).toFixed(1)].join(':');
  }

  /* ===================== SVG 坐标换算 ===================== */

  const xOf = req => PLOT.x0 + (req - PLOT.reqMin) / (PLOT.reqMax - PLOT.reqMin) * (PLOT.x1 - PLOT.x0);
  // y 轴反向：gain 100 在上（y=18），70 在下（y=204）
  const yOf = gain => PLOT.yTop + (PLOT.gainTop - gain) / (PLOT.gainTop - PLOT.gainBottom) * (PLOT.yBottom - PLOT.yTop);

  // 屏幕坐标 → viewBox 坐标（优先 CTM，旧 WebView 退化用矩形比例）
  function svgPoint(svg, clientX, clientY) {
    try {
      const point = svg.createSVGPoint();
      point.x = clientX;
      point.y = clientY;
      const ctm = svg.getScreenCTM();
      if (ctm) return point.matrixTransform(ctm.inverse());
    } catch (_) { /* 退化到矩形缩放 */ }
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: (clientX - rect.left) / rect.width * PLOT.width,
      y: (clientY - rect.top) / rect.height * PLOT.height,
    };
  }

  /* ===================== 渲染 ===================== */

  const fillPct = gain => (gain - 70) / 30 * 100; // 70→0%，100→100%

  function setSwitch(el, on) {
    if (!el) return;
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    el.classList.toggle('is-on', on);
  }

  function markDirty() {
    model.dirty = true;
    renderDirty();
  }

  // dirty 状态联动：保存按钮、红点、状态文案
  function renderDirty() {
    els.save.disabled = !model.dirty || state.saving;
    els.dirtyDot.hidden = !model.dirty;
    els.saveStatus.textContent = model.dirty ? '有未保存的修改' : state.cleanStatus;
  }

  // 增益区：数值、滑杆、--fill、预设 chip。
  // 修复：--fill 之前只在 input/初始化 render 后由本函数写入，但 CSS 默认 50%、
  // HTML value=92（对应 73.3%）——首帧出现「thumb 在 92、填充停在 50%」的错位。
  // 同时维护高端额外修正滑杆的填充（修复前始终停在默认 50%）。
  function renderGain() {
    els.gain.textContent = fmtGain(model.gain);
    els.gainSlider.value = model.gain;
    els.gainSlider.style.setProperty('--fill', `${fillPct(model.gain)}%`);
    if (els.highExtra) {
      els.highExtra.value = round1(model.curve.highExtra);
      els.highExtra.style.setProperty('--fill', `${model.curve.highExtra / 5 * 100}%`);
    }
    renderChips();
  }

  // 预设 chip：精确匹配才激活（等距时不激活，避免误导）
  function renderChips() {
    for (const chip of els.chips) {
      const v = parseFloat(chip.dataset.gain);
      chip.classList.toggle('is-active', Number.isFinite(v) && Math.abs(model.gain - v) < 1e-6);
    }
  }

  function renderReadouts() {
    const c = model.curve;
    els.curvePivot.textContent = String(c.pivot); // 拐点不带 %
    els.curveLow.textContent = `${fmtGain(c.low)}%`;
    els.curveMid.textContent = `${fmtGain(c.mid)}%`;
    els.curveHigh.textContent = `${fmtGain(c.high)}%`;
    els.highExtraValue.textContent = fmtExtra(c.highExtra);
  }

  function renderNote() {
    // valid=0：在基础说明后追加校验失败提示（文案由 HTML 提供，避免覆盖）
    const suffix = state.lastValid ? '' : ' · 当前配置未通过校验，保留上一份有效配置';
    els.gainNote.textContent = `${noteBase}${suffix}`;
  }

  /* ---------- 曲线 SVG ---------- */

  function mkSvg(tag, attrs, className) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
    if (className) node.setAttribute('class', className);
    return node;
  }

  // 拖点常驻：拖动期间不重建（重建会解除 setPointerCapture 中断拖拽）
  function ensureDots() {
    if (dots) return;
    dots = {
      left: mkSvg('circle', { r: 8, cx: xOf(PLOT.reqMin), cy: yOf(model.curve.low) }, 'curve-dot'),
      mid: mkSvg('circle', { r: 8, cx: xOf(model.curve.pivot), cy: yOf(model.curve.mid) }, 'curve-dot'),
      right: mkSvg('circle', { r: 8, cx: xOf(PLOT.reqMax), cy: yOf(model.curve.high) }, 'curve-dot'),
    };
    for (const [key, dot] of Object.entries(dots)) {
      // 兜底表现：style.css 若定义了 .curve-dot 会覆盖这些表现属性
      dot.setAttribute('fill', '#6c8cff');
      dot.setAttribute('stroke', '#ffffff');
      dot.setAttribute('stroke-width', '2');
      dot.dataset.dragKey = key; // 容器级拖拽用：move/up 在 svg 上，靠它路由
      els.curveSvg.append(dot);
      bindDrag(dot, key);
    }
    bindContainerDrag();
  }

  function updateDots() {
    if (!dots) return;
    const c = model.curve;
    dots.left.setAttribute('cy', yOf(c.low).toFixed(2));
    dots.mid.setAttribute('cx', xOf(c.pivot).toFixed(2));
    dots.mid.setAttribute('cy', yOf(c.mid).toFixed(2));
    dots.right.setAttribute('cy', yOf(c.high).toFixed(2));
  }

  // 每次重建网格 / 面积 / 折线（拖点不在此层）
  function renderPlot() {
    const plot = els.curveSvg.querySelector('.curve-plot')
      || (els.curveSvg.append(mkSvg('g', {}, 'curve-plot')), els.curveSvg.lastElementChild);
    const c = model.curve;
    const frag = document.createDocumentFragment();
    // 网格：横线 gain 70/80/90/100，竖线请求 500–3500
    for (const g of [70, 80, 90, 100]) {
      frag.append(mkSvg('line', { x1: PLOT.x0, y1: yOf(g), x2: PLOT.x1, y2: yOf(g) }, 'curve-grid'));
    }
    for (let req = 500; req <= 3500; req += 500) {
      frag.append(mkSvg('line', { x1: xOf(req), y1: PLOT.yTop, x2: xOf(req), y2: PLOT.yBottom }, 'curve-grid'));
    }
    // 面积填充：折线 + 底部闭合
    frag.append(mkSvg('path', {
      d: `M ${xOf(PLOT.reqMin).toFixed(2)} ${yOf(c.low).toFixed(2)} `
        + `L ${xOf(c.pivot).toFixed(2)} ${yOf(c.mid).toFixed(2)} `
        + `L ${xOf(PLOT.reqMax).toFixed(2)} ${yOf(c.high).toFixed(2)} `
        + `L ${PLOT.x1} ${PLOT.yBottom} L ${PLOT.x0} ${PLOT.yBottom} Z`,
      fill: 'rgba(108,140,255,0.12)', stroke: 'none',
    }, 'curve-area'));
    // 折线
    frag.append(mkSvg('path', {
      d: `M ${xOf(PLOT.reqMin).toFixed(2)} ${yOf(c.low).toFixed(2)} `
        + `L ${xOf(c.pivot).toFixed(2)} ${yOf(c.mid).toFixed(2)} `
        + `L ${xOf(PLOT.reqMax).toFixed(2)} ${yOf(c.high).toFixed(2)}`,
      fill: 'none', stroke: '#6c8cff', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }, 'curve-line'));
    plot.replaceChildren(frag);
  }

  function renderCurve() {
    ensureDots();
    renderPlot();
    updateDots();
  }

  /* ---------- 拖拽（PointerEvent；不支持则跳过绑定，点仍显示） ----------
     注意：SVG 子元素的 touch-action 与 setPointerCapture 在部分 WebView 上
     不可靠（捕获失败后手指移出 r=8 圆点即断流）。改为容器级监听：
     move/up 绑在 svg 容器上，按下 dot 只记录拖拽目标，全程不会断。 */

  let dragDot = null;

  function bindDrag(dot, key) {
    if (!window.PointerEvent) return;
    dot.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      dragDot = dot;
      dot.classList.add('is-dragging');
    });
  }

  function bindContainerDrag() {
    if (!window.PointerEvent) return;
    const svg = els.curveSvg;
    svg.addEventListener('pointermove', (event) => {
      if (!dragDot) return;
      if (event.cancelable) event.preventDefault();
      const point = svgPoint(svg, event.clientX, event.clientY);
      if (!point) return;
      applyDrag(dragDot.dataset.dragKey, point.x, point.y);
    });
    const finish = (event) => {
      if (!dragDot) return;
      dragDot.classList.remove('is-dragging');
      dragDot = null;
      if (event.cancelable) event.preventDefault();
    };
    svg.addEventListener('pointerup', finish);
    svg.addEventListener('pointercancel', finish);
    svg.addEventListener('lostpointercapture', finish);
  }

  // 拖拽语义：left/right 只调 y（left 上限 = mid，right 下限 = mid）；
  // mid 同时调 y（限 [low,high]）与 x（pivot 3–3514）
  function applyDrag(key, x, y) {
    const c = model.curve;
    const gain = round1(clamp(
      PLOT.gainTop - (y - PLOT.yTop) / (PLOT.yBottom - PLOT.yTop) * (PLOT.gainTop - PLOT.gainBottom),
      PLOT.gainBottom, PLOT.gainTop,
    ));
    if (key === 'left') {
      c.low = Math.min(gain, c.mid); // 保持 low ≤ mid
    } else if (key === 'right') {
      c.high = Math.max(gain, c.mid); // 保持 mid ≤ high
    } else {
      c.mid = clamp(gain, c.low, c.high);
      const request = Math.round(PLOT.reqMin + (x - PLOT.x0) / (PLOT.x1 - PLOT.x0) * (PLOT.reqMax - PLOT.reqMin));
      c.pivot = clamp(request, 3, 3514);
    }
    renderPlot();
    updateDots();
    renderReadouts();
    markDirty();
  }

  /* ---------- 全量渲染 ---------- */

  function render() {
    renderGain();
    setSwitch(els.sync, model.sync === 1);
    setSwitch(els.curveEnable, model.curveEnabled);
    setSwitch(els.lowExtra, model.curve.lowExtra === 1);
    els.curveCard.hidden = !model.curveEnabled; // 曲线关闭时隐藏卡片
    renderReadouts();
    renderCurve();
    renderNote();
    renderDirty();
  }

  /* ===================== worker / live 徽标 ===================== */

  function setWorkerBadge(stateName, text) {
    els.workerBadge.dataset.state = stateName;
    els.workerText.textContent = text;
  }

  function setLiveBadge(stateName, text) {
    els.liveState.dataset.state = stateName;
    els.liveText.textContent = text;
  }

  /* ===================== 事件绑定 ===================== */

  function bindEvents() {
    // 增益滑杆：input 实时更新显示 + dirty
    els.gainSlider.addEventListener('input', () => {
      const v = parseFloat(els.gainSlider.value);
      if (!Number.isFinite(v)) return;
      model.gain = round1(clamp(v, 70, 100));
      renderGain();
      markDirty();
    });

    // 预设 chip：写入滑杆并走同一更新函数
    for (const chip of els.chips) {
      chip.addEventListener('click', () => {
        const v = parseFloat(chip.dataset.gain);
        if (!Number.isFinite(v)) return;
        model.gain = round1(clamp(v, 70, 100));
        renderGain();
        markDirty();
      });
    }

    // 开关（role=switch）：同步 / 曲线启用 / 低端额外压暗
    els.sync.addEventListener('click', () => {
      model.sync = model.sync === 1 ? 0 : 1;
      setSwitch(els.sync, model.sync === 1);
      markDirty();
    });
    els.curveEnable.addEventListener('click', () => {
      model.curveEnabled = !model.curveEnabled;
      setSwitch(els.curveEnable, model.curveEnabled);
      els.curveCard.hidden = !model.curveEnabled;
      markDirty();
    });
    els.lowExtra.addEventListener('click', () => {
      model.curve.lowExtra = model.curve.lowExtra === 1 ? 0 : 1;
      setSwitch(els.lowExtra, model.curve.lowExtra === 1);
      markDirty();
    });

    // 高端额外修正：0–5.0 步进 0.1，显示 +x.x；同步 --fill 保持填充与 thumb 一致
    els.highExtra.addEventListener('input', () => {
      const v = parseFloat(els.highExtra.value);
      if (!Number.isFinite(v)) return;
      model.curve.highExtra = round1(clamp(v, 0, 5));
      els.highExtraValue.textContent = fmtExtra(model.curve.highExtra);
      els.highExtra.style.setProperty('--fill', `${model.curve.highExtra / 5 * 100}%`);
      markDirty();
    });

    // 保存
    els.save.addEventListener('click', save);

    // 恢复默认：只改 model，不立即写盘
    els.defaultButton.addEventListener('click', () => {
      model.gain = DEFAULTS.gain;
      model.sync = DEFAULTS.sync;
      model.curveEnabled = DEFAULTS.curveEnabled;
      model.curve = defaultCurve();
      render();
      markDirty();
    });

    // 重置曲线：只回退 curve 部分，保留 gain/sync
    els.curveReset.addEventListener('click', () => {
      model.curve = defaultCurve();
      render();
      markDirty();
    });
  }

  /* ===================== 保存 ===================== */

  async function save() {
    const error = validateModel();
    if (error) {
      showToast(error);
      return;
    }
    state.saving = true;
    renderDirty();
    try {
      const out = await runApi('brightness-set', fmtGain(model.gain), String(model.sync), buildCurveStr());
      // 契约：成功 stdout 含 OK（errno≠0 已在 execRoot 中抛错）
      if (!String(out).includes('OK')) throw new Error('后端未确认写入');
      model.dirty = false;
      state.cleanStatus = '配置已同步 · 约 1 秒生效';
      renderDirty();
      await refresh(); // 后端为权威，热读约 1 秒后生效
    } catch (err) {
      showToast(err.message || '保存失败');
    } finally {
      state.saving = false;
      renderDirty();
    }
  }

  /* ===================== 读取后端（refresh） ===================== */

  async function refresh() {
    try {
      const out = await runApi('brightness-get');
      const fields = {};
      for (const line of String(out).split('\n')) {
        const at = line.indexOf('=');
        if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      if (fields.paused === '1') {
        document.querySelectorAll('#pane-brightness .stat-card').forEach(card => { card.hidden = true; });
        const note = document.querySelector('#pane-brightness .list-heading p');
        if (note) note.textContent = '当前系统使用原生亮度，不启用额外背光补偿。';
        setWorkerBadge('degraded', '已暂停');
        setLiveBadge('warn', '原生系统亮度');
        return;
      }
      // 修复：api.sh 在 conf 不存在时返回 '-'（worker 不在 / 模块未写入）。
      // '-' 或缺字段视为「后端无配置数据」，保留当前模型（初始为默认值），
      // 不抛错、不覆盖编辑值；badge 由 worker/live 字段如实降级。
      const gainRaw = fields.gain;
      const gain = parseFloat(gainRaw);
      const gainMissing = gainRaw === undefined || gainRaw === null || gainRaw === '' || gainRaw === '-';
      if (!gainMissing) {
        if (!gainValid(gain)) throw new Error('后端返回的增益数据无效');
        model.gain = round1(gain);
      }
      if (fields.sync === '1') model.sync = 1;
      else if (fields.sync === '0') model.sync = 0;
      // '-' 时同样保留现有 sync
      const parsed = parseCurveStr(fields.curve);
      if (parsed) {
        model.curveEnabled = parsed.enabled;
        model.curve = parsed.curve;
      } else if (fields.curve && fields.curve !== '-') {
        // 曲线字段畸形：回退为关闭 + 默认值，靠 valid 徽标提示内核侧状态
        model.curveEnabled = false;
        model.curve = defaultCurve();
      }
      // 修复：'-' 或缺字段（worker 不在 / conf 不存在）表示后端无曲线数据，
      // 不应覆盖为“关闭”并抹掉当前编辑值，而是保留模型现状（初始即默认值）。
      model.gainScale = parseInt(fields.gain_scale, 10) || 10;
      state.lastValid = fields.valid === '1';
      if (state.lastValid) state.invalidNotified = false;
      // 读取不改变 dirty；渲染沿用当前编辑态
      render();
      const workerOn = fields.worker === '1';
      setWorkerBadge(workerOn ? 'online' : 'degraded',
        workerOn ? 'worker 运行中' : 'worker 未运行（配置保存后仍生效）');
      const liveOn = fields.live === '1';
      setLiveBadge(liveOn ? 'ok' : 'warn', liveOn ? '内核 live 补偿' : '用户态回退');
      // 整份配置未通过内核校验：note 追加提示 + toast（只一次）
      if (!state.lastValid && !state.invalidNotified) {
        state.invalidNotified = true;
        showToast('当前配置未通过内核校验，保留上一份有效配置');
      }
    } catch (error) {
      setWorkerBadge('error', '读取失败');
      setLiveBadge('bad', '不可用');
    }
  }

  /* ===================== 初始化 ===================== */

  const noteBase = els.gainNote.textContent.trim(); // 保留 HTML 里的基础说明文案

  bindEvents();
  render(); // 先用默认值渲染骨架
  refresh(); // 后端为权威，读取后整体同步

  // 对外接口：其他脚本可主动刷新；dirty() 返回是否有未保存修改。
  // validate()：见文件顶部的纯字符串校验（无 DOM 依赖，供测试与外部调用）。
  window.PlfBrightness = {
    refresh,
    dirty: () => model.dirty,
    validate: validateText,
  };
})();
