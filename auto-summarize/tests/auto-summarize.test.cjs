const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { createContext, runInContext } = require("node:vm");

const source = readFileSync(resolve(__dirname, "../yt-auto-summarize-multilang.user.js"), "utf8");
const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb";

function continuationFor(type, sourceKind) {
  const padding = new Array(28).fill(0x08);
  const innerBytes = Buffer.from([...padding, 0x2a, 0x06, 0x08, 0x01, 0x10, type, 0x28, sourceKind]);
  const inner = innerBytes.toString("base64url");
  return Buffer.from(`\x0a(${inner}`, "latin1").toString("base64url");
}

function suggestedPromptData(token) {
  return {
    suggestedPromptType: "SUGGESTED_PROMPT_TYPE_CARD",
    rendererContext: {
      commandContext: {
        onTap: {
          innertubeCommand: {
            commandExecutorCommand: {
              commands: [
                { formDataDecoratorCommand: { command: { continuationCommand: { token } } } },
              ],
            },
          },
        },
      },
    },
  };
}

function makeButton({ label = "", ariaLabel, visible = true, continuation, data, onTap, parentData, classes = [], role, clicks = [] } = {}) {
  const el = {
    textContent: label,
    classList: { contains: name => classes.includes(name) },
    getAttribute: name => name === "aria-label" ? (ariaLabel ?? null) : name === "role" ? (role ?? null) : null,
    getClientRects: () => visible ? [{ width: 10, height: 10 }] : [],
    closest: selector => selector === "button-view-model.you-chat-entrypoint-button" && classes.includes("you-chat-entrypoint-button") ? el : null,
    click() { clicks.push(this); },
    parentElement: parentData ? { data: parentData, parentElement: null } : null,
    data: data ?? (continuation ? { continuation } : onTap ? { onTap } : undefined),
  };
  return el;
}

