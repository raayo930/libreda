const REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const INIT_TIMEOUT_MS = 20_000;
const MAX_MINTER_AGE_MS = 6 * 60 * 60_000;
const MAX_CACHE = 500;

let minter = null;
let pending = null;
const cache = new Map();

function fetchWithTimeout(url, init) {
  return fetch(url, {
    ...init,
    headers: { ...init?.headers, "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(INIT_TIMEOUT_MS),
  });
}

async function createMinter() {
  const [{ JSDOM, ResourceLoader }, { getChallenge, BotGuardClient }, { buildURL, getHeaders }] = await Promise.all([
    import("jsdom"),
    import("bgutils-js/botguard"),
    import("bgutils-js/utils"),
  ]);

  class NoFetchLoader extends ResourceLoader {
    fetch() {
      return null;
    }
  }
  const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>', {
    url: "https://www.youtube.com/",
    referrer: "https://www.youtube.com/",
    resources: new NoFetchLoader({ userAgent: USER_AGENT }),
    runScripts: "outside-only",
  });
  const win = dom.window;
  try {
    const challenge = await getChallenge({ requestKey: REQUEST_KEY, fetchFunction: fetchWithTimeout });
    let script = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;
    if (!script) {
      const url = challenge.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
      if (!url) throw new Error("BotGuard challenge has no interpreter");
      script = await (await fetchWithTimeout("https:" + url)).text();
    }
    win.eval(script);

    const botguard = await BotGuardClient.create({
      program: challenge.program,
      globalName: challenge.globalName,
      globalObject: win,
    });
    const webPoSignalOutput = [];
    const botguardResponse = await botguard.snapshot({ webPoSignalOutput });

    const res = await fetchWithTimeout(buildURL("GenerateIT"), {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify([REQUEST_KEY, botguardResponse]),
    });
    const [integrityToken, ttlSecs] = await res.json();
    if (typeof integrityToken !== "string") throw new Error("GenerateIT returned no integrity token");

    const getMinter = webPoSignalOutput[0];
    if (typeof getMinter !== "function") throw new Error("BotGuard returned no minter");
    const mintCallback = await getMinter(win.Uint8Array.from(Buffer.from(integrityToken, "base64url")));
    if (typeof mintCallback !== "function") throw new Error("BotGuard minter is not callable");

    const ttlMs = (Number(ttlSecs) > 0 ? Number(ttlSecs) : 3600) * 1000;
    return {
      expiresAt: Date.now() + Math.min(ttlMs / 2, MAX_MINTER_AGE_MS),
      mint: async (binding) => {
        const token = await mintCallback(win.Uint8Array.from(Buffer.from(binding, "utf8")));
        if (!token || !token.length) throw new Error("BotGuard minted an empty token");
        return Buffer.from(token).toString("base64url");
      },
      close: () => {
        try { win.close(); } catch {}
      },
    };
  } catch (e) {
    try { win.close(); } catch {}
    throw e;
  }
}

async function getMinter() {
  if (minter && minter.expiresAt > Date.now()) return minter;
  if (!pending) {
    pending = createMinter()
      .then((created) => {
        if (minter) minter.close();
        cache.clear();
        minter = created;
        return created;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

export async function mintYoutubePoToken(videoId) {
  const m = await getMinter();
  const hit = cache.get(videoId);
  if (hit && hit.minter === m) return hit.token;
  const token = await m.mint(videoId);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(videoId, { token, minter: m });
  return token;
}
