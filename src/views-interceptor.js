"use strict";

(() => {
  const MESSAGE_VIEWS = "xvr-post-views";
  const MESSAGE_PROBE = "xvr-probe-views";
  const ALLOWED_ORIGINS = new Set([
    "https://x.com",
    "https://api.x.com",
    "https://twitter.com",
    "https://api.twitter.com",
  ]);
  const scannedScripts = new WeakSet();
  const cachedViews = new Map();

  function rememberView(id, count) {
    const previous = cachedViews.get(id);
    if (previous === undefined || count > previous) cachedViews.set(id, count);
    if (cachedViews.size > 5000) {
      let removed = 0;
      for (const key of cachedViews.keys()) {
        cachedViews.delete(key);
        if (++removed >= 500) break;
      }
    }
  }

  function isCandidateEndpoint(url) {
    if (!url) return false;
    try {
      const address = new URL(url, location.href);
      if (!ALLOWED_ORIGINS.has(address.origin)) return false;
      return address.pathname.includes("/graphql/")
        || /^\/(?:i\/api\/)?(?:2\/timeline|1\.1\/statuses)\//.test(address.pathname);
    } catch {
      return false;
    }
  }

  function readViewCount(node) {
    const raw = node?.views?.count
      ?? node?.view_count_info?.count
      ?? node?.ext_views?.count
      ?? node?.legacy?.ext_views?.count
      ?? node?.views_count
      ?? node?.view_count
      ?? node?.viewCount
      ?? node?.impression_count
      ?? node?.impressions_count;
    if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
    if (typeof raw === "string" && /^\d{1,15}$/.test(raw.trim())) {
      const parsed = Number(raw.trim());
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  function emitViews(entries) {
    if (!entries.length) return;
    for (const [id, count] of entries) rememberView(id, count);
    window.postMessage({ type: MESSAGE_VIEWS, views: entries }, location.origin);
  }

  function publishFromObject(body) {
    if (!body || typeof body !== "object") return;
    if (body.errors?.length && !body.data) return;
    const root = body.data ?? body;
    const views = new Map();
    const seen = new WeakSet();

    function visit(value) {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      const id = typeof value.rest_id === "string" && /^\d{1,22}$/.test(value.rest_id) ? value.rest_id
        : typeof value.id_str === "string" && /^\d{15,22}$/.test(value.id_str) ? value.id_str : null;
      if (id) {
        let count = readViewCount(value);
        if (count === null) {
          const rtResult = value.legacy?.retweeted_status_result?.result;
          const rtTweet = rtResult?.tweet ?? rtResult;
          if (rtTweet && typeof rtTweet === "object") count = readViewCount(rtTweet);
        }
        if (count !== null) {
          const previous = views.get(id);
          if (previous === undefined || count > previous) views.set(id, count);
        }
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "promotedMetadata") continue;
        if (child && typeof child === "object") visit(child);
      }
    }

    visit(root);
    emitViews([...views]);
  }

  function extractInlineScriptViews(text) {
    const views = new Map();
    const chunks = text.split(/(?=\\?"rest_id\\?"\s*:)/);
    for (let index = 1; index < chunks.length; index++) {
      const chunk = chunks[index];
      const idMatch = /^\\?"rest_id\\?"\s*:\s*\\?"(\d{15,22})\\?"/.exec(chunk);
      if (!idMatch) continue;
      const head = chunk.slice(0, 6000);
      const nestedAt = head.search(/\\?"(?:quoted_status_result|retweeted_status_result)\\?"\s*:/);
      const scope = nestedAt >= 0 ? head.slice(0, nestedAt) : head;
      const countMatch = /\\?"(?:views|view_count_info|ext_views)\\?"\s*:\s*\{[^}]{0,160}?\\?"count\\?"\s*:\s*\\?"?(\d{1,15})\\?"?/.exec(scope)
        ?? /\\?"(?:views_count|view_count|viewCount)\\?"\s*:\s*\\?"?(\d{1,15})\\?"?/.exec(scope);
      if (!countMatch) continue;
      const count = Number(countMatch[1]);
      if (!Number.isSafeInteger(count)) continue;
      const previous = views.get(idMatch[1]);
      if (previous === undefined || count > previous) views.set(idMatch[1], count);
    }
    emitViews([...views]);
  }

  function scanScriptElement(script) {
    if (!script || script.src || scannedScripts.has(script)) return;
    scannedScripts.add(script);
    const text = script.textContent ?? "";
    if (!text || text.length > 4_000_000 || !text.includes("rest_id")) return;
    if (!text.includes("views") && !text.includes("view_count") && !text.includes("viewCount")) return;
    try {
      const trimmed = text.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        publishFromObject({ data: JSON.parse(trimmed) });
        return;
      }
      let parsedAny = false;
      for (const match of text.matchAll(/"(\{\\"[^"]{20,}\\")\s*"/g)) {
        if (!match[1].includes("rest_id")) continue;
        try {
          const decoded = JSON.parse(`"${match[1]}"`);
          if (decoded.startsWith("{") || decoded.startsWith("[")) {
            publishFromObject({ data: JSON.parse(decoded) });
            parsedAny = true;
          }
        } catch { /* Ignore non-JSON script literals. */ }
      }
      if (!parsedAny) extractInlineScriptViews(text);
    } catch {
      extractInlineScriptViews(text);
    }
  }

  function scanInlineScripts() {
    for (const script of document.scripts) scanScriptElement(script);
  }

  function findFiberViewCount(rootObject, targetId) {
    const visited = new WeakSet();
    const queue = [rootObject];
    let steps = 0;
    while (queue.length && steps < 180) {
      const current = queue.shift();
      if (!current || typeof current !== "object" || visited.has(current)) continue;
      visited.add(current);
      steps++;
      const currentId = current.rest_id ?? current.id_str ?? current.id ?? current.tweetId ?? current.postId;
      if (String(currentId ?? "") === targetId) {
        const count = readViewCount(current);
        if (count !== null) return count;
      }
      if (Array.isArray(current)) {
        for (let i = 0; i < Math.min(current.length, 16); i++) {
          if (current[i] && typeof current[i] === "object") queue.push(current[i]);
        }
        continue;
      }
      for (const key of Object.keys(current)) {
        if (key.startsWith("_") || key === "children" || key === "stateNode" || key === "return" || key === "sibling") continue;
        const child = current[key];
        if (child && typeof child === "object") queue.push(child);
      }
    }
    return null;
  }

  function probeArticleViews(targetIds) {
    const wanted = new Set(targetIds.filter(id => typeof id === "string" && /^\d{15,22}$/.test(id)));
    if (!wanted.size) return;
    const found = [];
    for (const id of [...wanted]) {
      if (cachedViews.has(id)) {
        found.push([id, cachedViews.get(id)]);
        wanted.delete(id);
      }
    }
    if (wanted.size) {
      for (const article of document.querySelectorAll("article")) {
        if (article.parentElement?.closest("article")) continue;
        const hasOwnBar = [...article.querySelectorAll('[data-engagement-action="reply"], [role="group"], [data-testid="reply"], a[href*="/analytics"]')]
          .some(el => el.closest("article") === article);
        const directInner = hasOwnBar ? null : article.querySelector(":scope > article");
        const nestedInner = hasOwnBar || directInner ? null : [...article.querySelectorAll("article")].find(
          child => child.parentElement?.closest("article") === article
            && Boolean(child.querySelector('[data-engagement-action="reply"], [role="group"], [data-testid="reply"]')),
        );
        const targets = directInner ? [directInner, article] : nestedInner ? [nestedInner, article] : [article];
        let id = null;
        for (const target of targets) {
          const overlay = target.previousElementSibling?.getAttribute?.("href") ?? "";
          const overlayMatch = /^\/[\w]+\/status\/(\d{15,22})\/?(?:[?#]|$)/.exec(overlay);
          if (overlayMatch && wanted.has(overlayMatch[1])) {
            id = overlayMatch[1];
            break;
          }
          for (const link of target.querySelectorAll('a[href*="/status/"]:not([aria-hidden="true"])')) {
            if (link.closest("article") !== target) continue;
            const match = /^\/[\w]+\/status\/(\d{15,22})\/?(?:[?#]|$)/.exec(link.getAttribute("href") ?? "");
            if (match && wanted.has(match[1])) { id = match[1]; break; }
          }
          if (id) break;
        }
        if (!id) continue;
        let matched = false;
        for (const target of targets) {
          const fiberKey = Object.keys(target).find(key => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
          let fiber = fiberKey ? target[fiberKey] : null;
          for (let depth = 0; depth < 24 && fiber; depth++, fiber = fiber.return) {
            const count = findFiberViewCount(fiber.memoizedProps, id) ?? findFiberViewCount(fiber.memoizedState, id);
            if (count !== null) {
              found.push([id, count]);
              wanted.delete(id);
              matched = true;
              break;
            }
          }
          if (matched) break;
        }
        if (!wanted.size) break;
      }
    }
    emitViews(found);
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type === MESSAGE_PROBE && Array.isArray(event.data.ids)) {
      try { probeArticleViews(event.data.ids.slice(0, 30)); } catch { /* Read-only best effort. */ }
    }
  });

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = Reflect.apply(originalFetch, this, args);
    void result.then(response => {
      if (response.ok && isCandidateEndpoint(response.url)) {
        return response.clone().json().then(publishFromObject);
      }
    }).catch(() => {});
    return result;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...args) {
    const result = Reflect.apply(originalOpen, this, args);
    if (!isCandidateEndpoint(args[1])) return result;
    this.addEventListener("load", () => {
      if (this.status !== 200 || !isCandidateEndpoint(this.responseURL)) return;
      try {
        if (this.responseType === "json") publishFromObject(this.response);
        else if (!this.responseType || this.responseType === "text") publishFromObject(JSON.parse(this.responseText));
      } catch {
        // Leave X's original XHR completely untouched on parse errors.
      }
    }, { once: true });
    return result;
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanInlineScripts, { once: true });
  } else {
    scanInlineScripts();
  }
  new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const added of mutation.addedNodes) {
        if (added.nodeName === "SCRIPT") scanScriptElement(added);
      }
    }
  }).observe(document.documentElement ?? document, { childList: true, subtree: true });
})();
