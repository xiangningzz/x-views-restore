"use strict";

(() => {
  const {
    snowflakeTimestamp,
    computeVelocity,
    formatVelocity,
    createObservationStore,
  } = globalThis.XViewsVelocity;

  const MESSAGE_VIEWS = "xvr-post-views";
  const MESSAGE_PROBE = "xvr-probe-views";
  const SLOT_CLASS = "xvr-views-slot";
  const PILL_CLASS = "xvr-views-pill";
  const COUNT_CLASS = "xvr-views-count";
  const VELOCITY_CLASS = "xvr-velocity";
  const HOVERCARD_CLASS = "xvr-hovercard";
  const THEME_ATTR = "data-xvr-theme";
  const BAR_CHART_PATH = "M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z";
  const FLAME_PATH = "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z";
  const STATUS_PAGE_PATTERN = /^\/[^/]+\/status\/\d+(?:\/|$)/i;
  const VIEW_LABEL_PATTERN = /观看|觀看|浏览|瀏覽|查看|曝光|件の表示|조회|\bviews?\b|\bimpressions?\b|帖子分析|analytics/i;
  const TRAILING_ACTION_PATTERN = /书签|書籤|分享|ブックマーク|共有|북마크|공유|bookmark|share/i;
  const MORE_BUTTON_PATTERN = /^(?:更多|more|もっと見る|더 보기)$/i;
  const numberFormatter = new Intl.NumberFormat();

  const pageViews = new Map();
  const hoverMetrics = new Map();
  const probedAt = new Map();
  const blockedVelocityWidth = new WeakMap();
  const obsStore = createObservationStore("xvr_velocity_obs_v1", 300);
  const MIN_VELOCITY_ARTICLE_WIDTH = 450;
  const MIN_BAR_FALLBACK_ARTICLE_WIDTH = 480;
  const MIN_BAR_FALLBACK_WIDTH = 420;
  const MIN_HEADER_AUTHOR_WIDTH = 160;
  const EST_VELOCITY_PILL_WIDTH = 86;
  const SETTINGS_KEY = "xvrSettings";
  let settings = { showViews: true, showVelocity: true };
  let settingsReady = !globalThis.chrome?.storage?.local;
  let queued = false;
  let hovercardEl = null;
  let activeAnchor = null;
  let showTimer = null;
  let hideTimer = null;

  function parseCompactCount(text) {
    if (typeof text !== "string" || !text) return null;
    const match = /([\d,，]+(?:\.\d+)?)\s*([KMB万萬亿億]?)/i.exec(text.trim());
    if (!match) return null;
    const units = { "": 1, K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
    const unit = match[2].toUpperCase();
    const value = Math.round(Number(match[1].replace(/[,，]/g, "")) * (units[unit] ?? units[match[2]] ?? 1));
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function parseViews(text) {
    if (typeof text !== "string" || !text) return null;
    const label = text
      .trim()
      .replace(/[。.,，]\s*(?:查看帖子分析|查看貼文分析|view post analytics|ポストのアナリティクスを表示|게시물 애널리틱스 보기)[。.]?$/i, "");
    const match = /^([\d,，]+(?:\.\d+)?)\s*([KMB万萬亿億]?)(?:\s*(?:次)?(?:浏览(?:量|次数)?|瀏覽(?:量|次數)?|查看(?:次数)?|观看(?:次数)?|觀看(?:次數)?|曝光|件の表示|조회|views?|impressions?))?$/i.exec(label);
    if (!match) return null;
    const units = { "": 1, K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
    const unitKey = match[2].toUpperCase();
    const unitScale = units[unitKey] ?? units[match[2]] ?? 1;
    const value = Math.round(Number(match[1].replace(/[,，]/g, "")) * unitScale);
    if (!Number.isSafeInteger(value) || value < 0) return null;
    const approximate = Boolean(match[2]);
    if (!approximate) return { value, approximate: false };
    const decIndex = match[1].indexOf(".");
    const decimals = decIndex >= 0 ? match[1].length - decIndex - 1 : 0;
    const step = Math.max(1, Math.round(unitScale / Math.pow(10, decimals)));
    return { value, approximate: true, step };
  }

  function parseGroupViews(text) {
    if (typeof text !== "string" || !text) return null;
    const match = /(?:^|[\s、,，·•])([\d,，]+(?:\.\d+)?)\s*([KMB万萬亿億]?)\s*(?:次)?(?:观看(?:次数)?|觀看(?:次數)?|浏览(?:量|次数)?|瀏覽(?:量|次數)?|查看(?:次数)?|曝光|件の表示|조회|views?|impressions?)(?=$|[\s。.,，、·•])/i.exec(text);
    if (!match) return null;
    return parseViews(`${match[1]}${match[2]}`);
  }

  function isCompatibleExact(exactViews, approxMetric) {
    if (!Number.isSafeInteger(exactViews) || exactViews < 0) return false;
    if (!approxMetric || !approxMetric.approximate) return true;
    const step = Number.isFinite(approxMetric.step) && approxMetric.step > 0
      ? approxMetric.step
      : Math.max(100, Math.round(approxMetric.value * 0.1));
    const minBound = Math.max(0, approxMetric.value - Math.floor(step / 2));
    const maxBound = approxMetric.value + Math.max(step * 2, Math.round(approxMetric.value * 0.25));
    return exactViews >= minBound && exactViews <= maxBound;
  }

  function pickBestMetric(candidates) {
    return candidates.find(item => item && Number.isSafeInteger(item.value) && item.value >= 0 && !item.approximate)
      ?? candidates.find(item => item && Number.isSafeInteger(item.value) && item.value >= 0)
      ?? null;
  }

  function detectLocale() {
    const lang = (document.documentElement.lang || navigator.language || "en").toLowerCase();
    if (lang.startsWith("zh-hant") || lang.startsWith("zh-tw") || lang.startsWith("zh-hk")) return "zh-hant";
    if (lang.startsWith("zh")) return "zh-hans";
    if (lang.startsWith("ja")) return "ja";
    return "en";
  }

  function formatViews(views) {
    if (!Number.isFinite(views) || views < 0) return "";
    const rounded = Math.round(views);
    const locale = detectLocale();
    if (locale === "zh-hans" || locale === "zh-hant" || locale === "ja") {
      if (rounded < 10_000) return String(rounded);
      const tenK = locale === "zh-hant" ? "萬" : "万";
      const hundredM = locale === "zh-hans" ? "亿" : "億";
      if (rounded < 100_000_000) return `${(Math.floor(rounded / 1000) / 10).toFixed(1).replace(/\.0$/, "")}${tenK}`;
      return `${(Math.floor(rounded / 10_000_000) / 10).toFixed(1).replace(/\.0$/, "")}${hundredM}`;
    }
    if (rounded < 1_000) return String(rounded);
    if (rounded < 10_000) return numberFormatter.format(rounded);
    if (rounded < 1_000_000) return `${(Math.floor(rounded / 100) / 10).toFixed(1).replace(/\.0$/, "")}K`;
    if (rounded < 1_000_000_000) return `${(Math.floor(rounded / 100_000) / 10).toFixed(1).replace(/\.0$/, "")}M`;
    return `${(Math.floor(rounded / 100_000_000) / 10).toFixed(1).replace(/\.0$/, "")}B`;
  }

  function formatTooltip(views) {
    const exact = numberFormatter.format(views);
    const locale = detectLocale();
    if (locale === "zh-hans") return `曝光量 ${exact}`;
    if (locale === "zh-hant") return `觀看次數 ${exact}`;
    if (locale === "ja") return `${exact} 件の表示`;
    return `${exact} views`;
  }

  function formatAge(ageHours, locale) {
    if (!Number.isFinite(ageHours) || ageHours < 0) return "";
    if (ageHours < 1) {
      const mins = Math.max(1, Math.round(ageHours * 60));
      if (locale === "zh-hans") return `${mins} 分钟`;
      if (locale === "zh-hant") return `${mins} 分鐘`;
      if (locale === "ja") return `${mins}分`;
      return `${mins}m`;
    }
    const shown = ageHours >= 10 ? String(Math.round(ageHours)) : ageHours.toFixed(1).replace(/\.0$/, "");
    if (locale === "zh-hans") return `${shown} 小时`;
    if (locale === "zh-hant") return `${shown} 小時`;
    if (locale === "ja") return `${shown}時間`;
    return `${shown}h`;
  }

  function formatVelocityTitle(vel, locale) {
    const isZhHans = locale === "zh-hans";
    const isZhHant = locale === "zh-hant";
    const isJa = locale === "ja";
    const rateText = formatVelocity(vel.rate);
    const projText = vel.within24h && vel.projected24h !== null ? formatViews(vel.projected24h) : null;
    if (isZhHans) return projText ? `当前流速 ${rateText} · 预计 24h 曝光 ${projText}` : `当前流速 ${rateText}`;
    if (isZhHant) return projText ? `目前流速 ${rateText} · 預計 24h 觀看 ${projText}` : `目前流速 ${rateText}`;
    if (isJa) return projText ? `現在 ${rateText} · 24h予測 ${projText}` : `現在 ${rateText}`;
    return projText ? `Velocity ${rateText} · 24h forecast ${projText}` : `Velocity ${rateText}`;
  }

  function copyForLocale(locale) {
    if (locale === "zh-hans") {
      return {
        titles: { none: "实时流速", hot: "正在升温", rocket: "正在爆" },
        rate: "当前流速",
        trends: { accelerating: "加速 ↑", steady: "平稳", cooling: "回落 ↓" },
        projected: "预计 24h 曝光",
        past24h: "已满 24h",
        views: "当前曝光",
        age: "已发布",
        footMeasured: (mins, delta) => `基于最近 ${mins} 分钟实测增量（+${delta}）校准`,
        footEstimated: age => `基于发帖 ${age} 衰减模型估算`,
      };
    }
    if (locale === "zh-hant") {
      return {
        titles: { none: "即時流速", hot: "正在升溫", rocket: "正在爆" },
        rate: "目前流速",
        trends: { accelerating: "加速 ↑", steady: "平穩", cooling: "回落 ↓" },
        projected: "預計 24h 觀看",
        past24h: "已滿 24h",
        views: "目前觀看",
        age: "已發布",
        footMeasured: (mins, delta) => `基於最近 ${mins} 分鐘實測增量（+${delta}）校準`,
        footEstimated: age => `基於發文 ${age} 衰減模型估算`,
      };
    }
    if (locale === "ja") {
      return {
        titles: { none: "現在の流速", hot: "上昇中", rocket: "急上昇" },
        rate: "現在の流速",
        trends: { accelerating: "加速 ↑", steady: "安定", cooling: "減速 ↓" },
        projected: "24時間予測",
        past24h: "24時間経過",
        views: "現在の表示",
        age: "投稿経過",
        footMeasured: (mins, delta) => `直近 ${mins} 分の実測増分（+${delta}）で補正`,
        footEstimated: age => `投稿後 ${age} の減衰モデルで推定`,
      };
    }
    return {
      titles: { none: "Velocity", hot: "Heating up", rocket: "Going viral" },
      rate: "Velocity",
      trends: { accelerating: "Rising ↑", steady: "Steady", cooling: "Cooling ↓" },
      projected: "24h forecast",
      past24h: "Past 24h",
      views: "Current views",
      age: "Published",
      footMeasured: (mins, delta) => `Calibrated from +${delta} views over ${mins}m`,
      footEstimated: age => `Estimated via 8h decay model (${age} old)`,
    };
  }

  function syncThemeAttr() {
    const bg = document.body ? getComputedStyle(document.body).backgroundColor : "";
    const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (!match) return;
    const lum = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
    const next = lum < 140 ? "dark" : "light";
    if (document.documentElement.getAttribute(THEME_ATTR) !== next) {
      document.documentElement.setAttribute(THEME_ATTR, next);
    }
  }

  function ownElements(post, selector) {
    return [...post.querySelectorAll(selector)].filter(element => element.closest("article") === post);
  }

  function resolvePostId(post) {
    const header = post.querySelector('[data-testid="User-Name"]');
    const headerTs = header?.closest("article") === post
      ? header.querySelector('a[href*="/status/"]:has(time)') : null;
    if (headerTs) {
      const match = /^\/[\w]+\/status\/(\d+)(?:[/?#]|$)/.exec(headerTs.getAttribute("href") ?? "");
      if (match) return match[1];
    }
    const ownTimeLink = ownElements(post, 'a[href*="/status/"]:has(time)').find(link =>
      /^\/[\w]+\/status\/(\d+)(?:[/?#]|$)/.test(link.getAttribute("href") ?? ""));
    if (ownTimeLink) {
      const match = /^\/[\w]+\/status\/(\d+)(?:[/?#]|$)/.exec(ownTimeLink.getAttribute("href") ?? "");
      if (match) return match[1];
    }
    const overlayLink = post.previousElementSibling?.matches('a[aria-hidden="true"][href*="/status/"]')
      ? post.previousElementSibling
      : (post.parentElement && post.parentElement.querySelectorAll(":scope > article").length === 1
          ? post.parentElement.querySelector(':scope > a[aria-hidden="true"][href*="/status/"]')
          : null);
    const overlayMatch = /^\/[\w]+\/status\/(\d+)\/?(?:[?#]|$)/.exec(overlayLink?.getAttribute("href") ?? "");
    if (overlayMatch) return overlayMatch[1];
    const cardHref = post.closest('[role="article"][data-href]')?.getAttribute("data-href") ?? "";
    const cardMatch = /^\/[\w]+\/status\/(\d+)\/?(?:[?#]|$)/.exec(cardHref);
    if (cardMatch) return cardMatch[1];
    for (const link of ownElements(post, 'a[href*="/analytics"]')) {
      const match = /^\/[\w]+\/status\/(\d+)\/analytics(?:[?#]|$)/.exec(link.getAttribute("href") ?? "");
      if (match) return match[1];
    }
    const outerCard = post.closest('[role="link"]');
    for (const link of ownElements(post, 'a[href*="/status/"]:not([aria-hidden="true"])')) {
      if (outerCard && link.closest('[role="link"]') !== outerCard) continue;
      const match = /^\/[\w]+\/status\/(\d+)\/?(?:[?#]|$)/.exec(link.getAttribute("href") ?? "");
      if (match) return match[1];
    }
    return null;
  }

  function resolveCreatedAt(body, id) {
    const timeEl = ownElements(body, "time[datetime]")[0];
    if (timeEl) {
      const parsed = Date.parse(timeEl.getAttribute("datetime") ?? "");
      if (Number.isFinite(parsed)) return parsed;
    }
    const snowflake = snowflakeTimestamp(id);
    return Number.isFinite(snowflake) ? snowflake : NaN;
  }

  function isHiddenInsidePost(element, post) {
    for (let cursor = element; cursor && cursor !== post; cursor = cursor.parentElement) {
      if (cursor.hidden) return true;
      const style = getComputedStyle(cursor);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return true;
      if (style.position === "absolute" && style.overflow === "hidden" && (style.width === "1px" || style.height === "1px")) return true;
    }
    return false;
  }

  function findActionBar(post) {
    const replyAction = ownElements(post, '[data-engagement-action="reply"]').at(-1);
    if (replyAction?.parentElement) return replyAction.parentElement;
    const groups = ownElements(post, '[role="group"]');
    if (groups.length) return groups.at(-1);
    const replyBtn = ownElements(post, '[data-testid="reply"]').at(-1);
    const classicBar = replyBtn?.parentElement?.parentElement;
    if (classicBar?.querySelector('[data-testid="like"], [data-testid="unlike"], [data-testid="retweet"]')) {
      return classicBar;
    }
    return null;
  }

  function resolvePostBody(post) {
    if (findActionBar(post) || ownElements(post, 'a[href*="/analytics"]').length) return post;
    const direct = post.querySelector(":scope > article");
    if (direct) return direct;
    return [...post.querySelectorAll("article")].find(
      child => child.parentElement?.closest("article") === post && findActionBar(child),
    ) ?? post;
  }

  function findNativeViewsControl(post, id, actionBar) {
    const analyticsLink = ownElements(post, 'a[href*="/analytics"]').find(link => {
      const href = link.getAttribute("href") ?? "";
      return href.split(/[?#]/, 1)[0].endsWith(`/status/${id}/analytics`);
    });
    if (analyticsLink) {
      const metric = parseViews(analyticsLink.getAttribute("aria-label") ?? "") ?? parseViews(analyticsLink.innerText);
      if (metric) return { visible: !isHiddenInsidePost(analyticsLink, post), metric };
    }
    if (!actionBar) return null;
    for (const control of actionBar.querySelectorAll("button[aria-label], a[aria-label]")) {
      if (control.closest(`.${SLOT_CLASS}`)) continue;
      const label = control.getAttribute("aria-label") ?? "";
      if (!VIEW_LABEL_PATTERN.test(label)) continue;
      const metric = parseViews(label) ?? parseViews(control.innerText);
      if (metric) return { visible: !isHiddenInsidePost(control, post), metric };
    }
    return null;
  }

  function findDetailInlineViews(post, id) {
    for (const link of ownElements(post, 'a[href*="/status/"]')) {
      if (link.closest('[role="group"]')) continue;
      const href = link.getAttribute("href") ?? "";
      if (!href.includes(`/status/${id}`)) continue;
      const text = link.innerText;
      if (VIEW_LABEL_PATTERN.test(text)) {
        const metric = parseViews(text) ?? parseGroupViews(text);
        if (metric) return metric;
      }
      const row = link.parentElement;
      if (row && row !== post && !row.closest('[role="group"]')) {
        const rowText = row.innerText;
        if (rowText && rowText.length <= 120 && VIEW_LABEL_PATTERN.test(rowText)) {
          const metric = parseGroupViews(rowText);
          if (metric) return metric;
        }
      }
    }
    return null;
  }

  function readActionEngagement(actionBar) {
    if (!actionBar) return {};
    const out = {};
    const readFrom = selector => {
      const el = actionBar.querySelector(selector);
      if (!el) return undefined;
      const label = el.getAttribute("aria-label") ?? "";
      const val = parseCompactCount(label) ?? parseCompactCount(el.textContent ?? "");
      return val === null ? undefined : val;
    };
    const replies = readFrom('[data-engagement-action="reply"] button, [data-testid="reply"]');
    const retweets = readFrom('[data-engagement-action="retweet"] button, [data-testid="retweet"], [data-testid="unretweet"]');
    const likes = readFrom('[data-engagement-action="like"] button, [data-testid="like"], [data-testid="unlike"]');
    if (replies !== undefined) out.replies = replies;
    if (retweets !== undefined) out.retweets = retweets;
    if (likes !== undefined) out.likes = likes;
    return out;
  }

  function createViewsSlot() {
    const slot = document.createElement("div");
    slot.className = `min-w-0 flex-1 ${SLOT_CLASS}`;
    const pill = document.createElement("span");
    pill.className = PILL_CLASS;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "xvr-views-icon");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", BAR_CHART_PATH);
    svg.append(path);
    const count = document.createElement("span");
    count.className = COUNT_CLASS;
    pill.append(svg, count);
    slot.append(pill);
    return slot;
  }

  function createVelocityIcon(kind) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "xvr-velocity-icon");
    svg.setAttribute("data-kind", kind);
    if (kind === "flame") {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", FLAME_PATH);
      svg.append(path);
    } else {
      const line1 = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line1.setAttribute("points", "22 7 13.5 15.5 8.5 10.5 2 17");
      const line2 = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line2.setAttribute("points", "16 7 22 7 22 13");
      svg.append(line1, line2);
    }
    return svg;
  }

  function createVelocityBadge() {
    const badge = document.createElement("span");
    badge.className = VELOCITY_CLASS;
    const rate = document.createElement("span");
    rate.className = "xvr-velocity-rate";
    badge.append(createVelocityIcon("trending"), rate);
    return badge;
  }

  function isTrailingSlot(element) {
    if (!element) return false;
    const cls = element.getAttribute("class") ?? "";
    if (cls.includes("shrink-0") && !cls.includes("flex-1")) return true;
    const labels = [...element.querySelectorAll("[aria-label]")].map(el => el.getAttribute("aria-label") ?? "");
    return labels.length > 0 && labels.every(label => TRAILING_ACTION_PATTERN.test(label));
  }

  function findReplySlot(actionBar) {
    return [...actionBar.children].find(child =>
      child.getAttribute("data-engagement-action") === "reply"
      || Boolean(child.querySelector('[data-testid="reply"]')),
    ) ?? null;
  }

  function findLikeSlot(actionBar) {
    return [...actionBar.children].find(child =>
      child.getAttribute("data-engagement-action") === "like"
      || Boolean(child.querySelector('[data-testid="like"], [data-testid="unlike"]')),
    ) ?? null;
  }

  function findRefCountElement(actionBar, slot) {
    const candidates = [findReplySlot(actionBar), ...actionBar.children].filter(
      (child, index, list) => child && child !== slot && !isTrailingSlot(child) && list.indexOf(child) === index,
    );
    for (const candidate of candidates) {
      for (const span of candidate.querySelectorAll("span")) {
        if (span.children.length > 0) continue;
        const text = span.textContent?.trim() ?? "";
        if (/^\d[\d.,KMB万萬亿億]*$/i.test(text)) return span;
      }
    }
    return null;
  }

  function syncSlotStyle(actionBar, slot, pill, icon, likeSlot) {
    const isTailwind = Boolean(actionBar.querySelector(".x-engagement-pill, .x-engagement-button"));
    slot.classList.toggle("xvr-tailwind", isTailwind);
    const refSlot = findReplySlot(actionBar)
      ?? likeSlot
      ?? [...actionBar.children].find(child => child !== slot && !isTrailingSlot(child));
    if (!refSlot) return;

    const refSlotStyle = getComputedStyle(refSlot);
    slot.style.flexGrow = refSlotStyle.flexGrow;
    slot.style.flexShrink = refSlotStyle.flexShrink;
    slot.style.flexBasis = refSlotStyle.flexBasis;

    const refControl = refSlot.querySelector(".x-engagement-pill") ?? refSlot.querySelector("button, a") ?? refSlot;
    const refControlStyle = getComputedStyle(refControl);
    const refSvg = refSlot.querySelector("svg");
    const isRtl = getComputedStyle(actionBar).direction === "rtl";

    let insetLeft = refControlStyle.paddingLeft;
    if (refSvg) {
      const slotRect = refSlot.getBoundingClientRect();
      const svgRect = refSvg.getBoundingClientRect();
      if (slotRect.width > 0 && svgRect.width > 0) {
        const rawInset = isRtl ? slotRect.right - svgRect.right : svgRect.left - slotRect.left;
        if (rawInset >= -0.5 && rawInset <= 16) {
          insetLeft = `${Math.max(0, Math.round(rawInset * 2) / 2)}px`;
        }
      }
      if (svgRect.width >= 14 && svgRect.width <= 22) {
        icon.style.width = `${svgRect.width}px`;
        icon.style.height = `${svgRect.width}px`;
      }
    }
    if (isRtl) {
      pill.style.paddingRight = insetLeft;
      pill.style.paddingLeft = isTailwind ? refControlStyle.paddingLeft : "0px";
    } else {
      pill.style.paddingLeft = insetLeft;
      pill.style.paddingRight = isTailwind ? refControlStyle.paddingRight : "0px";
    }

    const colorSource = refSvg ?? refControl;
    pill.style.color = getComputedStyle(colorSource).color;

    const refCount = findRefCountElement(actionBar, slot);
    const fontSizePx = refCount ? Number.parseFloat(getComputedStyle(refCount).fontSize) : Number.NaN;
    if (Number.isFinite(fontSizePx) && fontSizePx >= 11 && fontSizePx <= 16) {
      pill.style.fontSize = `${fontSizePx}px`;
    } else {
      pill.style.removeProperty("font-size");
    }
  }

  function ensureViewsSlot(actionBar, existingSlot, id, views) {
    const slot = existingSlot ?? createViewsSlot();
    const pill = slot.querySelector(`.${PILL_CLASS}`);
    const icon = slot.querySelector(".xvr-views-icon");
    const countNode = slot.querySelector(`.${COUNT_CLASS}`);
    const likeSlot = findLikeSlot(actionBar);
    const key = String(views);
    pill.dataset.postId = id;
    if (slot.dataset.views !== key) {
      slot.dataset.views = key;
      countNode.textContent = formatViews(views);
      pill.title = formatTooltip(views);
    }
    const needsMove = slot.parentElement !== actionBar
      || (likeSlot && slot.previousElementSibling !== likeSlot);
    if (needsMove) {
      if (likeSlot) {
        likeSlot.after(slot);
      } else if (isTrailingSlot(actionBar.lastElementChild)) {
        actionBar.lastElementChild.before(slot);
      } else {
        actionBar.append(slot);
      }
    }
    const themeKey = `${document.body?.style.backgroundColor ?? ""}|${document.documentElement.style.colorScheme ?? ""}|${likeSlot ? 1 : 0}`;
    if (needsMove || slot.dataset.styleKey !== themeKey) {
      syncSlotStyle(actionBar, slot, pill, icon, likeSlot);
      slot.dataset.styleKey = themeKey;
    }
  }

  function findMenuButton(body, actionBar) {
    const caret = ownElements(body, '[data-testid="caret"]').find(el => !actionBar?.contains(el));
    if (caret) return caret;
    const xdsTrigger = ownElements(body, 'button[data-slot="xds-menu-trigger"]').find(
      el => !actionBar?.contains(el) && !el.closest('[role="group"], [data-engagement-action]'),
    );
    if (xdsTrigger) return xdsTrigger;
    return ownElements(body, "button[aria-label]").find(el => {
      if (actionBar?.contains(el) || el.closest('[role="group"], [data-engagement-action]')) return false;
      return MORE_BUTTON_PATTERN.test((el.getAttribute("aria-label") ?? "").trim());
    }) ?? null;
  }

  function visibleChildren(node) {
    return [...node.children].filter(child => {
      if (child.classList.contains(VELOCITY_CLASS) || child.classList.contains(SLOT_CLASS)) return false;
      if (child.hasAttribute("data-plasmo-shadow-container")) return false;
      if (child.matches('button, a, [role="button"]')) return true;
      if (child.querySelector('button, a, svg, [role="button"]')) return true;
      return (child.textContent ?? "").trim().length > 0;
    });
  }

  function isHorizontalNoWrapFlex(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    return style.display.includes("flex")
      && !style.flexDirection.startsWith("column")
      && style.flexWrap === "nowrap";
  }

  function findAuthorArea(body, actionBar, caret) {
    return ownElements(body, '[data-testid="User-Name"], .x-middot-group')[0]
      ?? ownElements(body, 'a[href^="/"]').find(link => !actionBar?.contains(link) && !caret?.contains(link))
      ?? null;
  }

  function hasHeaderSpace(headerRow, authorArea, existingBadge) {
    if (!headerRow || !authorArea) return true;
    const rowStyle = getComputedStyle(headerRow);
    if (!rowStyle.display.includes("flex") || rowStyle.flexDirection.startsWith("column")) return false;
    const rowRect = headerRow.getBoundingClientRect();
    if (rowRect.width <= 0) return true;
    let authorChild = authorArea;
    while (authorChild.parentElement && authorChild.parentElement !== headerRow) {
      authorChild = authorChild.parentElement;
    }
    const existingRect = existingBadge && headerRow.contains(existingBadge)
      ? existingBadge.getBoundingClientRect() : null;
    const existingExtra = existingRect && existingRect.width > 0 ? existingRect.width + 6 : 0;
    let nonAuthorWidth = 0;
    for (const child of headerRow.children) {
      if (child === authorChild || child === existingBadge) continue;
      const w = child.getBoundingClientRect().width;
      if (w > 0) nonAuthorWidth += w;
    }
    nonAuthorWidth = Math.max(0, nonAuthorWidth - existingExtra);
    return rowRect.width - nonAuthorWidth - EST_VELOCITY_PILL_WIDTH >= MIN_HEADER_AUTHOR_WIDTH;
  }

  function findVelocitySlot(body, actionBar, existingBadge) {
    const bodyRect = body.getBoundingClientRect();
    if (bodyRect.width > 0 && bodyRect.width < MIN_VELOCITY_ARTICLE_WIDTH) return null;
    const caret = findMenuButton(body, actionBar);
    if (caret) {
      const authorArea = findAuthorArea(body, actionBar, caret);
      let rowFallback = null;
      let node = caret.parentElement;
      while (node && node !== body) {
        const kids = visibleChildren(node);
        const containsAuthor = Boolean(authorArea && (node === authorArea || node.contains(authorArea)));
        if (containsAuthor) {
          if (!hasHeaderSpace(node, authorArea, existingBadge)) return null;
          if (rowFallback && isHorizontalNoWrapFlex(rowFallback)) {
            const firstVisible = visibleChildren(rowFallback)[0] ?? rowFallback.firstElementChild;
            return { parent: rowFallback, before: firstVisible, place: "top", authorArea, headerRow: node };
          }
          if (!isHorizontalNoWrapFlex(node)) return null;
          // Author info and right-side buttons are direct siblings in the same row:
          // anchor right before the trailing button run leading up to caret.
          let caretChild = caret;
          while (caretChild.parentElement && caretChild.parentElement !== node) {
            caretChild = caretChild.parentElement;
          }
          let anchor = caretChild;
          while (anchor.previousElementSibling) {
            const prev = anchor.previousElementSibling;
            if (prev.classList.contains(VELOCITY_CLASS)) { anchor = prev; continue; }
            if (authorArea && (prev === authorArea || prev.contains(authorArea))) break;
            if (prev.matches('button, a, [role="button"]') || prev.querySelector('button, [role="button"]')) {
              anchor = prev;
            } else {
              break;
            }
          }
          return { parent: node, before: anchor, place: "top", authorArea, headerRow: node };
        }
        if (kids.length >= 2 && isHorizontalNoWrapFlex(node)) {
          // Verify the ancestor header row that pairs this button group with authorArea has room.
          let headerRow = node.parentElement;
          while (headerRow && headerRow !== body && authorArea && !headerRow.contains(authorArea)) {
            headerRow = headerRow.parentElement;
          }
          if (authorArea && headerRow && headerRow !== body && !hasHeaderSpace(headerRow, authorArea, existingBadge)) {
            return null;
          }
          return { parent: node, before: kids[0] ?? null, place: "top", authorArea, headerRow };
        }
        if (isHorizontalNoWrapFlex(node)) rowFallback = node;
        node = node.parentElement;
      }
      return null;
    }
    if (actionBar) {
      const barRect = actionBar.getBoundingClientRect();
      if ((bodyRect.width > 0 && bodyRect.width < MIN_BAR_FALLBACK_ARTICLE_WIDTH)
        || (barRect.width > 0 && barRect.width < MIN_BAR_FALLBACK_WIDTH)) {
        return null;
      }
      const trailing = [...actionBar.children].find(child => isTrailingSlot(child)) ?? null;
      return { parent: actionBar, before: trailing, place: "bar", authorArea: null, headerRow: null };
    }
    return null;
  }

  function ensureVelocityBadge(body, actionBar, existingBadge, id, vel) {
    const bodyWidth = Math.round(body.getBoundingClientRect().width);
    if (bodyWidth > 0 && blockedVelocityWidth.get(body) === bodyWidth) {
      existingBadge?.remove();
      return;
    }
    const slot = findVelocitySlot(body, actionBar, existingBadge);
    if (!slot) {
      existingBadge?.remove();
      return;
    }
    const badge = existingBadge ?? createVelocityBadge();
    const locale = detectLocale();
    const rateText = formatVelocity(vel.rate);
    const iconKind = vel.level === "none" ? "trending" : "flame";
    const titleText = formatVelocityTitle(vel, locale);

    badge.dataset.postId = id;
    if (badge.dataset.level !== vel.level) badge.dataset.level = vel.level;
    if (badge.dataset.place !== slot.place) badge.dataset.place = slot.place;
    const icon = badge.querySelector(".xvr-velocity-icon");
    if (icon?.getAttribute("data-kind") !== iconKind) {
      const nextIcon = createVelocityIcon(iconKind);
      if (icon) icon.replaceWith(nextIcon);
      else badge.prepend(nextIcon);
    }
    const rateNode = badge.querySelector(".xvr-velocity-rate");
    if (rateNode && rateNode.textContent !== rateText) rateNode.textContent = rateText;
    if (badge.title !== titleText) badge.title = titleText;

    const alreadyPlaced = badge.parentElement === slot.parent
      && (slot.before ? badge.nextSibling === slot.before : badge.nextSibling === null);
    const beforeAuthorRect = !alreadyPlaced && slot.place === "top" && slot.authorArea
      ? slot.authorArea.getBoundingClientRect() : null;
    if (!alreadyPlaced) {
      if (slot.before && slot.before.parentNode === slot.parent) {
        slot.parent.insertBefore(badge, slot.before);
      } else {
        slot.parent.append(badge);
      }
    }

    // Post-insert sanity guard: never allow the velocity pill to crush @handle or wrap the header.
    if (slot.place === "top" && slot.authorArea) {
      const aRect = slot.authorArea.getBoundingClientRect();
      const bRect = badge.getBoundingClientRect();
      const wrappedExtraLine = beforeAuthorRect && aRect.height > beforeAuthorRect.height + 10;
      const pushedDown = beforeAuthorRect && aRect.top - beforeAuthorRect.top > 12;
      const crushedWidth = beforeAuthorRect && beforeAuthorRect.width >= 110 && aRect.width < 95;
      const verticalJump = aRect.height > 0 && bRect.height > 0
        && Math.abs((bRect.top + bRect.height / 2) - (aRect.top + aRect.height / 2)) > 26;
      if (wrappedExtraLine || pushedDown || crushedWidth || verticalJump) {
        badge.remove();
        if (bodyWidth > 0) blockedVelocityWidth.set(body, bodyWidth);
      } else if (bodyWidth > 0) {
        blockedVelocityWidth.delete(body);
      }
    }
  }

  function ensureHovercard() {
    if (hovercardEl && hovercardEl.isConnected) return hovercardEl;
    const el = document.createElement("div");
    el.className = HOVERCARD_CLASS;
    el.setAttribute("role", "tooltip");
    el.hidden = true;
    (document.documentElement ?? document.body).append(el);
    hovercardEl = el;
    return el;
  }

  function renderHovercard(anchor, metric) {
    const card = ensureHovercard();
    const locale = detectLocale();
    const t = copyForLocale(locale);
    const vel = metric.vel;
    const rows = [];

    if (vel) {
      const trendSuffix = vel.trend === "accelerating" || vel.trend === "cooling"
        ? ` · ${t.trends[vel.trend]}` : "";
      rows.push([t.rate, `${formatVelocity(vel.rate)}${trendSuffix}`]);
      if (vel.within24h && vel.projected24h !== null) {
        rows.push([t.projected, formatViews(vel.projected24h)]);
      } else {
        rows.push([t.projected, t.past24h]);
      }
    }
    rows.push([t.views, numberFormatter.format(metric.views)]);
    if (vel) rows.push([t.age, formatAge(vel.ageHours, locale)]);

    let footerText = "";
    if (vel) {
      if (vel.source === "measured" && vel.gapMs !== null && vel.deltaViews !== null) {
        footerText = t.footMeasured(Math.max(1, Math.round(vel.gapMs / 60_000)), formatViews(vel.deltaViews));
      } else {
        footerText = t.footEstimated(formatAge(vel.ageHours, locale));
      }
    }

    card.replaceChildren();
    const titleEl = document.createElement("div");
    titleEl.className = "xvr-hc-title";
    titleEl.textContent = vel ? t.titles[vel.level] : formatTooltip(metric.views);
    card.append(titleEl);

    const grid = document.createElement("div");
    grid.className = "xvr-hc-rows";
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      row.className = "xvr-hc-row";
      const k = document.createElement("span");
      k.className = "xvr-hc-k";
      k.textContent = label;
      const v = document.createElement("span");
      v.className = "xvr-hc-v";
      v.textContent = value;
      row.append(k, v);
      grid.append(row);
    }
    card.append(grid);

    if (footerText) {
      const foot = document.createElement("div");
      foot.className = "xvr-hc-foot";
      foot.textContent = footerText;
      card.append(foot);
    }

    card.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const gap = 8;
    const top = rect.top >= cardRect.height + gap + 8
      ? rect.top - cardRect.height - gap
      : Math.min(window.innerHeight - cardRect.height - 8, rect.bottom + gap);
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - cardRect.width / 2),
      Math.max(8, window.innerWidth - cardRect.width - 8),
    );
    card.style.top = `${Math.round(top)}px`;
    card.style.left = `${Math.round(left)}px`;
    card.dataset.open = "true";
  }

  function hideHovercard() {
    clearTimeout(showTimer);
    showTimer = null;
    activeAnchor = null;
    if (hovercardEl) {
      hovercardEl.removeAttribute("data-open");
      hovercardEl.hidden = true;
    }
  }

  document.addEventListener("pointerover", event => {
    if (!settings.showVelocity) return;
    const target = event.target instanceof Element ? event.target : null;
    const anchor = target?.closest(`.${VELOCITY_CLASS}, .${PILL_CLASS}`);
    if (!anchor) return;
    if (anchor === activeAnchor) return;
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    activeAnchor = anchor;
    const id = anchor.dataset.postId;
    const metric = id ? hoverMetrics.get(id) : null;
    if (!metric) return;
    showTimer = setTimeout(() => {
      if (activeAnchor === anchor && anchor.isConnected) {
        const latest = hoverMetrics.get(id);
        if (latest) renderHovercard(anchor, latest);
      }
    }, 90);
  }, true);

  document.addEventListener("pointerout", event => {
    if (!activeAnchor) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest(`.${VELOCITY_CLASS}, .${PILL_CLASS}`)) return;
    const related = event.relatedTarget instanceof Element ? event.relatedTarget : null;
    if (related && activeAnchor.contains(related)) return;
    clearTimeout(showTimer);
    hideTimer = setTimeout(hideHovercard, 60);
  }, true);

  window.addEventListener("scroll", hideHovercard, { passive: true, capture: true });

  function storePageView(id, count) {
    const previous = pageViews.get(id);
    if (previous !== undefined && count <= previous) return false;
    pageViews.set(id, count);
    if (pageViews.size > 5000) {
      let removed = 0;
      for (const key of pageViews.keys()) {
        pageViews.delete(key);
        if (++removed >= 500) break;
      }
    }
    return true;
  }

  function update() {
    if (!settingsReady) return;
    syncThemeAttr();
    if (!settings.showViews && !settings.showVelocity) {
      hideHovercard();
      for (const el of document.querySelectorAll(`.${SLOT_CLASS}, .${VELOCITY_CLASS}`)) el.remove();
      return;
    }
    if (!settings.showVelocity) hideHovercard();
    const probeIds = [];
    const now = Date.now();
    const detailPage = STATUS_PAGE_PATTERN.test(location.pathname);

    for (const post of document.querySelectorAll("article")) {
      if (post.parentElement?.closest("article")) continue;
      if (post.closest('[data-slot="embedded-tweet-frame"], [data-testid="twitterArticleReadView"]')) continue;
      const body = resolvePostBody(post);
      const existingSlot = ownElements(body, `.${SLOT_CLASS}`)[0]
        ?? (body !== post ? ownElements(post, `.${SLOT_CLASS}`)[0] : null)
        ?? null;
      const existingVelocity = ownElements(body, `.${VELOCITY_CLASS}`)[0]
        ?? (body !== post ? ownElements(post, `.${VELOCITY_CLASS}`)[0] : null)
        ?? null;
      const dialog = post.closest('[role="dialog"], [aria-modal="true"]');
      const isComposeDialog = Boolean(dialog?.querySelector('[data-testid^="tweetTextarea"], [role="textbox"]'));
      const id = resolvePostId(body) ?? (body !== post ? resolvePostId(post) : null);
      const actionBar = findActionBar(body);
      if (!id || isComposeDialog) {
        existingSlot?.remove();
        existingVelocity?.remove();
        continue;
      }

      const nativeControl = findNativeViewsControl(body, id, actionBar);
      const detailInlineMetric = detailPage ? findDetailInlineViews(body, id) : null;
      const nativeVisible = Boolean(nativeControl?.visible || detailInlineMetric !== null);
      const groupMetric = actionBar ? parseGroupViews(actionBar.getAttribute("aria-label") ?? "") : null;
      const liveApprox = nativeControl?.metric?.approximate ? nativeControl.metric
        : (groupMetric?.approximate ? groupMetric : (detailInlineMetric?.approximate ? detailInlineMetric : null));
      const pageMetric = pageViews.has(id) && isCompatibleExact(pageViews.get(id), liveApprox)
        ? { value: pageViews.get(id), approximate: false }
        : null;
      let bestMetric = pickBestMetric([nativeControl?.metric, groupMetric, pageMetric, detailInlineMetric]);
      const needsExactProbe = !bestMetric || bestMetric.approximate;
      let obsAt = now;
      if (bestMetric?.approximate) {
        const cached = obsStore.latest(id);
        if (cached && isCompatibleExact(cached.views, bestMetric) && now - cached.at <= 30 * 60 * 1000) {
          bestMetric = { value: cached.views, approximate: false };
          obsAt = cached.at;
        }
      }

      if (needsExactProbe) {
        if (/^\d{15,22}$/.test(id)) {
          const record = probedAt.get(id);
          const backoff = record ? 1200 * (1 << Math.min(record.tries - 1, 4)) : 0;
          if (!record || (record.tries < 6 && now - record.at >= backoff)) {
            probeIds.push(id);
            probedAt.set(id, { tries: (record?.tries ?? 0) + 1, at: now });
          }
        }
      }
      if (!bestMetric) {
        existingSlot?.remove();
        existingVelocity?.remove();
        continue;
      }
      const views = bestMetric.value;

      if (!settings.showViews || nativeVisible || !actionBar) {
        existingSlot?.remove();
      } else {
        ensureViewsSlot(actionBar, existingSlot, id, views);
      }

      if (!settings.showVelocity) {
        existingVelocity?.remove();
        continue;
      }

      const createdAt = resolveCreatedAt(body, id);
      if (!bestMetric.approximate && obsAt === now) {
        const recorded = obsStore.record(id, views, now);
        if (recorded) obsAt = recorded.at;
      }
      const previous = !bestMetric.approximate && Number.isFinite(createdAt)
        ? obsStore.selectBaseline(id, views, obsAt, createdAt)
        : null;
      const engagement = readActionEngagement(actionBar);
      const vel = Number.isFinite(createdAt)
        ? computeVelocity({ createdAt, views, now, observedAt: obsAt, previous, ...engagement })
        : null;

      hoverMetrics.set(id, { id, views, vel, createdAt });
      if (hoverMetrics.size > 2000) {
        let drop = 0;
        for (const key of hoverMetrics.keys()) {
          hoverMetrics.delete(key);
          if (++drop >= 300) break;
        }
      }

      if (vel?.show && !dialog) {
        ensureVelocityBadge(body, actionBar, existingVelocity, id, vel);
      } else {
        existingVelocity?.remove();
      }
    }

    if (probeIds.length) {
      window.postMessage({ type: MESSAGE_PROBE, ids: probeIds.slice(0, 30) }, location.origin);
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; update(); });
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type !== MESSAGE_VIEWS || !Array.isArray(event.data.views)) return;
    let changed = false;
    for (const entry of event.data.views.slice(0, 500)) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !/^\d{1,22}$/.test(entry[0])
        || typeof entry[1] !== "number" || !Number.isSafeInteger(entry[1]) || entry[1] < 0) continue;
      if (storePageView(entry[0], entry[1])) changed = true;
    }
    if (changed) schedule();
  });

  function applySettings(raw, immediate = false) {
    settingsReady = true;
    settings = {
      showViews: raw?.showViews !== false,
      showVelocity: raw?.showVelocity !== false,
    };
    if (immediate) update();
    else schedule();
  }

  if (globalThis.chrome?.storage?.local) {
    chrome.storage.local.get(SETTINGS_KEY).then(data => {
      applySettings(data?.[SETTINGS_KEY], true);
    }).catch(() => {
      settingsReady = true;
      update();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[SETTINGS_KEY]) {
        applySettings(changes[SETTINGS_KEY].newValue, true);
      }
    });
  }

  function syncCachedViews() {
    window.postMessage({ type: MESSAGE_PROBE, ids: [], syncAll: true }, location.origin);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { syncCachedViews(); schedule(); }, { once: true });
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(); });
  window.addEventListener("popstate", () => { syncCachedViews(); schedule(); });
  window.addEventListener("resize", schedule, { passive: true });
  globalThis.navigation?.addEventListener?.("currententrychange", () => { syncCachedViews(); schedule(); });
  new MutationObserver(mutations => {
    const onlyOwnHovercard = mutations.every(
      m => hovercardEl && (m.target === hovercardEl || hovercardEl.contains(m.target)),
    );
    if (!onlyOwnHovercard) schedule();
  }).observe(document, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["aria-label", "href", "style"],
  });
  setInterval(() => { if (!document.hidden) schedule(); }, 60_000);
  syncCachedViews();
  schedule();
})();
