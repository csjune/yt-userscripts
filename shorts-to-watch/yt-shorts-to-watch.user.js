// ==UserScript==
// @name              YouTube Shorts to Watch
// @name:ko           YouTube 쇼츠를 일반 플레이어로 전환
// @name:ja           YouTube ショートを通常プレーヤーに切り替え
// @name:zh-CN        YouTube Shorts 切换为普通播放器
// @name:zh-TW        YouTube Shorts 切換為一般播放器
// @name:es           YouTube Shorts en el reproductor normal
// @name:fr           YouTube Shorts vers le lecteur classique
// @name:de           YouTube Shorts im normalen Player öffnen
// @name:pt-BR        YouTube Shorts para o player normal
// @name:ru           Открытие YouTube Shorts в обычном плеере
// @namespace         https://github.com/csjune
// @version           1.0.1
// @description       Redirect YouTube Shorts pages into the desktop /watch player via SPA yt-navigate without hitting the server 303 redirect.
// @description:ko    YouTube 쇼츠(/shorts) 페이지를 서버 리다이렉트 없이 SPA yt-navigate로 데스크톱 /watch 플레이어로 전환합니다.
// @description:ja    YouTube ショート（/shorts）ページをサーバーリダイレクトなしで SPA の yt-navigate によりデスクトップの /watch プレーヤーへ切り替えます。
// @description:zh-CN 通过 SPA 的 yt-navigate 将 YouTube Shorts（/shorts）页面切换到桌面版 /watch 播放器，避免触发服务器 303 重定向。
// @description:zh-TW 透過 SPA 的 yt-navigate 將 YouTube Shorts（/shorts）頁面切換為桌面版 /watch 播放器，避免觸發伺服器 303 重新導向。
// @description:es    Redirige las páginas de YouTube Shorts (/shorts) al reproductor de escritorio /watch mediante navegación SPA yt-navigate sin redirección 303 del servidor.
// @description:fr    Redirige les pages YouTube Shorts (/shorts) vers le lecteur de bureau /watch via la navigation SPA yt-navigate sans redirection 303 du serveur.
// @description:de    Leitet YouTube-Shorts-Seiten (/shorts) per SPA-Navigation (yt-navigate) ohne 303-Weiterleitung des Servers in den Desktop-/watch-Player um.
// @description:pt-BR Redireciona páginas do YouTube Shorts (/shorts) para o player de computador /watch via navegação SPA yt-navigate sem redirecionamento 303 do servidor.
// @description:ru    Переключает страницы YouTube Shorts (/shorts) в обычный плеер /watch через SPA-навигацию yt-navigate без серверного редиректа 303.
// @author            csjune
// @license           MIT
// @homepageURL       https://github.com/csjune/yt-userscripts/tree/main/shorts-to-watch
// @supportURL        https://github.com/csjune/yt-userscripts/issues
// @match             https://www.youtube.com/*
// @run-at            document-idle
// @inject-into       page
// @sandbox           raw
// @grant             none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const SHORTS_RE = /^\/shorts\/([A-Za-z0-9_-]{11})(?:\/|$)/;
  const SEEDLESS_SHORTS_RE = /^\/shorts\/?$/;
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const MAX_ATTEMPTS = 40;
  const RETRY_MS = 250;
  const DEBOUNCE_MS = 200;
  const DEDUP_MS = 3000;

  let lastConvertedUrl = '';
  let lastConvertedAt = 0;
  let lastWatchId = null;
  let skippingBackId = null;
  let pendingTimer = null;
  let waitingForVisible = false;

  function getShortsId() {
    const m = location.pathname.match(SHORTS_RE);
    return m ? m[1] : null;
  }

  function isSeedlessShorts() {
    return SEEDLESS_SHORTS_RE.test(location.pathname);
  }

  function getWatchId() {
    if (location.pathname !== '/watch') return null;
    const v = new URLSearchParams(location.search).get('v');
    return v && VIDEO_ID_RE.test(v) ? v : null;
  }

  function syncLastWatchId() {
    // YouTube can replace the Shorts entry and fire page updates before popstate.
    if (lastWatchId && getShortsId() === lastWatchId) return;
    lastWatchId = getWatchId();
  }

  function clearPending() {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  }

  function parseStartSeconds(raw) {
    if (!raw) return null;
    const trimmed = String(raw).trim();
    if (/^\d+s?$/i.test(trimmed)) {
      const sec = parseInt(trimmed, 10);
      return sec > 0 ? sec : null;
    }
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(trimmed);
    if (!m || (!m[1] && !m[2] && !m[3])) return null;
    const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
    return total > 0 ? total : null;
  }

  function buildWatchEndpoint(vid) {
    const current = new URLSearchParams(location.search);
    const params = new URLSearchParams();
    params.set('v', vid);
    const watchEndpoint = { videoId: vid };

    const list = current.get('list');
    if (list) {
      params.set('list', list);
      watchEndpoint.playlistId = list;
    }

    const indexRaw = current.get('index');
    if (indexRaw && /^\d+$/.test(indexRaw)) {
      const index = Number(indexRaw);
      params.set('index', String(index));
      if (index > 0) watchEndpoint.index = index - 1;
    }

    const startSeconds = parseStartSeconds(current.get('t') || current.get('start'));
    if (startSeconds) {
      params.set('t', startSeconds + 's');
      watchEndpoint.startTimeSeconds = startSeconds;
    }

    return {
      commandMetadata: {
        webCommandMetadata: {
          url: '/watch?' + params.toString(),
          webPageType: 'WEB_PAGE_TYPE_WATCH',
          rootVe: 3832,
        },
      },
      watchEndpoint,
    };
  }

  function isAppReady() {
    if (document.readyState === 'loading') return false;
    const app = document.querySelector('ytd-app');
    if (!app) return false;
    return Boolean(app.polymerController || (document.body?.textContent || '').trim().length > 100);
  }

  function pauseShortsPlayers() {
    try {
      document.querySelector('#shorts-player')?.pauseVideo?.();
    } catch {}
    for (const v of document.querySelectorAll('ytd-shorts video')) {
      try {
        v.pause();
      } catch {}
    }
  }

  function dispatchWatchNavigate(vid) {
    const app = document.querySelector('ytd-app');
    if (!app) return false;

    const endpoint = buildWatchEndpoint(vid);
    const url = endpoint.commandMetadata.webCommandMetadata.url;
    if (url === lastConvertedUrl && Date.now() - lastConvertedAt < DEDUP_MS) return false;

    pauseShortsPlayers();
    lastConvertedUrl = url;
    lastConvertedAt = Date.now();
    lastWatchId = vid;

    app.dispatchEvent(
      new CustomEvent('yt-navigate', {
        bubbles: true,
        composed: true,
        detail: { endpoint },
      })
    );
    return true;
  }

  function tryConvert(attempt = 0) {
    pendingTimer = null;

    if (document.hidden) {
      waitingForVisible = true;
      return;
    }

    const vid = getShortsId();
    if (!vid) {
      if (isSeedlessShorts() && attempt < MAX_ATTEMPTS) {
        pendingTimer = setTimeout(() => tryConvert(attempt + 1), RETRY_MS);
      }
      return;
    }

    if (!isAppReady()) {
      if (attempt < MAX_ATTEMPTS) {
        pendingTimer = setTimeout(() => tryConvert(attempt + 1), RETRY_MS);
      }
      return;
    }

    dispatchWatchNavigate(vid);
  }

  function scheduleConvert() {
    clearPending();
    const vid = getShortsId();
    if (vid && vid === skippingBackId) return; // Ignore late page updates until Back completes.
    skippingBackId = null;
    if (!vid) lastConvertedUrl = ''; // Deduplicate only within one Shorts visit.
    if (!vid && !isSeedlessShorts()) {
      waitingForVisible = false;
      return;
    }
    if (document.hidden) {
      waitingForVisible = true;
      return;
    }
    waitingForVisible = false;
    pendingTimer = setTimeout(() => tryConvert(0), DEBOUNCE_MS);
  }

  function onNavigate() {
    syncLastWatchId();
    scheduleConvert();
  }

  function onPopState() {
    clearPending();
    const vid = getShortsId();
    // Avoid trapping Back navigation when returning from /watch?v=<vid> to /shorts/<vid>.
    if (vid && lastWatchId === vid) {
      pauseShortsPlayers();
      lastWatchId = null;
      skippingBackId = vid;
      waitingForVisible = false;
      try {
        history.back();
      } catch {}
      return;
    }
    syncLastWatchId();
    scheduleConvert();
  }

  function onVisibilityChange() {
    if (!document.hidden && waitingForVisible) {
      waitingForVisible = false;
      scheduleConvert();
    }
  }

  function onCurrentEntryChange(event) {
    if (event?.navigationType === 'traverse') return;
    onNavigate();
  }

  // Catch History API transitions (e.g. seedless /shorts -> /shorts/<ID>) where
  // yt-navigate-finish may not fire again.
  for (const method of ['pushState', 'replaceState']) {
    try {
      const original = history[method];
      if (typeof original !== 'function') continue;
      history[method] = function(...args) {
        const prev = location.pathname + location.search;
        const result = Reflect.apply(original, this, args);
        if (location.pathname + location.search !== prev) {
          onNavigate();
        }
        return result;
      };
    } catch {
      // Leave History untouched if another extension locked it.
    }
  }

  document.addEventListener('yt-navigate-finish', onNavigate);
  document.addEventListener('yt-page-data-updated', onNavigate);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onPopState);
  try {
    window.navigation?.addEventListener?.('currententrychange', onCurrentEntryChange);
  } catch {}

  onNavigate();
})();
