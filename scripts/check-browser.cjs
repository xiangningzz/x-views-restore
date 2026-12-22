/* Headless Chrome verification for X Views Restore (no external network requests). */
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { runInNewContext } = require("node:vm");

function checkVelocityMath() {
  const src = readFileSync(path.join(__dirname, "../src/velocity.js"), "utf8");
  const sandbox = {};
  runInNewContext(src, sandbox);
  const { snowflakeTimestamp, projectedViews24h, computeVelocity, formatVelocity } = sandbox.XViewsVelocity;
  const now = Date.parse("2026-12-21T07:00:00Z");
  const makeSnowflake = (ms, seq = 1n) => String(((BigInt(ms) - 1288834974657n) << 22n) | seq);
  assert.equal(snowflakeTimestamp(makeSnowflake(now - 7_200_000, 3n)), now - 7_200_000);

  // Single-point 8h half-life decay model + 24h forecast.
  const v2h = computeVelocity({ createdAt: now - 2 * 3_600_000, views: 20_000, now });
  assert.ok(v2h && v2h.source === "estimated" && v2h.show);
  assert.equal(v2h.level, "hot");
  assert.ok(v2h.rate > 8_000 && v2h.rate < 10_000, `Unexpected 2h rate: ${v2h.rate}`);
  assert.ok(v2h.projected24h > 100_000 && v2h.projected24h < 120_000, `Unexpected 24h forecast: ${v2h.projected24h}`);
  assert.equal(v2h.within24h, true);

  // Age > 48h returns null; age >= 24h projected equals actual.
  assert.equal(computeVelocity({ createdAt: now - 49 * 3_600_000, views: 500_000, now }), null);
  assert.equal(projectedViews24h(80_000, 30), 80_000);

  // Multi-point differential: cooling trusts measured directly; accelerating shrinks in log space.
  const cooling = computeVelocity({
    createdAt: now - 3 * 3_600_000,
    views: 20_500,
    now,
    previous: { views: 20_000, at: now - 30 * 60_000 },
  });
  assert.equal(cooling.source, "measured");
  assert.equal(cooling.trend, "cooling");
  assert.equal(Math.round(cooling.rate), 1_000);

  const accel = computeVelocity({
    createdAt: now - 4 * 3_600_000,
    views: 30_000,
    now,
    previous: { views: 10_000, at: now - 30 * 60_000 },
    likes: 400,
    replies: 80,
  });
  assert.equal(accel.source, "measured");
  assert.equal(accel.trend, "accelerating");
  assert.ok(accel.rate > accel.priorRate && accel.rate < 40_000, `Expected log-shrunk rate, got ${accel.rate}`);
  assert.equal(accel.level, "rocket");

  assert.equal(formatVelocity(198), "198/h");
  assert.equal(formatVelocity(5_320), "5.3K/h");
  assert.equal(formatVelocity(18_640), "18.6K/h");
  assert.equal(formatVelocity(125_400), "125K/h");
  assert.equal(formatVelocity(1_240_000), "1.2M/h");
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    "playwright-core",
    "playwright",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { return require(candidate); } catch { /* Try next candidate. */ }
  }
  throw new Error("playwright-core not found; install playwright-core to run scripts/check-browser.cjs");
}

