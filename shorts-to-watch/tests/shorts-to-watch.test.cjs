const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { createContext, runInContext } = require("node:vm");

const source = readFileSync(resolve(__dirname, "../yt-shorts-to-watch.user.js"), "utf8");
const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const LONG_TEXT = "YouTube ".repeat(20);

function fixture({
  url = `/shorts/${A}`,
  readyState = "complete",
  hasApp = true,
  hasPolymerController = false,
  bodyText = LONG_TEXT,
  hidden = false,
  videoCount = 2,
  withNavigationApi = true,
} = {}) {
  let now = 1_700_000_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const navListeners = new Map();
  const dispatched = [];
  let historyBackCalls = 0;
  let shortsPlayerPaused = 0;
  const videos = Array.from({ length: videoCount }, () => ({
    paused: 0,
    pause() { this.paused++; },
  }));

  let currentReadyState = readyState;
  let currentHasApp = hasApp;
  let currentHasPolymerController = hasPolymerController;
  let currentBodyText = bodyText;
  let currentHidden = hidden;

  const locationObj = new URL(url, "https://www.youtube.com");

  const appEl = {
    get polymerController() { return currentHasPolymerController ? {} : null; },
    dispatchEvent(event) {
      dispatched.push({ time: now, event });
      return true;
    },
  };

  const shortsPlayerEl = {
    pauseVideo() { shortsPlayerPaused++; },
  };

  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.composed = Boolean(init.composed);
      this.detail = init.detail;
    }
  }

  function addTo(map, type, fn) {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  }

  const historyObj = {
    pushState(_state, _title, nextUrl) {
      if (nextUrl !== undefined) locationObj.href = new URL(nextUrl, locationObj).href;
    },
    replaceState(_state, _title, nextUrl) {
      if (nextUrl !== undefined) locationObj.href = new URL(nextUrl, locationObj).href;
    },
    back() {
      historyBackCalls++;
    },
  };

  const navigationObj = withNavigationApi ? {
    addEventListener(type, fn) { addTo(navListeners, type, fn); },
  } : undefined;

  const windowObj = {
    addEventListener(type, fn) { addTo(winListeners, type, fn); },
    navigation: navigationObj,
  };

  const ctx = createContext({
    window: windowObj,
    history: historyObj,
    location: locationObj,
    URLSearchParams,
    Date: FakeDate,
    CustomEvent: FakeCustomEvent,
    setTimeout(fn, delay = 0) {
      const id = nextTimerId++;
      timers.set(id, { fn, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    document: {
      get readyState() { return currentReadyState; },
      get hidden() { return currentHidden; },
      body: {
        get textContent() { return currentBodyText; },
        get innerText() { throw new Error("innerText should not be accessed"); },
      },
      addEventListener(type, fn) { addTo(docListeners, type, fn); },
      querySelector(selector) {
        if (selector === "ytd-app") return currentHasApp ? appEl : null;
        if (selector === "#shorts-player") return shortsPlayerEl;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === "ytd-shorts video") return videos;
        return [];
      },
    },
  });

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let nextId = null;
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at)) {
          nextId = id;
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      now = Math.max(now, nextEntry.at);
      timers.delete(nextId);
      nextEntry.fn();
    }
    now = target;
  }

  function emitDoc(type, nextUrl) {
    if (nextUrl !== undefined) locationObj.href = new URL(nextUrl, locationObj).href;
    for (const fn of docListeners.get(type) || []) fn();
  }

  function emitPopState(nextUrl) {
    if (nextUrl !== undefined) locationObj.href = new URL(nextUrl, locationObj).href;
    for (const fn of winListeners.get("popstate") || []) fn();
  }

  function emitCurrentEntryChange(nextUrl, navigationType = "replace") {
    if (nextUrl !== undefined) locationObj.href = new URL(nextUrl, locationObj).href;
    for (const fn of navListeners.get("currententrychange") || []) fn({ navigationType });
  }

  runInContext(source, ctx);

  return {
    dispatched,
    videos,
    timers,
    history: historyObj,
    get historyBackCalls() { return historyBackCalls; },
    get shortsPlayerPaused() { return shortsPlayerPaused; },
    setUrl(nextUrl) { locationObj.href = new URL(nextUrl, locationObj).href; },
    setReadyState(v) { currentReadyState = v; },
    setHasApp(v) { currentHasApp = v; },
    setHasPolymerController(v) { currentHasPolymerController = v; },
    setBodyText(v) { currentBodyText = v; },
    setHidden(v) {
      currentHidden = v;
      for (const fn of docListeners.get("visibilitychange") || []) fn();
    },
    advance,
    emitDoc,
    emitPopState,
    emitCurrentEntryChange,
  };
}

