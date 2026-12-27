// tabs.js —— 页面调度 + 状态轮询 + 主题持久化（PLF110 Display Overclock WebUI）
//
// 职责：
//   1. 五页（apps / brightness / reload / status / about）切换：底栏 .dock-item 与 .tab-pane
//      的 active / aria-selected 同步，按页触发各自的刷新钩子；
//   2. 优先把底栏交互交给 window.PlfDock（scrub-dock.js 的擦选控制器），
//      缺失时（老环境）退化为直接绑定 .dock-item 点击；
//   3. 通过 KernelSU 桥接（window.ksu.exec + 全局回调）调用模块根目录的
//      action.sh --json，解析后填充状态页遥测、四层判定、判定横幅、
//      设备区与关于页字段，并每 5s 轮询（仅状态页可见时）；
//   4. 主题：data-theme-id（五套设计语言）与 data-theme（深浅色）切换，
//      持久化到 localStorage，读取失败时回退默认值。
//
// 对外导出：window.PlfTabs = { select, refreshStatus }（兼容旧调用方）。
(() => {
  'use strict';

  const navbar = document.getElementById('navbar');
  if (!navbar) return;

  // ============================================================
  // 常量
  // ============================================================
  const ACTION_SH = '/data/adb/modules/plf110_display_oc/action.sh'; // 模块根路径，仓库 webui/ 下无此文件
  const FRESH_MS = 5000;   // 状态数据保鲜期 / 轮询间隔
  const POLL_MS = 5000;    // 状态页轮询间隔
  const THEME_ID_KEY = 'plf110-theme-id'; // 设计语言，默认 md4
  const THEME_KEY = 'plf110-theme';       // 深浅色，默认 auto
  const HAPTIC_KEY = 'plf110-haptic';     // 底栏触感反馈
  const DEFAULT_THEME_ID = 'md4';
  const DEFAULT_THEME_MODE = 'auto';

  // ============================================================
  // DOM 收集：页面与底栏
  // ============================================================
  const items = [...navbar.querySelectorAll('.dock-item')];
  const panes = {
    apps: document.getElementById('pane-apps'),
    brightness: document.getElementById('pane-brightness'),
    reload: document.getElementById('pane-reload'),
    status: document.getElementById('pane-status'),
    about: document.getElementById('pane-about'),
  };

  // 当前页名（供 PlfDock 的 getActive 与轮询可见性判断使用）
  let current = 'apps';
  // PlfDock 控制器引用；缺失时为 null（老环境，走点击兜底）
  let controller = null;
  // 状态页轮询句柄；0 表示未在轮询
  let pollTimer = 0;

  // ============================================================
  // 工具函数
  // ============================================================

  /** 单引号 shell 转义：' → '\''，值包进单引号里 */
  function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'";
  }

  /** 按 id 写文本；null / undefined / 空串统一显示 '--'，0 这类假值保留 */
  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = (value === undefined || value === null || value === '') ? '--' : String(value);
  };

  /** 按选择器写全部匹配节点的文本（如两页各有一个 #about-device） */
  const setTextAll = (selector, value) => {
    const text = (value === undefined || value === null || value === '') ? '--' : String(value);
    document.querySelectorAll(selector).forEach(node => {
      node.textContent = text;
    });
  };

  /** 从带日志前缀/ANSI 颜色码的输出里截出 JSON：取第一个 '{' 起解析 */
  function jsonFromCommand(raw) {
    if (!raw) return null;
    // 防护：剥掉 ANSI 颜色/光标序列（action.sh 或 busybox 输出带色时不破坏解析），
    // 并裁掉首个 '{' 之后闭合花括号外的尾部（如换行），JSON.parse 对尾随空白敏感。
    const cleaned = String(raw).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '');
    const start = cleaned.indexOf('{');
    if (start < 0) return null;
    let depth = 0, inString = false, escape = false, end = -1;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inString) {
        if (escape) { escape = false; }
        else if (ch === '\\') { escape = true; }
        else if (ch === '"') { inString = false; }
        continue;
      }
      if (ch === '"') { inString = true; }
      else if (ch === '{') { depth++; }
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    const candidate = end > 0 ? cleaned.slice(start, end) : cleaned.slice(start);
    try {
      return JSON.parse(candidate);
    } catch (e) {
      try {
        return JSON.parse(cleaned.slice(start));
      } catch (e2) {
        return null;
      }
    }
  }

  /** 安全的 localStorage 读取 */
  function storageGet(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (e) {
      return fallback;
    }
  }

  /** 安全的 localStorage 写入 */
  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      /* 存储被禁用（隐私模式等）时静默失败 */
    }
  }

  // ============================================================
  // KernelSU 桥接：execRoot 私有封装
  // ============================================================

  /**
   * 通过 window.ksu.exec 以 root 执行命令。
   * KernelSU Manager 约定：exec(command, '{}', callbackName)，
   * 回调以全局函数形式挂到 window 上，签名 (errno, stdout, stderr)。
   */
  function execRoot(command, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const bridge = window.ksu;
      if (!bridge || typeof bridge.exec !== 'function') {
        reject(new Error('当前管理器不支持 root 命令执行'));
        return;
      }
      // 回调名唯一化，避免并发调用互相覆盖
      const cbName = 'plf110_tabs_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
      let settled = false;
      const cleanup = () => {
        try { delete window[cbName]; } catch (e) { /* 忽略 */ }
      };
      // 防护：桥接异常（从未回调 / 双回调）不能悬挂 Promise，
      // 否则 refreshStatus 的 busy 会永久卡住、状态页停在「正在读取」。
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('root 命令执行超时'));
      }, timeoutMs);
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        fn(value);
      };
      window[cbName] = (errno, stdout, stderr) => {
        if (Number(errno) !== 0) {
          settle(reject, new Error(stderr || ('命令退出码 ' + errno)));
        } else {
          settle(resolve, stdout || '');
        }
      };
      try {
        bridge.exec(command, '{}', cbName);
      } catch (error) {
        settle(reject, error);
      }
    });
  }

  // ============================================================
  // 判定横幅与四层列表的渲染辅助
  // ============================================================

  // 判定圆标注入内容：ok 对勾 / bad 感叹号 / wait 复用现有 spinner
  const VERDICT_MARKS = {
    ok: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    bad: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3.5 2.9 19.3h18.2L12 3.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 9.2v4.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1.15"/></svg>',
    wait: '<span class="spinner"></span>',
  };

  /** 设置判定横幅 tone 并同步圆标图标 */
  function setVerdictTone(tone) {
    const banner = document.getElementById('verdict-banner');
    if (!banner) return;
    const safe = VERDICT_MARKS[tone] ? tone : 'wait';
    banner.dataset.tone = safe;
    const mark = banner.querySelector('.verdict-mark');
    if (mark) mark.innerHTML = VERDICT_MARKS[safe];
  }

  // 四层行引用缓存：记录原始说明文本，避免轮询刷新时反复追加读数值
  const layerRefs = new Map();
  document.querySelectorAll('#layer-list .layer-row[data-layer]').forEach(row => {
    const span = row.querySelector('.layer-copy span');
    layerRefs.set(row.dataset.layer, {
      state: row.querySelector('.layer-state'),
      span: span,
      base: span ? span.textContent : '',
    });
  });

  /** 填充四层列表：ok → 就绪，其余 → 未过；部分行说明拼接读数值 */
  function fillLayers(layers, settings, kernel) {
    layerRefs.forEach((ref, name) => {
      const value = layers ? layers[name] : undefined;
      const ok = value === 'ok';
      if (ref.state) {
        ref.state.dataset.state = value === 'stock' ? 'wait' : ok ? 'ok' : 'bad';
        ref.state.textContent = value === 'stock' ? '未改写' : ok ? '就绪' : '未过';
      }
      if (!ref.span) return;
      if (name === 'settings') {
        // 设置行整段替换为实测读数
        const peak = settings && settings.peak ? settings.peak : '--';
        const user = settings && settings.user ? settings.user : '--';
        ref.span.textContent = 'peak ' + peak + ' · user ' + user;
      } else if (name === 'kernel') {
        // 内核行在原始说明尾部追加模式表读数
        const modes = kernel && kernel.modes !== undefined && kernel.modes !== null && kernel.modes !== '' ? kernel.modes : '--';
        ref.span.textContent = ref.base + ' · modes=' + modes;
      }
      // xml 行按规格不追加 layers.xml_ceiling，framework 行保持原样
    });
  }

  // ============================================================
  // 状态读取：action.sh --json → 填充状态页 / 设备区 / 关于页
  // ============================================================

  let busy = false;       // 防重入：桥接调用进行中忽略新请求
  let lastReadAt = 0;     // 上次成功读取的时间戳（保鲜期判断）

  async function refreshStatus(force) {
    if (busy) return;
    if (!force && Date.now() - lastReadAt < FRESH_MS) return;
    busy = true;
    // 进入读取态：横幅回 wait，避免旧结论残留
    setVerdictTone('wait');
    setText('verdict-text', '正在读取内核状态');
    try {
      const command = 'sh ' + shellQuote(ACTION_SH) + ' --json';
      const raw = await execRoot(command);
      const data = jsonFromCommand(raw);
      if (!data || typeof data !== 'object') throw new Error('返回内容不是 JSON');

      const k = data.kernel || {};
      const b = data.brightness || {};
      const s = data.settings || {};
      const o = data.oem || {};

      // ---- 内核链路 ----
      setText('tele-installed', k.installed);
      setText('tele-captured', k.captured);
      setText('tele-rate', k.data_rate);
      setText('tele-modes', (k.modes === undefined || k.modes === '') ? '--' : k.modes + '/' + k.mtk_modes);
      setText('tele-enum', k.enum_hook);
      setText('tele-fixes', k.enum_fixes);
      setText('tele-ofp', k.ofp_hooks);
      setText('tele-ofp-fixes', k.ofp_fixes);
      setText('tele-validation', k.validation_failures);

      // ---- 亮度链路 ----
      setText('tele-br-enabled', b.enabled);
      setText('tele-br-live', b.live);
      setText('tele-br-fixed', b.live_fixed);
      setText('tele-req', b.request);
      setText('tele-tgt', b.target);
      setText('tele-br-curve', Number(b.curve) === 0 ? '关' : '开');

      // ---- 四层判定 ----
      fillLayers(data.layers, s, k);

      // ---- 判定横幅 ----
      // action.sh --json 的 layers 键为 xml_ceiling/settings/kernel/framework
      const layerValues = data.layers || {};
      const allOk = ['xml_ceiling', 'settings', 'kernel', 'framework']
        .every(name => layerValues[name] === 'ok');
      const early = data.profile === 'early200';
      const enumerated = layerValues.kernel === 'ok' && layerValues.framework === 'ok';
      if (early) {
        const render = data.render || {};
        const hz = v => Number(v) > 0 ? String(Math.round(Number(v) * 100) / 100) : '—';
        const ready = ['default', 'peak', 'vote'].every(key => hz(render[key]) === '144');
        setVerdictTone(enumerated && ready ? 'ok' : 'bad');
        setText('verdict-text', enumerated ? `当前 ${hz(render.active_hz)} Hz · 默认上限 ${hz(render.vote)} FPS` : '未检测到内屏 144 Hz');
        setText('verdict-sub', '内屏档位：' + (data.internal_rates ? data.internal_rates.split(/\s+/).map(hz).join(' / ') : '未读到') + ' · ' + data.verdict);
      } else if (allOk && data.profile === 'legacy') {
        setVerdictTone('ok');
        setText('verdict-text', '四层全部就绪');
        setText('verdict-sub', data.verdict);
      } else {
        setVerdictTone('bad');
        setText('verdict-text', '链路未完全就绪');
        setText('verdict-sub', data.verdict);
      }

      // ---- 设备区（状态页 + 关于页，均有重复 id，统一 setTextAll）----
      const device = data.device || {};
      const deviceName = device.model && device.model !== 'unknown' ? device.model : device.device;
      setTextAll('#about-device', deviceName || 'PLF110');
      setTextAll('#about-coloros', device.coloros);
      setTextAll('#about-android', device.android);
      setTextAll('#about-build-id', device.build);
      setText('tele-peak', s.peak);
      setText('tele-menu', o.settings_menu);
      // ---- 关于页 · 设备与环境卡片 ----
      setText('about-model', deviceName || 'PLF110');
      setText('about-peak', s.peak);
      setText('about-menu', o.settings_menu);

      // ---- 关于页 ----
      const mod = data.module || {};
      setText('about-build', mod.version);
      setText('about-id', mod.id);
      setText('about-author', mod.author);

      // ---- 底部说明 ----
      setText('status-note', data.verdict || '读取完成');

      // 最新 JSON 存给其他脚本取用（app.js / brightness.js 需要时自行读取）
      window.PlfStatusData = data;

      lastReadAt = Date.now();
    } catch (error) {
      // 读取失败：横幅置红并写明原因
      const reason = error && error.message ? error.message : String(error);
      setVerdictTone('bad');
      setText('verdict-text', '读取失败');
      setText('verdict-sub', reason);
      setText('status-note', '读取失败：' + reason);
    } finally {
      busy = false;
    }
  }

  // ============================================================
  // 状态页轮询：仅状态页可见时启动，离开即停
  // ============================================================

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (current !== 'status') return; // 双保险：非状态页不请求
      if (document.hidden) return;      // 防护：WebView 后台化时不打 root 调用
      refreshStatus();
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  // ============================================================
  // 页面切换
  // ============================================================

  /** 切换到指定页面：同步底栏与面板激活态，按页触发刷新钩子 */
  function select(name) {
    if (!panes[name]) return;
    const leaving = current;
    current = name;

    // 底栏激活态（PlfDock 存在时由其同步 pill 位置，此处兜底维护类）
    items.forEach(item => {
      const active = item.dataset.pane === name;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    // 面板可见性
    for (const [key, pane] of Object.entries(panes)) {
      if (pane) pane.classList.toggle('active', key === name);
    }

    // 通知 PlfDock 同步 pill / active 类（缺失时上面的类切换已兜底）
    if (controller) {
      try { controller.setActive(name); } catch (e) { /* 控制器异常不影响切页 */ }
    }

    // 立即回顶：不做平滑滚动，避免与后续 shell 调用竞争
    window.scrollTo(0, 0);

    // 按页触发：
    //   apps     —— 无特殊刷新（app.js 自行初始化）
    //   brightness —— 交给 brightness.js 的 refresh 钩子
    //   status   —— 立即强制读取并启动 5s 轮询
    //   about    —— 静态字段已由 refreshStatus 预热填充
    if (name === 'brightness') {
      try {
        if (window.PlfBrightness && typeof window.PlfBrightness.refresh === 'function') {
          window.PlfBrightness.refresh();
        }
      } catch (e) { /* 亮度模块异常不影响切页 */ }
    }
    if (leaving === 'status' && name !== 'status') stopPolling();
    if (name === 'status') {
      refreshStatus(true);
      startPolling();
    }
  }

  // ============================================================
  // 底栏接入：优先 PlfDock 控制器，缺失时点击兜底
  // ============================================================

  try {
    if (window.PlfDock && typeof window.PlfDock.attach === 'function') {
      controller = window.PlfDock.attach({
        getActive: () => current,
        onSelect: select,
        // 擦选预览只移动 pill，不切页；松手后由 onSelect 真正切换
        onPreview: () => {},
      });
    }
  } catch (e) {
    controller = null;
  }

  if (!controller) {
    // 老环境兜底：直接绑点击；active 类由 select() 手动维护
    items.forEach(item => {
      item.addEventListener('click', () => select(item.dataset.pane));
    });
  }

  // ============================================================
  // 主题：设计语言（data-theme-id）与深浅色（data-theme）
  // ============================================================

  const themeChips = [...document.querySelectorAll('#theme-picker .theme-chip')];
  const themeOptions = [...document.querySelectorAll('#theme-switch .md-seg-opt')];

  /** 应用设计语言主题 id */
  function applyThemeId(id) {
    const root = document.documentElement;
    if (id) {
      root.setAttribute('data-theme-id', id);
    } else {
      root.removeAttribute('data-theme-id');
    }
    themeChips.forEach(chip => {
      const active = chip.dataset.themeId === id;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  /** 应用深浅色模式：light/dark 设 data-theme，auto 移除跟随系统 */
  function applyThemeMode(mode) {
    const root = document.documentElement;
    if (mode === 'light' || mode === 'dark') {
      root.setAttribute('data-theme', mode);
    } else {
      root.removeAttribute('data-theme');
    }
    themeOptions.forEach(option => {
      const active = option.dataset.themeMode === mode;
      option.classList.toggle('active', active);
      option.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  // 初始化立即应用（脚本位于 body 末尾 defer，可接受一帧闪烁）
  applyThemeId(storageGet(THEME_ID_KEY, DEFAULT_THEME_ID));
  applyThemeMode(storageGet(THEME_KEY, DEFAULT_THEME_MODE));

  themeChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const id = chip.dataset.themeId;
      if (!id) return;
      applyThemeId(id);
      storageSet(THEME_ID_KEY, id);
    });
  });

  themeOptions.forEach(option => {
    option.addEventListener('click', () => {
      const mode = option.dataset.themeMode || DEFAULT_THEME_MODE;
      applyThemeMode(mode);
      storageSet(THEME_KEY, mode);
    });
  });

  // 底栏长按/擦选触感开关：只影响 scrub-dock 的两处振动，不承诺全局触感。
  const hapticRow = document.getElementById('haptic-row');
  const hapticToggle = document.getElementById('haptic-toggle');
  let hapticEnabled = storageGet(HAPTIC_KEY, '1') !== '0';
  const applyHaptic = enabled => {
    hapticEnabled = !!enabled;
    if (hapticToggle) {
      hapticToggle.setAttribute('aria-checked', hapticEnabled ? 'true' : 'false');
    }
    if (window.PlfDock && typeof window.PlfDock.setHaptic === 'function') {
      window.PlfDock.setHaptic(hapticEnabled);
    }
    storageSet(HAPTIC_KEY, hapticEnabled ? '1' : '0');
  };
  if (hapticToggle) {
    if (hapticRow && (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function')) {
      hapticRow.hidden = true;
    } else {
      hapticToggle.addEventListener('click', () => applyHaptic(!hapticEnabled));
      applyHaptic(hapticEnabled);
    }
  }

  // ============================================================
  // 初始化：定位首个条目 + 预热状态数据 + 导出
  // ============================================================

  // pill 初始位置：交给 PlfDock，或手动置第一个条目为 active
  if (controller) {
    try { controller.setActive('apps'); } catch (e) { /* 忽略 */ }
  } else {
    items.forEach((item, i) => {
      const active = i === 0;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  // 双帧后预热一次：状态页与关于页字段在用户翻页前就已填好
  requestAnimationFrame(() => requestAnimationFrame(() => {
    refreshStatus();
  }));

  // 防护：回到前台且正停留在状态页时立刻强制刷新一次，
  // 覆盖后台期间被跳过轮询造成的读数陈旧。
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && current === 'status') refreshStatus(true);
  });

  // 对外导出（保留旧接口兼容；app.js 不需要，但其他脚本可能引用）
  window.PlfTabs = { select, refreshStatus };
})();
