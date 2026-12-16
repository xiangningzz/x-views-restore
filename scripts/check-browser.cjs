/* Headless Chrome verification for X Views Restore (no external network requests). */
const assert = require("node:assert/strict");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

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
    const enUrl = "https://x.com/exampleuser";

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
    </style></head><body>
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
      }))()`);
      if (zhState.groupAria && zhState.graphql && zhState.cssHidden && zhState.fiber
        && zhState.repostNested && zhState.repostFiber && zhState.zeroEngagement && zhState.outerQuote) break;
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

    console.log(JSON.stringify({ ok: true, extensionId: pkg.id, zhState, align, reorderedOk, enState }));
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
