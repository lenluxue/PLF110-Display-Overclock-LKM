// Bottom navigation: moves the pill and swaps panes. The status pane pulls
// live numbers from action.sh --json through the same KernelSU bridge app.js uses.
(() => {
  const navbar = document.getElementById('navbar');
  const pill = document.getElementById('nav-pill');
  if (!navbar || !pill) return;

  const items = [...navbar.querySelectorAll('.md-nav-item')];
  const panes = {
    apps: document.getElementById('pane-apps'),
    status: document.getElementById('pane-status'),
    about: document.getElementById('pane-about'),
  };

  function placePill(index) {
    pill.style.transform = `translateX(${index * 100}%)`;
  }

  function select(name) {
    const index = items.findIndex(item => item.dataset.pane === name);
    if (index < 0) return;
    items.forEach((item, i) => {
      const active = i === index;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    for (const [key, pane] of Object.entries(panes)) {
      if (pane) pane.classList.toggle('active', key === name);
    }
    placePill(index);
    // Instant, not smooth: smooth scrolling competes with the shell call below.
    window.scrollTo(0, 0);
    if (name === 'status' || name === 'about') {
      // Paint the pane first, then read the kernel state on the next frame.
      requestAnimationFrame(() => requestAnimationFrame(refreshStatus));
    }
  }

  items.forEach((item, i) => {
    item.addEventListener('click', () => select(item.dataset.pane));
    item.addEventListener('pointerenter', () => {
      if (window.matchMedia('(hover: hover)').matches) placePill(i);
    });
  });
  navbar.addEventListener('pointerleave', () => {
    const active = items.findIndex(item => item.classList.contains('active'));
    placePill(active < 0 ? 0 : active);
  });

  const setText = (id, value) => {
    const node = document.getElementById(id);
    if (node) node.textContent = value ?? '--';
  };

  function jsonFromCommand(raw) {
    const start = raw.indexOf('{');
    return start < 0 ? null : JSON.parse(raw.slice(start));
  }

  let busy = false;
  let lastReadAt = 0;
  const FRESH_MS = 8000;
  async function refreshStatus(force) {
    if (busy) return;
    if (!force && Date.now() - lastReadAt < FRESH_MS) return;
    const bridge = window.ksu;
    if (!bridge || typeof bridge.exec !== 'function') {
      setText('status-note', '当前管理器不支持读取状态');
      return;
    }
    busy = true;
    setText('status-note', '正在读取内核状态…');
    try {
      const command = "sh /data/adb/modules/plf110_display_oc/action.sh --json";
      const raw = await new Promise((resolve, reject) => {
        const cb = `plf110_status_${Date.now()}`;
        window[cb] = (errno, stdout, stderr) => {
          delete window[cb];
          if (Number(errno) !== 0) return reject(new Error(stderr || 'exit ' + errno));
          resolve(stdout || '');
        };
        bridge.exec(command, '{}', cb);
      });
      const data = jsonFromCommand(raw);
      if (!data) throw new Error('返回内容不是 JSON');
      const k = data.kernel || {}, b = data.brightness || {}, s = data.settings || {};
      setText('tele-rate', k.data_rate ? `${k.data_rate}` : '--');
      setText('tele-modes', k.modes ? `${k.modes}/${k.mtk_modes}` : '--');
      setText('tele-enum', k.enum_hook ?? '--');
      setText('tele-fixes', k.enum_fixes ?? '--');
      setText('tele-req', b.request ?? '--');
      setText('tele-tgt', b.target ?? '--');
      setText('status-note', data.verdict || '读取完成');
      if (data.module && data.module.version) {
        setText('about-build', data.module.version);
      }
      if (data.module && data.module.id) setText('about-id', data.module.id);
      if (data.module && data.module.author && data.module.author !== 'unknown') {
        setText('about-author', data.module.author);
      }
      if (data.device) {
        const model = data.device.model && data.device.model !== 'unknown' ? data.device.model : '';
        setText('about-device', model || data.device.device || 'PLF110');
      }
      lastReadAt = Date.now();
    } catch (error) {
      setText('status-note', '读取失败：' + (error && error.message ? error.message : error));
    } finally {
      busy = false;
    }
  }

  placePill(0);

  // Fill the status and about fields once on load, so neither pane depends on
  // the user having visited the other first.
  requestAnimationFrame(() => requestAnimationFrame(refreshStatus));

  // Theme: auto follows the system, light/dark pin an override. The choice
  // survives reloads through localStorage.
  const THEME_KEY = 'plf110-theme';
  const themeSwitch = document.getElementById('theme-switch');
  const themeOptions = themeSwitch ? [...themeSwitch.querySelectorAll('.md-seg-opt')] : [];

  function applyTheme(mode) {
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

  function savedTheme() {
    try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch (e) { return 'auto'; }
  }

  applyTheme(savedTheme());
  themeOptions.forEach(option => {
    option.addEventListener('click', () => {
      const mode = option.dataset.themeMode || 'auto';
      applyTheme(mode);
      try { localStorage.setItem(THEME_KEY, mode); } catch (e) { /* storage disabled */ }
    });
  });
})();