test("converts /shorts/<id> and trailing-slash URLs to /watch via yt-navigate and pauses players", () => {
  for (const url of [`/shorts/${A}`, `/shorts/${A}/`]) {
    const f = fixture({ url });
    assert.equal(f.dispatched.length, 0);

    f.advance(200);
    assert.equal(f.dispatched.length, 1);
    assert.equal(f.shortsPlayerPaused, 1);
    assert.deepEqual(f.videos.map(v => v.paused), [1, 1]);

    const { event } = f.dispatched[0];
    assert.equal(event.type, "yt-navigate");
    assert.equal(event.bubbles, true);
    assert.equal(event.composed, true);
    assert.deepEqual(JSON.parse(JSON.stringify(event.detail)), {
      endpoint: {
        commandMetadata: {
          webCommandMetadata: {
            url: `/watch?v=${A}`,
            webPageType: "WEB_PAGE_TYPE_WATCH",
            rootVe: 3832,
          },
        },
        watchEndpoint: { videoId: A },
      },
    });
  }
});

test("preserves timestamp and playlist query params while dropping share tracking params", () => {
  const f = fixture({ url: `/shorts/${A}?t=1m30s&list=PL123&index=2&feature=share&si=xyz` });
  f.advance(200);
  assert.equal(f.dispatched.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.dispatched[0].event.detail)), {
    endpoint: {
      commandMetadata: {
        webCommandMetadata: {
          url: `/watch?v=${A}&list=PL123&index=2&t=90s`,
          webPageType: "WEB_PAGE_TYPE_WATCH",
          rootVe: 3832,
        },
      },
      watchEndpoint: {
        videoId: A,
        playlistId: "PL123",
        index: 1,
        startTimeSeconds: 90,
      },
    },
  });

  const f2 = fixture({ url: `/shorts/${B}?start=45` });
  f2.advance(200);
  assert.equal(f2.dispatched.length, 1);
  assert.equal(f2.dispatched[0].event.detail.endpoint.commandMetadata.webCommandMetadata.url, `/watch?v=${B}&t=45s`);
  assert.equal(f2.dispatched[0].event.detail.endpoint.watchEndpoint.startTimeSeconds, 45);
});

test("escapes Back navigation loop when returning from converted /watch to /shorts, while allowing Forward conversion", () => {
  const f = fixture({ url: "/" });
  f.emitDoc("yt-navigate-finish", `/shorts/${A}`);
  f.advance(200);
  assert.equal(f.dispatched.length, 1);

  // YouTube finishes navigating to /watch?v=A and user watches for 10 seconds.
  f.emitDoc("yt-navigate-finish", `/watch?v=${A}`);
  f.advance(10_000);

  // User presses Back -> returns to /shorts/A -> should step back past /shorts/A instead of re-converting.
  f.emitPopState(`/shorts/${A}`);
  f.advance(1000);
  assert.equal(f.historyBackCalls, 1);
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.shortsPlayerPaused, 2);

  // User landed back on /; pressing Forward into /shorts/A should convert again.
  f.emitPopState("/");
  f.emitPopState(`/shorts/${A}`);
  f.advance(200);
  assert.equal(f.dispatched.length, 2);
  assert.equal(f.dispatched[1].event.detail.endpoint.watchEndpoint.videoId, A);
});

test("waits while tab is hidden in background without timing out and converts once visible", () => {
  const f = fixture({ url: `/shorts/${A}`, hidden: true });
  f.advance(60_000);
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.timers.size, 0);

  f.setHidden(false);
  f.advance(200);
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.dispatched[0].event.detail.endpoint.watchEndpoint.videoId, A);
});

test("uses interactive polymerController or textContent without innerText, retries every 250ms, and caps at 40 attempts", () => {
  const fast = fixture({
    url: `/shorts/${A}`,
    readyState: "interactive",
    hasApp: true,
    hasPolymerController: true,
    bodyText: "",
  });
  fast.advance(200);
  assert.equal(fast.dispatched.length, 1);

  const f = fixture({ readyState: "loading", hasApp: false, bodyText: "short" });
  f.advance(200);
  assert.equal(f.dispatched.length, 0);

  f.setReadyState("interactive");
  f.advance(250);
  assert.equal(f.dispatched.length, 0);

  f.setHasApp(true);
  f.advance(250);
  assert.equal(f.dispatched.length, 0);

  f.setBodyText(LONG_TEXT);
  f.advance(250);
  assert.equal(f.dispatched.length, 1);

  const neverReady = fixture({ readyState: "loading", hasApp: false, bodyText: "" });
  neverReady.advance(20_000);
  assert.equal(neverReady.dispatched.length, 0);
  assert.equal(neverReady.timers.size, 0);
});

