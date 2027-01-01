import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { HOME_TEXT, homePage } from "./scripts/home-pages.ts";
import { loadingScript } from "./scripts/loading-screen.ts";

const cesiumSource = "node_modules/cesium/Build/Cesium";
// Only the Cesium runtime files the globe needs: web workers, the Natural Earth
// imagery shipped with Cesium and a terrain height table. The star field is ours,
// the same pictures compressed further (public/sky).
const cesiumAssets = [
  "Workers",
  "Assets/Textures/NaturalEarthII",
  "Assets/Images",
  "Assets/approximateTerrainHeights.json",
];

function copyCesiumAssets(): Plugin {
  let outDir = "dist";
  return {
    name: "copy-cesium-assets",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    // In development the files are served straight from node_modules (see `server` below).
    closeBundle() {
      for (const path of cesiumAssets) {
        cpSync(`${cesiumSource}/${path}`, `${outDir}/cesium/${path}`, { recursive: true });
      }
    },
  };
}

/** Writes the French and Spanish home pages beside the English one. */
function translateHomePage(): Plugin {
  let outDir = "dist";
  return {
    name: "translate-home-page",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const html = readFileSync(`${outDir}/index.html`, "utf8");
      for (const lang of Object.keys(HOME_TEXT)) writeFileSync(`${outDir}/${lang}.html`, homePage(html, lang));
    },
  };
}

// The site's version, x.y.z: the one place it is written is package.json
// (docs/development.md says how to release one).
const version: string = JSON.parse(readFileSync("package.json", "utf8")).version;

// The commit being built, sent with visitors' reports: Cloudflare's build gives
// it; elsewhere git does.
function commit(): string {
  if (process.env.WORKERS_CI_COMMIT_SHA) return process.env.WORKERS_CI_COMMIT_SHA.slice(0, 7);
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim();
  } catch {
    return "dev";
  }
}

/** Adds the loading screen to the globe's page, before anything else in it. */
function loadingScreen(): Plugin {
  return {
    name: "loading-screen",
    transformIndexHtml: {
      order: "post",
      handler: (_, page) =>
        page.path === "/index.html" ? [{ tag: "script", attrs: { src: "/loading.js" }, injectTo: "body-prepend" as const }] : [],
    },
    configureServer(server) {
      server.middlewares.use("/loading.js", (_, response) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(loadingScript(version));
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "loading.js", source: loadingScript(version) });
    },
  };
}

export default defineConfig(({ command }) => ({
  base: "./",
  define: {
    CESIUM_BASE_URL: JSON.stringify(command === "serve" ? `/${cesiumSource}` : "./cesium"),
    __APP_VERSION__: JSON.stringify(version),
    __APP_COMMIT__: JSON.stringify(commit()),
  },
  build: {
    chunkSizeWarningLimit: 6000,
    // The globe, the list of versions, and the maintainers' /stats page.
    rollupOptions: { input: { main: "index.html", versions: "versions.html", stats: "stats.html" } },
  },
  plugins: [loadingScreen(), copyCesiumAssets(), translateHomePage()],
}));
