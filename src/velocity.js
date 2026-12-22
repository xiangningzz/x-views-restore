"use strict";

/**
 * Post view velocity & 24h forecast engine for X (Twitter).
 *
 * Exponential saturation decay model V(t) = A * (1 - e^(-lambda * t)) with 8h half-life
 * and 0.5h age floor follows xai-org/x-algorithm (popular_posts.rs); log-space differential
 * shrinkage and display thresholds are adapted from realchendahuang/feedsieve (MIT License).
 */
globalThis.XViewsVelocity = (() => {
  const HOUR_MS = 3_600_000;
  const TWITTER_EPOCH_MS = 1288834974657n;
  const DECAY_HALF_LIFE_HOURS = 8;
  const DECAY_FLOOR_HOURS = 0.5;
  const LAMBDA = Math.LN2 / DECAY_HALF_LIFE_HOURS;
  const PROJECTION_WINDOW_HOURS = 24;
  const SATURATION_24H = 1 - Math.exp(-LAMBDA * PROJECTION_WINDOW_HOURS);
  const MAX_AGE_HOURS = 48;
  const MIN_GAP_MS = 15 * 60 * 1000;
  const PRIOR_UP_HOURS = 0.5;
  const PRIOR_UP_MIN_HOURS = 0.3;
  const PRIOR_UP_MAX_HOURS = 0.75;
  const ZERO_BASELINE_GRACE_MS = 2 * 60 * 1000;
  const STALE_HALF_LIFE_HOURS = 1.5;
  const SHOW_AT_LEAST = 10;
  const HOT_PER_HOUR = 1_000;
  const ROCKET_PER_HOUR = 10_000;
  const TREND_UP_RATIO = 1.35;
  const TREND_DOWN_RATIO = 0.65;
  const WEIGHTS = { like: 0.708, reply: 5, retweet: 1, quote: 5 };
  const ENGAGEMENT_PRIOR_VIEWS = 500;
  const ENGAGEMENT_CAP = 0.05;

  function isCount(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  function snowflakeTimestamp(id) {
    if (typeof id !== "string" || !/^\d{15,22}$/.test(id)) return NaN;
    try {
      const ms = Number((BigInt(id) >> 22n) + TWITTER_EPOCH_MS);
      return Number.isSafeInteger(ms) && ms > Number(TWITTER_EPOCH_MS) ? ms : NaN;
    } catch {
      return NaN;
    }
  }

  function elapsedShare(ageHours) {
    return 1 - Math.exp(-LAMBDA * Math.max(ageHours, DECAY_FLOOR_HOURS));
  }

  function modelRate(views, ageHours) {
    const t = Math.max(ageHours, DECAY_FLOOR_HOURS);
    const total = views / elapsedShare(ageHours);
    return total * LAMBDA * Math.exp(-LAMBDA * t);
  }

  function projectedViews24h(views, ageHours) {
    if (!isCount(views) || !Number.isFinite(ageHours) || ageHours < 0) return null;
    if (ageHours >= PROJECTION_WINDOW_HOURS) return views;
    return Math.max(views, (views * SATURATION_24H) / elapsedShare(ageHours));
  }

  function upwardPriorHours(input, views) {
    const hasEngagement = isCount(input.likes) || isCount(input.replies)
      || isCount(input.retweets) || isCount(input.quotes);
    if (!hasEngagement) return PRIOR_UP_HOURS;
    const weighted = WEIGHTS.like * (isCount(input.likes) ? input.likes : 0)
      + WEIGHTS.reply * (isCount(input.replies) ? input.replies : 0)
      + WEIGHTS.retweet * (isCount(input.retweets) ? input.retweets : 0)
      + WEIGHTS.quote * (isCount(input.quotes) ? input.quotes : 0);
    const smoothedRate = weighted / (views + ENGAGEMENT_PRIOR_VIEWS);
    const signal = Math.min(1, Math.max(0, smoothedRate / ENGAGEMENT_CAP));
    return PRIOR_UP_MAX_HOURS - (PRIOR_UP_MAX_HOURS - PRIOR_UP_MIN_HOURS) * signal;
  }

  function velocityLevel(rate) {
    if (!isCount(rate)) return "none";
    if (rate >= ROCKET_PER_HOUR) return "rocket";
    if (rate >= HOT_PER_HOUR) return "hot";
    return "none";
  }

  function computeVelocity(input) {
    const { createdAt, views, now } = input ?? {};
    if (!isCount(createdAt) || !isCount(views) || !Number.isFinite(now) || now < createdAt) return null;
    const ageAtNow = (now - createdAt) / HOUR_MS;
    if (ageAtNow > MAX_AGE_HOURS) return null;

    let obsTime = now;
    if (input.observedAt !== undefined) {
      if (!isCount(input.observedAt)) return null;
      obsTime = Math.min(now, input.observedAt);
    }
    if (obsTime < createdAt) return null;
    const obsAge = (obsTime - createdAt) / HOUR_MS;

    const staleHours = Math.max(0, (now - obsTime) / HOUR_MS);
    const obsDecay = Math.exp(-LAMBDA * staleHours);
    const obsPrior = modelRate(views, obsAge);
    const confirmedAtNow = modelRate(views, ageAtNow);
    const projected24h = projectedViews24h(views, ageAtNow);

    const previous = input.previous;
    if (
      previous
      && isCount(previous.views)
      && isCount(previous.at)
      && obsTime - previous.at >= MIN_GAP_MS
      && views >= previous.views
      && !(previous.views === 0 && previous.at - createdAt > ZERO_BASELINE_GRACE_MS)
    ) {
      const gapMs = obsTime - previous.at;
      const gapHours = gapMs / HOUR_MS;
      const deltaViews = views - previous.views;
      const rawRate = deltaViews / gapHours;
      let rateAtObs;
      if (rawRate <= obsPrior || obsPrior <= 0) {
        rateAtObs = rawRate;
      } else {
        const tauUp = upwardPriorHours(input, views);
        const weight = tauUp <= 0 ? 1 : gapHours / (gapHours + tauUp);
        rateAtObs = Math.pow(rawRate, weight) * Math.pow(obsPrior, 1 - weight);
      }
      const decayed = rateAtObs * obsDecay;
      let rate = decayed;
      if (staleHours > 0 && decayed > confirmedAtNow) {
        const staleFade = Math.exp(-(Math.LN2 / STALE_HALF_LIFE_HOURS) * staleHours);
        rate = confirmedAtNow + (decayed - confirmedAtNow) * staleFade;
      }
      const trend = obsPrior > 0 && rawRate >= obsPrior * TREND_UP_RATIO
        ? "accelerating"
        : obsPrior > 0 && rawRate <= obsPrior * TREND_DOWN_RATIO
          ? "cooling"
          : "steady";
      return {
        rate,
        level: velocityLevel(rate),
        show: rate >= SHOW_AT_LEAST,
        source: "measured",
        trend,
        gapMs,
        deltaViews,
        priorRate: obsPrior,
        ageHours: ageAtNow,
        projected24h,
        within24h: ageAtNow < PROJECTION_WINDOW_HOURS,
      };
    }

    const rate = Math.min(obsPrior * obsDecay, confirmedAtNow);
    return {
      rate,
      level: velocityLevel(rate),
      show: rate >= SHOW_AT_LEAST,
      source: "estimated",
      trend: null,
      gapMs: null,
      deltaViews: null,
      priorRate: obsPrior,
      ageHours: ageAtNow,
      projected24h,
      within24h: ageAtNow < PROJECTION_WINDOW_HOURS,
    };
  }

  function formatVelocity(perHour) {
    if (!isCount(perHour)) return "";
    const rounded = Math.round(perHour);
    if (rounded < 1_000) return `${rounded}/h`;
    if (rounded < 100_000) return `${(Math.round(rounded / 100) / 10).toFixed(1).replace(/\.0$/, "")}K/h`;
    if (rounded < 1_000_000) return `${Math.round(rounded / 1_000)}K/h`;
    return `${(Math.round(rounded / 100_000) / 10).toFixed(1).replace(/\.0$/, "")}M/h`;
  }

  function createObservationStore(storageKey, maxEntries = 250) {
    const entries = new Map();
    let saveTimer = null;

    function resolveBackend() {
      try {
        if (globalThis.localStorage) return globalThis.localStorage;
      } catch { /* Fall back to sessionStorage. */ }
      try {
        if (globalThis.sessionStorage) return globalThis.sessionStorage;
      } catch { /* Memory-only fallback. */ }
      return null;
    }

    function mergeRaw(raw) {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return;
        const cutoff = Date.now() - MAX_AGE_HOURS * HOUR_MS;
        for (const [id, list] of Object.entries(parsed)) {
          if (!/^\d{1,22}$/.test(id) || !Array.isArray(list)) continue;
          const valid = list.filter(item => item && isCount(item.views) && isCount(item.at) && item.at >= cutoff);
          if (!valid.length) continue;
          const existing = entries.get(id) ?? [];
          const combined = [...existing, ...valid].sort((a, b) => a.at - b.at);
          const deduped = [];
          for (const pt of combined) {
            const prev = deduped[deduped.length - 1];
            if (prev && Math.abs(pt.at - prev.at) < 1000) {
              if (pt.views > prev.views) { prev.views = pt.views; prev.at = pt.at; }
            } else if (!prev || pt.views >= prev.views) {
              deduped.push({ views: pt.views, at: pt.at });
            }
          }
          if (deduped.length > 8) deduped.splice(1, deduped.length - 8);
          if (deduped.length) entries.set(id, deduped);
        }
      } catch { /* Ignore corrupt storage data. */ }
    }

    const backend = resolveBackend();
    if (backend) {
      try { mergeRaw(backend.getItem(storageKey)); } catch { /* Ignore storage errors. */ }
    }
    try {
      if (globalThis.sessionStorage && backend !== globalThis.sessionStorage) {
        mergeRaw(globalThis.sessionStorage.getItem(storageKey));
      }
    } catch { /* Ignore storage errors. */ }

    if (typeof globalThis.addEventListener === "function") {
      globalThis.addEventListener("storage", event => {
        if (event.key === storageKey && event.newValue) mergeRaw(event.newValue);
      });
      globalThis.addEventListener("pagehide", flush);
    }
    if (typeof globalThis.document?.addEventListener === "function") {
      globalThis.document.addEventListener("visibilitychange", () => {
        if (globalThis.document.hidden) flush();
      });
    }

    function flush() {
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const store = resolveBackend();
      if (!store) return;
      try {
        const payload = {};
        for (const [id, list] of entries) payload[id] = list;
        store.setItem(storageKey, JSON.stringify(payload));
      } catch { /* Ignore quota or privacy-mode storage errors. */ }
    }

    function scheduleSave() {
      if (saveTimer !== null) return;
      saveTimer = setTimeout(flush, 120);
    }

    function record(id, views, at) {
      if (typeof id !== "string" || !isCount(views) || !isCount(at)) return null;
      let list = entries.get(id);
      if (!list) {
        list = [{ views, at }];
        entries.set(id, list);
        if (entries.size > maxEntries) {
          let drop = entries.size - Math.floor(maxEntries * 0.85);
          for (const key of entries.keys()) {
            entries.delete(key);
            if (--drop <= 0) break;
          }
        }
        scheduleSave();
        return list[0];
      }
      const last = list[list.length - 1];
      if (views <= last.views) return last;
      if (at - last.at < 3 * 60 * 1000) {
        last.views = views;
        last.at = at;
        scheduleSave();
        return last;
      }
      list.push({ views, at });
      if (list.length > 8) {
        // Keep earliest anchor plus most recent samples.
        list.splice(1, list.length - 8);
      }
      scheduleSave();
      return list[list.length - 1];
    }

    function latest(id) {
      const list = entries.get(id);
      return list && list.length ? list[list.length - 1] : null;
    }

    function selectBaseline(id, currentViews, obsTime, createdAt) {
      const list = entries.get(id);
      if (!list || list.length < 2) return null;
      for (let i = list.length - 1; i >= 0; i--) {
        const pt = list[i];
        if (obsTime - pt.at < MIN_GAP_MS) continue;
        if (pt.views > currentViews) continue;
        if (pt.views === 0 && isCount(createdAt) && pt.at - createdAt > ZERO_BASELINE_GRACE_MS) continue;
        return pt;
      }
      return null;
    }

    return { record, latest, selectBaseline };
  }

  return {
    HOUR_MS,
    MAX_AGE_HOURS,
    PROJECTION_WINDOW_HOURS,
    SHOW_AT_LEAST,
    HOT_PER_HOUR,
    ROCKET_PER_HOUR,
    snowflakeTimestamp,
    projectedViews24h,
    velocityLevel,
    computeVelocity,
    formatVelocity,
    createObservationStore,
  };
})();
