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
  const PRIORITY_FIBER_KEYS = [
    "tweet", "post", "result", "data", "views", "view_count_info", "ext_views",
    "legacy", "memoizedState", "next", "value", "current", "item", "entry", "content",
  ];
  const SKIP_FIBER_KEYS = new Set([
    "children", "stateNode", "return", "sibling", "child", "alternate",
    "style", "className", "ref", "ownerDocument", "parentNode", "firstChild",
  ]);
  const scannedScripts = new WeakSet();
  const cachedViews = new Map();
  let cachedRelaySource = null;
  let rscBuffer = "";
  let nextFlightBuffer = "";
  let scannedFlightIndex = 0;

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

  function isAllowedOrigin(url) {
    if (!url) return false;
    try {
      const address = new URL(url, location.href);
      return ALLOWED_ORIGINS.has(address.origin);
    } catch {
      return false;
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

  function parseNumericCount(raw) {
    if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
    if (typeof raw === "string" && /^\d{1,15}$/.test(raw.trim())) {
      const parsed = Number(raw.trim());
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  function decodeRelayTweetId(raw) {
    if (typeof raw !== "string" || !raw) return null;
    if (/^Tweet:(\d{15,22})$/.test(raw)) return raw.slice(6);
    if (raw.length < 16 || raw.length > 64 || !/^[A-Za-z0-9+/=]+$/.test(raw)) return null;
    try {
      const decoded = atob(raw);
      const match = /^Tweet:(\d{15,22})$/.exec(decoded);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  function extractTweetId(node) {
    if (!node || typeof node !== "object") return null;
    if (typeof node.rest_id === "string" && /^\d{1,22}$/.test(node.rest_id)) return node.rest_id;
    if (typeof node.id_str === "string" && /^\d{15,22}$/.test(node.id_str)) return node.id_str;
    if (typeof node.tweet_id === "string" && /^\d{15,22}$/.test(node.tweet_id)) return node.tweet_id;
    if (typeof node.tweetId === "string" && /^\d{15,22}$/.test(node.tweetId)) return node.tweetId;
    if (typeof node.postId === "string" && /^\d{15,22}$/.test(node.postId)) return node.postId;
    const relayId = decodeRelayTweetId(node.id) ?? decodeRelayTweetId(node.__id);
    if (relayId) return relayId;
    if (typeof node.id === "string" && /^\d{15,22}$/.test(node.id)) return node.id;
    if (typeof node.legacy?.id_str === "string" && /^\d{15,22}$/.test(node.legacy.id_str)) return node.legacy.id_str;
    return null;
  }

  function readViewCount(node) {
    if (!node || typeof node !== "object") return null;
    const candidates = [
      node.views?.count,
      node.views?.view_count,
      node.views?.value,
      typeof node.views === "number" || typeof node.views === "string" ? node.views : null,
      node.view_count_info?.count,
      node.ext_views?.count,
      node.legacy?.ext_views?.count,
      node.views_count,
      node.view_count,
      node.viewCount,
      node.impression_count,
      node.impressions_count,
    ];
    for (const raw of candidates) {
      const parsed = parseNumericCount(raw);
      if (parsed !== null) return parsed;
    }
    return null;
  }

  function emitViews(entries) {
    if (!entries.length) return;
    for (const [id, count] of entries) rememberView(id, count);
    for (let offset = 0; offset < entries.length; offset += 500) {
      window.postMessage({ type: MESSAGE_VIEWS, views: entries.slice(offset, offset + 500) }, location.origin);
    }
  }

  function publishFromObject(body) {
    if (!body || typeof body !== "object") return;
    if (body.errors?.length && !body.data) return;
    const root = body.data ?? body;
    const views = new Map();
    const seen = new WeakSet();

    function record(id, count) {
      const previous = views.get(id);
      if (previous === undefined || count > previous) views.set(id, count);
    }

    function visit(value) {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      const id = extractTweetId(value);
      if (id) {
        let count = readViewCount(value);
        if (count === null && value.tweet && typeof value.tweet === "object") {
          count = readViewCount(value.tweet);
        }
        if (count === null) {
          const rtResult = value.legacy?.retweeted_status_result?.result;
          const rtTweet = rtResult?.tweet ?? rtResult;
          if (rtTweet && typeof rtTweet === "object") count = readViewCount(rtTweet);
        }
        if (count !== null) record(id, count);
      } else if (value.tweet && typeof value.tweet === "object") {
        const innerId = extractTweetId(value.tweet);
        const outerCount = readViewCount(value);
        if (innerId && outerCount !== null) record(innerId, outerCount);
      }
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          if (item && typeof item === "object") visit(item);
        }
        return;
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "promotedMetadata") continue;
        if (child && typeof child === "object") visit(child);
      }
    }

    visit(root);
    emitViews([...views]);
  }

  function findEnclosingObjectBounds(text, pivot, maxScan = 80_000) {
    // Walk backwards skipping quoted strings to find the exact `{` owning `pivot`.
    let depth = 0;
    let inStr = false;
    let start = -1;
    const minPos = Math.max(0, pivot - maxScan);
    for (let i = pivot - 1; i >= minPos; i--) {
      const ch = text.charCodeAt(i);
      if (ch === 34) { // '"'
        let bs = 0;
        for (let j = i - 1; j >= minPos && text.charCodeAt(j) === 92; j--) bs++;
        if ((bs & 1) === 0) inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === 125) depth++; // '}'
      else if (ch === 123) { // '{'
        if (depth === 0) { start = i; break; }
        depth--;
      }
    }
    if (start < 0) return null;

    depth = 0;
    inStr = false;
    let end = -1;
    const maxPos = Math.min(text.length, pivot + maxScan);
    for (let i = pivot; i < maxPos; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 92 && inStr) { i++; continue; }
      if (ch === 34) { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === 123) depth++;
      else if (ch === 125) {
        if (depth === 0) { end = i; break; }
        depth--;
      }
    }
    return { start, end: end >= 0 ? end : maxPos };
  }

  function readTopLevelTweetId(objText) {
    // Scan only depth-0 properties of an object slice, completely ignoring nested User/quote/note_tweet blocks.
    const len = objText.length;
    let i = 0;
    let depth = 0;
    let fallbackLegacy = null;
    while (i < len) {
      const ch = objText.charCodeAt(i);
      if (ch === 123 || ch === 91) { depth++; i++; continue; }
      if (ch === 125 || ch === 93) { depth--; i++; continue; }
      if (ch !== 34) { i++; continue; }
      // Read quoted string.
      const strStart = i + 1;
      i++;
      while (i < len) {
        const c = objText.charCodeAt(i);
        if (c === 92) { i += 2; continue; }
        if (c === 34) break;
        i++;
      }
      const strEnd = i;
      i++;
      if (depth !== 0) continue;
      // Check if followed by ':'.
      let k = i;
      while (k < len && objText.charCodeAt(k) <= 32) k++;
      if (k >= len || objText.charCodeAt(k) !== 58) continue;
      const key = objText.slice(strStart, strEnd);
      k++;
      while (k < len && objText.charCodeAt(k) <= 32) k++;
      if (key === "rest_id" || key === "id_str" || key === "tweet_id" || key === "tweetId" || key === "postId" || key === "id") {
        if (objText.charCodeAt(k) === 34) {
          const valStart = k + 1;
          let vEnd = valStart;
          while (vEnd < len && objText.charCodeAt(vEnd) !== 34) {
            if (objText.charCodeAt(vEnd) === 92) vEnd += 2;
            else vEnd++;
          }
          const val = objText.slice(valStart, vEnd);
          if (key === "rest_id" && /^\d{1,22}$/.test(val)) return val;
          if (key !== "id" && /^\d{15,22}$/.test(val)) return val;
          if (key === "id") {
            const decoded = decodeRelayTweetId(val);
            if (decoded) return decoded;
            if (/^\d{15,22}$/.test(val)) return val;
          }
          i = vEnd + 1;
        }
      } else if (key === "legacy" && objText.charCodeAt(k) === 123 && !fallbackLegacy) {
        // Peek direct id_str inside legacy if top-level rest_id is absent.
        const legacyMatch = /"id_str"\s*:\s*"(\d{15,22})"/.exec(objText.slice(k, k + 2000));
        if (legacyMatch) fallbackLegacy = legacyMatch[1];
      }
    }
    return fallbackLegacy;
  }

  function extractRawTweetViews(text) {
    if (!text || (!text.includes("views") && !text.includes("view_count") && !text.includes("viewCount"))) return;
    const views = new Map();
    const pattern = /"(?:views|view_count_info|ext_views)"\s*:\s*\{[^{}]{0,240}?"count"\s*:\s*"?(\d{1,15})"?|"(?:views_count|view_count|viewCount)"\s*:\s*"?(\d{1,15})"?/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const count = parseNumericCount(match[1] ?? match[2]);
      if (count === null) continue;
      const bounds = findEnclosingObjectBounds(text, match.index);
      if (!bounds) continue;
      const id = readTopLevelTweetId(text.slice(bounds.start + 1, bounds.end));
      if (!id) continue;
      const previous = views.get(id);
      if (previous === undefined || count > previous) views.set(id, count);
    }
    emitViews([...views]);
  }

  function parseRscLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    const hasHint = trimmed.includes("views") || trimmed.includes("view_count") || trimmed.includes("viewCount");
    if (!hasHint) return;
    const stripped = trimmed.replace(/^[0-9a-f]{1,8}:(?:[A-Z])?/i, "").trim();
    if (stripped.startsWith("{") || stripped.startsWith("[")) {
      try {
        publishFromObject(JSON.parse(stripped));
        return;
      } catch {
        // Fall through to brace-matched extraction for partial/RSC-tagged JSON.
      }
    }
    extractRawTweetViews(stripped);
  }

  function parseRscPayload(payload, streaming = false, bufferKind = "script") {
    if (typeof payload !== "string" || !payload) return;
    if (streaming) {
      let buf = (bufferKind === "array" ? nextFlightBuffer : rscBuffer) + payload;
      if (buf.length > 6_000_000) buf = buf.slice(-3_000_000);
      const lastNewline = buf.lastIndexOf("\n");
      if (lastNewline >= 0) {
        const complete = buf.slice(0, lastNewline);
        buf = buf.slice(lastNewline + 1);
        for (const line of complete.split("\n")) parseRscLine(line);
      }
      if (bufferKind === "array") nextFlightBuffer = buf;
      else rscBuffer = buf;
      // Also inspect the active tail eagerly in case the final chunk omits a trailing newline.
      if (buf.length > 0 && buf.length <= 2_000_000) {
        parseRscLine(buf);
      }
      return;
    }
    for (const line of payload.split("\n")) parseRscLine(line);
  }

  function extractDecodedScriptStrings(text, isNextFlight = false) {
    const results = [];
    const len = text.length;
    for (let i = 0; i < len; i++) {
      if (text.charCodeAt(i) !== 34) continue;
      const start = i;
      i++;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 92) { i += 2; continue; }
        if (c === 34) break;
        i++;
      }
      if (i >= len) break;
      const sliceLen = i - start + 1;
      if (sliceLen <= 2) continue;
      const raw = text.slice(start, i + 1);
      if (!isNextFlight) {
        if (sliceLen < 40) continue;
        if (
          !raw.includes("views")
          && !raw.includes("view_count")
          && !raw.includes("viewCount")
          && !raw.includes("rest_id")
          && !raw.includes("VHdlZXQ")
        ) continue;
      }
      try {
        const decoded = JSON.parse(raw);
        if (typeof decoded === "string") results.push(decoded);
      } catch { /* Ignore non-JSON JS string literals. */ }
    }
    return results;
  }

  function scanScriptElement(script) {
    if (!script || script.src || scannedScripts.has(script)) return;
    const text = script.textContent ?? "";
    if (!text) return;
    scannedScripts.add(script);
    if (text.length > 5_000_000) return;
    const isNextFlight = text.includes("__next_f");
    const hasHints = isNextFlight
      || text.includes("views")
      || text.includes("view_count")
      || text.includes("viewCount");
    if (!hasHints) return;
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        publishFromObject({ data: JSON.parse(trimmed) });
        return;
      } catch { /* Fall through to string extraction. */ }
    }
    const decodedStrings = extractDecodedScriptStrings(text, isNextFlight);
    if (decodedStrings.length) {
      for (const decoded of decodedStrings) {
        if (isNextFlight) {
          parseRscPayload(decoded, true);
        } else {
          const inner = decoded.trim();
          if (inner.startsWith("{") || inner.startsWith("[")) {
            try { publishFromObject({ data: JSON.parse(inner) }); continue; } catch { /* fallback below */ }
          }
          extractRawTweetViews(decoded);
        }
      }
      return;
    }
    if (text.includes("views") || text.includes("view_count") || text.includes("viewCount")) {
      extractRawTweetViews(text);
    }
  }

  function scanNextFlightArray() {
    const arr = window.__next_f;
    if (!Array.isArray(arr)) return;
    while (scannedFlightIndex < arr.length) {
      const item = arr[scannedFlightIndex++];
      if (Array.isArray(item) && typeof item[1] === "string") {
        parseRscPayload(item[1], true, "array");
      }
    }
  }

  function scanInlineScripts() {
    for (const script of document.scripts) scanScriptElement(script);
    scanNextFlightArray();
  }

  function readRelayRecordViews(source, rec) {
    if (!rec || typeof rec !== "object") return null;
    const direct = readViewCount(rec);
    if (direct !== null) return direct;
    for (const key of ["views", "view_count_info", "ext_views"]) {
      const ref = rec[key]?.__ref;
      if (typeof ref === "string") {
        try {
          const target = source.get(ref);
          const count = parseNumericCount(target?.count ?? target?.view_count ?? target?.value);
          if (count !== null) return count;
        } catch { /* Read-only best effort. */ }
      }
    }
    const tweetRef = rec.tweet?.__ref;
    if (typeof tweetRef === "string") {
      try {
        const inner = source.get(tweetRef);
        if (inner && inner !== rec) return readRelayRecordViews(source, inner);
      } catch { /* Read-only best effort. */ }
    }
    return null;
  }

  function extractRelaySourceFromObject(obj) {
    if (!obj || typeof obj !== "object") return null;
    const candidates = [obj, obj.environment, obj.value?.environment, obj.relay?.environment, obj.memoizedState];
    for (const cand of candidates) {
      if (!cand || typeof cand !== "object") continue;
      if (typeof cand.getStore === "function") {
        try {
          const source = cand.getStore()?.getSource?.();
          if (source && typeof source.get === "function") return source;
        } catch { /* Ignore. */ }
      }
      if (typeof cand.getSource === "function") {
        try {
          const source = cand.getSource();
          if (source && typeof source.get === "function") return source;
        } catch { /* Ignore. */ }
      }
    }
    return null;
  }

  function extractRelaySourceFromFiber(fiber) {
    if (!fiber || typeof fiber !== "object") return null;
    const direct = extractRelaySourceFromObject(fiber.memoizedProps)
      ?? extractRelaySourceFromObject(fiber.memoizedState);
    if (direct) return direct;
    let dep = fiber.dependencies?.firstContext;
    for (let i = 0; i < 20 && dep; i++, dep = dep.next) {
      const ctx = dep.context;
      const found = extractRelaySourceFromObject(ctx?._currentValue)
        ?? extractRelaySourceFromObject(ctx?._currentValue2);
      if (found) return found;
    }
    return null;
  }

  function queryRelaySource(source, wanted, found) {
    if (!source || typeof source.get !== "function" || !wanted.size) return;
    for (const id of [...wanted]) {
      const keys = [`Tweet:${id}`, id];
      try { keys.unshift(btoa(`Tweet:${id}`)); } catch { /* Ignore. */ }
      for (const key of keys) {
        let rec = null;
        try { rec = source.get(key); } catch { rec = null; }
        if (!rec) continue;
        const count = readRelayRecordViews(source, rec);
        if (count !== null) {
          found.push([id, count]);
          wanted.delete(id);
          break;
        }
      }
    }
    if (!wanted.size || typeof source.getRecordIDs !== "function") return;
    try {
      const recordIds = source.getRecordIDs();
      const limit = Math.min(recordIds.length, 4000);
      for (let i = 0; i < limit && wanted.size; i++) {
        const rec = source.get(recordIds[i]);
        if (!rec || typeof rec !== "object") continue;
        const id = extractTweetId(rec);
        if (!id || !wanted.has(id)) continue;
        const count = readRelayRecordViews(source, rec);
        if (count !== null) {
          found.push([id, count]);
          wanted.delete(id);
        }
      }
    } catch { /* Read-only best effort. */ }
  }

  function findFiberViewCount(rootObject, targetId) {
    if (!rootObject || typeof rootObject !== "object") return null;
    const visited = new WeakSet();
    const queue = [rootObject];
    let steps = 0;
    while (queue.length && steps < 800) {
      const current = queue.shift();
      if (!current || typeof current !== "object" || visited.has(current)) continue;
      if (current instanceof Node || current === window) continue;
      visited.add(current);
      steps++;
      if (!cachedRelaySource) {
        const discovered = extractRelaySourceFromObject(current);
        if (discovered) cachedRelaySource = discovered;
      }
      const currentId = extractTweetId(current);
      if (currentId === targetId) {
        const count = readViewCount(current);
        if (count !== null) return count;
      }
      if (Array.isArray(current)) {
        for (let i = 0; i < Math.min(current.length, 24); i++) {
          const item = current[i];
          if (item && typeof item === "object") queue.push(item);
        }
        continue;
      }
      for (const key of PRIORITY_FIBER_KEYS) {
        const child = current[key];
        if (child && typeof child === "object" && !visited.has(child)) queue.push(child);
      }
      for (const key of Object.keys(current)) {
        if (key.startsWith("_") || SKIP_FIBER_KEYS.has(key)) continue;
        const child = current[key];
        if (child && typeof child === "object" && !visited.has(child)) queue.push(child);
      }
    }
    return null;
  }

  function probeArticleViews(targetIds, syncAll = false) {
    scanInlineScripts();
    if (syncAll && cachedViews.size) {
      const all = [...cachedViews];
      for (let offset = 0; offset < all.length; offset += 500) {
        window.postMessage({ type: MESSAGE_VIEWS, views: all.slice(offset, offset + 500) }, location.origin);
      }
    }
    const wanted = new Set(targetIds.filter(id => typeof id === "string" && /^\d{15,22}$/.test(id)));
    if (!wanted.size) return;
    const found = [];
    for (const id of [...wanted]) {
      if (cachedViews.has(id)) {
        found.push([id, cachedViews.get(id)]);
        wanted.delete(id);
      }
    }
    if (wanted.size && cachedRelaySource) {
      queryRelaySource(cachedRelaySource, wanted, found);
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
        const outerCard = article.closest('[role="article"]');
        const targets = [];
        if (directInner) targets.push(directInner);
        else if (nestedInner) targets.push(nestedInner);
        targets.push(article);
        if (outerCard && outerCard !== article) targets.push(outerCard);

        let id = null;
        for (const target of targets) {
          const dataHref = target.getAttribute?.("data-href") ?? "";
          const dataHrefMatch = /^\/[\w]+\/status\/(\d{15,22})\/?(?:[?#]|$)/.exec(dataHref);
          if (dataHrefMatch && wanted.has(dataHrefMatch[1])) { id = dataHrefMatch[1]; break; }
          const overlay = target.previousElementSibling?.getAttribute?.("href") ?? "";
          const overlayMatch = /^\/[\w]+\/status\/(\d{15,22})\/?(?:[?#]|$)/.exec(overlay);
          if (overlayMatch && wanted.has(overlayMatch[1])) { id = overlayMatch[1]; break; }
          for (const link of target.querySelectorAll('a[href*="/status/"]:not([aria-hidden="true"])')) {
            if (link.closest("article") !== target && target.tagName === "ARTICLE") continue;
            const match = /^\/[\w]+\/status\/(\d{15,22})\/?(?:[?#]|$)/.exec(link.getAttribute("href") ?? "");
            if (match && wanted.has(match[1])) { id = match[1]; break; }
          }
          if (id) break;
        }
        if (!id) continue;

        const bar = targets[0].querySelector('[role="group"], [data-engagement-action="reply"]');
        const fiberNodes = bar ? [targets[0], bar, ...targets.slice(1)] : targets;
        let matched = false;
        for (const node of fiberNodes) {
          const fiberKey = Object.keys(node).find(key => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
          let fiber = fiberKey ? node[fiberKey] : null;
          for (let depth = 0; depth < 36 && fiber; depth++, fiber = fiber.return) {
            if (!cachedRelaySource) {
              const discovered = extractRelaySourceFromFiber(fiber);
              if (discovered) {
                cachedRelaySource = discovered;
                queryRelaySource(cachedRelaySource, wanted, found);
                if (!wanted.has(id)) { matched = true; break; }
              }
            }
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
      try { probeArticleViews(event.data.ids.slice(0, 30), Boolean(event.data.syncAll)); } catch { /* Read-only best effort. */ }
    }
  });

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = Reflect.apply(originalFetch, this, args);
    void result.then(response => {
      if (!response.ok) return;
      const contentType = (response.headers?.get?.("content-type") ?? "").toLowerCase();
      if (contentType.includes("text/event-stream")) return;
      if (isCandidateEndpoint(response.url)) {
        return response.clone().text().then(text => {
          try { publishFromObject(JSON.parse(text)); }
          catch { parseRscPayload(text, false); }
        });
      }
      if (isAllowedOrigin(response.url) && contentType.includes("text/x-component")) {
        return response.clone().text().then(text => parseRscPayload(text, false));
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
        else if (!this.responseType || this.responseType === "text") {
          try { publishFromObject(JSON.parse(this.responseText)); }
          catch { parseRscPayload(this.responseText, false); }
        }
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
      if (mutation.target?.nodeName === "SCRIPT") scanScriptElement(mutation.target);
      for (const added of mutation.addedNodes) {
        if (added.nodeName === "SCRIPT") scanScriptElement(added);
      }
    }
  }).observe(document.documentElement ?? document, { childList: true, subtree: true });
})();
