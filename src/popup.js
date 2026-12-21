"use strict";

(() => {
  const STORAGE_KEY = "xvrSettings";
  const DEFAULTS = { showViews: true, showVelocity: true };

  function detectLocale() {
    const lang = (navigator.language || "en").toLowerCase();
    if (lang.startsWith("zh-hant") || lang.startsWith("zh-tw") || lang.startsWith("zh-hk")) return "zh-hant";
    if (lang.startsWith("zh")) return "zh-hans";
    if (lang.startsWith("ja")) return "ja";
    return "en";
  }

  function copyFor(locale) {
    if (locale === "zh-hans") {
      return {
        viewsLabel: "显示曝光量",
        viewsDesc: "在推文底部操作栏补回原生风格曝光量",
        velocityLabel: "显示实时流速",
        velocityDesc: "48 小时内推文右上角显示每小时流速与 24h 预测",
        active: "切换即时生效，无需刷新 X 页面",
        paused: "两项显示均已关闭，可随时重新开启",
      };
    }
    if (locale === "zh-hant") {
      return {
        viewsLabel: "顯示觀看次數",
        viewsDesc: "在貼文底部操作列補回原生風格觀看次數",
        velocityLabel: "顯示即時流速",
        velocityDesc: "48 小時內貼文右上角顯示每小時流速與 24h 預測",
        active: "切換即時生效，無需重新整理 X 頁面",
        paused: "兩項顯示均已關閉，可隨時重新開啟",
      };
    }
    if (locale === "ja") {
      return {
        viewsLabel: "表示回数を表示",
        viewsDesc: "投稿下部のアクションバーに表示回数を復元します",
        velocityLabel: "リアルタイム流速を表示",
        velocityDesc: "48時間以内の投稿右上に時速と24時間予測を表示します",
        active: "変更はリロード不要で即座に反映されます",
        paused: "両方の表示がオフになっています",
      };
    }
    return {
      viewsLabel: "Show view counts",
      viewsDesc: "Restore native-style view counts in the post action bar",
      velocityLabel: "Show live velocity",
      velocityDesc: "Show hourly view velocity & 24h forecast on posts under 48h",
      active: "Changes apply instantly — no reload needed",
      paused: "Both displays are turned off",
    };
  }

  const locale = detectLocale();
  const t = copyFor(locale);
  const toggleViews = document.getElementById("toggleViews");
  const toggleVelocity = document.getElementById("toggleVelocity");
  const statusEl = document.getElementById("status");
  const versionEl = document.getElementById("version");

  document.documentElement.lang = locale === "zh-hans" ? "zh-CN" : locale === "zh-hant" ? "zh-TW" : locale;
  document.getElementById("viewsLabel").textContent = t.viewsLabel;
  document.getElementById("viewsDesc").textContent = t.viewsDesc;
  document.getElementById("velocityLabel").textContent = t.velocityLabel;
  document.getElementById("velocityDesc").textContent = t.velocityDesc;
  if (versionEl) {
    const ver = chrome.runtime?.getManifest?.().version;
    versionEl.textContent = ver ? `v${ver}` : "";
  }

  function renderStatus(settings) {
    statusEl.textContent = !settings.showViews && !settings.showVelocity ? t.paused : t.active;
  }

  function applySettings(raw) {
    const settings = {
      showViews: raw?.showViews !== false,
      showVelocity: raw?.showVelocity !== false,
    };
    toggleViews.checked = settings.showViews;
    toggleVelocity.checked = settings.showVelocity;
    renderStatus(settings);
  }

  function save() {
    const next = {
      showViews: Boolean(toggleViews.checked),
      showVelocity: Boolean(toggleVelocity.checked),
    };
    renderStatus(next);
    void chrome.storage?.local?.set({ [STORAGE_KEY]: next });
  }

  toggleViews.addEventListener("change", save);
  toggleVelocity.addEventListener("change", save);

  chrome.storage?.local?.get(STORAGE_KEY).then(data => {
    applySettings(data?.[STORAGE_KEY] ?? DEFAULTS);
  }).catch(() => applySettings(DEFAULTS));

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue ?? DEFAULTS);
    }
  });
})();