test("handles seedless /shorts resolution via replaceState, Navigation API, or delayed URL update", () => {
  // 1) Via history.replaceState
  const f1 = fixture({ url: "/shorts", withNavigationApi: false });
  f1.advance(200);
  assert.equal(f1.dispatched.length, 0);
  f1.history.replaceState(null, "", `/shorts/${A}`);
  f1.advance(200);
  assert.equal(f1.dispatched.length, 1);
  assert.equal(f1.dispatched[0].event.detail.endpoint.watchEndpoint.videoId, A);

  // 2) Via Chromium Navigation API currententrychange (ignoring traverse)
  const f2 = fixture({ url: "/" });
  f2.emitCurrentEntryChange(`/shorts/${A}`, "traverse");
  f2.advance(500);
  assert.equal(f2.dispatched.length, 0);

  f2.emitCurrentEntryChange(`/shorts/${A}`, "replace");
  f2.advance(200);
  assert.equal(f2.dispatched.length, 1);

  // 3) Via cached native replaceState (URL changes without invoking wrapped history.replaceState)
  const f3 = fixture({ url: "/shorts", withNavigationApi: false });
  f3.advance(200);
  assert.equal(f3.dispatched.length, 0);
  f3.setUrl(`/shorts/${B}`);
  f3.advance(250);
  assert.equal(f3.dispatched.length, 1);
  assert.equal(f3.dispatched[0].event.detail.endpoint.watchEndpoint.videoId, B);
});

test("deduplicates same Shorts id within 3000ms, cancels timer when leaving Shorts, and debounces rapid events", () => {
  const f = fixture({ url: `/shorts/${A}` });
  f.advance(100);
  assert.equal(f.timers.size, 1);
  f.emitDoc("yt-navigate-finish", "/");
  assert.equal(f.timers.size, 0);
  f.advance(500);
  assert.equal(f.dispatched.length, 0);

  // Debounce rapid events within 200ms
  f.emitDoc("yt-navigate-finish", `/shorts/${A}`);
  f.advance(100);
  f.emitDoc("yt-page-data-updated", `/shorts/${A}`);
  f.advance(100);
  assert.equal(f.dispatched.length, 0);
  f.advance(100);
  assert.equal(f.dispatched.length, 1);

  // Deduplicate same ID within 3000ms
  f.advance(500);
  f.emitDoc("yt-navigate-finish", `/shorts/${A}`);
  f.advance(300);
  assert.equal(f.dispatched.length, 1);

  // Different ID converts immediately
  f.emitDoc("yt-navigate-finish", `/shorts/${B}`);
  f.advance(200);
  assert.equal(f.dispatched.length, 2);
  assert.equal(f.dispatched[1].event.detail.endpoint.watchEndpoint.videoId, B);

  // Same ID after 3000ms converts again
  f.advance(3000);
  f.emitDoc("yt-navigate-finish", `/shorts/${B}`);
  f.advance(200);
  assert.equal(f.dispatched.length, 3);
});

test("ignores non-Shorts paths and malformed ids", () => {
  for (const url of ["/", `/watch?v=${A}`, "/shorts/short"]) {
    const f = fixture({ url });
    f.advance(1000);
    assert.equal(f.dispatched.length, 0);
    assert.equal(f.timers.size, 0);
  }
});

test("Back still skips a converted Short when YouTube updates its page before popstate", () => {
  const f = fixture({ url: `/watch?v=${A}` });
  f.emitCurrentEntryChange(`/shorts/${A}`, "traverse");
  f.emitCurrentEntryChange(`/shorts/${A}`, "replace");
  f.emitDoc("yt-page-data-updated");
  f.emitDoc("yt-navigate-finish");
  f.emitPopState();
  // A late update on the skipped entry must not restart conversion while Back is pending.
  f.emitDoc("yt-navigate-finish");
  f.advance(250);
  assert.equal(f.historyBackCalls, 1);
  assert.equal(f.shortsPlayerPaused, 1);
  assert.equal(f.dispatched.length, 0);
});

test("a new visit to the same Short within 3 seconds converts once, even after a quick Back", () => {
  for (const separateEntry of [false, true]) {
    const f = fixture();
    f.advance(200);
    f.emitDoc("yt-navigate-finish", `/watch?v=${A}`);
    if (separateEntry) f.emitPopState(`/shorts/${A}`);
    f.emitPopState("/");
    f.history.pushState(null, "", `/shorts/${A}`);
    f.advance(200);
    f.emitDoc("yt-navigate-finish");
    f.advance(200);
    assert.equal(f.historyBackCalls, separateEntry ? 1 : 0);
    assert.equal(f.dispatched.length, 2);
  }
});

test("a new timestamp or playlist is not a duplicate of the previous Shorts target", () => {
  const f = fixture();
  f.advance(200);
  f.history.pushState(null, "", `/shorts/${A}?t=42&list=PL123`);
  f.advance(200);
  f.history.replaceState(null, "", `/shorts/${A}?start=42s&list=PL123&si=tracking`);
  f.advance(200);
  assert.equal(f.dispatched.length, 2);
  assert.equal(f.dispatched[1].event.detail.endpoint.commandMetadata.webCommandMetadata.url, `/watch?v=${A}&list=PL123&t=42s`);
});
