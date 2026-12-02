'use strict';
/* ==========================================================================
   PWA 外壳：Service Worker 注册、更新提示、安装入口。
   纯 JS、零依赖，不碰游戏逻辑（js/game.js）。

   六端适配要点：
   - 路径全部相对当前文档，不含盘符 / 域名 / 子目录名。
   - Tauri 等自定义协议下 Service Worker 不可用，检测到就直接跳过，
     不抛错、不影响游戏启动。
   - 安装提示与更新提示都用原生 DOM，样式复用 css/style.css。
   ========================================================================== */

(function () {
  const isSecure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  // Tauri / 自定义协议（tauri:、asset:、app:）不支持 SW
  const isCustomProtocol = !/^https?:$/.test(location.protocol);

  /* ------------------------------------------------- 更新提示（toast） --- */
  function showUpdateToast(onReload) {
    if (document.getElementById('pwa-update')) return;
    const box = document.createElement('div');
    box.id = 'pwa-update';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.className = 'pwa-toast';

    const text = document.createElement('span');
    text.textContent = '有新版本，点这里刷新';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '刷新';
    btn.className = 'pwa-toast__btn';
    btn.addEventListener('click', onReload);

    box.append(text, btn);
    document.body.appendChild(box);
  }

  /* --------------------------------------------------- SW 注册与更新 --- */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !isSecure || isCustomProtocol) return;

    const boot = () => {
      // scope 用相对路径，SW 放在站点根时 scope 自然覆盖全站
      const swUrl = new URL('sw.js', document.baseURI);
      navigator.serviceWorker
        .register(swUrl.href, { scope: './', updateViaCache: 'none' })
        .then((reg) => {
          // 某些环境（隐私模式、被策略拦截）会返回空注册对象，直接忽略
          if (!reg) return;

          // 已经装好但有新 SW 在等待 -> 提示刷新
          if (reg.waiting) {
            showUpdateToast(() => reg.waiting && reg.waiting.postMessage({ type: 'SKIP_WAITING' }));
          }

          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                showUpdateToast(() => reg.waiting && reg.waiting.postMessage({ type: 'SKIP_WAITING' }));
              }
            });
          });
        })
        .catch((err) => {
          // 离线首访 / 权限受限 / 自定义协议都属正常，不影响游戏
          console.info('[pwa] Service Worker 未注册：', err && err.message);
        });

      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        location.reload();
      });
    };

    // 脚本可能以 defer / 动态方式加载，load 早已触发过
    if (document.readyState === 'complete') boot();
    else window.addEventListener('load', boot, { once: true });
  }

  /* ------------------------------------------------------- 安装入口 --- */
  function setupInstallPrompt() {
    let deferred = null;

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferred = event;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'pwa-install';
      btn.className = 'ui-btn corner right pwa-install';
      btn.title = '安装到桌面';
      btn.setAttribute('aria-label', '安装到桌面');
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10m0 0 4-4m-4 4-4-4M5 19h14" /></svg>';
      btn.addEventListener('click', async () => {
        if (!deferred) return;
        deferred.prompt();
        try {
          await deferred.userChoice;
        } catch {
          /* 用户取消无需处理 */
        }
        deferred = null;
        btn.remove();
      });
      document.body.appendChild(btn);
    });

    window.addEventListener('appinstalled', () => {
      const btn = document.getElementById('pwa-install');
      if (btn) btn.remove();
      deferred = null;
    });
  }

  registerServiceWorker();
  setupInstallPrompt();
})();