function fixture({ url = `/watch?v=${A}`, videoId = A, readableData = true, actionsVisible: initialActionsVisible = true, lang = "en" } = {}) {
  const listeners = new Map();
  const observers = new Set();
  const timers = new Set();
  const askClicks = [];
  const chipClicks = [];

  let currentWatchId = videoId;
  let actionsVisible = initialActionsVisible;
  let askButton = null;
  let panelChips = [];
  let panelOtherControls = [];
  let panelPresent = false;

  const panelEl = {
    querySelectorAll(selector) {
      if (!panelPresent) return [];
      const parts = selector.split(",").map(s => s.trim());
      if (parts.includes("button") || parts.includes("[role='button']")) {
        return [...panelChips, ...panelOtherControls];
      }
      return panelChips.filter(chip => {
        const expected = chip._kind === "suggested-prompt"
          ? "yt-suggested-prompt-view-model button"
          : "you-chat-item-view-model button";
        return parts.includes(expected);
      });
    },
    querySelector(selector) {
      if (!panelPresent) return null;
      const parts = selector.split(",").map(s => s.trim());
      return panelChips.find(chip => {
        const expected = chip._kind === "suggested-prompt"
          ? "yt-suggested-prompt-view-model button"
          : "you-chat-chips-data button";
        return parts.includes(expected);
      }) || null;
    },
  };

  function makeMenuEl() {
    if (!readableData) return {};
    return {
      data: {
        flexibleItems: askButton ? [{
          menuFlexibleItemRenderer: {
            topLevelButton: {
              buttonViewModel: {
                onTap: { innertubeCommand: { showEngagementPanelEndpoint: { panelIdentifier: "PAyouchat" } } },
              },
            },
          },
        }] : [],
      },
    };
  }

  const actionsRowEl = {
    querySelectorAll(selector) {
      if (selector !== "button") return [];
      return actionsVisible ? [makeButton({ label: "Like", visible: true })] : [];
    },
  };

  const metadataEl = {
    querySelector(selector) {
      if (selector === "#actions ytd-menu-renderer") return makeMenuEl();
      if (selector === "#top-level-buttons-computed") return actionsRowEl;
      if (selector.includes("yt-video-description-youchat-section-view-model")) return null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "#flexible-item-buttons button, #top-level-buttons-computed button") {
        return askButton ? [askButton] : [];
      }
      return [];
    },
  };

  const watchFlexyEl = {
    getAttribute: name => name === "video-id" ? currentWatchId : null,
  };

  const ctx = createContext({
    location: new URL(url, "https://www.youtube.com"),
    URLSearchParams,
    atob,
    console: { debug() {} },
    getComputedStyle: () => ({ visibility: "visible" }),
    setTimeout(fn) {
      const id = { fn, cleared: false };
      timers.add(id);
      return id;
    },
    clearTimeout(id) {
      if (id) id.cleared = true;
      timers.delete(id);
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    },
    document: {
      hidden: false,
      documentElement: { lang },
      body: {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (list) listeners.set(type, list.filter(item => item !== fn));
      },
      querySelector(selector) {
        if (selector === "ytd-watch-flexy") return watchFlexyEl;
        if (selector === "ytd-watch-metadata") return metadataEl;
        if (selector === "ytd-engagement-panel-section-list-renderer[target-id='PAyouchat']") {
          return panelPresent ? panelEl : null;
        }
        return null;
      },
      querySelectorAll: () => [],
    },
  });

  function setAskAvailable(enabled = true) {
    askButton = enabled ? makeButton({
      label: "Ask",
      classes: ["you-chat-entrypoint-button"],
      onTap: readableData ? { innertubeCommand: { showEngagementPanelEndpoint: { panelIdentifier: "PAyouchat" } } } : undefined,
      clicks: askClicks,
    }) : null;
    if (askButton) {
      const origClick = askButton.click.bind(askButton);
      askButton.click = () => {
        origClick();
        panelPresent = true;
      };
    }
  }

  function setChips(specs) {
    panelPresent = true;
    panelChips = specs.map(spec => {
      const btn = makeButton({
        label: spec.label,
        visible: spec.visible ?? true,
        continuation: spec.continuation,
        data: spec.data,
        clicks: chipClicks,
      });
      btn._kind = spec.kind || "you-chat-item";
      return btn;
    });
  }

  function setOtherControls(specs) {
    panelPresent = true;
    panelOtherControls = specs.map(spec => makeButton({
      label: spec.label,
      role: spec.role,
      visible: spec.visible ?? true,
      clicks: chipClicks,
    }));
  }

  async function flush() {
    for (let i = 0; i < 6; i++) {
      for (const observer of [...observers]) observer.cb();
      await Promise.resolve();
      await new Promise(resolveImmediate => setImmediate(resolveImmediate));
    }
  }

  function navigate(nextUrl, nextVideoId = new URL(nextUrl, "https://www.youtube.com").searchParams.get("v")) {
    ctx.location.href = new URL(nextUrl, ctx.location).href;
    currentWatchId = nextVideoId;
    for (const fn of listeners.get("yt-navigate-finish") || []) fn();
  }

  function expireTimers() {
    for (const timer of [...timers]) {
      timers.delete(timer);
      if (!timer.cleared) timer.fn();
    }
  }

  setAskAvailable(true);
  runInContext(source, ctx);

  return {
    askClicks,
    chipClicks,
    observers,
    setAskAvailable,
    setChips,
    setOtherControls,
    setHidden(v) {
      ctx.document.hidden = v;
      for (const fn of listeners.get("visibilitychange") || []) fn();
    },
    setActionsVisible(v) { actionsVisible = v; },
    setPanelPresent(v) { panelPresent = v; },
    flush,
    navigate,
    expireTimers,
  };
}

