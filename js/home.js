/* ==========================================================================
   课间十分钟 · 8-bit 主页 / 暂停菜单 / 设置 / 成就
   --------------------------------------------------------------------------
   纯原生 JS（零依赖）。职责：
     · #home 主菜单：显示 / 隐藏、键盘 ↑↓ 切换焦点、Enter/Space 触发、Esc 返回
     · 暂停菜单：游戏内 Esc 或右上角 #btn-menu 打开，继续 / 返回主页
     · 设置：声音（与 #btn-sound 双向同步）、像素画质、操作提示、清除本地数据
     · 成就：定义 / 进度 / 解锁提示（复用现有 #toast）
   对外接口：
     · window.HomeUI = { isBlocking, maxDpr, onStart, openPause, closePause }
       —— game.js 主循环用 isBlocking() 冻结 update/render
     · window.Achievements = { unlock(event, meta), list(), reset() }
       —— game.js 在真实事件处调用 unlock，不直接依赖 UI
   存储：
     · localStorage['kt10.settings'] 设置
     · localStorage['kt10.achv']     成就与进度
   ========================================================================== */
(function () {
  'use strict';

  /* --------------------------------------------------------------- 常量 --- */
  const SETTINGS_KEY = 'kt10.settings';
  const ACHV_KEY = 'kt10.achv';
  const DATA_PREFIX = 'kt10.';
  const COMBO_WINDOW_MS = 10000;
  const COMBO_GOAL = 3;
  const DPR_HIGH = 2.5; // 与 game.js 原来的 devicePixelRatio 上限一致
  const DPR_LOW = 1;

  const DEFAULT_SETTINGS = { v: 1, sound: true, quality: 'high', hint: true, speed: 'normal' };

  /** 时间流速：设置里的档位 → game.js 用的倍率（0 = 暂停） */
  const SPEED_MULT = { slow: 30, normal: 60, fast: 120, pause: 0 };

  /* 成就定义：全部对应 game.js 里真实存在的事件
     event 是 game.js 钩子抛出的类型，不一定等于成就 id。 */
  const ACHIEVEMENTS = [
    {
      id: 'first_classroom',
      event: 'room',
      title: '初入教室',
      desc: '第一次走进任意一间教室',
      goal: 1,
    },
    {
      id: 'three_classrooms',
      event: 'room',
      title: '一楼全勤',
      desc: '走遍 1F 的 1、2、3 班',
      goal: 3,
    },
    {
      id: 'first_floor2',
      event: 'floor',
      title: '更上一层',
      desc: '第一次通过楼梯登上 2F',
      goal: 1,
    },
    {
      id: 'walk_1000',
      event: 'step',
      title: '走廊常客',
      desc: '累计在走廊和教室里走满 1000 步',
      goal: 1000,
    },
    {
      id: 'lights_on',
      event: 'interact',
      title: '灯光管理员',
      desc: '第一次操作走廊灯开关',
      goal: 1,
    },
    {
      id: 'hydrant_check',
      event: 'interact',
      title: '安全检查员',
      desc: '第一次检查走廊里的消防栓',
      goal: 1,
    },
    {
      id: 'first_playground',
      event: 'playground',
      title: '初到操场',
      desc: '第一次从 1F 楼梯间走下 0F 操场',
      goal: 1,
    },
    {
      id: 'combo_3',
      event: 'interact',
      title: '互动三连',
      desc: '10 秒内连续互动 3 次',
      goal: COMBO_GOAL,
    },
  ];

  /* --------------------------------------------------------------- DOM --- */
  const byId = (id) => document.getElementById(id);

  const elHome = byId('home');
  const elHomeMenu = byId('home-menu');
  const elPause = byId('pause');
  const elStage = byId('stage');
  const elToast = byId('toast');
  const elHint = byId('hint');
  const elBtnSound = byId('btn-sound');
  const elBtnFull = byId('btn-fullscreen');
  const elBtnMenu = byId('btn-menu');

  const elBtnStart = byId('btn-start');
  const elBtnSettings = byId('btn-settings');
  const elBtnAchievements = byId('btn-achievements');
  const elSettings = byId('settings');
  const elAchievements = byId('achievements');
  const elSettingsNote = byId('settings-note');
  const elAchvList = byId('achv-list');
  const elAchvCount = byId('achv-count');

  const elSetSound = byId('set-sound');
  const elSetHint = byId('set-hint');
  const elSetQuality = byId('set-quality');
  const qualityButtons = elSetQuality
    ? Array.prototype.slice.call(elSetQuality.querySelectorAll('[data-quality]'))
    : [];
  const elSetSpeed = byId('set-speed');
  const speedButtons = elSetSpeed
    ? Array.prototype.slice.call(elSetSpeed.querySelectorAll('[data-speed]'))
    : [];
  const elBtnClear = byId('btn-clear');
  const elBtnSettingsBack = byId('btn-settings-back');
  const elBtnAchievementsBack = byId('btn-achievements-back');
  const elBtnResume = byId('btn-resume');
  const elBtnReturnHome = byId('btn-return-home');

  /* ------------------------------------------------------------ 存储工具 --- */
  function readJSON(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* 隐私模式 / 存储被禁用时静默降级，不影响游戏 */
    }
  }

  function removeKey(key) {
    try {
      localStorage.removeItem(key);
    } catch (err) {
      /* 同上 */
    }
  }

  /* --------------------------------------------------------------- 设置 --- */
  function createDefaultSettings() {
    return {
      v: DEFAULT_SETTINGS.v,
      sound: DEFAULT_SETTINGS.sound,
      quality: DEFAULT_SETTINGS.quality,
      hint: DEFAULT_SETTINGS.hint,
      speed: DEFAULT_SETTINGS.speed,
    };
  }

  function loadSettings() {
    const settings = createDefaultSettings();
    const raw = readJSON(SETTINGS_KEY);
    if (!raw || typeof raw !== 'object') return settings;
    if (typeof raw.sound === 'boolean') settings.sound = raw.sound;
    if (raw.quality === 'low' || raw.quality === 'high') settings.quality = raw.quality;
    if (typeof raw.hint === 'boolean') settings.hint = raw.hint;
    if (Object.prototype.hasOwnProperty.call(SPEED_MULT, raw.speed)) settings.speed = raw.speed;
    return settings;
  }

  let settings = loadSettings();
  let settingsSaveSuppressed = false;

  function saveSettings() {
    if (settingsSaveSuppressed) return;
    writeJSON(SETTINGS_KEY, settings);
  }

  function soundPressed() {
    return !!(elBtnSound && elBtnSound.getAttribute('aria-pressed') === 'true');
  }

  function applyQualityClass() {
    if (!document.body) return;
    document.body.classList.toggle('kt-low-quality', settings.quality === 'low');
  }

  function applyHintClass() {
    if (!document.body) return;
    document.body.classList.toggle('kt-hint-off', !settings.hint);
  }

  /** 把设置真正落到页面上：声音走 #btn-sound 的既有逻辑，画质交给 game.js 重算 DPR */
  function applySettings() {
    applyHintClass();
    applyQualityClass();
    if (settings.hint && elHint) elHint.classList.remove('is-hidden');

    if (elBtnSound && soundPressed() !== settings.sound) {
      // 复用 game.js 里已有的声音按钮逻辑，保证 Sound.enabled / aria-pressed 一致
      elBtnSound.click();
    }

    if (window.GameHooks && typeof window.GameHooks.resize === 'function') {
      window.GameHooks.resize();
    }
    renderSettings();
  }

  function renderSettings() {
    if (elSetSound) {
      elSetSound.setAttribute('aria-checked', String(settings.sound));
      elSetSound.textContent = settings.sound ? '开' : '关';
      elSetSound.setAttribute('aria-label', settings.sound ? '声音：开，点击关闭' : '声音：关，点击开启');
    }
    if (elSetHint) {
      elSetHint.setAttribute('aria-checked', String(settings.hint));
      elSetHint.textContent = settings.hint ? '开' : '关';
      elSetHint.setAttribute('aria-label', settings.hint ? '操作提示：开，点击关闭' : '操作提示：关，点击开启');
    }
    for (const btn of qualityButtons) {
      const on = btn.dataset.quality === settings.quality;
      btn.setAttribute('aria-checked', String(on));
    }
    for (const btn of speedButtons) {
      const on = btn.dataset.speed === settings.speed;
      btn.setAttribute('aria-checked', String(on));
    }
  }

  function setSound(value) {
    settings.sound = !!value;
    saveSettings();
    if (elBtnSound && soundPressed() !== settings.sound) elBtnSound.click();
    renderSettings();
  }

  function setHint(value) {
    settings.hint = !!value;
    saveSettings();
    applyHintClass();
    if (settings.hint && elHint) elHint.classList.remove('is-hidden');
    renderSettings();
  }

  function setQuality(value) {
    settings.quality = value === 'low' ? 'low' : 'high';
    saveSettings();
    applyQualityClass();
    renderSettings();
    if (window.GameHooks && typeof window.GameHooks.resize === 'function') {
      window.GameHooks.resize();
    }
  }

  function setSpeed(value) {
    settings.speed = Object.prototype.hasOwnProperty.call(SPEED_MULT, value) ? value : 'normal';
    saveSettings();
    renderSettings();
  }

  /* --------------------------------------------------------------- 成就 --- */
  function createAchvState() {
    return {
      v: 1,
      unlocked: {}, // id -> 解锁时间戳
      rooms: [], // 进过的教室编号 1..6
      steps: 0, // 累计脚步（game.js 触地帧）
      floor2: false,
      playground: false,
      lights: false,
      hydrant: false,
      combo: 0,
      comboAt: 0,
    };
  }

  function loadAchvState() {
    const state = createAchvState();
    const raw = readJSON(ACHV_KEY);
    if (!raw || typeof raw !== 'object') return state;

    if (raw.unlocked && typeof raw.unlocked === 'object') {
      for (const id of Object.keys(raw.unlocked)) {
        if (ACHIEVEMENTS.some((def) => def.id === id)) {
          state.unlocked[id] = Number(raw.unlocked[id]) || Date.now();
        }
      }
    }
    if (Array.isArray(raw.rooms)) {
      for (const value of raw.rooms) {
        const room = Number(value);
        if (Number.isInteger(room) && room >= 1 && room <= 6 && state.rooms.indexOf(room) === -1) {
          state.rooms.push(room);
        }
      }
      state.rooms.sort((a, b) => a - b);
    }
    if (Number.isFinite(raw.steps)) state.steps = Math.max(0, Math.floor(raw.steps));
    state.floor2 = !!raw.floor2;
    state.playground = !!raw.playground;
    state.lights = !!raw.lights;
    state.hydrant = !!raw.hydrant;
    if (Number.isFinite(raw.combo)) {
      state.combo = Math.max(0, Math.min(COMBO_GOAL, Math.floor(raw.combo)));
    }
    return state;
  }

  let achv = loadAchvState();
  let achvSaveTimer = 0;

  function hasAchvData() {
    return (
      Object.keys(achv.unlocked).length > 0 ||
      achv.rooms.length > 0 ||
      achv.steps > 0 ||
      achv.floor2 ||
      achv.playground ||
      achv.lights ||
      achv.hydrant ||
      achv.combo > 0
    );
  }

  function saveAchvNow() {
    if (achvSaveTimer) {
      clearTimeout(achvSaveTimer);
      achvSaveTimer = 0;
    }
    // 刚清除过数据时不要用一份全零状态把 kt10.achv 又写回来
    if (!hasAchvData()) {
      removeKey(ACHV_KEY);
      return;
    }
    writeJSON(ACHV_KEY, {
      v: 1,
      unlocked: achv.unlocked,
      rooms: achv.rooms.slice(),
      steps: achv.steps,
      floor2: achv.floor2,
      playground: achv.playground,
      lights: achv.lights,
      hydrant: achv.hydrant,
      combo: achv.combo,
    });
  }

  function scheduleAchvSave() {
    if (achvSaveTimer) return;
    achvSaveTimer = setTimeout(() => {
      achvSaveTimer = 0;
      saveAchvNow();
    }, 1500);
  }

  function progressOf(def) {
    switch (def.id) {
      case 'first_classroom':
        return achv.rooms.length > 0 ? 1 : 0;
      case 'three_classrooms':
        return achv.rooms.filter((room) => room >= 1 && room <= 3).length;
      case 'first_floor2':
        return achv.floor2 ? 1 : 0;
      case 'first_playground':
        return achv.playground ? 1 : 0;
      case 'walk_1000':
        return Math.min(def.goal, achv.steps);
      case 'lights_on':
        return achv.lights ? 1 : 0;
      case 'hydrant_check':
        return achv.hydrant ? 1 : 0;
      case 'combo_3':
        return Math.min(def.goal, achv.combo);
      default:
        return 0;
    }
  }

  function checkUnlocks() {
    for (const def of ACHIEVEMENTS) {
      if (achv.unlocked[def.id]) continue;
      if (progressOf(def) < def.goal) continue;
      achv.unlocked[def.id] = Date.now();
      saveAchvNow();
      renderAchievements();
      pushToast('★ 成就解锁 · ' + def.title);
    }
  }

  /** game.js 在真实事件处调用：unlock('room', { room })、unlock('step', { n: 1 })… */
  function unlock(event, meta) {
    if (!event) return;
    const info = meta && typeof meta === 'object' ? meta : {};
    let changed = false;

    if (event === 'room') {
      const room = Number(info.room);
      if (Number.isInteger(room) && room >= 1 && room <= 6 && achv.rooms.indexOf(room) === -1) {
        achv.rooms.push(room);
        achv.rooms.sort((a, b) => a - b);
      }
      changed = true;
    } else if (event === 'floor') {
      if (Number(info.floor) === 2 && !achv.floor2) {
        achv.floor2 = true;
        changed = true;
      }
    } else if (event === 'playground') {
      if (!achv.playground) {
        achv.playground = true;
        changed = true;
      }
    } else if (event === 'step') {
      const n = Math.max(1, Math.floor(Number(info.n) || 1));
      achv.steps += n;
      changed = true;
    } else if (event === 'interact') {
      const now = Date.now();
      achv.combo = now - achv.comboAt <= COMBO_WINDOW_MS ? Math.min(COMBO_GOAL, achv.combo + 1) : 1;
      achv.comboAt = now;
      if (info.kind === 'switch') achv.lights = true;
      if (info.kind === 'hydrant') achv.hydrant = true;
      changed = true;
    } else {
      // 也允许直接传成就 id，方便控制台调试
      const def = ACHIEVEMENTS.find((item) => item.id === event);
      if (def && !achv.unlocked[def.id]) {
        achv.unlocked[def.id] = Date.now();
        saveAchvNow();
        renderAchievements();
        pushToast('★ 成就解锁 · ' + def.title);
      }
      return;
    }

    checkUnlocks();
    if (changed) scheduleAchvSave();
  }

  function listAchievements() {
    return ACHIEVEMENTS.map((def) => {
      const progress = Math.min(def.goal, Math.max(0, progressOf(def)));
      return {
        id: def.id,
        title: def.title,
        desc: def.desc,
        goal: def.goal,
        progress,
        unlocked: !!achv.unlocked[def.id],
      };
    });
  }

  function resetAchievements() {
    achv = createAchvState();
    if (achvSaveTimer) {
      clearTimeout(achvSaveTimer);
      achvSaveTimer = 0;
    }
    removeKey(ACHV_KEY);
    renderAchievements();
  }

  function renderAchievements() {
    if (!elAchvList) return;
    const rows = listAchievements();
    const unlockedCount = rows.reduce((sum, row) => sum + (row.unlocked ? 1 : 0), 0);
    if (elAchvCount) elAchvCount.textContent = unlockedCount + ' / ' + rows.length;

    elAchvList.textContent = '';
    for (const row of rows) {
      const item = document.createElement('li');
      item.className = 'achv-item' + (row.unlocked ? ' is-unlocked' : '');
      item.dataset.achv = row.id;
      item.setAttribute(
        'aria-label',
        row.title + '：' + (row.unlocked ? '已解锁' : '进度 ' + row.progress + ' / ' + row.goal) + '。' + row.desc
      );

      const head = document.createElement('div');
      head.className = 'achv-item__head';

      // 状态星：解锁=icon_star_on，未解锁=icon_star_off（图集缺失时是空槽）
      const statusIcon = document.createElement('span');
      statusIcon.className =
        'ui-icon achv-item__icon ' + (row.unlocked ? 'ui-icon--star-on' : 'ui-icon--star-off');
      statusIcon.setAttribute('aria-hidden', 'true');

      const name = document.createElement('span');
      name.className = 'achv-item__name';
      name.textContent = row.title;

      const badge = document.createElement('span');
      badge.className = 'achv-item__badge';
      if (row.unlocked) {
        badge.textContent = '已解锁';
      } else {
        // 未解锁徽章：icon_lock + 进度数字
        const lock = document.createElement('span');
        lock.className = 'ui-icon ui-icon--lock';
        lock.setAttribute('aria-hidden', 'true');
        badge.append(lock, document.createTextNode(row.progress + ' / ' + row.goal));
      }

      head.append(statusIcon, name, badge);

      const desc = document.createElement('p');
      desc.className = 'achv-item__desc';
      desc.textContent = row.desc;

      const bar = document.createElement('div');
      bar.className = 'achv-bar';
      bar.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('i');
      fill.style.width = Math.round((row.progress / row.goal) * 100) + '%';
      bar.appendChild(fill);

      item.append(head, desc, bar);
      elAchvList.appendChild(item);
    }
  }

  /* ----------------------------------------------------------- 成就提示 ---
     复用游戏里的 #toast。延迟 1.65s 再显示，先让 game.js 自己的提示
     （“进入 1 班教室”“来到二楼”等）播完，避免互相抢同一个元素。 */
  const toastQueue = [];
  let toastBusy = false;

  function pushToast(text) {
    toastQueue.push(text);
    if (!toastBusy) runToastQueue();
  }

  function runToastQueue() {
    const text = toastQueue.shift();
    if (!text) {
      toastBusy = false;
      return;
    }
    toastBusy = true;
    setTimeout(() => {
      if (elToast) {
        elToast.textContent = text;
        elToast.classList.add('is-show');
      }
      setTimeout(() => {
        if (elToast) elToast.classList.remove('is-show');
        setTimeout(runToastQueue, 260);
      }, 1900);
    }, 1650);
  }

  /* ------------------------------------------------------------ 界面状态 --- */
  let homeOpen = !!(elHome && elHome.classList.contains('is-open'));
  let pauseOpen = false;
  let sheetOpen = ''; // '' | 'settings' | 'achievements'
  let focusRingEl = null;

  function isBlocking() {
    return homeOpen || pauseOpen;
  }

  function setStageInert(blocked) {
    if (elStage) elStage.inert = blocked;
    // 右上角固定按钮不在 #stage 里，用 tabindex 暂时移出 Tab 顺序
    for (const btn of [elBtnFull, elBtnSound]) {
      if (!btn) continue;
      if (blocked) btn.setAttribute('tabindex', '-1');
      else btn.removeAttribute('tabindex');
    }
  }

  function panelButtons(name) {
    if (name === 'home') return [elBtnStart, elBtnSettings, elBtnAchievements].filter(Boolean);
    if (name === 'settings') {
      return [elSetSound]
        .concat(qualityButtons)
        .concat(speedButtons)
        .concat([elSetHint, elBtnClear, elBtnSettingsBack])
        .filter(Boolean);
    }
    if (name === 'achievements') return [elBtnAchievementsBack].filter(Boolean);
    if (name === 'pause') return [elBtnResume, elBtnReturnHome].filter(Boolean);
    return [];
  }

  function currentPanelName() {
    if (pauseOpen) return 'pause';
    if (homeOpen) return sheetOpen || 'home';
    return '';
  }

  function clearFocusRing() {
    if (focusRingEl) {
      focusRingEl.classList.remove('is-focus');
      focusRingEl = null;
    }
  }

  function setFocus(button) {
    if (!button) return;
    clearFocusRing();
    focusRingEl = button;
    button.classList.add('is-focus');
    try {
      button.focus({ preventScroll: true });
    } catch (err) {
      button.focus();
    }
  }

  function moveFocus(direction) {
    const name = currentPanelName();
    if (!name) return;
    const items = panelButtons(name);
    if (!items.length) return;
    let index = items.indexOf(document.activeElement);
    if (index === -1) index = direction > 0 ? -1 : 0;
    setFocus(items[(index + direction + items.length) % items.length]);
  }

  function activateFocused() {
    const name = currentPanelName();
    if (!name) return;
    const items = panelButtons(name);
    if (!items.length) return;
    let target = null;
    if (items.indexOf(document.activeElement) !== -1) target = document.activeElement;
    else if (focusRingEl && items.indexOf(focusRingEl) !== -1) target = focusRingEl;
    else target = items[0];
    setFocus(target);
    target.click();
  }

  /* ------------------------------------------------------------ 面板切换 --- */
  function openSheet(name) {
    if (!homeOpen || !name) return;
    if (sheetOpen === name) return;
    closeSheet(true);

    const sheet = name === 'settings' ? elSettings : elAchievements;
    if (!sheet) return;
    sheet.hidden = false;
    if (elHomeMenu) elHomeMenu.inert = true;
    if (elHome) elHome.setAttribute('aria-hidden', 'false');
    sheetOpen = name;

    if (name === 'settings') renderSettings();
    else renderAchievements();

    const first = panelButtons(name)[0];
    if (first) setFocus(first);
  }

  function closeSheet(silent) {
    if (!sheetOpen) return;
    const name = sheetOpen;
    sheetOpen = '';
    if (elSettings) elSettings.hidden = true;
    if (elAchievements) elAchievements.hidden = true;
    if (elHomeMenu) elHomeMenu.inert = false;
    clearFocusRing();
    if (!silent) {
      const opener = name === 'settings' ? elBtnSettings : elBtnAchievements;
      if (opener) setFocus(opener);
    }
  }

  function startGame() {
    if (!homeOpen) return;
    closeSheet(true);
    homeOpen = false;
    if (elHome) {
      elHome.classList.remove('is-open');
      elHome.setAttribute('aria-hidden', 'true');
    }
    setStageInert(false);
    clearFocusRing();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    // 不直接操作 game.js：isBlocking() 变为 false 后，主循环下一帧自动恢复
  }

  function openPause(fromKeyboard) {
    if (homeOpen || pauseOpen || !elPause) return;
    pauseOpen = true;
    elPause.hidden = false;
    setStageInert(true);
    if (fromKeyboard) {
      const first = panelButtons('pause')[0];
      if (first) setFocus(first);
    } else if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  }

  function closePause() {
    if (!pauseOpen) return;
    pauseOpen = false;
    if (elPause) elPause.hidden = true;
    setStageInert(false);
    clearFocusRing();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  }

  function returnHome() {
    if (!homeOpen) {
      closePause();
      homeOpen = true;
      if (elHome) {
        elHome.classList.add('is-open');
        elHome.setAttribute('aria-hidden', 'false');
      }
      setStageInert(true);
      renderAchievements();
      clearFocusRing();
      if (elHome) {
        try {
          elHome.focus({ preventScroll: true });
        } catch (err) {
          /* 忽略老浏览器 */
        }
      }
    }
  }

  function handleEscape() {
    if (pauseOpen) {
      closePause();
      return;
    }
    if (!homeOpen) return;
    if (sheetOpen) closeSheet();
  }

  /* ------------------------------------------------------------- 键盘 --- */
  const NAV_UP = { ArrowUp: true, KeyW: true };
  const NAV_DOWN = { ArrowDown: true, KeyS: true };
  const ACTIVATE = { Enter: true, NumpadEnter: true, Space: true };
  const BLOCKED_GAME_KEYS = {
    ArrowLeft: true,
    ArrowRight: true,
    KeyA: true,
    KeyD: true,
    KeyE: true,
  };

  function onKeyDown(event) {
    if (event.isComposing) return;

    // 游戏进行中：Esc 打开暂停菜单
    if (!isBlocking()) {
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        openPause(true);
      }
      return;
    }

    const name = currentPanelName();
    if (!name) return;

    const isUp = !!NAV_UP[event.code];
    const isDown = !!NAV_DOWN[event.code];
    const isActivate = !!ACTIVATE[event.code];
    const isEscape = event.code === 'Escape';
    const isBlockedGameKey = !!BLOCKED_GAME_KEYS[event.code];
    if (!isUp && !isDown && !isActivate && !isEscape && !isBlockedGameKey) return;

    // 主页/暂停时截断传给 game.js 的按键（game.js 的监听在冒泡阶段）
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;

    if (isUp) moveFocus(-1);
    else if (isDown) moveFocus(1);
    else if (isActivate) activateFocused();
    else if (isEscape) handleEscape();
  }

  /* ----------------------------------------------------------- 清除数据 --- */
  let clearArmed = false;
  let clearTimer = 0;

  function disarmClear(noteText) {
    clearArmed = false;
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = 0;
    }
    if (elBtnClear) {
      elBtnClear.classList.remove('is-armed');
      elBtnClear.textContent = '清除本地数据';
      elBtnClear.setAttribute('aria-label', '清除本地数据，需要点击两次确认');
    }
    if (noteText !== undefined && elSettingsNote) elSettingsNote.textContent = noteText;
  }

  function clearAllData() {
    const keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.indexOf(DATA_PREFIX) === 0) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
    } catch (err) {
      /* 存储不可用时不阻塞界面 */
    }

    settings = createDefaultSettings();
    // 清除期间不要因为「应用默认设置」而把 kt10.settings 又写回去
    settingsSaveSuppressed = true;
    try {
      resetAchievements();
      applySettings();
    } finally {
      settingsSaveSuppressed = false;
    }
    disarmClear('本地数据已清除：设置与成就都重置了。');
  }

  /* ------------------------------------------------------------- 绑定 --- */
  function bindEvents() {
    if (elBtnStart) elBtnStart.addEventListener('click', startGame);

    if (elBtnSettings) {
      elBtnSettings.addEventListener('click', () => openSheet('settings'));
    }
    if (elBtnAchievements) {
      elBtnAchievements.addEventListener('click', () => openSheet('achievements'));
    }

    if (elBtnSettingsBack) {
      elBtnSettingsBack.addEventListener('click', () => closeSheet());
    }
    if (elBtnAchievementsBack) {
      elBtnAchievementsBack.addEventListener('click', () => closeSheet());
    }

    if (elBtnResume) elBtnResume.addEventListener('click', closePause);
    if (elBtnReturnHome) elBtnReturnHome.addEventListener('click', returnHome);
    if (elBtnMenu) elBtnMenu.addEventListener('click', () => openPause(false));

    // 点遮罩关闭子面板（触屏/鼠标都能退）
    if (elSettings) {
      elSettings.addEventListener('click', (event) => {
        if (event.target === elSettings) closeSheet();
      });
    }
    if (elAchievements) {
      elAchievements.addEventListener('click', (event) => {
        if (event.target === elAchievements) closeSheet();
      });
    }

    // 声音：设置面板 ↔ 右上角 #btn-sound 双向同步
    if (elSetSound) {
      elSetSound.addEventListener('click', () => setSound(!settings.sound));
    }
    if (elBtnSound) {
      elBtnSound.addEventListener('click', () => {
        // game.js 的监听先执行，这里读取最新的 aria-pressed 并持久化
        settings.sound = soundPressed();
        saveSettings();
        renderSettings();
      });
    }

    if (elSetHint) elSetHint.addEventListener('click', () => setHint(!settings.hint));
    for (const btn of qualityButtons) {
      btn.addEventListener('click', () => setQuality(btn.dataset.quality));
    }
    for (const btn of speedButtons) {
      btn.addEventListener('click', () => setSpeed(btn.dataset.speed));
    }

    if (elBtnClear) {
      elBtnClear.addEventListener('click', () => {
        if (!clearArmed) {
          clearArmed = true;
          elBtnClear.classList.add('is-armed');
          elBtnClear.textContent = '再点一次确认清除';
          elBtnClear.setAttribute('aria-label', '再次点击确认清除本地数据');
          if (elSettingsNote) elSettingsNote.textContent = '会清空 kt10.*：设置与成就都会重置。';
          if (clearTimer) clearTimeout(clearTimer);
          clearTimer = setTimeout(() => disarmClear('已取消。'), 5000);
          return;
        }
        clearAllData();
      });
    }

    // 键盘点击时不要留下多个 focus 环
    document.addEventListener(
      'pointerdown',
      () => {
        clearFocusRing();
      },
      true
    );

    window.addEventListener('keydown', onKeyDown, true);

    // 关闭/切后台前落盘，避免步数进度丢失
    window.addEventListener('pagehide', saveAchvNow);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) saveAchvNow();
    });
  }

  /* ----------------------------------------------------------- UI 图集 ---
     file:// 可用（全程不 fetch 图集、不 getImageData/toDataURL）：
       1. 数据来源：优先 window.__ATLAS_DATA.ui（js/atlas-data.js，随页面脚本同步
          加载，file:// 下可用）；不存在才回退 fetch('assets/ui/atlas.json')。
       2. 图标：整图 sprite —— 注入 `.ui-icon--<name>{background-image;
          background-position:-x -y;background-size:atlasW atlasH}`，1:1 不裁图。
       3. 9-slice：tile-art 生成的 `assets/ui/slices/<name>.png` 独立小图，
          设置 `--slice-<name>: url(...)` 供 border-image（PNG 直接可加载）；
          探测 panel.png 可加载才启用，否则保留纯 CSS 硬边。
       4. 图集不可用时：css/style.css 末尾的 data:image/svg+xml 图标兜底。 */
  function installUIKit() {
    const root = document.documentElement;
    if (!root) return;

    const uiData = window.__ATLAS_DATA && window.__ATLAS_DATA.ui;
    const dataPromise =
      uiData && uiData.tiles && uiData.slices
        ? Promise.resolve(uiData)
        : typeof fetch === 'function'
          ? fetch('assets/ui/atlas.json')
              .then((res) => (res && res.ok ? res.json() : null))
              .catch(() => null)
          : Promise.resolve(null);

    const atlasUrl = new URL('assets/ui/atlas.png', document.baseURI).href;
    const slicesBase = new URL('assets/ui/slices/', document.baseURI).href;
    const sliceUrl = (name) => 'url("' + slicesBase + name + '.png")';

    const imagePromise = new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => resolve(img));
      img.addEventListener('error', () => resolve(null));
      img.src = atlasUrl;
    });

    const probeSlice = (name) =>
      new Promise((resolve) => {
        const img = new Image();
        img.addEventListener('load', () => resolve(true));
        img.addEventListener('error', () => resolve(false));
        img.src = slicesBase + name + '.png';
      });

    (async () => {
      let data = null;
      try {
        data = await dataPromise;
      } catch (err) {
        data = null;
      }
      if (!data || !data.tiles || !data.slices) return;

      const img = await imagePromise;
      if (!img) return; // 图集 PNG 加载不了：走 CSS data-URI 图标兜底
      const meta = window.__ATLAS_DATA && window.__ATLAS_DATA.uiAtlasSize;
      const atlasW = Array.isArray(meta) && meta[0] ? Number(meta[0]) : img.naturalWidth || 240;
      const atlasH = Array.isArray(meta) && meta[1] ? Number(meta[1]) : img.naturalHeight || 160;

      const rules = [];
      const tilePos = (name) => {
        const rect = data.tiles[name];
        if (!Array.isArray(rect) || rect.length < 4) return '';
        return (
          'background-image:url("' +
          atlasUrl +
          '");background-position:-' +
          Number(rect[0]) +
          'px -' +
          Number(rect[1]) +
          'px;background-size:' +
          atlasW +
          'px ' +
          atlasH +
          'px;'
        );
      };

      for (const name of Object.keys(data.tiles)) {
        const base = tilePos(name);
        if (!base) continue;
        // icon_play → .ui-icon--play / --icon-play；logo_mark → .ui-icon--logo
        const bare = name.indexOf('icon_') === 0 ? name.slice(5) : name === 'logo_mark' ? 'logo' : name;
        const key = bare.replace(/_/g, '-');
        rules.push('.ui-icon--' + key + '{' + base + '}');
        // 顺带把 --icon-* 指向整图，方便排查/复用
        root.style.setProperty('--icon-' + key, 'url("' + atlasUrl + '")');
      }

      // 开关/分段的图标在伪元素上，1:1 定位（16×16）
      if (data.tiles.switch_off && data.tiles.switch_on) {
        rules.push('.pixel-switch::after{' + tilePos('switch_off') + '}');
        rules.push('.pixel-switch[aria-checked="true"]::after{' + tilePos('switch_on') + '}');
        root.classList.add('ui-switch-ready');
      }
      if (data.tiles.seg_off && data.tiles.seg_on) {
        rules.push('.pixel-seg__btn::before{' + tilePos('seg_off') + '}');
        rules.push('.pixel-seg__btn[aria-checked="true"]::before{' + tilePos('seg_on') + '}');
        root.classList.add('ui-seg-ready');
      }
      // PWA 安装 / 互动 E 键帽
      if (data.tiles.icon_install) {
        rules.push('.ui-btn.corner.pwa-install::after{' + tilePos('icon_install') + '}');
      }
      if (data.tiles.icon_action_key) {
        rules.push('.action__key{' + tilePos('icon_action_key') + '}');
      }

      const style = document.createElement('style');
      style.id = 'kt10-atlas-style';
      style.textContent = rules.join('\n');
      document.head.appendChild(style);
      root.classList.add('ui-icons-ready');

      // v2 新图标（安装/摇杆/互动键/暂停）齐全才启用对应增强
      const needTiles = ['icon_install', 'icon_pad_left', 'icon_pad_right', 'icon_action_key', 'icon_pause'];
      if (needTiles.every((name) => !!data.tiles[name])) root.classList.add('ui-atlas-v2');

      // 9-slice：独立小图（file:// 可直接加载），探测首片可用再启用全部
      const sliceNames = Object.keys(data.slices);
      if (sliceNames.length && (await probeSlice('panel'))) {
        for (const name of sliceNames) {
          if (!data.slices[name] || !data.slices[name].rect) continue;
          root.style.setProperty('--slice-' + name.replace(/_/g, '-'), sliceUrl(name));
        }
        root.classList.add('ui-slices-ready');
      }
    })().catch(() => {
      /* 任何环节失败都保留 CSS / SVG 兜底，不影响功能 */
    });
  }

  /* --------------------------------------------------------------- 启动 --- */
  function init() {
    applySettings();
    renderAchievements();
    renderSettings();
    setStageInert(homeOpen);
    if (elHome) {
      elHome.setAttribute('aria-hidden', homeOpen ? 'false' : 'true');
      if (homeOpen) {
        try {
          elHome.focus({ preventScroll: true });
        } catch (err) {
          /* 老浏览器忽略 */
        }
      }
    }
    if (elPause) elPause.hidden = true;
    if (elSettings) elSettings.hidden = true;
    if (elAchievements) elAchievements.hidden = true;
  }

  /* ------------------------------------------------------------- 对外 API --- */
  window.HomeUI = {
    isBlocking: isBlocking,
    maxDpr: function () {
      return settings.quality === 'low' ? DPR_LOW : DPR_HIGH;
    },
    /** game.js 每帧读取：慢 30× / 标准 60× / 快 120× / 暂停 0 */
    timeSpeed: function () {
      return Object.prototype.hasOwnProperty.call(SPEED_MULT, settings.speed)
        ? SPEED_MULT[settings.speed]
        : SPEED_MULT.normal;
    },
    onStart: startGame,
    openPause: function () {
      openPause(true);
    },
    closePause: closePause,
  };

  window.Achievements = {
    unlock: unlock,
    list: listAchievements,
    reset: resetAchievements,
    settingsKey: SETTINGS_KEY,
    storageKey: ACHV_KEY,
  };

  installUIKit();
  bindEvents();
  init();
})();
