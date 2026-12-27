(() => {
  const RATE_OPTIONS = [
    { value: 'auto', label: '自动' },
    { value: '60', label: '60 Hz' },
    { value: '90', label: '90 Hz' },
    { value: '120', label: '120 Hz' },
    { value: '144', label: '144 Hz' },
  ];
  const VALUE_TO_LABEL = Object.fromEntries(RATE_OPTIONS.map(option => [option.value, option.label]));
  const API_PATH = '/data/adb/modules/plf110_display_oc/webroot/api.sh';

  const state = {
    apps: [],
    policies: new Map(),
    policyData: PlfPolicies.parse(''),
    backupAvailable: false,
    filter: 'all',
    query: '',
    activeApp: null,
    selectedRate: null,
    toastTimer: null,
    sheetCloseTimer: null,
    reloading: false,
    appRows: [],
    rowsDirty: true,
    emptyState: null,
    filterGesture: null,
    refreshSpinning: false,
    restoreCloseTimer: null,
    overlayNavigation: null,
    readonly: true,
    hotReloadKo: false,
    koReloadReady: false,
    koReloading: false,
    koReloadFailed: false,
    coloros: '',
  };

  const elements = {
    appList: document.getElementById('app-list'),
    appCount: document.getElementById('app-count'),
    configuredCount: document.getElementById('configured-count'),
    connectionStatus: document.getElementById('connection-status'),
    statusLight: document.getElementById('status-light'),
    search: document.getElementById('search-input'),
    filterTabsContainer: document.querySelector('.filter-tabs'),
    filterTabs: [...document.querySelectorAll('.filter-tab')],
    refreshButton: document.getElementById('refresh-button'),
    reloadKoHint: document.getElementById('reload-ko-hint'),
    reloadKoUnavailable: document.getElementById('reload-ko-unavailable'),
    reloadKoSelect: document.getElementById('reload-ko-select'),
    reloadKoAction: document.getElementById('reload-ko-action'),
    reloadKoFile: document.getElementById('reload-ko-file'),
    reloadKoDialog: document.getElementById('reload-ko-dialog'),
    reloadKoCancel: document.getElementById('reload-ko-cancel'),
    reloadKoConfirm: document.getElementById('reload-ko-confirm'),
    restoreButton: document.getElementById('restore-button'),
    sheetBackdrop: document.getElementById('sheet-backdrop'),
    sheetIcon: document.getElementById('sheet-icon'),
    sheetTitle: document.getElementById('sheet-title'),
    sheetPackage: document.getElementById('sheet-package'),
    sheetPolicyHint: document.getElementById('sheet-policy-hint'),
    rateOptions: document.getElementById('rate-options'),
    saveButton: document.getElementById('save-button'),
    reloadHint: document.getElementById('reload-hint'),
    readonlyBanner: document.getElementById('readonly-banner'),
    toast: document.getElementById('toast'),
    restoreDialog: document.getElementById('restore-dialog'),
  };

  const fallbackIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="3.8" width="14" height="16.4" rx="3.2" stroke="currentColor" stroke-width="1.6"/><path d="M9 7.5h6M9 11h6m-6 3.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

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
      // 回调名唯一性：Date.now()+随机串已足够，另加计数器绝对防撞。
      const callbackName = `plf110_exec_${Date.now()}_${++execSeq}_${Math.random().toString(36).slice(2)}`;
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
    return execRoot(command, args[0] === 'reload-ko' ? 90000 : 30000);
  }

  function setConnection(text, status) {
    elements.connectionStatus.textContent = text;
    elements.statusLight.classList.toggle('is-ready', status === 'ready');
    elements.statusLight.classList.toggle('is-error', status === 'error');
  }

  function parseConfig(output, apps) {
    state.policyData = PlfPolicies.parse(output, apps.map(app => app.packageName));
    state.policies = state.policyData.overrides;
    state.backupAvailable = state.policyData.backupAvailable;
    elements.restoreButton.hidden = state.readonly || !state.backupAvailable;
    return state.policyData.managed;
  }

  function parsePackageList(raw) {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('应用列表格式不正确');
    return value.map(item => typeof item === 'string' ? item : item.packageName).filter(Boolean);
  }

  function loadPackages() {
    // 兼容：主线上 ksu.listPackages/getPackagesInfo 挂在 window.ksu；
    // 部分管理器变体（KSU-Next 等）挂在 window.pm（appkeep 已验证同款兼容）。
    const pm = window.ksu?.listPackages && window.ksu?.getPackagesInfo ? window.ksu
      : (window.pm?.listPackages && window.pm?.getPackagesInfo ? window.pm : null);
    if (!pm) {
      throw new Error('当前管理器不支持读取应用信息，请更新 KernelSU Manager');
    }
    const names = parsePackageList(pm.listPackages('user'));
    let infos = [];
    try {
      infos = JSON.parse(pm.getPackagesInfo(JSON.stringify(names)));
    } catch (_) {
      // 防护：变体管理器可能返回非 JSON（错误串/未实现），降级为无信息列表
      infos = [];
    }
    const byName = new Map();
    if (Array.isArray(infos)) {
      for (const info of infos) {
        if (!info?.packageName || info.error) continue;
        const previous = byName.get(info.packageName);
        if (!previous || Number(info.userId || 0) === 0) byName.set(info.packageName, info);
      }
    }
    return names.map(packageName => {
      const info = byName.get(packageName) || {};
      return {
        packageName,
        label: info.appLabel || packageName,
        versionName: info.versionName || '',
      };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { sensitivity: 'base' }));
  }

  function activeRate(packageName) {
    return PlfPolicies.describe(state.policyData, packageName).rate;
  }

  function rateLabel(rate) {
    if (rate.startsWith('custom:')) return `模式 ${rate.slice(7)}`;
    return VALUE_TO_LABEL[rate] || '自动';
  }

  // Every icon costs a cross-process decode through the KernelSU bridge. With
  // hundreds of rows that dominates scrolling, so only fetch icons for rows
  // that are actually near the viewport.
  const iconObserver = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target;
          iconObserver.unobserve(img);
          const pending = img.dataset.iconSrc;
          if (pending) {
            delete img.dataset.iconSrc;
            img.src = pending;
          }
        }
      }, { rootMargin: '300px 0px' })
    : null;

  function iconNode(packageName, className) {
    const wrapper = document.createElement('span');
    wrapper.className = className;
    wrapper.innerHTML = fallbackIcon;
    const image = document.createElement('img');
    image.alt = '';
    // KernelSU WebView 对 loading=lazy 的 ksu://icon/ 图片不派发 load 事件，
    // 图标会永远空白。去掉 lazy，靠 IntersectionObserver 控制实际加载时机；
    // 失败/超时都回退为占位图标。
    image.decoding = 'async';
    image.addEventListener('load', () => { wrapper.classList.add('has-image'); }, { once: true });
    image.addEventListener('error', () => { image.remove(); }, { once: true });
    wrapper.append(image);
    const src = `ksu://icon/${encodeURIComponent(packageName)}`;
    if (iconObserver) {
      image.dataset.iconSrc = src;
      iconObserver.observe(image);
    } else {
      image.src = src;
    }
    return wrapper;
  }

  function makeRow(app) {
    const row = document.createElement('button');
    row.className = 'app-row';
    row.type = 'button';
    const policy = PlfPolicies.describe(state.policyData, app.packageName);
    row.setAttribute('aria-label', `${app.label}，${app.packageName}，${policy.label}，${policy.sceneLabel}`);
    row.append(iconNode(app.packageName, 'app-icon'));

    const copy = document.createElement('span');
    copy.className = 'app-copy';
    const name = document.createElement('span');
    name.className = 'app-name';
    name.textContent = app.label;
    const packageName = document.createElement('span');
    packageName.className = 'app-package';
    packageName.textContent = app.packageName;
    copy.append(name, packageName);
    if (policy.sceneLabel) {
      const hint = document.createElement('span');
      hint.className = 'app-policy';
      hint.textContent = policy.sceneLabel;
      copy.append(hint);
    }

    const rate = activeRate(app.packageName);
    const tag = document.createElement('span');
    const rateClass = rate === 'auto' ? 'is-system' : rate.startsWith('custom:') ? 'is-unknown' : `is-rate-${rate}`;
    tag.className = `rate-tag ${rateClass}`;
    const tagLabel = document.createElement('span');
    tagLabel.className = 'rate-tag-label';
    tagLabel.textContent = policy.label;
    tag.append(tagLabel);

    const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    chevron.setAttribute('viewBox', '0 0 24 24');
    chevron.setAttribute('fill', 'none');
    chevron.setAttribute('class', 'row-chevron');
    chevron.innerHTML = '<path d="m9 5 7 7-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    row.append(copy, tag, chevron);
    row.addEventListener('click', () => openSheet(app));
    return row;
  }

  function renderApps() {
    const query = state.query.trim().toLocaleLowerCase('zh-CN');
    const rebuild = state.rowsDirty;
    if (rebuild) {
      state.appRows = state.apps.map(app => ({
        app, node: makeRow(app),
        searchKey: `${app.label.toLocaleLowerCase('zh-CN')}\n${app.packageName.toLowerCase()}`,
      }));
      const empty = document.createElement('div');
      empty.className = 'list-placeholder is-empty';
      const title = document.createElement('strong');
      title.textContent = state.apps.length === 0 ? '没有可显示的应用' : '没有匹配的应用';
      const detail = document.createElement('span');
      detail.textContent = state.apps.length === 0 ? '应用列表为空或当前账号不可见' : '试试其他关键词';
      empty.append(title, detail);
      state.emptyState = empty;
      elements.appCount.textContent = String(state.apps.length);
      elements.configuredCount.textContent = String(state.apps.filter(app => state.policies.has(app.packageName)).length);
    }
    // Reuse rows and loaded icons. Filter/typing does not rebuild the entire DOM.
    const fragment = rebuild ? document.createDocumentFragment() : null;
    let visible = 0;
    for (const entry of state.appRows) {
      const show = (state.filter !== 'configured' || state.policies.has(entry.app.packageName)) &&
        (!query || entry.searchKey.includes(query));
      if (entry.node.hidden === show) entry.node.hidden = !show;
      entry.node.classList.toggle('is-first-visible', show && visible === 0);
      if (show) visible++;
      if (fragment) fragment.append(entry.node);
    }
    state.emptyState.hidden = visible !== 0;
    if (fragment) {
      fragment.append(state.emptyState);
      elements.appList.replaceChildren(fragment);
      state.rowsDirty = false;
    }
    elements.appList.setAttribute('aria-busy', 'false');
  }

  async function reload(showToast = false) {
    if (state.reloading) return;
    state.reloading = true;
    elements.appList.setAttribute('aria-busy', 'true');
    setConnection('正在读取配置', 'loading');
    try {
      const apps = loadPackages();
      const config = await runApi('list', ...apps.map(app => app.packageName));
      parseConfig(config, apps);
      state.apps = apps;
      state.rowsDirty = true;
      state.filterGesture?.cancel();
      renderApps();
      setConnection(state.policyData.backend === 'vendor' ? '配置已同步' : '配置已同步 · 默认值为文件参考', 'ready');
      if (showToast) showToastMessage('应用列表已更新');
    } catch (error) {
      state.rowsDirty = true;
      elements.appList.setAttribute('aria-busy', 'false');
      elements.appList.innerHTML = '';
      const placeholder = document.createElement('div');
      placeholder.className = 'list-placeholder is-empty';
      const title = document.createElement('strong');
      title.textContent = '无法读取应用刷新率';
      const detail = document.createElement('span');
      detail.textContent = error.message || '请确认模块已启用';
      placeholder.append(title, detail);
      elements.appList.append(placeholder);
      elements.appCount.textContent = '--';
      elements.configuredCount.textContent = '--';
      setConnection('连接失败', 'error');
      if (showToast) showToastMessage(error.message || '读取失败');
    } finally {
      state.reloading = false;
    }
  }

  function renderRateOptions() {
    elements.rateOptions.replaceChildren();
    for (const option of RATE_OPTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = option.value === 'auto' ? 'rate-option' : `rate-option is-rate-${option.value}`;
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', state.selectedRate === option.value ? 'true' : 'false');
      const label = document.createElement('span');
      label.className = 'rate-option-label';
      const policy = state.activeApp ? PlfPolicies.describe(state.policyData, state.activeApp.packageName) : null;
      // auto 的默认值不再塞进主文案（长文案在 5 列窄格里折成多行，
      // 按钮变成「雷霆大回车」）；改为独立小字副标签，主标签单行。
      label.textContent = option.label;
      const sub = document.createElement('span');
      sub.className = 'rate-option-sub';
      sub.textContent = option.value === 'auto' && policy ? policy.defaultLabel : '';
      if (option.value !== 'auto') sub.hidden = true;
      const indicator = document.createElement('span');
      indicator.className = 'radio-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      button.append(label, sub, indicator);
      button.addEventListener('click', () => {
        state.selectedRate = option.value;
        renderRateOptions();
        elements.saveButton.disabled = false;
      });
      elements.rateOptions.append(button);
    }
  }

  function applyReadonly() {
    document.documentElement.dataset.readonly = state.readonly ? '1' : '0';
    if (elements.readonlyBanner) elements.readonlyBanner.hidden = !state.readonly;
    elements.appList.classList.toggle('is-readonly', state.readonly);
    // ColorOS 17 只读：禁用保存按钮，杜绝「保存显示成功但配置实际无效」的误导。
    // (rate 选项的禁用由 openSheet 完成；取消按钮保持可用以免用户被困在 sheet 里。)
    if (elements.saveButton) elements.saveButton.disabled = state.readonly;
    const canReload = state.hotReloadKo && state.koReloadReady;
    elements.reloadKoHint.hidden = !canReload;
    elements.reloadKoUnavailable.hidden = canReload;
  }

  function openKoReloadDialog() {
    if (!state.hotReloadKo || !state.koReloadReady || state.koReloading || elements.reloadKoDialog.open) return;
    elements.reloadKoConfirm.textContent = '确认热重载';
    elements.reloadKoDialog.showModal();
  }

  async function stageKoFile(file) {
    if (!state.hotReloadKo || state.koReloading || !file) return;
    if (!file.name.toLowerCase().endsWith('.ko') || file.size < 4096 || file.size > 2 * 1024 * 1024) {
      showToastMessage('请选择 4 KiB–2 MiB 的 .ko 文件');
      return;
    }
    state.koReloading = true;
    elements.reloadKoSelect.disabled = true;
    elements.reloadKoAction.disabled = true;
    elements.reloadKoSelect.textContent = '上传中…';
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const chunkSize = 16 * 1024;
      const chunks = Math.ceil(bytes.length / chunkSize);
      await runApi('ko-upload-begin', String(bytes.length), String(chunks));
      for (let index = 0; index < chunks; index++) {
        const chunk = bytes.subarray(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize));
        let binary = '';
        for (const byte of chunk) binary += String.fromCharCode(byte);
        await runApi('ko-upload-chunk', String(index), btoa(binary));
      }
      const result = await runApi('ko-upload-finish');
      state.koReloadReady = true;
      elements.reloadKoSelect.textContent = '替换测试 KO';
      elements.reloadKoAction.textContent = '热重载测试 KO';
      showToastMessage(String(result).trim() || '测试 KO 已暂存');
      elements.reloadKoConfirm.textContent = '确认热重载';
      elements.reloadKoDialog.showModal();
    } catch (error) {
      showToastMessage(`KO 暂存失败：${error.message || '未知错误'}`);
    } finally {
      state.koReloading = false;
      elements.reloadKoSelect.disabled = false;
      elements.reloadKoAction.disabled = false;
      if (elements.reloadKoSelect.textContent === '上传中…') elements.reloadKoSelect.textContent = '选择 KO';
      elements.reloadKoFile.value = '';
    }
  }

  async function confirmKoReload() {
    if (!state.hotReloadKo || state.koReloading) return;
    state.koReloading = true;
    elements.reloadKoConfirm.disabled = true;
    elements.reloadKoCancel.disabled = true;
    elements.reloadKoAction.disabled = true;
    elements.reloadKoSelect.disabled = true;
    elements.reloadKoConfirm.textContent = '正在热重载…';
    try {
      const result = await runApi('reload-ko');
      elements.reloadKoDialog.close();
      elements.reloadKoSelect.textContent = '选择 KO';
      elements.reloadKoAction.textContent = '热重载';
      state.koReloadFailed = false;
      showToastMessage(String(result).trim() || 'KO 已热重载并验证');
      await reload();
    } catch (error) {
      state.koReloadFailed = true;
      showToastMessage(`KO 热重载失败：${error.message || '未知错误'}`);
      elements.reloadKoConfirm.textContent = '重试热重载';
    } finally {
      state.koReloading = false;
      elements.reloadKoConfirm.disabled = false;
      elements.reloadKoCancel.disabled = false;
      elements.reloadKoAction.disabled = false;
      elements.reloadKoSelect.disabled = false;
      if (elements.reloadKoConfirm.textContent !== '重试热重载') {
        elements.reloadKoConfirm.textContent = '确认热重载';
      }
    }
  }

  function openSheet(app) {
    state.overlayNavigation?.cancelGesture();
    window.clearTimeout(state.sheetCloseTimer);
    state.sheetCloseTimer = null;
    elements.sheetBackdrop.classList.remove('is-closing');
    state.activeApp = app;
    const policy = PlfPolicies.describe(state.policyData, app.packageName);
    state.selectedRate = policy.selection;
    if (state.readonly) {
      window.setTimeout(() => {
        for (const option of document.querySelectorAll('.rate-option')) {
          option.disabled = true;
          option.setAttribute('aria-disabled', 'true');
        }
        elements.saveButton.hidden = true;
      }, 0);
    }
    elements.sheetIcon.replaceWith(iconNode(app.packageName, 'sheet-icon'));
    elements.sheetIcon = document.querySelector('.sheet-icon');
    elements.sheetTitle.textContent = app.label;
    elements.sheetPackage.textContent = app.packageName;
    elements.sheetPolicyHint.textContent = [policy.defaultLabel, policy.sceneLabel, '此处为配置，不代表实时帧率'].filter(Boolean).join('；');
    elements.saveButton.disabled = true;
    renderRateOptions();
    elements.sheetBackdrop.hidden = false;
    state.overlayNavigation?.enter('sheet');
    document.body.style.overflow = 'hidden';
    document.getElementById('sheet-close').focus();
  }

  function closeSheet() {
    if (elements.sheetBackdrop.hidden || elements.sheetBackdrop.classList.contains('is-closing')) return;
    state.overlayNavigation?.prepareClose('sheet');
    const finishClose = () => {
      state.sheetCloseTimer = null;
      elements.sheetBackdrop.hidden = true;
      elements.sheetBackdrop.classList.remove('is-closing');
      document.body.style.overflow = '';
      state.activeApp = null;
      state.overlayNavigation?.finish('sheet');
      elements.refreshButton.focus();
    };
    elements.sheetBackdrop.classList.add('is-closing');
    state.sheetCloseTimer = window.setTimeout(finishClose, 200);
  }

  function openRestoreDialog() {
    if (elements.restoreDialog.open) return;
    window.clearTimeout(state.restoreCloseTimer);
    state.restoreCloseTimer = null;
    state.overlayNavigation?.cancelGesture();
    elements.restoreDialog.classList.remove('is-closing');
    elements.restoreDialog.showModal();
    state.overlayNavigation?.enter('restore');
  }

  function closeRestoreDialog() {
    if (!elements.restoreDialog.open || elements.restoreDialog.classList.contains('is-closing')) return;
    state.overlayNavigation?.prepareClose('restore');
    elements.restoreDialog.classList.add('is-closing');
    state.restoreCloseTimer = window.setTimeout(() => {
      state.restoreCloseTimer = null;
      elements.restoreDialog.close();
      elements.restoreDialog.classList.remove('is-closing');
      state.overlayNavigation?.finish('restore');
      elements.restoreButton.focus();
    }, 200);
  }

  function currentOverlay() {
    if (elements.restoreDialog.open && !elements.restoreDialog.classList.contains('is-closing')) {
      return { key: 'restore', layer: elements.restoreDialog, panel: elements.restoreDialog };
    }
    if (!elements.sheetBackdrop.hidden && !elements.sheetBackdrop.classList.contains('is-closing')) {
      return { key: 'sheet', layer: elements.sheetBackdrop, panel: document.querySelector('.rate-sheet') };
    }
    return null;
  }

  async function saveRate() {
    // 只读模式（ColorOS 17）直接拒绝：系统接管应用刷新率策略，
    // 保存只会造成「显示成功、实际无效」的误导。
    if (state.readonly) {
      showToastMessage('ColorOS 17 只读模式：应用刷新率策略由系统管理');
      return;
    }
    if (!state.activeApp || !state.selectedRate) return;
    const app = state.activeApp;
    const savedRate = state.selectedRate;
    elements.saveButton.disabled = true;
    elements.saveButton.innerHTML = '<span class="spinner"></span> 正在保存';
    try {
      await runApi('set', app.packageName, savedRate);
      closeSheet();
      await reload();
      // ColorOS reads the override list at boot. Restarting HWC can cascade to
      // SurfaceFlinger/Zygote, so require a full phone reboot instead.
      elements.reloadHint.hidden = false;
      showToastMessage(`${app.label} · ${rateLabel(savedRate)} 已保存`);
    } catch (error) {
      showToastMessage(error.message || '保存失败');
    } finally {
      elements.saveButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>保存';
      elements.saveButton.disabled = false;
    }
  }

  function showToastMessage(message) {
    window.clearTimeout(state.toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.add('is-visible');
    state.toastTimer = window.setTimeout(() => elements.toast.classList.remove('is-visible'), 2600);
  }

  function setFilter(filter) {
    if (!['all', 'configured'].includes(filter) || state.filter === filter) return;
    state.filter = filter;
    for (const tab of elements.filterTabs) {
      const selected = tab.dataset.filter === filter;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    elements.filterTabsContainer.dataset.activeFilter = filter;
    renderApps();
  }

  function bindEvents() {
    const finishRefreshSpin = () => {
      state.refreshSpinning = false;
      elements.refreshButton.classList.remove('is-spinning');
    };
    elements.refreshButton.addEventListener('animationend', event => {
      if (event.animationName === 'refresh-spin') finishRefreshSpin();
    });
    elements.refreshButton.addEventListener('animationcancel', event => {
      if (event.animationName === 'refresh-spin') finishRefreshSpin();
    });
    elements.refreshButton.addEventListener('click', event => {
      if (state.reloading || state.refreshSpinning) return;
      state.refreshSpinning = true;
      elements.refreshButton.classList.add('is-spinning');
      // Finish at the animation's 360deg endpoint; further taps cannot restart it.
      // Do not time out a circle midway if the WebView/bridge stalls a frame.
      if (event.detail > 0) elements.refreshButton.blur();
      reload(true);
    });
    elements.search.addEventListener('input', () => {
      state.query = elements.search.value;
      renderApps();
    });
    elements.filterTabs.forEach(tab => tab.addEventListener('click', () => setFilter(tab.dataset.filter)));
    if (window.PlfFilterGesture) {
      state.filterGesture = window.PlfFilterGesture.attach({
        container: elements.filterTabsContainer,
        tabs: elements.filterTabs,
        getValue: () => state.filter,
        onCommit: setFilter,
      });
    }
    elements.saveButton.addEventListener('click', saveRate);
    elements.reloadKoSelect.addEventListener('click', () => elements.reloadKoFile.click());
    elements.reloadKoAction.addEventListener('click', openKoReloadDialog);
    elements.reloadKoFile.addEventListener('change', () => stageKoFile(elements.reloadKoFile.files?.[0]));
    elements.reloadKoCancel.addEventListener('click', () => {
      if (!state.koReloading) elements.reloadKoDialog.close();
    });
    elements.reloadKoDialog.addEventListener('cancel', event => {
      if (state.koReloading) event.preventDefault();
    });
    elements.reloadKoConfirm.addEventListener('click', confirmKoReload);
    document.getElementById('sheet-close').addEventListener('click', closeSheet);
    document.getElementById('cancel-button').addEventListener('click', closeSheet);
    elements.sheetBackdrop.addEventListener('click', event => {
      if (event.target === elements.sheetBackdrop) closeSheet();
    });
    document.getElementById('restore-cancel').addEventListener('click', closeRestoreDialog);
    elements.restoreButton.addEventListener('click', openRestoreDialog);
    elements.restoreDialog.addEventListener('cancel', event => { event.preventDefault(); closeRestoreDialog(); });
    document.getElementById('restore-confirm').addEventListener('click', async () => {
      const button = document.getElementById('restore-confirm');
      button.disabled = true;
      try {
        await runApi('restore');
        closeRestoreDialog();
        await reload();
        showToastMessage('已恢复首次修改前的配置');
      } catch (error) {
        showToastMessage(error.message || '恢复失败');
      } finally {
        button.disabled = false;
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && document.activeElement !== elements.search && !elements.sheetBackdrop.hidden) return;
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && document.activeElement !== elements.search && elements.sheetBackdrop.hidden) {
        event.preventDefault();
        elements.search.focus();
      }
      if (event.key === 'Escape' && currentOverlay()) {
        event.preventDefault();
        if (currentOverlay().key === 'restore') closeRestoreDialog();
        else closeSheet();
      }
    });
  }

  if (window.PlfOverlayNavigation) {
    state.overlayNavigation = window.PlfOverlayNavigation.attach({
      getOverlay: currentOverlay,
      onBack: key => { if (key === 'restore') closeRestoreDialog(); else if (key === 'sheet') closeSheet(); },
    });
  }
  bindEvents();

  // Probe the device first: ColorOS 17 is read-only, and the list must not offer
  // a switch that silently does nothing.
  // 防护：WebView 初始化早期 ksu 桥接可能尚未注入（addJavascriptInterface
  // 在页面加载后异步注册）。首次失败在退避后重试，最多 INIT_RETRIES 次；
  // 全部失败才进入错误态，避免应用页整体空白且永不恢复。
  const INIT_RETRIES = 3;
  const INIT_BACKOFF_MS = 700;
  (async () => {
    for (let attempt = 1; attempt <= INIT_RETRIES; attempt++) {
      try {
        const info = await runApi('device');
        const fields = {};
        for (const line of String(info).split('\n')) {
          const at = line.indexOf('=');
          if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        state.coloros = fields.coloros || '';
        state.readonly = fields.profile !== 'legacy' || fields.readonly !== '0';
        state.hotReloadKo = fields.hot_reload_ko === '1';
        state.koReloadReady = fields.ko_reload_ready === '1';
        state.koReloadFailed = fields.ko_reload_failed === '1';
        if (fields.ko_candidate === '1') {
          elements.reloadKoSelect.textContent = '替换测试 KO';
          elements.reloadKoAction.textContent = '热重载测试 KO';
        }
        if (state.koReloadFailed) {
          showToastMessage('上次 KO 热重载未完成，请检查状态或重试');
        }
        break;
      } catch (error) {
        if (attempt === INIT_RETRIES) {
          state.readonly = true;
          showToastMessage(`初始化失败：${error.message || '桥接未就绪'}（已重试 ${attempt} 次）`);
          break;
        }
        // 桥接缺失时等待注入；命令级错误也允许重试，避免一次抖动拖垮整页。
        await new Promise(resolve => window.setTimeout(resolve, INIT_BACKOFF_MS * attempt));
      }
    }
    applyReadonly();
    reload();
  })();
})();