test("readable chip data ignores generated questions even with summarize wording until real summarize chip appears", async () => {
  const f = fixture({ readableData: true });
  await f.flush();
  assert.equal(f.askClicks.length, 1);

  f.setChips([
    { label: "How does the speaker summarize the findings?", continuation: continuationFor(1, 6) },
    { label: "Summarize the video", continuation: continuationFor(1, 6) },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 0);

  f.setChips([
    { label: "How does the speaker summarize the findings?", continuation: continuationFor(1, 6) },
    { label: "Summarize the video", continuation: continuationFor(1, 1) },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 1);
  assert.equal(f.chipClicks[0].textContent, "Summarize the video");
});

test("DOM label fallback rejects English generated questions but accepts Summarize/Summarise video chips", async () => {
  for (const label of ["How does the speaker summarize the findings?", "Summarization ideas"]) {
    const f = fixture({ readableData: false });
    await f.flush();
    f.setOtherControls([{ label, role: "button" }]);
    await f.flush();
    assert.equal(f.chipClicks.length, 0);
  }

  for (const label of ["Summarize the video", "Summarise the video", "동영상을 요약해 줘"]) {
    const f = fixture({ readableData: false });
    await f.flush();
    f.setOtherControls([{ label, role: "button" }]);
    await f.flush();
    assert.equal(f.chipClicks.length, 1);
    assert.equal(f.chipClicks[0].textContent, label);
  }
});

test("leaving to Home and returning to the same video summarizes again, while duplicate navigation skips", async () => {
  const f = fixture();
  f.setChips([{ label: "Summarize the video", continuation: continuationFor(1, 1) }]);
  await f.flush();
  assert.equal(f.askClicks.length, 1);
  assert.equal(f.chipClicks.length, 1);

  f.navigate(`/watch?v=${A}`, A);
  await f.flush();
  assert.equal(f.askClicks.length, 1);
  assert.equal(f.chipClicks.length, 1);

  f.navigate("/", null);
  await f.flush();
  f.setPanelPresent(false);
  f.navigate(`/watch?v=${A}`, A);
  await f.flush();
  f.setChips([{ label: "Summarize the video", continuation: continuationFor(1, 1) }]);
  await f.flush();
  assert.equal(f.askClicks.length, 2);
  assert.equal(f.chipClicks.length, 2);
});

test("leaving /watch while waiting cancels in-flight observers so late DOM changes do not click", async () => {
  const f = fixture({ actionsVisible: false });
  await f.flush();
  assert.equal(f.observers.size, 1);

  f.navigate("/", null);
  await f.flush();
  assert.equal(f.observers.size, 0);

  f.setActionsVisible(true);
  f.setChips([{ label: "Summarize the video", continuation: continuationFor(1, 1) }]);
  await f.flush();
  assert.equal(f.askClicks.length, 0);
  assert.equal(f.chipClicks.length, 0);
});

test("mixed panel with readable generated chip and label-only Summarize chip still clicks Summarize", async () => {
  const f = fixture({ readableData: true });
  await f.flush();
  assert.equal(f.askClicks.length, 1);

  f.setChips([
    { label: "How does the speaker summarize the findings?", continuation: continuationFor(1, 6) },
    { label: "Summarize the video" },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 1);
  assert.equal(f.chipClicks[0].textContent, "Summarize the video");
});

test("label fallback rejects mid-sentence summarize questions and prefers exact Summarize chip over longer match", async () => {
  const f = fixture({ readableData: false, lang: "en-US" });
  await f.flush();

  f.setChips([{ label: "How would you summarize the video in one sentence?" }]);
  await f.flush();
  assert.equal(f.chipClicks.length, 0);

  f.setChips([
    { label: "How would you summarize the video in one sentence?" },
    { label: "Summarize the video in 3 bullets" },
    { label: "Summarize the video" },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 1);
  assert.equal(f.chipClicks[0].textContent, "Summarize the video");

  const mixed = fixture({ readableData: true, lang: "en-US" });
  await mixed.flush();
  mixed.setChips([
    { label: "Quiz me", continuation: continuationFor(1, 6) },
    { label: "How would you summarize the video in one sentence?" },
    { label: "Summarize the video" },
  ]);
  await mixed.flush();
  assert.equal(mixed.chipClicks.length, 1);
  assert.equal(mixed.chipClicks[0].textContent, "Summarize the video");
});

test("isolated world skips position fallback for supported UI languages and uses it only for unsupported or unknown languages", async () => {
  for (const [lang, expected] of [
    ["en-US", "Summarize the video"],
    ["ko-KR", "동영상을 요약해 줘"],
    ["zh-Hans-CN", "总结视频"],
    ["es-419", "Resume el video"],
  ]) {
    const f = fixture({ readableData: false, lang });
    await f.flush();

    f.setChips([{ label: "Why did the team change plans?" }]);
    await f.flush();
    assert.equal(f.chipClicks.length, 0);

    f.setChips([
      { label: "Why did the team change plans?" },
      { label: expected },
    ]);
    await f.flush();
    assert.equal(f.chipClicks.length, 1);
    assert.equal(f.chipClicks[0].textContent, expected);
  }

  for (const lang of ["it-IT", ""]) {
    const f = fixture({ readableData: false, lang });
    await f.flush();

    f.setChips([{ label: "Riassumi il video" }]);
    await f.flush();
    assert.equal(f.chipClicks.length, 1);
    assert.equal(f.chipClicks[0].textContent, "Riassumi il video");
  }
});

test("supports 2026-12 yt-suggested-prompt-view-model tokens and rejects non-summarize prompts even if mislabeled", async () => {
  const f = fixture({ readableData: true, lang: "it-IT" });
  await f.flush();
  assert.equal(f.askClicks.length, 1);

  f.setChips([
    {
      kind: "suggested-prompt",
      label: "Summarize the video",
      data: suggestedPromptData(continuationFor(25, 1)),
    },
    {
      kind: "suggested-prompt",
      label: "Summarize the video",
      data: suggestedPromptData(continuationFor(3, 1)),
    },
    {
      kind: "suggested-prompt",
      label: "Summarize the video",
      data: suggestedPromptData(continuationFor(1, 6)),
    },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 0);

  f.setChips([
    {
      kind: "suggested-prompt",
      label: "Cos'è successo?",
      data: suggestedPromptData(continuationFor(25, 1)),
    },
    {
      kind: "suggested-prompt",
      label: "Riassumi il video",
      data: suggestedPromptData(continuationFor(1, 1)),
    },
  ]);
  await f.flush();
  assert.equal(f.chipClicks.length, 1);
  assert.equal(f.chipClicks[0].textContent, "Riassumi il video");
});

test("isolated world handles yt-suggested-prompt-view-model without legacy you-chat-chips-data", async () => {
  const ko = fixture({ readableData: false, lang: "ko-KR" });
  await ko.flush();
  ko.setChips([{ kind: "suggested-prompt", label: "관련 콘텐츠를 추천해 줘" }]);
  await ko.flush();
  assert.equal(ko.chipClicks.length, 0);

  ko.setChips([
    { kind: "suggested-prompt", label: "관련 콘텐츠를 추천해 줘" },
    { kind: "suggested-prompt", label: "동영상을 요약해 줘" },
  ]);
  await ko.flush();
  assert.equal(ko.chipClicks.length, 1);
  assert.equal(ko.chipClicks[0].textContent, "동영상을 요약해 줘");

  const it = fixture({ readableData: false, lang: "it-IT" });
  await it.flush();
  it.setChips([
    { kind: "suggested-prompt", label: "Riassumi il video" },
    { kind: "suggested-prompt", label: "Contenuti correlati" },
  ]);
  await it.flush();
  assert.equal(it.chipClicks.length, 1);
  assert.equal(it.chipClicks[0].textContent, "Riassumi il video");
});

test("retries timed-out actions on tab return or a late navigation finish, without opening Ask twice", async () => {
  for (const hidden of [false, true]) {
    const f = fixture({ actionsVisible: false });
    f.setHidden(hidden);
    f.expireTimers();
    await f.flush();
    assert.equal(f.observers.size, 0);
    f.setActionsVisible(true);
    if (hidden) f.setHidden(false);
    else f.navigate(`/watch?v=${A}`);
    await f.flush();
    f.navigate(`/watch?v=${A}`);
    f.setChips([{ label: "Summarize the video" }]);
    await f.flush();
    assert.equal(f.askClicks.length, 1);
    assert.equal(f.chipClicks.length, 1);
  }
});

test("a cancelled actions wait cannot clear the next video's duplicate guard", async () => {
  const f = fixture({ actionsVisible: false });
  f.navigate(`/watch?v=${B}`);
  f.setActionsVisible(true);
  await f.flush();
  f.navigate(`/watch?v=${B}`);
  await f.flush();
  assert.equal(f.askClicks.length, 1);
});
