// Downloads the site's own data files. A phone drops its connection in a lift
// or a tunnel, so a download that fails is tried again a few times before the
// page gives up on it.

// Seconds to wait before each new try.
const WAITS = [1, 3, 8];

/** A file the server answered for, but not with the file: 404 when it is gone. */
export class SiteFileError extends Error {
  constructor(
    url: string | URL,
    readonly status: number,
  ) {
    super(`Could not load ${String(url)} (${status})`);
  }
}

/** Whether a new try may go better: the connection broke, or the server was busy. */
function worthRetrying(error: unknown): boolean {
  return !(error instanceof SiteFileError) || error.status >= 500 || error.status === 429 || error.status === 408;
}

/** Waits, or less when the browser says the connection is back. */
function pause(seconds: number): Promise<void> {
  return new Promise((resolve) => {
    const go = () => {
      clearTimeout(timer);
      window.removeEventListener("online", go);
      resolve();
    };
    const timer = setTimeout(go, seconds * 1000);
    window.addEventListener("online", go);
  });
}

/** A JSON file of the site, tried up to four times over about 12 seconds. */
export async function siteJson<T>(url: string | URL): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new SiteFileError(url, response.status);
      // Reading it can fail too, when the connection drops halfway.
      return (await response.json()) as T;
    } catch (error) {
      if (tries >= WAITS.length || !worthRetrying(error)) throw error;
      await pause(WAITS[tries]);
    }
  }
}
