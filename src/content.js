"use strict";

(() => {
  const MESSAGE_VIEWS = "xvr-post-views";
  const MESSAGE_PROBE = "xvr-probe-views";
  const SLOT_CLASS = "xvr-views-slot";
  const PILL_CLASS = "xvr-views-pill";
  const COUNT_CLASS = "xvr-views-count";
  const BAR_CHART_PATH = "M8.75 21V3h2v18h-2zM18 21V8.5h2V21h-2zM4 21l.004-10h2L6 21H4zm9.248 0v-7h2v7h-2z";
  const STATUS_PAGE_PATTERN = /^\/[^/]+\/status\/\d+(?:\/|$)/i;
  const VIEW_LABEL_PATTERN = /观看|觀看|浏览|瀏覽|查看|曝光|件の表示|조회|\bviews?\b|\bimpressions?\b|帖子分析|analytics/i;
  const TRAILING_ACTION_PATTERN = /书签|書籤|分享|ブックマーク|共有|북마크|공유|bookmark|share/i;
  const numberFormatter = new Intl.NumberFormat();

  const pageViews = new Map();
  const probedAt = new Map();
  let queued = false;

  function parseViews(text) {
    if (typeof text !== "string" || !text) return null;
    const label = text
      .trim()
      .replace(/[。.,，]\s*(?:查看帖子分析|查看貼文分析|view post analytics|ポストのアナリティクスを表示|게시물 애널리틱스 보기)[。.]?$/i, "");
    const match = /^([\d,，]+(?:\.\d+)?)\s*([KMB万萬亿億]?)(?:\s*(?:次)?(?:浏览(?:量|次数)?|瀏覽(?:量|次數)?|查看(?:次数)?|观看(?:次数)?|觀看(?:次數)?|曝光|件の表示|조회|views?|impressions?))?$/i.exec(label);
    if (!match) return null;
    const units = { "": 1, K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
    const unit = match[2].toUpperCase();
    const value = Math.round(Number(match[1].replace(/[,，]/g, "")) * (units[unit] ?? units[match[2]] ?? 1));
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function parseGroupViews(text) {
    if (typeof text !== "string" || !text) return null;
    const match = /(?:^|[\s、,，·•])([\d,，]+(?:\.\d+)?)\s*([KMB万萬亿億]?)\s*(?:次)?(?:观看(?:次数)?|觀看(?:次數)?|浏览(?:量|次数)?|瀏覽(?:量|次數)?|查看(?:次数)?|曝光|件の表示|조회|views?|impressions?)(?=$|[\s。.,，、·•])/i.exec(text);
    if (!match) return null;
    return parseViews(`${match[1]}${match[2]}`);
  }

  function detectLocale() {
    const lang = (document.documentElement.lang || navigator.language || "en").toLowerCase();
    if (lang.startsWith("zh-hant") || lang.startsWith("zh-tw") || lang.startsWith("zh-hk")) return "zh-hant";
    if (lang.startsWith("zh")) return "zh-hans";
    if (lang.startsWith("ja")) return "ja";
    return "en";
  }

  function formatViews(views) {
    if (!Number.isSafeInteger(views) || views < 0) return "";
    const locale = detectLocale();
    if (locale === "zh-hans" || locale === "zh-hant" || locale === "ja") {
      if (views < 10_000) return String(views);
      const tenK = locale === "zh-hant" ? "萬" : "万";
      const hundredM = locale === "zh-hans" ? "亿" : "億";
      if (views < 100_000_000) return `${(Math.floor(views / 1000) / 10).toFixed(1).replace(/\.0$/, "")}${tenK}`;
      return `${(Math.floor(views / 10_000_000) / 10).toFixed(1).replace(/\.0$/, "")}${hundredM}`;
    }
    if (views < 1_000) return String(views);
    if (views < 10_000) return numberFormatter.format(views);
    if (views < 1_000_000) return `${(Math.floor(views / 100) / 10).toFixed(1).replace(/\.0$/, "")}K`;
    if (views < 1_000_000_000) return `${(Math.floor(views / 100_000) / 10).toFixed(1).replace(/\.0$/, "")}M`;
    return `${(Math.floor(views / 100_000_000) / 10).toFixed(1).replace(/\.0$/, "")}B`;
  }

  function formatTooltip(views) {
    const exact = numberFormatter.format(views);
    const locale = detectLocale();
    if (locale === "zh-hans") return `曝光量 ${exact}`;
    if (locale === "zh-hant") return `觀看次數 ${exact}`;
    if (locale === "ja") return `${exact} 件の表示`;
    return `${exact} views`;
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
      const value = parseViews(analyticsLink.getAttribute("aria-label") ?? "") ?? parseViews(analyticsLink.innerText);
      if (value !== null) return { visible: !isHiddenInsidePost(analyticsLink, post), value };
    }
    if (!actionBar) return null;
    for (const control of actionBar.querySelectorAll("button[aria-label], a[aria-label]")) {
      if (control.closest(`.${SLOT_CLASS}`)) continue;
      const label = control.getAttribute("aria-label") ?? "";
      if (!VIEW_LABEL_PATTERN.test(label)) continue;
      const value = parseViews(label) ?? parseViews(control.innerText);
      if (value !== null) return { visible: !isHiddenInsidePost(control, post), value };
    }
    return null;
  }

  function hasDetailInlineViews(post, id) {
    for (const link of ownElements(post, 'a[href*="/status/"]')) {
      if (link.closest('[role="group"]')) continue;
      const href = link.getAttribute("href") ?? "";
      if (!href.includes(`/status/${id}`)) continue;
      if (VIEW_LABEL_PATTERN.test(link.innerText) && parseViews(link.innerText) !== null) return true;
    }
    return false;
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

  function ensureViewsSlot(actionBar, existingSlot, views) {
    const slot = existingSlot ?? createViewsSlot();
    const pill = slot.querySelector(`.${PILL_CLASS}`);
    const icon = slot.querySelector(".xvr-views-icon");
    const countNode = slot.querySelector(`.${COUNT_CLASS}`);
    const likeSlot = findLikeSlot(actionBar);
    const key = String(views);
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
    const probeIds = [];
    const now = Date.now();
    const detailPage = STATUS_PAGE_PATTERN.test(location.pathname);

    for (const post of document.querySelectorAll("article")) {
      if (post.parentElement?.closest("article")) continue;
      const body = resolvePostBody(post);
      const existingSlot = ownElements(body, `.${SLOT_CLASS}`)[0]
        ?? (body !== post ? ownElements(post, `.${SLOT_CLASS}`)[0] : null)
        ?? null;
      const id = resolvePostId(body) ?? (body !== post ? resolvePostId(post) : null);
      const actionBar = findActionBar(body);
      if (!id || !actionBar) {
        existingSlot?.remove();
        continue;
      }
      // Avoid duplicating if X (or another view-restoring extension) already renders visible views.
      const nativeControl = findNativeViewsControl(body, id, actionBar);
      if (nativeControl?.visible || (detailPage && hasDetailInlineViews(body, id))) {
        existingSlot?.remove();
        continue;
      }
      let views = nativeControl?.value ?? null;
      if (views === null) views = parseGroupViews(actionBar.getAttribute("aria-label") ?? "");
      if (views === null && pageViews.has(id)) views = pageViews.get(id);

      if (views === null) {
        existingSlot?.remove();
        if (/^\d{15,22}$/.test(id)) {
          const record = probedAt.get(id);
          if (!record || (record.tries < 3 && now - record.at >= 1500)) {
            probeIds.push(id);
            probedAt.set(id, { tries: (record?.tries ?? 0) + 1, at: now });
          }
        }
        continue;
      }
      ensureViewsSlot(actionBar, existingSlot, views);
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

  window.addEventListener("popstate", schedule);
  globalThis.navigation?.addEventListener?.("currententrychange", schedule);
  new MutationObserver(schedule).observe(document, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["aria-label", "href"],
  });
  schedule();
})();
