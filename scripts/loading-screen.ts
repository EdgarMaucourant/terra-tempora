// Puts the words of the loading screen (src/loadingScreen.js) in its script:
// it shows before the app's code arrives, so it can't ask the app for them.
// They come from the interface texts (src/locales) and from the latest
// releases (src/changelog.json), so nothing is written twice.

import { readFileSync } from "node:fs";

// Releases told about at most; the versions page has them all.
const MAX_RELEASES = 2;

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** The loading screen's script, for this version of the site. */
export function loadingScript(version: string): string {
  const releases: { version: string; date: string; changes: Record<string, string>[] }[] = json("src/changelog.json").releases;
  // Newest first. Bug-fix releases (only z moved) are left out.
  const latest = releases.filter((r) => r.version.endsWith(".0")).slice(0, MAX_RELEASES);
  const text = Object.fromEntries(
    ["en", "fr", "es"].map((lang) => {
      const t = json(`src/locales/${lang}.json`);
      const day = new Intl.DateTimeFormat(lang, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
      return [
        lang,
        {
          ...t.loading,
          welcome: t.home.panel.welcome,
          about: t.disclaimer.text,
          news: t.versions.news.title,
          since: t.versions.news.intro,
          all: t.versions.news.all,
          ok: t.versions.news.ok,
          releases: latest.map((r) => ({
            version: r.version,
            title: t.versions.release.replace("{version}", r.version),
            date: day.format(new Date(`${r.date}T12:00:00Z`)),
            changes: r.changes.map((c) => c[lang] || c.en),
          })),
        },
      ];
    }),
  );
  // A function as the replacement: "$" in a text means nothing special then.
  return readFileSync("src/loadingScreen.js", "utf8").replace("__LOADING_WORDS__", () => JSON.stringify({ version, text }));
}