async function check() {
  checkVelocityMath();
  const { chromium } = loadPlaywright();
  const desktop = process.env.ProgramFiles || "C:/Program Files";
  const browser = await chromium.launch({
    executablePath: path.join(desktop, "Google/Chrome/Application/chrome.exe"),
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--host-resolver-rules=MAP x.com ~NOTFOUND,MAP api.x.com ~NOTFOUND"],
  });
  try {
    const extRoot = path.resolve(__dirname, "..");
    const cdp = await browser.newBrowserCDPSession();
    const pkg = await cdp.send("Extensions.loadUnpacked", { path: extRoot });
    assert.ok(pkg.id, "Extension must load cleanly via Extensions.loadUnpacked");

    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: tab } = await cdp.send("Target.attachToTarget", { targetId, flatten: false });
    let messageId = 0;
    function send(method, params = {}, timeout = 8000) {
      const id = ++messageId;
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cdp.off("Target.receivedMessageFromTarget", receive);
          reject(new Error(`Timeout waiting for ${method}`));
        }, timeout);
        function receive(event) {
          if (event.sessionId !== tab) return;
          const message = JSON.parse(event.message);
          if (message.id !== id) return;
          clearTimeout(timer);
          cdp.off("Target.receivedMessageFromTarget", receive);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        }
        cdp.on("Target.receivedMessageFromTarget", receive);
      });
      return cdp.send("Target.sendMessageToTarget", {
        sessionId: tab,
        message: JSON.stringify({ id, method, params }),
      }).then(() => response);
    }

    const evaluate = async expression => (await send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    })).result.value;

    const homeUrl = "https://x.com/home";
    const homeApiPath = "/i/api/graphql/fixture/HomeTimeline";
    const otherProfileUrl = "https://x.com/MaxForAI";
    const otherProfileRscUrl = "https://x.com/MaxForAI?_rsc=fixture1";
    const enUrl = "https://x.com/exampleuser";

    const makeSnowflake = (ms, seq = 1n) => String(((BigInt(ms) - 1288834974657n) << 22n) | seq);
    const nowMs = Date.now();
    const idVelNormal = makeSnowflake(nowMs - 2 * 3_600_000, 11n);
    const idVelHot = makeSnowflake(nowMs - 3 * 3_600_000, 12n);
    const idVelRocket = makeSnowflake(nowMs - Math.round(1.5 * 3_600_000), 13n);
    const idVelOld = makeSnowflake(nowMs - 50 * 3_600_000, 14n);
    const idLightboxMain = makeSnowflake(nowMs - 2 * 3_600_000, 15n);
    const idLightboxReply = makeSnowflake(nowMs - 3 * 3_600_000, 16n);
    const idNarrowCard = makeSnowflake(nowMs - 2 * 3_600_000, 17n);
    const idCrowdedHeader = makeSnowflake(nowMs - 2 * 3_600_000, 18n);
    const idConsistency = makeSnowflake(nowMs - 6 * 3_600_000, 19n);
    const idRscNoteTweet = makeSnowflake(nowMs - 13 * 3_600_000, 20n);
    const idRscPinnedOld = makeSnowflake(nowMs - 22 * 86_400_000, 21n);
    const idRscSpa = makeSnowflake(nowMs - 4 * 3_600_000, 22n);
    const idRelayStore = makeSnowflake(nowMs - 5 * 3_600_000, 23n);
    const detailConsistencyUrl = `https://x.com/author/status/${idConsistency}`;
    const idNativeBtn = "2132725026411642991";
    const idGroupAria = "2132725026411642992";
    const idGraphql = "2132725026411642993";
    const idCssHidden = "2132725026411642994";
    const idFiber = "2132725026411642995";
    const idEn = "2132725026411642996";
    const idRepostWrapper = "2132725026411642997";
    const idRepostOrig = "2132725026411642998";
    const idRepostFiber = "2132725026411642999";
    const idZeroEng = "2132725026411643000";
    const idOuterQuote = "2132725026411643001";
    const idInnerQuote = "2132725026411643002";

    const zhHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      body { margin: 0; font: 14px system-ui; background: #fff; }
      .card { padding: 12px 16px; border-bottom: 1px solid #eff3f4; }
      /* Classic X 20px row with flex-start Grok icon (the exact case that misaligned at 36px!) */
      .classic-bar { display: flex; align-items: flex-start; min-height: 20px; width: 516px; }
      .classic-slot { display: flex; flex: 1 1 0%; min-width: 0; align-items: center; height: 20px; }
      .classic-btn { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0; border: 0; background: none; color: rgb(83, 100, 113); font: 400 15px/20px system-ui; }
      .classic-btn span { font-size: 13px; line-height: 16px; }
      .classic-btn.liked { color: rgb(249, 24, 128); }
      .classic-btn svg { width: 18.75px; height: 18.75px; display: block; fill: currentColor; }
      .classic-trailing { display: flex; align-items: center; flex: none; gap: 12px; height: 20px; }
      .classic-grok { align-self: flex-start; height: 20px; padding: 0; border: 0; background: none; color: rgb(83, 100, 113); }
      /* New Tailwind X action bar */
      .bar { display: flex; align-items: center; width: 534px; height: 20px; }
      .slot { flex: 1 1 0%; min-width: 0; }
      .x-engagement-pill { display: inline-flex; align-items: center; gap: 4px; height: 36px; padding: 0 10px; color: rgb(113, 118, 123); font: 400 15px/20px system-ui; }
      .x-engagement-pill svg { width: 18.75px; height: 18.75px; display: block; fill: currentColor; }
      .x-engagement-pill span { font-size: 13px; line-height: 16px; }
      .hidden { display: none; }
      .trailing { flex: none; display: flex; }
      .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
      .hdr-right { display: flex; align-items: center; gap: 4px; }
    </style></head><body>
      <div id="vel-normal" class="card" role="link">
        <a aria-hidden="true" href="/small/status/${idVelNormal}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/small">Small</a><a href="/small/status/${idVelNormal}">2h</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="2 回复、5 点赞、800 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="2 回复"><span class="x-engagement-pill">2</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="5 点赞"><span class="x-engagement-pill">5</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="vel-hot" class="card" role="link">
        <a aria-hidden="true" href="/heater/status/${idVelHot}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/heater">Heater</a><a href="/heater/status/${idVelHot}">3h</a></div>
            <div class="hdr-right"><button aria-label="Grok">Ø</button><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="classic-bar" aria-label="25 回复、180 点赞、22000 次观看">
            <div class="classic-slot"><button class="classic-btn" data-testid="reply" aria-label="25 回复"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>25</span></button></div>
            <div class="classic-slot"><button class="classic-btn" data-testid="like" aria-label="180 点赞"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>180</span></button></div>
            <div class="classic-trailing"><button class="classic-btn" aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="vel-rocket" class="card" role="link">
        <a aria-hidden="true" href="/viral/status/${idVelRocket}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div class="x-middot-group"><a href="/viral">Viral</a><a href="/viral/status/${idVelRocket}">1小时</a></div>
            <div class="hdr-right"><button aria-label="推广">推广</button><button data-slot="xds-menu-trigger" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="120 回复、900 点赞、45000 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="120 回复"><span class="x-engagement-pill">120</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="900 点赞"><span class="x-engagement-pill">900</span></button></div>
            <div class="slot"><button class="x-engagement-button" aria-label="45000 次观看. 查看帖子分析"><span class="x-engagement-pill">4.5万</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="vel-old" class="card" role="link">
        <a aria-hidden="true" href="/archive/status/${idVelOld}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/archive">Archive</a><a href="/archive/status/${idVelOld}">2d</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="500 回复、5000 点赞、500000 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="500 回复"><span class="x-engagement-pill">500</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="5000 点赞"><span class="x-engagement-pill">5000</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <!-- Image lightbox modal (350px narrow right rail, exact layout from user screenshot) -->
      <div id="photo-lightbox" role="dialog" aria-modal="true" style="width: 350px;">
        <div id="lightbox-main" class="card">
          <article>
            <div class="hdr">
              <div data-testid="User-Name" style="min-width: 0; flex: 1; overflow-wrap: break-word;"><div>I.</div><div>@peppipets</div><a href="/peppipets/status/${idLightboxMain}">2小时</a></div>
              <div class="hdr-right"><button style="width: 64px;">关注</button><button aria-label="Grok">Ø</button><button data-testid="caret" aria-label="更多">…</button></div>
            </div>
            <div role="group" class="bar" style="width: 318px;" aria-label="1152 回复、2505 转帖、50000 点赞、842000 次观看">
              <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="1152 回复"><span class="x-engagement-pill">1152</span></button></div>
              <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="50000 点赞"><span class="x-engagement-pill">5万</span></button></div>
              <div class="trailing"><button aria-label="书签">🔖</button></div>
            </div>
          </article>
        </div>
        <div id="lightbox-reply" class="card">
          <article>
            <div class="hdr">
              <div data-testid="User-Name" style="min-width: 0; flex: 1;">YinCheryl... · <a href="/yincheryl/status/${idLightboxReply}">3小时</a></div>
              <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
            </div>
            <div role="group" class="bar" style="width: 318px;" aria-label="10 回复、40 点赞、25000 次观看">
              <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="10 回复"><span class="x-engagement-pill">10</span></button></div>
              <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="40 点赞"><span class="x-engagement-pill">40</span></button></div>
              <div class="trailing"><button aria-label="书签">🔖</button></div>
            </div>
          </article>
        </div>
      </div>
      <!-- Narrow non-modal split-screen card (380px) -->
      <div id="narrow-card" class="card" style="width: 380px;">
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/narrow">NarrowUser</a><a href="/narrow/status/${idNarrowCard}">2h</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" style="width: 348px;" aria-label="12 回复、50 点赞、42000 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="12 回复"><span class="x-engagement-pill">12</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="50 点赞"><span class="x-engagement-pill">50</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <!-- Medium card (460px) with crowded Follow + Subscribe + Grok + More header -->
      <div id="crowded-header" class="card" style="width: 460px;">
        <article>
          <div class="hdr">
            <div data-testid="User-Name" style="min-width: 0; flex: 1;">CreatorName @creatorhandle · <a href="/creator/status/${idCrowdedHeader}">2h</a></div>
            <div class="hdr-right"><button style="width: 80px;">订阅</button><button style="width: 80px;">关注</button><button style="width: 28px;" aria-label="Grok">Ø</button><button style="width: 28px;" data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" style="width: 428px;" aria-label="30 回复、200 点赞、96000 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="30 回复"><span class="x-engagement-pill">30</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="200 点赞"><span class="x-engagement-pill">200</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="classic-liked" class="card" role="link">
        <a aria-hidden="true" href="/aurora/status/2132725026411642990" tabindex="-1"></a>
        <article>
          <div><a href="/aurora/status/2132725026411642990">3h</a></div>
          <div role="group" class="classic-bar" aria-label="17 回复、1 转帖、16 点赞、3287 次观看">
            <div class="classic-slot"><button class="classic-btn" data-testid="reply" aria-label="17 回复"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>17</span></button></div>
            <div class="classic-slot"><button class="classic-btn" data-testid="retweet" aria-label="1 转帖"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>1</span></button></div>
            <div class="classic-slot"><button class="classic-btn liked" data-testid="unlike" aria-label="16 点赞"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>16</span></button></div>
            <div class="classic-trailing"><button class="classic-grok" aria-label="Grok">Ø</button><button class="classic-btn" aria-label="书签">🔖</button><button class="classic-btn" aria-label="分享">↗</button></div>
          </div>
        </article>
      </div>
      <div id="classic-row2" class="card" role="link">
        <a aria-hidden="true" href="/yun/status/2132725026411642989" tabindex="-1"></a>
        <article>
          <div><a href="/yun/status/2132725026411642989">1h</a></div>
          <div role="group" class="classic-bar" aria-label="5 回复、4 点赞、83400 次观看">
            <div class="classic-slot"><button class="classic-btn" data-testid="reply" aria-label="5 回复"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>5</span></button></div>
            <div class="classic-slot"><button class="classic-btn" data-testid="retweet" aria-label="0 转帖"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg></button></div>
            <div class="classic-slot"><button class="classic-btn" data-testid="like" aria-label="4 点赞"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>4</span></button></div>
            <div class="classic-trailing"><button class="classic-grok" aria-label="Grok">Ø</button><button class="classic-btn" aria-label="书签">🔖</button><button class="classic-btn" aria-label="分享">↗</button></div>
          </div>
        </article>
      </div>
      <div id="native-btn" class="card" role="link">
        <a aria-hidden="true" href="/alice/status/${idNativeBtn}" tabindex="-1"></a>
        <article>
          <div><a href="/alice/status/${idNativeBtn}">1小时</a></div>
          <div role="group" class="bar" aria-label="10 回复、20 点赞、4287 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="10 回复"><span class="x-engagement-pill">10</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="20 点赞"><span class="x-engagement-pill">20</span></button></div>
            <div class="slot"><button class="x-engagement-button" aria-label="4287 次观看. 查看帖子分析"><span class="x-engagement-pill">4287</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="group-aria" class="card" role="link">
        <a aria-hidden="true" href="/bob/status/${idGroupAria}" tabindex="-1"></a>
        <article>
          <div><a href="/bob/status/${idGroupAria}">2小时</a></div>
          <div role="group" class="bar" aria-label="8 回复、1 转帖、16 点赞、1 书签、30942 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="8 回复"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>8</span></span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="16 点赞"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>16</span></span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="graphql-card" role="link">
        <a aria-hidden="true" href="/carol/status/${idGraphql}" tabindex="-1"></a>
        <article>
          <div><a href="/carol/status/${idGraphql}">3小时</a></div>
          <div role="group" class="bar" aria-label="40 回复、300 点赞">
            <div class="slot" data-engagement-action="like"><button aria-label="300 点赞">300</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="css-hidden" role="link">
        <a aria-hidden="true" href="/dave/status/${idCssHidden}" tabindex="-1"></a>
        <article>
          <div><a href="/dave/status/${idCssHidden}">4小时</a></div>
          <div role="group" class="bar" aria-label="5 回复、9 点赞">
            <div class="slot" data-engagement-action="like"><button aria-label="9 点赞">9</button></div>
            <div class="slot hidden"><button aria-label="15400 次观看. 查看帖子分析">1.5万</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="fiber-card" role="link">
        <a aria-hidden="true" href="/erin/status/${idFiber}" tabindex="-1"></a>
        <article>
          <div><a href="/erin/status/${idFiber}">5小时</a></div>
          <div role="group" class="bar" aria-label="12 回复、80 点赞">
            <div class="slot" data-engagement-action="like"><button aria-label="80 点赞">80</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="repost-nested" class="card" role="link">
        <a aria-hidden="true" href="" tabindex="-1"></a>
        <article>
          <div>Alice 已转帖</div>
          <article>
            <div><a href="/origauthor/status/${idRepostOrig}">6小时</a></div>
            <div role="group" class="bar" aria-label="20 回复、100 点赞">
              <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="20 回复"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>20</span></span></button></div>
              <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="100 点赞"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>100</span></span></button></div>
              <div class="trailing"><button aria-label="书签">🔖</button></div>
            </div>
          </article>
        </article>
      </div>
      <div id="repost-fiber" class="card" role="link">
        <article>
          <div>Bob 已转帖</div>
          <article>
            <div><a href="/fiberorig/status/${idRepostFiber}">7小时</a></div>
            <div class="bar">
              <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="回复"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg></span></button></div>
              <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="点赞"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg></span></button></div>
              <div class="trailing"><button aria-label="书签">🔖</button></div>
            </div>
          </article>
        </article>
      </div>
      <div id="zero-engagement" class="card" role="link">
        <a aria-hidden="true" href="/newpost/status/${idZeroEng}" tabindex="-1"></a>
        <article>
          <div><a href="/newpost/status/${idZeroEng}">1分钟</a></div>
          <div class="bar">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="回复"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg></span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="点赞"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg></span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="with-quote" class="card" role="link">
        <a aria-hidden="true" href="/quoter/status/${idOuterQuote}" tabindex="-1"></a>
        <article>
          <div><a href="/quoter/status/${idOuterQuote}">2小时</a></div>
          <article class="quote-box">
            <div><a href="/quoted/status/${idInnerQuote}">5小时</a></div>
            <p>Quoted text</p>
          </article>
          <div role="group" class="bar" aria-label="3 回复、9 点赞">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="3 回复"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>3</span></span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="9 点赞"><span class="x-engagement-pill"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg><span>9</span></span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="consistency-card" class="card" role="link">
        <a aria-hidden="true" href="/author/status/${idConsistency}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/author">Author</a><a href="/author/status/${idConsistency}">6小时</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="18 回复、2 转帖、70 点赞、13480 次观看">
            <div class="slot" data-engagement-action="reply"><button class="x-engagement-button" aria-label="18 回复"><span class="x-engagement-pill">18</span></button></div>
            <div class="slot" data-engagement-action="like"><button class="x-engagement-button" aria-label="70 点赞"><span class="x-engagement-pill">70</span></button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <script>
        document.querySelector('#fiber-card article').__reactFiber$mock = {
          memoizedProps: { tweet: { rest_id: '${idFiber}', views: { count: '72154' } } },
          return: null,
        };
        document.querySelector('#repost-fiber article > article').__reactFiber$mock = {
          memoizedProps: { tweet: { rest_id: '${idRepostFiber}', views: { count: '19300' } } },
          return: null,
        };
        fetch(${JSON.stringify(homeApiPath)});
      </script>
    </body></html>`;

    const detailConsistencyHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      body { margin: 0; font: 14px system-ui; background: #fff; }
      .card { padding: 12px 16px; }
      .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
      .hdr-right { display: flex; align-items: center; gap: 4px; }
      .bar { display: flex; align-items: center; width: 534px; height: 20px; }
      .slot { flex: 1 1 0%; min-width: 0; }
      .trailing { flex: none; display: flex; }
    </style></head><body>
      <div id="detail-consistency" class="card">
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/author">Author</a></div>
            <div class="hdr-right"><button aria-label="推广">推广</button><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div><a href="/author/status/${idConsistency}">1.3万 浏览</a></div>
          <div role="group" class="bar" aria-label="18 回复、2 转帖、70 点赞">
            <div class="slot" data-engagement-action="reply"><button aria-label="18 回复">18</button></div>
            <div class="slot" data-engagement-action="like"><button aria-label="70 点赞">70</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
    </body></html>`;

    // Simulate Next.js x-web other-user profile: NO views in profile DOM, multi-chunk self.__next_f.push
    // containing a >10KB note_tweet + nested User.rest_id before views, a 22-day-old pinned post,
    // an SPA ?_rsc= text/x-component payload with Relay base64 Tweet ID, and a Relay RecordSource-only card.
    const longNoteBody = "A".repeat(10_500);
    const rscLine1 = `1a:${JSON.stringify({
      data: {
        tweet_results: {
          result: {
            __typename: "Tweet",
            rest_id: idRscNoteTweet,
            core: { user_results: { result: { __typename: "User", rest_id: "1699797396589588480", legacy: { screen_name: "MaxForAI" } } } },
            note_tweet: { is_expandable: true, note_tweet_results: { result: { text: longNoteBody } } },
            views: { count: "24738", state: "EnabledWithCount" },
          },
        },
        pinned: {
          __typename: "Tweet",
          id: Buffer.from(`Tweet:${idRscPinnedOld}`).toString("base64"),
          core: { user_results: { result: { __typename: "User", rest_id: "1699797396589588480" } } },
          views: { count: "9420", state: "EnabledWithCount" },
        },
      },
    })}\n`;
    const rscChunkA = rscLine1.slice(0, 4000);
    const rscChunkB = rscLine1.slice(4000, 8000);
    const rscChunkC = rscLine1.slice(8000);
    const otherProfileRscBody = `2b:${JSON.stringify({
      entry: {
        __typename: "TweetWithVisibilityResults",
        tweet: {
          id: Buffer.from(`Tweet:${idRscSpa}`).toString("base64"),
          views: { count: "18250" },
        },
      },
    })}\n`;
    const otherProfileHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      body { margin: 0; font: 14px system-ui; background: #fff; }
      .card { padding: 12px 16px; width: 598px; box-sizing: border-box; }
      .hdr { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
      .hdr-right { display: flex; align-items: center; gap: 4px; }
      .bar { display: flex; align-items: center; width: 534px; height: 20px; }
      .slot { flex: 1 1 0%; min-width: 0; }
      .trailing { flex: none; display: flex; }
    </style></head><body>
      <div id="rsc-note-tweet" class="card" role="article" data-href="/MaxForAI/status/${idRscNoteTweet}">
        <a aria-hidden="true" href="/MaxForAI/status/${idRscNoteTweet}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/MaxForAI">Max For AI</a><a href="/MaxForAI/status/${idRscNoteTweet}">13小时</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <p>刚刚，表征王通过视频方式考察了 OpenAI 最新Ada模型的研发工作。<button type="button">显示更多</button></p>
          <div role="group" class="bar" aria-label="9 条回复、4 转帖、135 次点赞、17 次收藏">
            <div class="slot" data-engagement-action="reply"><button aria-label="9 条回复">9</button></div>
            <div class="slot" data-engagement-action="like"><button aria-label="135 次点赞">135</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="rsc-pinned-old" class="card" role="article" data-href="/MaxForAI/status/${idRscPinnedOld}">
        <a aria-hidden="true" href="/MaxForAI/status/${idRscPinnedOld}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/MaxForAI">Max For AI</a><a href="/MaxForAI/status/${idRscPinnedOld}">11月30日</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="13 条回复、5 转帖、72 次点赞">
            <div class="slot" data-engagement-action="reply"><button aria-label="13 条回复">13</button></div>
            <div class="slot" data-engagement-action="like"><button aria-label="72 次点赞">72</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="rsc-spa-card" class="card" role="article" data-href="/MaxForAI/status/${idRscSpa}">
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/MaxForAI">Max For AI</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="6 条回复、42 次点赞">
            <div class="slot" data-engagement-action="reply"><button aria-label="6 条回复">6</button></div>
            <div class="slot" data-engagement-action="like"><button aria-label="42 次点赞">42</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="relay-store-card" class="card" role="article" data-href="/MaxForAI/status/${idRelayStore}">
        <a aria-hidden="true" href="/MaxForAI/status/${idRelayStore}" tabindex="-1"></a>
        <article>
          <div class="hdr">
            <div data-testid="User-Name"><a href="/MaxForAI">Max For AI</a><a href="/MaxForAI/status/${idRelayStore}">5小时</a></div>
            <div class="hdr-right"><button data-testid="caret" aria-label="更多">…</button></div>
          </div>
          <div role="group" class="bar" aria-label="20 条回复、110 次点赞">
            <div class="slot" data-engagement-action="reply"><button aria-label="20 条回复">20</button></div>
            <div class="slot" data-engagement-action="like"><button aria-label="110 次点赞">110</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <script>(self.__next_f=self.__next_f||[]).push([1,${JSON.stringify(rscChunkA)}]);</script>
      <script>(self.__next_f=self.__next_f||[]).push([1,${JSON.stringify(rscChunkB)}]);</script>
      <script>(self.__next_f=self.__next_f||[]).push([1,${JSON.stringify(rscChunkC)}]);</script>
      <script>
        // Attach a simulated React 19 Relay context fiber with masked props (no views on props, only in Relay RecordSource).
        const relayArticle = document.querySelector('#relay-store-card article');
        const relayRecords = {
          [btoa("Tweet:${idRelayStore}")]: { __typename: "Tweet", id: btoa("Tweet:${idRelayStore}"), views: { __ref: "client:views:${idRelayStore}" } },
          "client:views:${idRelayStore}": { count: "63400" },
        };
        const relaySource = { get: k => relayRecords[k], getRecordIDs: () => Object.keys(relayRecords) };
        relayArticle.__reactFiber$relay = {
          memoizedProps: { masked: true },
          dependencies: { firstContext: { context: { _currentValue: { environment: { getStore: () => ({ getSource: () => relaySource }) } } }, next: null } },
          return: null,
        };
        setTimeout(() => { fetch(${JSON.stringify(otherProfileRscUrl)}); }, 80);
      </script>
    </body></html>`;

    const enHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
      <div id="en-card" role="link">
        <a aria-hidden="true" href="/exampleuser/status/${idEn}" tabindex="-1"></a>
        <article>
          <div><a href="/exampleuser/status/${idEn}">2h</a></div>
          <div role="group" aria-label="5 replies, 20 likes, 185400 views">
            <div data-engagement-action="like"><button aria-label="20 Likes">20</button></div>
            <div><button aria-label="Bookmark">🔖</button></div>
          </div>
        </article>
      </div>
    </body></html>`;

    cdp.on("Target.receivedMessageFromTarget", async event => {
      if (event.sessionId !== tab) return;
      const { method, params } = JSON.parse(event.message);
      if (method !== "Fetch.requestPaused") return;
      let body = "";
      let contentType = "text/html; charset=utf-8";
      if (params.request.url === homeUrl) {
        body = zhHtml;
      } else if (params.request.url === detailConsistencyUrl) {
        body = detailConsistencyHtml;
      } else if (params.request.url === otherProfileUrl) {
        body = otherProfileHtml;
      } else if (params.request.url === otherProfileRscUrl) {
        contentType = "text/x-component; charset=utf-8";
        body = otherProfileRscBody;
      } else if (params.request.url === enUrl) {
        body = enHtml;
      } else if (new URL(params.request.url).pathname === homeApiPath) {
        contentType = "application/json; charset=utf-8";
        body = JSON.stringify({
          data: {
            home: {
              entries: [
                { __typename: "Tweet", rest_id: idGraphql, views: { count: "342100" } },
                {
                  __typename: "Tweet",
                  rest_id: idRepostWrapper,
                  views: { state: "Enabled" },
                  legacy: {
                    retweeted_status_result: {
                      result: { __typename: "Tweet", rest_id: idRepostOrig, views: { count: "85420" } },
                    },
                  },
                },
                { __typename: "Tweet", rest_id: idZeroEng, views: { count: "428" } },
                { __typename: "Tweet", rest_id: idOuterQuote, views: { count: "51200" } },
                { __typename: "Tweet", rest_id: idInnerQuote, views: { count: "999999" } },
              ],
            },
          },
        });
      }
      await send("Fetch.fulfillRequest", {
        requestId: params.requestId,
        responseCode: body ? 200 : 404,
        responseHeaders: [
          { name: "Content-Type", value: contentType },
          { name: "Cache-Control", value: "no-store" },
        ],
        body: Buffer.from(body).toString("base64"),
      });
    });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });

    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if (location.origin === "https://x.com" && !localStorage.getItem("xvr_velocity_obs_v1")) {
        localStorage.setItem("xvr_velocity_obs_v1", JSON.stringify({
          "${idConsistency}": [{ views: 12880, at: Date.now() - 30 * 60 * 1000 }]
        }));
      }`,
    });
    await send("Page.navigate", { url: homeUrl });
    let zhState;
    for (let attempt = 0; attempt < 40; attempt++) {
      zhState = await evaluate(`(() => ({
        nativeBtnInjected: document.querySelectorAll('#native-btn .xvr-views-slot').length,
        groupAria: document.querySelector('#group-aria .xvr-views-count')?.textContent ?? null,
        groupAriaTitle: document.querySelector('#group-aria .xvr-views-pill')?.title ?? null,
        graphql: document.querySelector('#graphql-card .xvr-views-count')?.textContent ?? null,
        cssHidden: document.querySelector('#css-hidden .xvr-views-count')?.textContent ?? null,
        fiber: document.querySelector('#fiber-card .xvr-views-count')?.textContent ?? null,
        repostNested: document.querySelector('#repost-nested .xvr-views-count')?.textContent ?? null,
        repostFiber: document.querySelector('#repost-fiber .xvr-views-count')?.textContent ?? null,
        zeroEngagement: document.querySelector('#zero-engagement .xvr-views-count')?.textContent ?? null,
        outerQuote: document.querySelector('#with-quote .xvr-views-count')?.textContent ?? null,
        innerQuoteSlots: document.querySelectorAll('#with-quote .quote-box .xvr-views-slot').length,
        velNormal: document.querySelector('#vel-normal .xvr-velocity')?.textContent ?? null,
        velNormalLevel: document.querySelector('#vel-normal .xvr-velocity')?.dataset.level ?? null,
        velHot: document.querySelector('#vel-hot .xvr-velocity')?.textContent ?? null,
        velHotLevel: document.querySelector('#vel-hot .xvr-velocity')?.dataset.level ?? null,
        velHotPlace: document.querySelector('#vel-hot .xvr-velocity')?.dataset.place ?? null,
        velHotBeforeGrok: document.querySelector('#vel-hot .xvr-velocity')?.nextElementSibling?.getAttribute('aria-label') ?? null,
        velRocket: document.querySelector('#vel-rocket .xvr-velocity')?.textContent ?? null,
        velRocketLevel: document.querySelector('#vel-rocket .xvr-velocity')?.dataset.level ?? null,
        velRocketViewsDuplicated: document.querySelectorAll('#vel-rocket .xvr-views-slot').length,
        velOldCount: document.querySelectorAll('#vel-old .xvr-velocity').length,
        lightboxVelCount: document.querySelectorAll('#photo-lightbox .xvr-velocity').length,
        narrowVelCount: document.querySelectorAll('#narrow-card .xvr-velocity').length,
        crowdedVelCount: document.querySelectorAll('#crowded-header .xvr-velocity').length,
      }))()`);
      if (zhState.groupAria && zhState.graphql && zhState.cssHidden && zhState.fiber
        && zhState.repostNested && zhState.repostFiber && zhState.zeroEngagement && zhState.outerQuote
        && zhState.velNormal && zhState.velHot && zhState.velRocket) break;
      await delay(100);
    }
    assert.equal(zhState.nativeBtnInjected, 0, "Must not duplicate visible native views button");
    assert.equal(zhState.groupAria, "3万");
    assert.equal(zhState.groupAriaTitle, "曝光量 30,942");
    assert.equal(zhState.graphql, "34.2万");
    assert.equal(zhState.cssHidden, "1.5万");
    assert.equal(zhState.fiber, "7.2万");
    assert.equal(zhState.repostNested, "8.5万", "Must show views on nested-article repost card");
    assert.equal(zhState.repostFiber, "1.9万", "Must show views on zero-engagement repost via inner article fiber");
    assert.equal(zhState.zeroEngagement, "428", "Must show views on zero-engagement post without role=group");
    assert.equal(zhState.outerQuote, "5.1万", "Must show outer post views when post contains a quote");
    assert.equal(zhState.innerQuoteSlots, 0, "Must never inject views slot into nested quoted tweet");
    assert.match(zhState.velNormal, /^\d+\/h$/);
    assert.equal(zhState.velNormalLevel, "none");
    assert.match(zhState.velHot, /^\d+(?:\.\d)?K\/h$/);
    assert.equal(zhState.velHotLevel, "hot");
    assert.equal(zhState.velHotPlace, "top");
    assert.equal(zhState.velHotBeforeGrok, "Grok", "Velocity pill must sit right before top-right Grok/caret buttons");
    assert.match(zhState.velRocket, /^\d+(?:\.\d)?K\/h$/);
    assert.equal(zhState.velRocketLevel, "rocket");
    assert.equal(zhState.velRocketViewsDuplicated, 0, "Must still show velocity without duplicating visible native views");
    assert.equal(zhState.velOldCount, 0, "Posts older than 48h must not show velocity badge");
    assert.equal(zhState.lightboxVelCount, 0, "Must never inject velocity pills inside image/video lightbox dialogs");
    assert.equal(zhState.narrowVelCount, 0, "Must not inject velocity pills into narrow (<450px) cards");
    assert.equal(zhState.crowdedVelCount, 0, "Must not inject velocity pills into crowded headers with insufficient author space");

    // Verify floating hovercard displays live velocity and 24h forecast on hover.
    await evaluate(`(() => {
      const el = document.querySelector('#vel-rocket .xvr-velocity');
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    })()`);
    await delay(160);
    const hoverText = await evaluate(`document.querySelector('.xvr-hovercard[data-open="true"]')?.innerText ?? null`);
    assert.ok(hoverText && hoverText.includes("正在爆") && hoverText.includes("预计 24h 曝光") && hoverText.includes("45,000"),
      `Hovercard missing forecast info: ${hoverText}`);

    // Verify velocity badge self-heals immediately if React wipes header buttons on re-render.
    await evaluate(`document.querySelector('#vel-hot .xvr-velocity')?.remove()`);
    let velHealed = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      velHealed = await evaluate(`Boolean(document.querySelector('#vel-hot .xvr-velocity'))`);
      if (velHealed) break;
      await delay(50);
    }
    assert.equal(velHealed, true, "Velocity pill must self-heal after DOM removal/re-render");

    // Verify subpixel alignment in both Classic 20px X bar and New Tailwind X bar.
    const align = await evaluate(`(() => {
      const box = sel => document.querySelector(sel).getBoundingClientRect();
      const midY = r => r.y + r.height / 2;
      const cBar = box('#classic-liked .classic-bar');
      const cReply = box('#classic-liked [data-testid="reply"]');
      const cGrok = box('#classic-liked .classic-grok');
      const cPill = box('#classic-liked .xvr-views-pill');
      const cPill2 = box('#classic-row2 .xvr-views-pill');
      const cPillStyle = getComputedStyle(document.querySelector('#classic-liked .xvr-views-pill'));
      const tReply = box('#group-aria .x-engagement-pill');
      const tPill = box('#group-aria .xvr-views-pill');
      const tPillStyle = getComputedStyle(document.querySelector('#group-aria .xvr-views-pill'));
      return {
        classicBarHeight: Math.round(cBar.height),
        classicDyReply: Math.abs(midY(cPill) - midY(cReply)),
        classicDyGrok: Math.abs(midY(cPill) - midY(cGrok)),
        classicDxRows: Math.abs(cPill.x - cPill2.x),
        classicPadLeft: cPillStyle.paddingLeft,
        classicColor: cPillStyle.color,
        classicFontSize: cPillStyle.fontSize,
        tailwindDyReply: Math.abs(midY(tPill) - midY(tReply)),
        tailwindPadLeft: tPillStyle.paddingLeft,
        tailwindFontSize: tPillStyle.fontSize,
      };
    })()`);
    assert.equal(align.classicBarHeight, 20, "Classic action bar must stay 20px tall");
    assert.ok(align.classicDyReply <= 1, `Classic vertical misalignment vs reply: ${align.classicDyReply}`);
    assert.ok(align.classicDyGrok <= 1, `Classic vertical misalignment vs Grok: ${align.classicDyGrok}`);
    assert.ok(align.classicDxRows <= 0.5, `Classic 4th column misaligned across rows: ${align.classicDxRows}`);
    assert.equal(align.classicPadLeft, "0px");
    assert.equal(align.classicColor, "rgb(83, 100, 113)");
    assert.equal(align.classicFontSize, "13px", "Must match counter text 13px, not button 15px");
    assert.ok(align.tailwindDyReply <= 1, `Tailwind vertical misalignment vs reply: ${align.tailwindDyReply}`);
    assert.equal(align.tailwindPadLeft, "10px");
    assert.equal(align.tailwindFontSize, "13px", "Must match Tailwind counter text 13px");

    // Verify self-healing position if React/X re-renders siblings after initial insert.
    await evaluate(`(() => {
      const bar = document.querySelector('#classic-liked .classic-bar');
      const slot = bar.querySelector('.xvr-views-slot');
      bar.append(slot);
    })()`);
    let reorderedOk = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      reorderedOk = await evaluate(`(() => {
        const bar = document.querySelector('#classic-liked .classic-bar');
        const slot = bar.querySelector('.xvr-views-slot');
        return Boolean(slot?.previousElementSibling?.querySelector('[data-testid="unlike"]'));
      })()`);
      if (reorderedOk) break;
      await delay(50);
    }
    assert.equal(reorderedOk, true, "Must restore views slot immediately after like slot on reorder");

    // Verify toolbar popup independent live toggles without reloading X tab.
    const { targetId: popupTargetId } = await cdp.send("Target.createTarget", {
      url: `chrome-extension://${pkg.id}/popup.html`,
    });
    const { sessionId: popupTab } = await cdp.send("Target.attachToTarget", {
      targetId: popupTargetId, flatten: false,
    });
    function sendTo(sessionId, method, params = {}, timeout = 8000) {
      const id = ++messageId;
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cdp.off("Target.receivedMessageFromTarget", receive);
          reject(new Error(`Timeout waiting for ${method}`));
        }, timeout);
        function receive(event) {
          if (event.sessionId !== sessionId) return;
          const message = JSON.parse(event.message);
          if (message.id !== id) return;
          clearTimeout(timer);
          cdp.off("Target.receivedMessageFromTarget", receive);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        }
        cdp.on("Target.receivedMessageFromTarget", receive);
      });
      return cdp.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      }).then(() => response);
    }
    const evalPopup = async expression => (await sendTo(popupTab, "Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    })).result.value;

    let popupInit;
    for (let attempt = 0; attempt < 30; attempt++) {
      popupInit = await evalPopup(`(() => {
        const v = document.getElementById('toggleViews');
        const vel = document.getElementById('toggleVelocity');
        const ver = document.getElementById('version');
        return v && vel ? { views: v.checked, velocity: vel.checked, version: ver?.textContent ?? '' } : null;
      })()`);
      if (popupInit?.version) break;
      await delay(50);
    }
    assert.deepEqual(popupInit, { views: true, velocity: true, version: "v1.2.3" });

    if (process.argv[2]) {
      await sendTo(popupTab, "Emulation.setDeviceMetricsOverride", {
        width: 300, height: 220, deviceScaleFactor: 2, mobile: false,
      });
      const shot = await sendTo(popupTab, "Page.captureScreenshot", { format: "png" });
      writeFileSync(process.argv[2], Buffer.from(shot.data, "base64"));
    }

    async function waitCounts(expectedViews, expectedVelocity) {
      let counts;
      for (let attempt = 0; attempt < 30; attempt++) {
        counts = await evaluate(`({
          views: document.querySelectorAll('.xvr-views-slot').length,
          velocity: document.querySelectorAll('.xvr-velocity').length,
        })`);
        const viewsOk = expectedViews ? counts.views > 0 : counts.views === 0;
        const velOk = expectedVelocity ? counts.velocity >= 3 : counts.velocity === 0;
        if (viewsOk && velOk) return counts;
        await delay(50);
      }
      assert.fail(`Live toggle timeout: expected views=${expectedViews} velocity=${expectedVelocity}, got ${JSON.stringify(counts)}`);
    }

    // 1) Turn velocity OFF -> velocity disappears immediately while views remain.
    await evalPopup(`document.getElementById('toggleVelocity').click()`);
    await waitCounts(true, false);
    // 2) Turn views OFF -> both disappear immediately.
    await evalPopup(`document.getElementById('toggleViews').click()`);
    await waitCounts(false, false);
    // 3) Turn velocity ON while views stays OFF -> velocity returns independently.
    await evalPopup(`document.getElementById('toggleVelocity').click()`);
    await waitCounts(false, true);
    // 4) Turn views back ON -> both visible again.
    await evalPopup(`document.getElementById('toggleViews').click()`);
    const restoredCounts = await waitCounts(true, true);
    await cdp.send("Target.closeTarget", { targetId: popupTargetId });

    // Verify Profile/Home vs Detail page show IDENTICAL velocity even when Detail page renders abbreviated "1.3万 浏览".
    const homeConsistencyVel = await evaluate(`document.querySelector('#consistency-card .xvr-velocity')?.textContent ?? null`);
    const homeConsistencyLevel = await evaluate(`document.querySelector('#consistency-card .xvr-velocity')?.dataset.level ?? null`);
    assert.equal(homeConsistencyVel, "1.2K/h", `Expected 1.2K/h on profile/home, got ${homeConsistencyVel}`);
    assert.equal(homeConsistencyLevel, "hot");
    await delay(400); // allow localStorage flush before full navigation
    await send("Page.navigate", { url: detailConsistencyUrl });
    let detailConsistency;
    for (let attempt = 0; attempt < 40; attempt++) {
      detailConsistency = await evaluate(`(() => ({
        vel: document.querySelector('#detail-consistency .xvr-velocity')?.textContent ?? null,
        level: document.querySelector('#detail-consistency .xvr-velocity')?.dataset.level ?? null,
        viewsSlots: document.querySelectorAll('#detail-consistency .xvr-views-slot').length,
      }))()`);
      if (detailConsistency.vel) break;
      await delay(100);
    }
    assert.equal(detailConsistency.vel, homeConsistencyVel,
      `Detail page velocity (${detailConsistency.vel}) must match profile/home (${homeConsistencyVel})`);
    assert.equal(detailConsistency.level, homeConsistencyLevel);
    assert.equal(detailConsistency.viewsSlots, 0, "Must not duplicate detail inline views");

    await send("Page.navigate", { url: otherProfileUrl });
    let otherProfileState;
    for (let attempt = 0; attempt < 50; attempt++) {
      otherProfileState = await evaluate(`(() => ({
        noteViews: document.querySelector('#rsc-note-tweet .xvr-views-count')?.textContent ?? null,
        noteVel: document.querySelector('#rsc-note-tweet .xvr-velocity')?.textContent ?? null,
        pinnedViews: document.querySelector('#rsc-pinned-old .xvr-views-count')?.textContent ?? null,
        pinnedVelCount: document.querySelectorAll('#rsc-pinned-old .xvr-velocity').length,
        spaViews: document.querySelector('#rsc-spa-card .xvr-views-count')?.textContent ?? null,
        spaVel: document.querySelector('#rsc-spa-card .xvr-velocity')?.textContent ?? null,
        relayViews: document.querySelector('#relay-store-card .xvr-views-count')?.textContent ?? null,
        relayVel: document.querySelector('#relay-store-card .xvr-velocity')?.textContent ?? null,
      }))()`);
      if (otherProfileState.noteViews && otherProfileState.pinnedViews
        && otherProfileState.spaViews && otherProfileState.relayViews) break;
      await delay(100);
    }
    assert.equal(otherProfileState.noteViews, "2.4万", "Long-form RSC note_tweet (>10KB before views + nested User.rest_id) must display views");
    assert.ok(otherProfileState.noteVel, "13h old long-form note_tweet must display velocity");
    assert.equal(otherProfileState.pinnedViews, "9420", "Old pinned post (>48h) must still display views");
    assert.equal(otherProfileState.pinnedVelCount, 0, "Old pinned post (>48h) must NOT display velocity");
    assert.equal(otherProfileState.spaViews, "1.8万", "SPA ?_rsc= text/x-component TweetWithVisibilityResults must display views");
    assert.ok(otherProfileState.spaVel, "4h old SPA RSC post must display velocity");
    assert.equal(otherProfileState.relayViews, "6.3万", "Relay RecordSource-only masked fiber post must display views");
    assert.ok(otherProfileState.relayVel, "5h old Relay RecordSource post must display velocity");

    await send("Page.navigate", { url: enUrl });
    let enState;
    for (let attempt = 0; attempt < 40; attempt++) {
      enState = await evaluate(`(() => ({
        count: document.querySelector('#en-card .xvr-views-count')?.textContent ?? null,
        title: document.querySelector('#en-card .xvr-views-pill')?.title ?? null,
      }))()`);
      if (enState.count) break;
      await delay(100);
    }
    assert.equal(enState.count, "185.4K");
    assert.equal(enState.title, "185,400 views");

    console.log(JSON.stringify({ ok: true, extensionId: pkg.id, zhState, align, reorderedOk, popupInit, restoredCounts, otherProfileState, enState }));
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
