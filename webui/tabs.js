// tabs.js —— 页面调度 + 状态轮询 + 外观持久化（PLF110 Display Overclock WebUI）
//
// 职责：
//   1. 五页（apps / brightness / reload / status / about）切换：底栏 .dock-item 与 .tab-pane
//      的 active / aria-selected 同步，按页触发各自的刷新钩子；
//   2. 优先把底栏交互交给 window.PlfDock（scrub-dock.js 的擦选控制器），
//      缺失时（老环境）退化为直接绑定 .dock-item 点击；
//   3. 通过 KernelSU 桥接（window.ksu.exec + 全局回调）调用模块根目录的
//      action.sh --json，解析后填充状态页遥测、四层判定、判定横幅、
//      设备区与关于页字段，并每 5s 轮询（仅状态页可见时）；
//   4. 外观：五套设计语言、深浅色、强调色、底栏样式和触感设置；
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
  const APPEARANCE_KEY = 'plf110-appearance'; // 强调色与底栏外观
  const DEFAULT_THEME_ID = 'md4';
  const DEFAULT_THEME_MODE = 'auto';
  const DEFAULT_TABBAR_STYLE = 'floating';
  const TABBAR_LABELS = { docked: '贴底', floating: '悬浮', glass: '液态玻璃', miuix: 'MiuiX OS4' };
  const ACCENT_SWATCHES = [
    { color: '', label: '主题默认' },
    { color: '#0066ff', label: '海蓝' },
    { color: '#00897b', label: '青绿' },
    { color: '#43a047', label: '草绿' },
    { color: '#8e24aa', label: '紫罗兰' },
    { color: '#e53935', label: '珊瑚红' },
    { color: '#fb8c00', label: '琥珀橙' },
  ];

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
  let closeAppearanceMenu = () => {};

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
      const early = data.profile === 'early';
      const enumerated = layerValues.kernel === 'ok' && layerValues.framework === 'ok';
      if (early) {
        const render = data.render || {};
        const hz = v => Number(v) > 0 ? String(Math.round(Number(v) * 100) / 100) : '—';
        const ready = ['default', 'peak', 'vote'].every(key => hz(render[key]) === '144');
        setVerdictTone(enumerated ? 'ok' : 'bad');
        setText('verdict-text', enumerated ? `当前 ${hz(render.active_hz)} Hz · 默认上限 ${hz(render.vote)} FPS` : '未检测到内屏 144 Hz');
        const appPolicy = data.readonly === '0' ? '应用刷新率配置可编辑，保存后重启生效' : '应用刷新率配置当前只读';
        const defaultHint = ready ? '' : '；默认渲染上限尚未确认 144';
        setText('verdict-sub', '内屏档位：' + (data.internal_rates ? data.internal_rates.split(/\s+/).map(hz).join(' / ') : '未读到') + ` · ${appPolicy} · ${data.verdict}${defaultHint}`);
      } else if (allOk) {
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
    closeAppearanceMenu();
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

  const root = document.documentElement;
  const themeChips = [...document.querySelectorAll('#theme-picker [data-theme-id]')];
  const themeOptions = [...document.querySelectorAll('#theme-switch [data-theme-mode]')];
  const systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  const swatches = document.getElementById('swatches');
  const wallpaperInput = document.getElementById('wallpaperInput');
  const wallpaperPick = document.getElementById('wallpaperPick');
  const accentStatus = document.getElementById('accentStatus');
  const tabbarValue = document.getElementById('tabbarValue');
  const tabbarMenu = document.getElementById('tabbarMenu');
  const tabbarItems = tabbarMenu ? [...tabbarMenu.querySelectorAll('[data-tabbar]')] : [];
  const isTabbar = value => Object.prototype.hasOwnProperty.call(TABBAR_LABELS, value);
  const isColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);
  let themeMode = DEFAULT_THEME_MODE;
  let saved = {};
  try { saved = JSON.parse(storageGet(APPEARANCE_KEY, '{}')) || {}; } catch (_) {}
  const appearance = {
    accent: isColor(saved.accent) ? saved.accent : '',
    tabbar: isTabbar(saved.tabbar) ? saved.tabbar : DEFAULT_TABBAR_STYLE,
  };
  const saveAppearance = () => storageSet(APPEARANCE_KEY, JSON.stringify(appearance));

  function applyAccent() {
    const preset = ACCENT_SWATCHES.find(swatch => swatch.color === appearance.accent);
    setText('wallpaperTag', preset ? preset.label : `图片 · ${appearance.accent}`);
    if (swatches) swatches.querySelectorAll('button').forEach(button => {
      const active = button.dataset.color === appearance.accent;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    if (!appearance.accent) {
      delete root.dataset.customAccent;
      for (const property of ['--user-accent', '--accent', '--accent-2', '--accent-contrast', '--accent-soft', '--nav-text-active', '--nav-pill-bg', '--nav-halo', '--wall-a']) {
        root.style.removeProperty(property);
      }
      return;
    }
    const rgb = appearance.accent.slice(1).match(/.{2}/g).map(part => parseInt(part, 16));
    const blend = (target, amount) => '#' + rgb.map((value, index) => Math.round(value * amount + parseInt(target.slice(1 + index * 2, 3 + index * 2), 16) * (1 - amount)).toString(16).padStart(2, '0')).join('');
    const dark = root.dataset.theme === 'dark';
    const accent = dark ? blend('#ffffff', 0.32) : blend('#101020', 0.30);
    const accent2 = dark ? blend('#edeaff', 0.25) : blend('#111630', 0.30);
    const soft = dark ? blend('#272733', 0.16) : blend('#ffffff', 0.15);
    const halo = rgb.map(value => Math.round(value * 0.5).toString(16).padStart(2, '0')).join('');
    root.style.setProperty('--user-accent', appearance.accent);
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-2', accent2);
    root.style.setProperty('--accent-contrast', dark ? '#161622' : '#ffffff');
    root.style.setProperty('--accent-soft', soft);
    root.style.setProperty('--nav-text-active', accent);
    root.style.setProperty('--nav-pill-bg', soft);
    root.style.setProperty('--nav-halo', `#${halo}80`);
    root.style.setProperty('--wall-a', appearance.accent);
    root.dataset.customAccent = '';
  }

  /** 应用设计语言主题 id */
  function applyThemeId(id) {
    const selected = themeChips.find(chip => chip.dataset.themeId === id);
    root.dataset.themeId = selected ? id : DEFAULT_THEME_ID;
    setText('styleTag', (selected || themeChips[0])?.querySelector('.tile-title span')?.textContent);
    themeChips.forEach(chip => {
      const active = chip.dataset.themeId === root.dataset.themeId;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }

  /** 保留 auto 设置值，data-theme 写入当前实际深浅供所有视觉组件共用。 */
  function applyThemeMode(mode) {
    themeMode = mode === 'light' || mode === 'dark' ? mode : DEFAULT_THEME_MODE;
    root.dataset.theme = themeMode === 'auto' ? (systemDark?.matches ? 'dark' : 'light') : themeMode;
    applyAccent();
    themeOptions.forEach(option => {
      const active = option.dataset.themeMode === themeMode;
      option.classList.toggle('on', active);
      option.setAttribute('aria-pressed', String(active));
    });
  }

  // 初始化立即应用（脚本位于 body 末尾 defer，可接受一帧闪烁）
  applyThemeId(storageGet(THEME_ID_KEY, DEFAULT_THEME_ID));
  applyThemeMode(storageGet(THEME_KEY, DEFAULT_THEME_MODE));
  const onSystemTheme = () => { if (themeMode === 'auto') applyThemeMode(themeMode); };
  if (systemDark?.addEventListener) systemDark.addEventListener('change', onSystemTheme);
  else if (systemDark?.addListener) systemDark.addListener(onSystemTheme);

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

  function reportAccent(message, tone = '') {
    if (!accentStatus) return;
    accentStatus.dataset.tone = tone;
    accentStatus.hidden = !message;
    accentStatus.textContent = message;
  }

  if (swatches) ACCENT_SWATCHES.forEach(({ color, label }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.dataset.color = color;
    if (color) button.style.background = color;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.addEventListener('click', () => {
      appearance.accent = color;
      applyAccent();
      saveAppearance();
      reportAccent('');
    });
    swatches.appendChild(button);
  });
  applyAccent();

  // 只处理用户选择的文件，不读系统壁纸、不走 root 桥接，也不保存图片。
  let samplingImage = false;
  if (wallpaperInput && wallpaperPick) {
    wallpaperPick.addEventListener('click', () => { if (!samplingImage) wallpaperInput.click(); });
    wallpaperInput.addEventListener('change', async () => {
      const file = wallpaperInput.files[0];
      wallpaperInput.value = '';
      if (!file || samplingImage) return;
      if (file.size > 20 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
        reportAccent('请选择 20 MB 以内的 PNG、JPEG 或 WebP 图片。', 'error');
        return;
      }
      samplingImage = true;
      const accentBefore = appearance.accent;
      wallpaperPick.setAttribute('aria-busy', 'true');
      reportAccent('正在从图片取色…');
      let url;
      try {
        url = URL.createObjectURL(file);
        const image = new Image();
        image.src = url;
        await image.decode();
        if (image.naturalWidth * image.naturalHeight > 32000000) throw new Error('image too large');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, 32, 32);
        const pixels = context.getImageData(0, 0, 32, 32).data;
        const channels = [0, 0, 0];
        let weight = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const alpha = pixels[i + 3] / 255;
          const chroma = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
          const w = alpha * (1 + chroma / 32);
          channels.forEach((_, channel) => { channels[channel] += pixels[i + channel] * w; });
          weight += w;
        }
        if (!weight) throw new Error('empty image');
        if (appearance.accent !== accentBefore) {
          reportAccent('颜色已发生变化，本次取色已取消。');
          return;
        }
        appearance.accent = '#' + channels.map(sum => Math.round(sum / weight).toString(16).padStart(2, '0')).join('');
        applyAccent();
        saveAppearance();
        reportAccent('已应用从图片提取的颜色。', 'success');
      } catch (_) {
        reportAccent('无法从这张图片取色，当前颜色未更改。', 'error');
      } finally {
        if (url) URL.revokeObjectURL(url);
        samplingImage = false;
        wallpaperPick.removeAttribute('aria-busy');
      }
    });
  }

  function applyTabbar() {
    root.dataset.tabbarStyle = appearance.tabbar;
    setText('tabbarValue', TABBAR_LABELS[appearance.tabbar]);
    tabbarItems.forEach(item => {
      const active = item.dataset.tabbar === appearance.tabbar;
      item.classList.toggle('selected', active);
      item.setAttribute('aria-checked', String(active));
    });
    if (controller) controller.setActive(current);
  }
  applyTabbar();

  if (tabbarValue && tabbarMenu && tabbarItems.length) {
    // 玻璃卡片的 backdrop-filter 会改变 fixed 后代的定位基准。
    document.body.appendChild(tabbarMenu);
    let menuOpenedAt = 0;
    function closeMenu(restoreFocus = false) {
      if (tabbarMenu.hidden) return;
      tabbarMenu.hidden = true;
      tabbarValue.setAttribute('aria-expanded', 'false');
      if (restoreFocus) tabbarValue.focus();
    }
    closeAppearanceMenu = closeMenu;
    function openMenu() {
      const trigger = tabbarValue.getBoundingClientRect();
      const limit = Math.min(window.innerHeight, navbar.getBoundingClientRect().top);
      const above = trigger.top - 16;
      const below = limit - trigger.bottom - 16;
      tabbarMenu.hidden = false;
      menuOpenedAt = Date.now();
      tabbarValue.setAttribute('aria-expanded', 'true');
      const up = below < tabbarMenu.offsetHeight && above > below;
      tabbarMenu.style.maxHeight = `${Math.max(44, up ? above : below)}px`;
      tabbarMenu.style.top = `${Math.max(8, up ? trigger.top - tabbarMenu.offsetHeight - 8 : trigger.bottom + 8)}px`;
      tabbarMenu.style.left = `${Math.max(8, Math.min(trigger.right - tabbarMenu.offsetWidth, window.innerWidth - tabbarMenu.offsetWidth - 8))}px`;
      (tabbarItems.find(item => item.dataset.tabbar === appearance.tabbar) || tabbarItems[0]).focus({ preventScroll: true });
    }
    tabbarValue.addEventListener('click', () => { if (tabbarMenu.hidden) openMenu(); else closeMenu(); });
    tabbarValue.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openMenu();
    });
    tabbarItems.forEach(item => {
      item.tabIndex = -1;
      item.addEventListener('click', () => {
        appearance.tabbar = item.dataset.tabbar;
        applyTabbar();
        saveAppearance();
        closeMenu(true);
      });
    });
    tabbarMenu.addEventListener('keydown', event => {
      const index = tabbarItems.indexOf(document.activeElement);
      const count = tabbarItems.length;
      if (event.key === 'Escape' || event.key === 'Tab') {
        closeMenu(true);
        if (event.key === 'Escape') event.preventDefault();
        return;
      }
      let next;
      switch (event.key) {
        case 'ArrowDown': next = (index + 1) % count; break;
        case 'ArrowUp': next = (index + count - 1) % count; break;
        case 'Home': next = 0; break;
        case 'End': next = count - 1; break;
        default: return;
      }
      event.preventDefault();
      tabbarItems[next].focus();
    });
    document.addEventListener('click', event => {
      if (!tabbarValue.contains(event.target) && !tabbarMenu.contains(event.target)) closeMenu();
    });
    // 聚焦按钮可能触发一帧滚动；避免菜单刚展开就被这次滚动关闭。
    window.addEventListener('scroll', () => { if (Date.now() - menuOpenedAt > 150) closeMenu(); });
    window.addEventListener('resize', () => closeMenu());
  }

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
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
      hapticToggle.disabled = true;
      hapticToggle.setAttribute('aria-checked', 'false');
      const hint = hapticRow?.querySelector('.switch-copy span');
      if (hint) hint.textContent = '当前管理器不支持振动。';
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
