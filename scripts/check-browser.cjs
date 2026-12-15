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

    const zhHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      body { margin: 0; font: 14px system-ui; }
      .bar { display: flex; align-items: center; width: 534px; height: 20px; }
      .slot { flex: 1 1 0%; min-width: 0; }
      .hidden { display: none; }
      .trailing { flex: none; display: flex; }
    </style></head><body>
      <div id="native-btn" role="link">
        <a aria-hidden="true" href="/alice/status/${idNativeBtn}" tabindex="-1"></a>
        <article>
          <div><a href="/alice/status/${idNativeBtn}">1小时</a></div>
          <div role="group" class="bar" aria-label="10 回复、20 点赞、4287 次观看">
            <div class="slot" data-engagement-action="like"><button aria-label="20 点赞">20</button></div>
            <div class="slot"><button aria-label="4287 次观看. 查看帖子分析">4287</button></div>
            <div class="trailing"><button aria-label="书签">🔖</button></div>
          </div>
        </article>
      </div>
      <div id="group-aria" role="link">
        <a aria-hidden="true" href="/bob/status/${idGroupAria}" tabindex="-1"></a>
        <article>
          <div><a href="/bob/status/${idGroupAria}">2小时</a></div>
          <div role="group" class="bar" aria-label="8 回复、1 转帖、16 点赞、1 书签、30942 次观看">
            <div class="slot" data-engagement-action="like"><button aria-label="16 点赞">16</button></div>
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
      <script>
        document.querySelector('#fiber-card article').__reactFiber$mock = {
          memoizedProps: { tweet: { rest_id: '${idFiber}', views: { count: '72154' } } },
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
      }))()`);
      if (zhState.groupAria && zhState.graphql && zhState.cssHidden && zhState.fiber) break;
      await delay(100);
    }
    assert.equal(zhState.nativeBtnInjected, 0, "Must not duplicate visible native views button");
    assert.equal(zhState.groupAria, "3万");
    assert.equal(zhState.groupAriaTitle, "曝光量 30,942");
    assert.equal(zhState.graphql, "34.2万");
    assert.equal(zhState.cssHidden, "1.5万");
    assert.equal(zhState.fiber, "7.2万");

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

    console.log(JSON.stringify({ ok: true, extensionId: pkg.id, zhState, enState }));
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
