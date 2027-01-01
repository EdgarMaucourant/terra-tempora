import {
  buildModuleUrl,
  Cartesian2,
  Cartesian3,
  CesiumWidget,
  defined,
  Ellipsoid,
  EllipsoidalOccluder,
  EllipsoidTerrainProvider,
  ImageryLayer,
  Math as CesiumMath,
  PerspectiveFrustum,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  SceneTransforms,
  SkyBox,
  Sun,
  TileMapServiceImageryProvider,
} from "cesium";
import "cesium/Build/Cesium/Widgets/CesiumWidget/CesiumWidget.css";
// The fonts are served with the site, so no page asks Google Fonts for them.
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/newsreader/opsz.css";
import "./style.css";
import "./cesiumFixes";
import { AxisLock } from "./axisLock";
import { setView, track, trackError, watchTime } from "./analytics";
import { civEraText, civYears, Civilizations, type Civilization } from "./civilizations";
import { formatNumber, initLanguage, lang, languageMenu, t, translatePage, withText, type MessageKey } from "./i18n";
import { highlightColors, TODAY_COLOURS } from "./colors";
import { Documentaries, renderDocumentaries } from "./documentaries";
import { countryCivIds, loadCountries, type Country, type CountryView } from "./countries";
import { BorderData, type BorderSource, type Polity } from "./data";
import { formatDate } from "./changelog";
import { announce, el, externalLink } from "./dom";
import { eraAt, eraName, ERAS, NOW } from "./eras";
import { frameRealm, inShape } from "./frame";
import { EventLayer } from "./eventLayer";
import { makeDraggable } from "./drag";
import { Feedback } from "./feedback";
import { badgeSvg, eventLinks, kindLabel, loadEvents, localPage, pageUrl, type HistoryEvent } from "./events";
import { Landing } from "./landing";
import type { FoundEvent } from "./search";
import { Tour } from "./tour";
import { MapView, PROJECTIONS } from "./mapView";
import { articleMedia, renderGallery } from "./media";
import { Overview } from "./overview";
import { Picker } from "./picker";
import { parsePin, PinLayer } from "./pin";
import { lakeAt, LakeLayer, loadLakes, type Lake } from "./lakes";
import { PolityLayer } from "./polityLayer";
import { Timeline, type Lane, type LaneLink } from "./timeline";
import { attachTimelineEdges } from "./timelineEdges";
import { attachTimelineGrip } from "./timelineGrip";
import { SidePanel } from "./sidePanel";
import { Support } from "./support";
import { store, stored } from "./storage";
import { loadTravel, Travel, travelWhen, type TravelEvent } from "./travel";
import { compactQuery } from "./layout";
import { DetailsHere } from "./detailsHere";
import { realmFacts } from "./wikidata";
import { lessMotion } from "./motion";
import { reloadOnMissingChunks } from "./newRelease";
import { RealmList } from "./realmList";
import { wikidataEvents } from "./wikiEvents";
import { era, formatRange, formatYear, yearNumber } from "./years";
import { VERSION } from "./version";
import { attachYearStep } from "./yearStep";

const FIRST_YEAR = ERAS[0].from;
// Old links (#y1241) open on the Mongol Empire, the first prototype's subject.
const DEFAULT_CIV = "mongol-empire";

// public/unsupported.js has already told this browser it can't run the globe.
document.documentElement.setAttribute("data-started", "");
if (document.documentElement.hasAttribute("data-unsupported")) throw new Error("This browser can't run the globe");
declare global {
  interface Window {
    terraTemporaUnsupported?: (reason: "webgl" | "old") => void;
    /** The loading screen (src/loadingScreen.js). */
    terraTemporaLoading?: { reach: (step: "code" | "lists" | "borders") => void; done: (closed: (tour: boolean) => void) => void; close: () => void };
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

window.terraTemporaLoading?.reach("code");
// The opening, in two moments. `drawn`: the first picture is ready, and what it
// didn't need, the events and the stars, is downloaded. `opened`: the loading
// screen is gone, at once or when the visitor has read its message; it tells
// whether they asked for the guided tour.
let setDrawn = () => {};
const drawn = new Promise<void>((resolve) => (setDrawn = resolve));
let lifted = false;
const opened = drawn
  .then(() => new Promise<boolean>((resolve) => (window.terraTemporaLoading ? window.terraTemporaLoading.done(resolve) : resolve(false))))
  .then((tour) => ((lifted = true), tour));

// A page left open across a release reloads when its files are gone.
reloadOnMissingChunks();
// When the globe last lost its graphics memory (read by public/unsupported.js).
const GRAPHICS_LOST = "terra-tempora:graphics-lost";

// The borders are asked for first, before the globe is set up: the index, and
// the window of the year the page opens on when the link alone tells it.
const base = new URL("data/", document.baseURI).href;
const opening = readHash();
const bordersOpened = BorderData.open(
  base,
  opening.year ?? (opening.travel || opening.civs || opening.country ? undefined : NOW),
);

// The interface text comes first: everything below writes it.
await initLanguage();
translatePage();
document.querySelector(".toolbar-end")!.prepend(languageMenu("language toolbar-language"));

const yearNumberEl = $("year-number");
const yearPrevEl = $<HTMLButtonElement>("year-prev");
const yearNextEl = $<HTMLButtonElement>("year-next");
const yearEraEl = $("year-era");
const yearPeriodEl = $("year-period");
const playButton = $<HTMLButtonElement>("play");
const playIcon = document.getElementById("play-icon")!;
const speedSelect = $<HTMLSelectElement>("speed");
const contextToggle = $<HTMLInputElement>("context-toggle");
const statusEl = $("status");
const hintEl = $("hint");
const info = $("info");
const sources = $("sources");
const tooltip = $("tooltip");
const landingEl = $("landing");
const aboutEl = $("about");

// The neutral globe: Natural Earth II relief imagery shipped with CesiumJS,
// served from our own files. No Cesium ion account or token is involved.
let widget: CesiumWidget;
try {
  widget = new CesiumWidget($("globe"), {
    baseLayer: ImageryLayer.fromProviderAsync(
      TileMapServiceImageryProvider.fromUrl(buildModuleUrl("Assets/Textures/NaturalEarthII")),
    ),
    terrainProvider: new EllipsoidTerrainProvider(),
    creditContainer: $("credits"),
    // The stars come after the borders (showSky).
    skyBox: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    // Render errors are handled below (renderError).
    showRenderLoopErrors: false,
  });
} catch (error) {
  // WebGL is there but the globe still can't start (blocked, or no graphics memory).
  window.terraTemporaUnsupported?.("webgl");
  throw error;
}
/** The stars and the sun behind the globe, once its borders are in: CesiumJS's own star field, compressed further. */
function showSky() {
  if (widget.scene.skyBox) return;
  const face = (name: string) => `${import.meta.env.BASE_URL}sky/${name}.webp`;
  widget.scene.skyBox = new SkyBox({
    sources: { positiveX: face("px"), negativeX: face("mx"), positiveY: face("py"), negativeY: face("my"), positiveZ: face("pz"), negativeZ: face("mz") },
  });
  widget.scene.sun = new Sun();
}
// The globe started, so an earlier loss of graphics memory is over.
store(GRAPHICS_LOST, null);
const scene = widget.scene;
// Phones can take the WebGL context away (the tab goes to the background, the
// browser runs short of graphics memory). Its drawing buffer is then 0 pixels
// wide, Cesium fails to make its frame buffers and stops drawing for good.
// The page reloads instead, keeping its place from the address, as soon as the
// browser gives the context back (or when the page is shown again). A canvas
// laid out 0 pixels wide for a moment just draws again once it has a size; an
// error that keeps coming back still shows Cesium's error box.
// The time of the loss is noted: Chrome may then block WebGL for the site for
// a while, and the page that can't start explains it (public/unsupported.js).
let contextLost = false;
scene.canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault(); // lets the browser restore the context
  contextLost = true;
  store(GRAPHICS_LOST, String(Date.now()));
});
scene.canvas.addEventListener("webglcontextrestored", () => location.reload());
document.addEventListener("visibilitychange", () => {
  if (contextLost && document.visibilityState === "visible") setTimeout(() => location.reload(), 1500);
});
let renderRetries = 0;
scene.renderError.addEventListener((_scene: unknown, error: unknown) => {
  if (contextLost || scene.drawingBufferWidth === 0) {
    if (!contextLost) store(GRAPHICS_LOST, String(Date.now()));
    contextLost = true;
    if (document.visibilityState === "visible") setTimeout(() => location.reload(), 1500);
    return;
  }
  const canvas = scene.canvas;
  if (canvas.clientWidth > 0 && canvas.clientHeight > 0 && ++renderRetries > 5) {
    trackError(error);
    widget.showErrorPanel("An error occurred while rendering. Rendering has stopped.", undefined, String(error));
    return;
  }
  const restart = () => {
    if (canvas.clientWidth === 0 || canvas.clientHeight === 0) return void requestAnimationFrame(restart);
    widget.resize();
    widget.useDefaultRenderLoop = true;
    scene.requestRender();
  };
  requestAnimationFrame(restart);
});
scene.postRender.addEventListener(() => {
  renderRetries = 0;
});
scene.globe.showGroundAtmosphere = true;
const camera = scene.screenSpaceCameraController;
// The bundled imagery is low resolution, so stop zooming at regional scale.
camera.minimumZoomDistance = 700_000;
camera.maximumZoomDistance = 45_000_000;

// A narrow, portrait screen: the camera stands further back so the globe fits
// across it. Landscape phones and tablets fit it as desktops do.
const narrow = window.matchMedia("(max-width: 640px)").matches;

// "Natural axis" leans the globe on Earth's axial tilt, 23.5°, with the North
// Pole to the right as on a classroom globe, and lets it turn only about that
// axis; "Free movement" stands it upright and lets it turn any way. The camera
// looks straight down, so its heading turns the picture about the screen's centre.
// Free movement is the default; a reader's choice is remembered. (The key was
// renamed when free movement became the default, so earlier choices reset.)
const AXIAL_TILT = 23.5;
const TILT_KEY = "terra-tempora:axis";
let tilted = stored(TILT_KEY) === "natural";

function orientation() {
  return { heading: tilted ? CesiumMath.toRadians(-AXIAL_TILT) : 0, pitch: -CesiumMath.PI_OVER_TWO, roll: 0 };
}

widget.camera.setView({
  destination: Cartesian3.fromDegrees(78, narrow ? 28 : 32, narrow ? 22_000_000 : 14_500_000),
  orientation: orientation(),
});

const axisLock = new AxisLock(scene, widget.camera, orientation);

// Time zones south of the equator, where the globe opens further south.
const SOUTHERN_ZONES =
  /^(Australia|Antarctica|America\/(Argentina|Sao_Paulo|Bahia|Fortaleza|Recife|Maceio|Belem|Araguaina|Campo_Grande|Cuiaba|Manaus|Porto_Velho|Rio_Branco|Noronha|Asuncion|Montevideo|Santiago|Punta_Arenas|La_Paz|Lima|Buenos_Aires)|Africa\/(Johannesburg|Maputo|Harare|Lusaka|Windhoek|Gaborone|Luanda|Lubumbashi|Blantyre|Maseru|Mbabane|Dar_es_Salaam)|Indian\/(Antananarivo|Mauritius|Reunion|Mayotte|Comoro)|Asia\/(Jakarta|Makassar|Jayapura|Dili)|Pacific\/(Auckland|Chatham|Fiji|Tongatapu|Apia|Noumea|Port_Moresby|Guadalcanal|Efate|Tahiti))/;

/**
 * Roughly where the visitor is, from their device's time zone, so that nothing
 * is asked of them or of the server: the longitude its standard time is set by,
 * and the side of the equator.
 */
function visitorPlace(): [number, number] {
  const year = new Date().getFullYear();
  // Summer time puts a clock an hour ahead: the smaller lead is the standard one.
  const minutes = Math.max(new Date(year, 0, 1).getTimezoneOffset(), new Date(year, 6, 1).getTimezoneOffset());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  return [-minutes / 4, SOUTHERN_ZONES.test(zone) ? -20 : 30];
}

let spinFrame = 0;
/** The camera over a longitude, at a latitude that keeps the poles and the far south out of the middle. */
function spinView(lon: number, lat: number) {
  widget.camera.setView({
    destination: Cartesian3.fromDegrees(lon, Math.min(55, Math.max(-35, lat)) - (narrow ? 6 : 0), narrow ? 22_000_000 : 14_500_000),
    orientation: orientation(),
  });
  scene.requestRender();
}

/** Turns the globe half a turn, from the opposite side of the world to this place. */
function spinTo([lon, lat]: [number, number]) {
  if (lessMotion()) return spinView(lon, lat);
  const canvas = scene.canvas;
  const stop = () => {
    cancelAnimationFrame(spinFrame);
    spinFrame = 0;
    for (const type of ["pointerdown", "wheel", "touchstart"]) canvas.removeEventListener(type, stop);
  };
  for (const type of ["pointerdown", "wheel", "touchstart"]) canvas.addEventListener(type, stop, { passive: true });
  let last = 0;
  let elapsed = 0;
  const duration = 3000;
  const step = (now: number) => {
    // A slow frame (shapes being built) doesn't skip part of the turn.
    elapsed += last ? Math.min(100, now - last) : 0;
    last = now;
    const k = Math.min(1, elapsed / duration);
    // Slow to start and to settle.
    const eased = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
    spinView(lon - 180 + 180 * eased, lat);
    if (k < 1) spinFrame = requestAnimationFrame(step);
    else stop();
  };
  spinFrame = requestAnimationFrame(step);
}

// Opening on today's world, the globe turns from the far side of the Earth to
// the visitor's part of it. It faces the far side while the borders load.
const openingPlace = location.hash ? null : visitorPlace();
if (openingPlace) spinView(openingPlace[0] - 180, openingPlace[1]);

const layer = new PolityLayer(scene);
// Phones and tablets have little graphics memory: stepping quickly through
// the years there kept hundreds of realms built at once until the browser took
// the globe away. They keep only the shapes near the current year, and build
// less far ahead while playing. Desktops keep the larger budget.
function setShapeBudget() {
  const small = compactQuery.matches;
  layer.maxBuilt = small ? 300 : 1500;
  layer.keepYears = small ? 3 : 30;
}
setShapeBudget();
compactQuery.addEventListener("change", setShapeBudget);
// The globe's realms as a list in the side panel, for keyboards and screen readers.
const realmList = new RealmList({
  root: document.getElementById("realms-now") as HTMLDetailsElement,
  at: (y) => layer.at(y),
  name: (p) => civs?.realmName(p.name) ?? p.name,
  color: (p) => layer.colorOf(p),
  onPick: (p) => pickRealm(p),
});
const lakeLayer = new LakeLayer(scene);
let lakes: Lake[] = [];
const eventLayer = new EventLayer(scene);
const pinLayer = new PinLayer(scene);

// The flat map: the same borders in a choice of projections.
const mapCanvas = $<HTMLCanvasElement>("map");

// On phones a tap on a country only chooses it; "More details" under the spot
// tapped opens the panel (Edgar, 2026-11-22).
const hereOccluder = new EllipsoidalOccluder(Ellipsoid.WGS84, Cartesian3.ZERO);
const detailsHere = new DetailsHere({
  button: $<HTMLButtonElement>("details-here"),
  toScreen: ([lon, lat]) => {
    if (map.active) {
      const point = map.pointAt([lon, lat]);
      const box = mapCanvas.getBoundingClientRect();
      return point ? { x: box.left + point[0], y: box.top + point[1] } : null;
    }
    const position = Cartesian3.fromDegrees(lon, lat);
    hereOccluder.cameraPosition = scene.camera.positionWC;
    if (!hereOccluder.isPointVisible(position)) return null;
    const point = SceneTransforms.worldToWindowCoordinates(scene, position);
    const box = scene.canvas.getBoundingClientRect();
    return point ? { x: box.left + point.x, y: box.top + point.y } : null;
  },
  onOpen: () => panel.setOpen(true),
});
scene.postRender.addEventListener(() => detailsHere.place());
/**
 * True while a tap on the globe or map is handled on a phone, and after it
 * while the realm details it showed wait for "More details".
 */
let quietTap = false;

/**
 * True while a click on the globe or map is handled: what it opens leaves the
 * camera where the reader put it, without zooming or turning (Edgar, 2026-11-22).
 */
let cameraStays = false;

/** A tap or click on a realm of the globe or map; on phones it only chooses it. */
function tapRealm(p: Polity | null | undefined, spot: [number, number] | null) {
  cameraStays = true;
  try {
    chooseRealm(p, spot);
  } finally {
    cameraStays = false;
  }
}

function chooseRealm(p: Polity | null | undefined, spot: [number, number] | null) {
  if (!compactQuery.matches) return clickRealm(p, spot);
  // The button goes under the land chosen: a closed group's outline (French
  // Indochina) on the first tap, the territory itself once the group is open.
  const land = p?.kind === "hatch" ? (layer.landUnder(p, year) ?? p) : p;
  const shape = closedGroupOf(land) ?? land;
  quietTap = true;
  clickRealm(p, spot);
  quietTap = false;
  if (p && p.kind !== "unreviewed") detailsHere.show(spot, shape?.rings);
  else detailsHere.hide();
}
let mapHover = 0;
// Borders come coarse (rings simplified to 0.2°) until 0.2° spans this many
// CSS pixels, then in full detail.
const DETAIL_PIXELS = 2.5;
function showDetailAt(pixelsPerDegree: number) {
  if (data?.setDetail(pixelsPerDegree * 0.2 > DETAIL_PIXELS)) ensureBorders();
}
// The globe keeps its scale when its canvas narrows (the side panel opening on
// a click): the field of view, 60° across the whole window, shrinks with it.
const WINDOW_FOV = CesiumMath.toRadians(60);
scene.preRender.addEventListener(() => {
  const frustum = widget.camera.frustum;
  if (!(frustum instanceof PerspectiveFrustum)) return;
  const { width, height } = scene.canvas.getBoundingClientRect();
  // The root element's size, not innerWidth/innerHeight: on phones a tooltip
  // running off the screen widens the layout viewport (and innerWidth with it),
  // which shrank the field of view and made the globe jump in and out.
  const { clientWidth, clientHeight } = document.documentElement;
  const share = Math.max(width, height) / Math.max(clientWidth, clientHeight);
  const fov = WINDOW_FOV * Math.min(1, share || 1);
  if (Math.abs((frustum.fov ?? fov) - fov) > 1e-4) frustum.fov = fov;
});
// On the globe, the scale at the middle of the view, where the ground is nearest.
scene.postRender.addEventListener(() => {
  if (map.active || !(widget.camera.frustum instanceof PerspectiveFrustum)) return;
  const { width, height } = scene.canvas.getBoundingClientRect();
  const radiansPerPixel = (widget.camera.frustum.fov ?? 1) / Math.max(width, height);
  const metresPerDegree = 111_320;
  showDetailAt(metresPerDegree / (widget.camera.positionCartographic.height * radiansPerPixel));
});

const map = new MapView(mapCanvas, {
  onHover: (p, x, y) => {
    cancelAnimationFrame(mapHover);
    mapHover = requestAnimationFrame(() => {
      if (map.signAt(x, y)) return hoverSign(x, y);
      const at = map.lonLatAt(x, y);
      if (p) hoverRealm(p, x, y);
      else hoverEmpty(at, x, y);
      // The pointer leaving the map comes as a hover over nothing at 0, 0.
      if (p || x || y) addLake(at, x, y);
    });
  },
  onClick: (p, x, y) => {
    tapRealm(p, map.lonLatAt(x, y));
    if (!p) {
      const box = mapCanvas.getBoundingClientRect();
      offerSource(map.lonLatAt(x, y), box.left + x, box.top + y);
    }
  },
  onEventHover: (e, x, y) => {
    if (e) {
      cancelAnimationFrame(mapHover);
      hoverEvent(e, x, y);
    }
  },
  onEventClick: (e) => openEvent(e),
  bottomInset: () => (document.querySelector("footer")?.offsetHeight ?? 0) + 12,
  onScale: (pixelsPerDegree) => {
    showDetailAt(pixelsPerDegree);
    detailsHere.place();
  },
});
let data: BorderData | undefined;
let civs: Civilizations | undefined;
let timeline: Timeline | undefined;
let landing: Landing | undefined;
let year = 1206;
let playing = false;
// The civilizations highlighted on the globe. With one civilization picked,
// the realms related to it join it (`expanded`); with several, exactly those.
let active: Civilization | undefined;
let highlighted: Civilization[] = [];
let expanded = true;
/** The country whose lineage is shown, when the view was opened from a country card. */
let country: Country | null = null;
/** Whether the country is shown as a nation (its lineage) or as land (all that crossed it). */
let countryView: CountryView = "nationality";
let countries: Country[] = [];
let colors = new Map<string, string>();

// Links: #c=mongol-empire&y=1241 opens a civilization on a year, with its
// related realms; #c=a,b,c&m=1 opens exactly those civilizations. An empty hash
// opens the landing page. #y1241 (and #y-500 for 500 BCE) still work.
interface Route {
  /** A country, by id: its lineage (#k=) or its territory (#t=). */
  country?: string;
  view?: CountryView;
  civs?: string[];
  /** Exactly these civilizations, without their related realms. */
  multi?: boolean;
  year?: number;
  /** The history travel. */
  travel?: boolean;
  /** A spot to mark with a pin (#…&p=<lon>,<lat>), as in a report's link. */
  pin?: [number, number] | null;
}

/** The reported spot, kept in the link while it is shown. */
let pinned: [number, number] | null = null;

function readHash(): Route {
  const legacy = /^#y(-?\d{1,5})$/.exec(location.hash);
  if (legacy) return { civs: [DEFAULT_CIV], year: Number(legacy[1]) };
  const params = new URLSearchParams(location.hash.slice(1));
  const y = params.get("y");
  if (params.has("travel")) return { travel: true, year: y && /^-?\d{1,5}$/.test(y) ? Number(y) : undefined };
  const ids = params.get("c")?.split(",").filter(Boolean);
  return {
    pin: parsePin(params.get("p")),
    country: params.get("t") ?? params.get("k") ?? undefined,
    view: params.has("t") ? "territory" : "nationality",
    civs: ids?.length ? ids : undefined,
    multi: params.get("m") === "1" || (ids?.length ?? 0) > 1,
    year: y && /^-?\d{1,5}$/.test(y) ? Number(y) : undefined,
  };
}

function hashFor(route: Route): string {
  const hash = routeHash(route);
  return route.pin && hash.startsWith("#") ? `${hash}&p=${route.pin.map((n) => n.toFixed(3)).join(",")}` : hash;
}

function routeHash(route: Route): string {
  if (route.travel) return "#travel";
  if (route.country)
    return `#${route.view === "territory" ? "t" : "k"}=${route.country}${route.year !== undefined ? `&y=${Math.round(route.year)}` : ""}`;
  // The world with no country chosen, in a year of the past (#y=1950).
  if (!route.civs?.length) return route.year !== undefined ? `#y=${Math.round(route.year)}` : location.pathname + location.search;
  const multi = route.multi && route.civs.length === 1 ? "&m=1" : "";
  return `#c=${route.civs.join(",")}${multi}${route.year !== undefined ? `&y=${Math.round(route.year)}` : ""}`;
}

function go(route: Route, push: boolean) {
  try {
    if (push) history.pushState(null, "", hashFor(route));
    else history.replaceState(null, "", hashFor(route));
  } catch {
    // Some embedded viewers refuse history changes; the view still changes.
  }
}

function currentRoute(): Route {
  const pin = pinned;
  if (country) return { country: country.id, view: countryView, year, pin };
  return expanded && active
    ? { civs: [active.id], year, pin }
    : { civs: highlighted.map((c) => c.id), multi: true, year, pin };
}

function writeHash() {
  if (active) go(currentRoute(), false);
  // The world left in a year of the past keeps that year in its link.
  else if (home && location.hash.startsWith("#y=")) go({ year: Math.round(year) === latestYear() ? undefined : year }, false);
}

/** The latest year with borders: the year the world opens on. */
function latestYear() {
  return Math.min(NOW, data?.to ?? NOW);
}

function showYear() {
  yearNumberEl.textContent = yearNumber(year);
  yearPrevEl.disabled = Math.round(year) <= FIRST_YEAR;
  yearNextEl.disabled = Math.round(year) >= NOW;
  yearEraEl.textContent = era(year);
  yearPeriodEl.textContent = eraName(eraAt(year));
}

// Border downloads: the year shown; the years around it too once the reader
// reaches for the timeline, and further ahead while playing.
let loading = 0;
let changesYears = false;
function ensureBorders() {
  if (!data) return;
  const near = changesYears ? 10 : 0;
  const ahead = travel?.active ? Math.max(10, travel.speed * 4) : playing ? Number(speedSelect.value) * 3 : near;
  const from = Math.max(data.from, Math.floor(year) - near);
  const to = Math.min(data.to, Math.ceil(year) + ahead);
  if (from > to || data.hasYears(from, to)) return;
  loading++;
  updateHint();
  // The shapes reach the layers through data.onShapes, set when the data opens.
  data
    .load(from, to)
    .catch((error: unknown) => console.error(error))
    .finally(() => {
      loading--;
      updateHint();
    });
}

/** The reader is about to change the year: the years nearby are made ready. */
function expectYears() {
  if (changesYears) return;
  changesYears = true;
  ensureBorders();
}
for (const type of ["pointerenter", "focusin"]) document.querySelector("footer")!.addEventListener(type, expectYears, { once: true });

let visible = 0;
function updateHint() {
  let text = "";
  if (data && year < data.from) text = t("hint.before", { year: formatYear(data.from) });
  else if (data && year > data.to + 0.5) text = t("hint.after", { year: formatYear(data.to) });
  else if (loading) text = t("status.loading");
  const failed = !text && !!data?.hasFailed(Math.floor(year), Math.ceil(year));
  if (failed) text = t("hint.failed");
  else if (!text && data && visible === 0) text = t("hint.none");
  // Called on each frame while drawing: the page only changes with the text.
  if (hintEl.textContent === (failed ? `${text} ${t("hint.retry")}` : text)) return;
  hintEl.replaceChildren(text);
  if (failed) {
    const retry = el("button", undefined, t("hint.retry"));
    retry.type = "button";
    retry.addEventListener("click", ensureBorders);
    hintEl.append(" ", retry);
  }
  hintEl.hidden = !text;
}
// The connection is back: the borders that failed are asked for again.
window.addEventListener("online", ensureBorders);

let drawing = false;
function render() {
  realmList.update(year);
  if (map.active) {
    map.setYear(year);
    updateHint();
    return;
  }
  if (travel?.active) eventLayer.update(year, (e) => travelBadges.get(e as TravelEvent) ?? 0);
  else eventLayer.update(year);
  scene.requestRender();
  if (drawing) return;
  drawing = true;
  // Shapes are triangulated in the background; keep drawing until they are in.
  const tick = () => {
    const state = layer.update(year);
    const lakesPending = lakeLayer.update(year);
    visible = state.visible;
    updateHint();
    scene.requestRender();
    if (state.pending || lakesPending) requestAnimationFrame(tick);
    else drawing = false;
  };
  requestAnimationFrame(tick);
}

void loadLakes().then((loaded) => {
  lakes = loaded;
  lakeLayer.setLakes(lakes);
  map.setLakes(lakes);
  render();
});

/** Builds shapes about ¾ of a second of playback ahead, so they are ready in time. */
function updateLookahead() {
  const speed = travel?.active ? travel.speed : playing ? Number(speedSelect.value) : 0;
  layer.lookahead = Math.min(compactQuery.matches ? 20 : 60, Math.max(3, speed * 0.75));
}

// The place panel's "what is drawn this year" block (showPlaceNow).
const placeNow = $("place-now");
let placeNowAsked = 0;
let placeTimer = 0;

function setYear(next: number) {
  year = Math.min(NOW, Math.max(FIRST_YEAR, next));
  showYear();
  updateLookahead();
  ensureBorders();
  if (home) colourAround(year);
  else refreshHeld();
  schedulePlaceNow();
  render();
}

// Playback
let lastFrame = 0;
// The longest the playhead waits for borders before moving on regardless,
// so a failed download never stops playback for good.
const MAX_HOLD_MS = 3000;
let holdSince = 0;

/** True when the large realms showing at this year are downloaded and drawn. */
function bordersReady(at: number): boolean {
  if (!data || map.active || at < data.from || at > data.to) return true;
  return data.hasArrived(Math.floor(at), Math.ceil(at)) && layer.readyAt(at);
}

function frame(now: number) {
  if (!playing) return;
  const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  const next = year + dt * Number(speedSelect.value);
  if (next >= NOW) {
    setYear(NOW);
    timeline?.setYear(year);
    setPlaying(false);
    return;
  }
  // Like a video buffering, the playhead holds while big borders it is about
  // to show are still being built, so they never pop in after their year.
  if (bordersReady(next)) holdSince = 0;
  else if (!holdSince || now - holdSince < MAX_HOLD_MS) {
    holdSince ||= now;
    ensureBorders();
    render();
    requestAnimationFrame(frame);
    return;
  }
  setYear(next);
  timeline?.setYear(year);
  requestAnimationFrame(frame);
}

/** The play button as play or pause. */
function showPlaying(on: boolean) {
  playButton.setAttribute("aria-label", on ? t("controls.pause") : t("controls.play"));
  playIcon.setAttribute("d", on ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5v14l11-7z");
}

function setPlaying(on: boolean) {
  playing = on;
  holdSince = 0;
  showPlaying(on);
  if (on) {
    if (year >= NOW - 0.01) setYear(FIRST_YEAR);
    lastFrame = 0;
    requestAnimationFrame(frame);
  } else {
    setYear(Math.round(year));
    timeline?.setYear(year);
    writeHash();
  }
}

function togglePlay() {
  if (travel?.active) travel.setPlaying(!travel.running, "button");
  else setPlaying(!playing);
}

playButton.addEventListener("click", togglePlay);
contextToggle.addEventListener("change", () => {
  layer.showContext = contextToggle.checked;
  map.showContext = contextToggle.checked;
  render();
});
document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  // Escape closes the explore page; other keys are left alone there, in the
  // report form and wherever text is typed.
  if (!landingEl.hidden && $("feedback").hidden && e.key === "Escape") return closeExplore();
  if (!landingEl.hidden || !$("feedback").hidden || !aboutEl.hidden || target.isContentEditable) return;
  // The guided tour keeps the keys to itself.
  if (document.documentElement.classList.contains("touring")) return;
  // "/" opens the search, as on many sites.
  if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) && !document.body.classList.contains("traveling")) {
    e.preventDefault();
    return openExplore("search");
  }
  if (e.code === "Space" && !["BUTTON", "SELECT", "INPUT", "TEXTAREA", "A"].includes(target.tagName) && !target.classList.contains("playhead-knob")) {
    e.preventDefault();
    togglePlay();
  }
  if (e.key === "Escape") {
    travel?.release();
    info.hidden = true;
    closeEvent();
    sources.hidden = true;
  }
});

// Tap or click a realm for its details.
let shownRealm: Polity | null = null;
/** The realm details were shown by a tap on a phone, and wait for "More details". */
let quietInfo = false;
function showInfo(p: Polity) {
  crumbMember = null;
  // Only a tap on the globe or map waits for "More details"; anything else opens the panel.
  quietInfo = quietTap;
  if (shownRealm !== p || info.hidden) {
    track("realm", { subject: p.name, year: Math.round(year) });
    announce(t("panel.shown", { name: civs?.realmName(p.name) ?? p.name }));
  }
  shownRealm = p;
  sources.hidden = true;
  closeEvent();
  const civ = civs?.ofRealm(p.name);
  $("info-kind").textContent =
    civ && countryOf(civ) ? t("overview.nation") : civ && highlighted.includes(civ) ? (civ === active || !expanded ? t("info.highlighted") : t("info.related")) : t("info.realm");
  $("info-name").textContent = shownName(p);
  $("info-shape").textContent = formatRange(p.from, p.to);
  const span = data?.realmSpan(p.name) ?? [p.from, p.to];
  $("info-span").textContent = formatRange(span[0], span[1]);
  $("info-area").textContent = t("info.area", { area: formatNumber(Math.round(p.area / 1000) * 1000) });
  const links = $("info-links");
  links.replaceChildren();
  if (p.wikipedia) {
    const a = externalLink(pageUrl({ wiki: "en", title: p.wikipedia.replace(/ /g, "_") }), "Wikipedia");
    links.append(a);
    void localPage(p.wikipedia).then((page) => (a.href = pageUrl(page)));
  }
  if (p.wikidata) links.append(externalLink(`https://www.wikidata.org/wiki/${encodeURIComponent(p.wikidata)}`, "Wikidata"));
  showSource(p);
  // The opening of the realm's Wikipedia article, with its photos, as a civilization's overview has.
  const summary = $("info-summary");
  const gallery = $("info-gallery");
  summary.hidden = true;
  renderGallery(gallery, []);
  info.hidden = false;
  if (!p.wikipedia) return;
  articleMedia(p.wikipedia).then((article) => {
    if (shownRealm !== p || info.hidden || !article) return;
    if (article.extract) {
      summary.textContent = article.extract;
      summary.lang = article.lang;
      summary.hidden = false;
    }
    renderGallery(gallery, article.media);
  });
}

function eventAt(position: { x: number; y: number }): HistoryEvent | undefined {
  const picked = scene.pick(position as never);
  const e = defined(picked) ? (picked.id as HistoryEvent | undefined) : undefined;
  return e && typeof e === "object" && "lonLat" in e ? e : undefined;
}

function polityAt(position: { x: number; y: number }): Polity | undefined {
  const picked = scene.pick(position as never);
  if (!defined(picked)) return undefined;
  // Borders are shared between years: the layer knows which realm a piece shows now.
  const p = layer.polityOf(picked.id) ?? (picked.id as Polity | undefined);
  if (!p || typeof p !== "object" || !("rings" in p)) return undefined;
  // Land hatched over its owner (Crimea over Ukraine) is the hatching's.
  const at = p.kind ? null : globeLonLat(position);
  if (!at) return layer.hatchOver(p, year) ?? p;
  // Shapes have no holes: a realm inside another (Hyderabad State in India)
  // overlaps it, and the globe may pick either. The smaller one is on top.
  const inner = layer.landAt(at[0], at[1], year);
  const land = inner && inner.area < p.area ? inner : p;
  return layer.hatchAt(at[0], at[1], year) || layer.hatchOver(land, year) || land;
}

/** A realm picked from the list: as a click on it, turning the globe to it when it stays in view. */
function pickRealm(p: Polity) {
  if (playing) setPlaying(false);
  const civ = civs?.ofRealm(home ? realmOf(p) : p.name);
  const opensView = !!civ && (home || !layer.isHighlighted(p));
  if (!opensView && p.label) flyToPoint(p.label);
  clickRealm(p);
  if (!info.hidden) $("info-name").focus({ preventScroll: true });
  // The list stays and keeps the focus; the view changing is said aloud.
  else if (opensView) announce(t("panel.shown", { name: $("civ-title").textContent ?? "" }));
}

/** The place of today whose land this realm or territory held (Timor-Leste for Portuguese Timor). */
function placeOf(name: string): Country | undefined {
  const places = data?.index.places;
  if (!places || !civs) return undefined;
  const found = places[name] ? name : Object.keys(places).find((k) => places[k].some((h) => h.name === name));
  const civ = found && civs.ofRealm(found);
  return civ ? countryOf(civ) : undefined;
}

/**
 * The places of today a realm held, when it held more than one (the West
 * Indies Federation: Jamaica, Trinidad and Tobago, Barbados…).
 */
function placesOf(name: string): string[] {
  const places = data?.index.places;
  if (!places || places[name]) return [];
  return Object.keys(places).filter((k) => places[k].some((h) => h.name === name));
}

/**
 * The place of today under a spot, for a realm that held several: a click on
 * Jamaica in 1960 opens Jamaica, not another island of the West Indies Federation.
 */
async function placeAtSpot(name: string, spot: [number, number]): Promise<Country | undefined> {
  const candidates = placesOf(name);
  if (candidates.length < 2 || !data || !civs) return undefined;
  const today = data.to;
  const shapes = await data.load(today, today);
  const found = candidates.find((k) => shapes.some((q) => !q.kind && q.name === k && q.from <= today && today <= q.to && inShape(q, spot[0], spot[1])));
  const civ = found && civs.ofRealm(found);
  return civ ? countryOf(civ) : undefined;
}

/** Whether the place of today this realm held (see placeOf) has its land drawn in this year. */
function placeDrawn(name: string, at: number): boolean {
  const places = data?.index.places;
  if (!places) return true;
  const found = places[name] ? name : Object.keys(places).find((k) => places[k].some((h) => h.name === name));
  const y = Math.round(at);
  return !found || places[found].some((h) => h.from <= y && y <= h.to);
}

/** The history of the place open, when its land is rebuilt: Portuguese Timor, then Timor-Leste. */
function placeHistory(): { name: string; from: number; to: number; share?: number }[] | undefined {
  const places = data?.index.places;
  const c = country && civs?.get(country.civ);
  return c && places ? c.names.map((n) => places[n]).find((h) => !!h) : undefined;
}

/** Shows the place's panel (its overview, with what is drawn this year), as the panel of every tap on its land. */
function showPlace() {
  hideTooltip();
  sources.hidden = true;
  closeEvent();
  info.hidden = true;
  if (!panel.isOpen && !quietTap) panel.setOpen(true, false);
  showPlaceNow();
}

// Under the place's overview: what is drawn on its land in the year shown,
// with the border's dates and source. It follows the playhead.
function schedulePlaceNow() {
  if (placeNow.hidden && !placeHistory()) return;
  clearTimeout(placeTimer);
  placeTimer = window.setTimeout(showPlaceNow, playing ? 400 : 120);
}

function showPlaceNow() {
  const history = placeHistory();
  const mine = ++placeNowAsked;
  if (!history || !data) {
    placeNow.hidden = true;
    return;
  }
  const at = Math.round(year);
  const covering = history.filter((h) => h.from <= at && at <= h.to);
  let entry = covering[0];
  if (!entry && toldRealm) renderCountryOverview(chosen());
  const head = el("h3", "event-more", t("place.inYear", { year: formatYear(at) }));
  if (!entry) {
    placeNow.replaceChildren(head, el("p", "fine", t("tooltip.unreviewedText")));
    placeNow.hidden = false;
    return;
  }
  data.load(at, at).then(
    (shapes) => {
      if (mine !== placeNowAsked) return;
      // Several realms can share the place's land in a year (French and
      // Spanish Morocco, Tangier): the one at the spot clicked is told.
      const spot = placeSpot;
      const here =
        spot &&
        covering.length > 1 &&
        shapes.find((q) => !q.kind && at >= q.from && at <= q.to && covering.some((h) => h.name === q.name) && inShape(q, spot[0], spot[1]));
      if (here) entry = covering.find((h) => h.name === here.name) ?? entry;
      // With no spot clicked, the realm holding most of the land is told
      // (France in 1941, not Italy's Tende).
      else if (covering.length > 1) {
        const area = (name: string) => shapes.filter((q) => !q.kind && q.name === name && at >= q.from && at <= q.to).reduce((s, q) => s + q.area, 0);
        entry = covering.reduce((best, h) => (area(h.name) > area(best.name) ? h : best), entry);
      }
      const own = shapes.filter((p) => !p.kind && p.name === entry.name && at >= p.from && at <= p.to);
      const p = own.reduce<Polity | null>((best, q) => (!best || q.area > best.area ? q : best), null);
      if ((p ? (p.display ?? p.name) : entry.name) !== toldRealm) renderCountryOverview(chosen(), p);
      // Land held by another state (Indonesia over Portuguese Timor) says so.
      const held = p?.label ? layer.hatchAt(p.label[0], p.label[1], at) : undefined;
      const name = el("p", "place-now-name");
      name.append(el("strong", undefined, p ? shownName(p) : placeName(entry.name)));
      if (p) name.append(` · ${t("info.thisBorder")} ${formatRange(p.from, p.to)}`);
      const source = el("p", "fine");
      if (held) showSource(held, source);
      const border = el("p", "fine");
      if (p) showSource(p, border);
      placeNow.replaceChildren(head, name, ...(held ? [source] : []), border);
      placeNow.hidden = false;
    },
    () => {},
  );
}

/** The groups whose territories are named, after a click inside them. */
let openGroups = new Set<string>();
/** The closed group a realm is drawn in this year (French Sudan in French West Africa), as its outline. */
function closedGroupOf(p: Polity | null | undefined): Polity | undefined {
  if (!p || p.kind) return undefined;
  for (const g of p.groups ?? []) {
    const outline = !openGroups.has(g) && layer.groupAt(g, year);
    if (outline) return outline;
  }
  return undefined;
}
function setOpenGroups(groups: string[]) {
  openGroups = new Set(groups);
  layer.setOpenGroups(groups);
  map.setOpenGroups(groups);
  render();
  renderCrumbs();
}

// Tap or click a highlighted realm for its details, a greyed one to switch to it.
function clickRealm(p: Polity | null | undefined, spot?: [number, number] | null) {
  hideTooltip();
  // A closed group (French West Africa) acts as one: a click opens its page
  // and names its territories, which can then be clicked one by one; a click
  // anywhere else closes it again.
  const land = p?.kind === "hatch" ? layer.landUnder(p, year) : p;
  const closed = closedGroupOf(land);
  if (closed) {
    closeEvent();
    const civ = civs?.ofRealm(closed.name);
    if (civ) openCiv(civ, { year, push: true });
    else showInfo(closed);
    setOpenGroups([closed.name]);
    return;
  }
  const group = land && !land.kind ? land.groups?.find((g) => openGroups.has(g) && layer.groupAt(g, year)) : undefined;
  if (land && group) {
    closeEvent();
    showInfo(land);
    crumbMember = { name: shownName(land), realm: land.name, group };
    renderCrumbs();
    return;
  }
  if (openGroups.size) setOpenGroups([]);
  if (!p || p.kind === "unreviewed") {
    // A click off any country (the sea, land no state held, land not rebuilt
    // yet) closes the details but keeps the country shown: only World in the
    // breadcrumb leaves it (Edgar, 2026-11-22).
    info.hidden = true;
    closeEvent();
    return;
  }
  // A hatching (Indonesia over Portuguese Timor) stands for the land under it.
  if (p.kind === "hatch") p = layer.landUnder(p, year) ?? p;
  // Rebuilt land opens the history of its place of today, whatever the year:
  // Portuguese Timor in 1995 and Timor-Leste in 2017 both open Timor-Leste.
  // Clicking it again in that view shows the details of what is drawn.
  // A realm that held several places of today opens the one clicked.
  if (spot && placesOf(p.name).length > 1) {
    const clicked = p;
    const quiet = quietTap;
    const stays = cameraStays;
    void placeAtSpot(p.name, spot).then((place) => {
      quietTap = quiet;
      cameraStays = stays;
      try {
        openPlace(clicked, place ?? placeOf(clicked.name), spot);
      } finally {
        cameraStays = false;
      }
      if (quiet) detailsHere.show(spot, clicked.rings);
      quietTap = false;
    });
    return;
  }
  openPlace(p, placeOf(p.name), spot ?? undefined);
}

/** Opens the history of a clicked realm's place of today, or else the realm itself. */
function openPlace(p: Polity, place: Country | undefined, spot?: [number, number]) {
  // A realm whose place of today is not rebuilt for the year (Siam in 1904,
  // whose land of today, Thailand, is not reviewed yet) has no history to
  // open: its own details tell it, with its period's name and article.
  if (place && !placeDrawn(p.name, year)) {
    closeEvent();
    showInfo(p);
    return;
  }
  placeSpot = place ? (spot ?? p.label ?? undefined) : undefined;
  if (place && (home || place !== country)) {
    info.hidden = true;
    return openCountry(place, "nationality", { push: true });
  }
  // The place's own land, whatever the year, shows the place's panel: the
  // same text every time, with what is drawn this year under it.
  if (place) return showPlace();
  // The home globe colours a group's members as the group, so they open it;
  // a territory (Macau) opens its own history.
  const civ = civs?.ofRealm(home && !p.partOf ? realmOf(p) : p.name);
  if (home && civ) {
    // On today's map, a country opens the civilizations that led to it.
    const k = countryOf(civ);
    if (k) return openCountry(k, "nationality", { push: true });
    return openCiv(civ, { year, push: true, flyTo: p.label ?? civ.center });
  }
  if (layer.isHighlighted(p) || !civ) showInfo(p);
  else {
    info.hidden = true;
    openCiv(civ, { year, push: true, flyTo: p.label ?? civ.center });
  }
}

/**
 * A realm, territory or period name in the reader's language: a realm goes by
 * its civilization's name, a territory or a period by its own.
 */
function placeName(name: string): string {
  const own = lang === "en" ? undefined : data?.nameOf(name);
  if (own) return own;
  const civ = civs?.ofRealm(name);
  return civ && civ.names[0] === name ? civ.name : name;
}

/** The name a shape is shown under: its period's, its territory's or its realm's. */
const shownName = (p: Polity) => placeName(p.display ?? p.name);

/** "Natural Earth" or "Angola becomes independent, 11 November 1975 (Portuguese Angola, Wikipedia)". */
function sourceLine(s: BorderSource): string {
  if (!s.date) return t("info.today");
  return `${s.what ?? s.title}, ${formatDate(s.date)}`;
}

/** "Portuguese Angola (Wikipedia), until 11 November 1975", for the tooltip. */
function shortSource(s: BorderSource): string {
  // Today's borders (Natural Earth), or the source of a hatching.
  if (!s.date) return s.what ? t("info.today") : s.title;
  return t(s.until ? "tooltip.until" : "tooltip.since", { source: s.title, date: formatDate(s.date) });
}

/** The shape each source line is about, in case its source arrives after another took its place. */
const sourceShown = new WeakMap<HTMLElement, Polity>();
/** The panel's line on where the shown border comes from, with links to the map and the source. */
function showSource(p: Polity, el = $("info-source")) {
  const s = p.source;
  sourceShown.set(el, p);
  // The source comes with its own download, the first time in these years.
  if (!s) void data?.loadSource(p).then((found) => found && sourceShown.get(el) === p && showSource(p, el));
  el.replaceChildren();
  el.hidden = !s && !p.by && !p.native;
  if (p.native) el.append(`${t(p.native === "tribes" ? "info.tribes" : "info.native")} `);
  if (p.by) {
    const date = p.since ? formatDate(p.since) : "";
    el.append(
      p.with
        ? t(p.occupied ? "info.heldByBoth" : "info.jointly", { by: placeName(p.byName ?? p.by), with: placeName(p.withName ?? p.with), date })
        : p.trust
          ? t(p.by === "League of Nations" ? (p.confirmed ? "info.mandateConfirmed" : "info.mandate") : "info.trust", { date, confirmed: p.confirmed ? formatDate(p.confirmed) : "" })
          : t("info.heldBy", { by: placeName(p.byName ?? p.by), date }),
      " ",
    );
    if (p.note) el.append(`${p.note}. `);
    if (p.rough) el.append(`${t("info.activeWar")} `);
  }
  if (!s) return;
  if (!s.date) {
    el.append(`${t(s.what ? "info.border" : "info.source")}: `, externalLink(s.url, s.what ? t("info.today") : s.title));
    if (s.confidence === "rough" && !p.rough) el.append(` (${t("info.rough")})`);
    return;
  }
  el.append(`${t("info.border")}: ${sourceLine(s)}`);
  if (s.confidence) el.append(` (${t(`info.${s.confidence}` as MessageKey)})`);
  el.append(". ");
  if (s.map) el.append(externalLink(s.map, t("info.map")), " · ");
  el.append(externalLink(s.url, s.title));
}

/** The tooltip sits beside the pointer. On phones and tablets it is kept on the
 * screen: one running off the edge widens the page there. */
function placeTooltip(x: number, y: number) {
  let left = x + 14;
  let top = y + 14;
  if (compactQuery.matches) {
    const { clientWidth, clientHeight } = document.documentElement;
    left = Math.max(8, Math.min(left, clientWidth - tooltip.offsetWidth - 8));
    top = Math.max(8, Math.min(top, clientHeight - tooltip.offsetHeight - 8));
  }
  tooltip.style.transform = `translate(${left}px, ${top}px)`;
}

/** Land whose borders are not rebuilt yet for this year: the tooltip says so. */
function hoverUnreviewed(x: number, y: number) {
  layer.setHovered(null);
  map.setHovered(null);
  tooltip.replaceChildren(
    Object.assign(document.createElement("strong"), { textContent: t("tooltip.unreviewed") }),
    Object.assign(document.createElement("span"), { textContent: t("tooltip.unreviewedText") }),
  );
  tooltip.hidden = false;
  placeTooltip(x, y);
  scene.canvas.style.cursor = "";
  mapCanvas.style.cursor = "";
  render();
}

/** The tooltip's lines on where a border comes from; they fill in by themselves when they are still on their way. */
function sourceLines(p: Polity, line: (text: string) => HTMLElement): HTMLElement[] {
  if (p.source) {
    return [
      line(t("tooltip.border", { source: shortSource(p.source) })),
      // Lines drawn as an estimate say so (an active war already does).
      ...(p.source.confidence === "rough" && !p.rough ? [line(t("tooltip.rough"))] : []),
      line(t("tooltip.borderHint")),
    ];
  }
  const place = line("");
  place.hidden = true;
  void data?.loadSource(p).then((found) => {
    if (found && place.isConnected) place.replaceWith(...sourceLines(p, line));
  });
  return [place];
}

// Hovering a realm names it; a greyed realm also lights up.
function hoverRealm(p: Polity | null | undefined, x: number, y: number) {
  if (p?.kind === "unreviewed") return hoverUnreviewed(x, y);
  // A closed group (French West Africa) is pointed at as a whole.
  const land = p?.kind === "hatch" ? layer.landUnder(p, year) : p;
  p = closedGroupOf(land) ?? p;
  const civ = p && civs?.ofRealm(home ? realmOf(p) : p.name);
  if (!p || !civ) {
    if (!tooltip.hidden) hideTooltip();
    return;
  }
  // A hatching is named after the land under it (Portuguese Timor, not Portugal).
  const under = p.kind === "hatch" ? layer.landUnder(p, year) : undefined;
  const greyed = !layer.isHighlighted(p);
  layer.setHovered(greyed ? p.name : null);
  map.setHovered(greyed ? p.name : null);
  // A territory gives its own years, not its owner's: the West Indies
  // Federation stood from 1958 to 1962, whatever the United Kingdom did.
  const own = (under && civs?.ofRealm(under.name)) || (p.partOf ? civs?.ofRealm(p.name) : undefined);
  // Jamaica as a British colony gives its colonial years; as a country, its own (1962 on).
  const other = p.partOf ? own?.partOfOthers?.find((o) => o.name === p.partOf) : undefined;
  const span = other ? [other.from, other.to] : own ? (p.partOf && own.partOfYears ? own.partOfYears : civYears(own)) : civYears(civ);
  const years = formatRange(span[0], span[1]);
  // A member of a group says so: the Kingdom of Spain in 1530 is part of the Spanish Empire.
  // The owner is not repeated: the name already says it, "Jersey (United Kingdom)".
  const named = under ?? p;
  const groups = (home ? [] : (named.groups ?? []))
    .filter((g) => g !== named.name)
    .map((g) => placeName(g));
  const line = (textContent: string) => Object.assign(document.createElement("span"), { textContent });
  tooltip.replaceChildren(
    Object.assign(document.createElement("strong"), { textContent: p.partOf || p.display || p.kind ? shownName(under ?? p) : civ.name }),
    // The regime of the time (Third Republic), kept out of the name itself.
    ...((under ?? p).regime ? [line(placeName((under ?? p).regime!))] : []),
    // Land held by an Indigenous people or by tribes rather than a state, which its dashed border shows.
    ...(p.native ? [line(t(p.native === "tribes" ? "tooltip.tribes" : "tooltip.native"))] : []),
    ...groups.map((group) => line(t("tooltip.partOf", { group }))),
    ...(p.by
      ? [
          line(
            t(p.with ? (p.occupied ? "tooltip.heldByBoth" : "tooltip.jointly") : p.trust ? (p.by === "League of Nations" ? (p.confirmed ? "tooltip.mandateConfirmed" : "tooltip.mandate") : "tooltip.trust") : "tooltip.heldBy", {
              by: placeName(p.byName ?? p.by),
              with: p.with ? placeName(p.withName ?? p.with) : "",
              year: p.since?.slice(0, 4) ?? "",
              confirmed: p.confirmed?.slice(0, 4) ?? "",
            }),
          ),
        ]
      : []),
    // A closed group says who holds its members (French Indochina held by Japan).
    ...(p.kind === "group"
      ? layer
          .groupHolders(p.name, year)
          .map((h) => line(t(h.whole ? "tooltip.heldBy" : "tooltip.partlyHeldBy", { by: placeName(h.by), year: h.since?.slice(0, 4) ?? "" })))
      : []),
    ...(p.rough ? [line(t("map.activeWar"))] : []),
    ...sourceLines(p, line),
    Object.assign(document.createElement("span"), {
      textContent: home
        ? countryOf(civ)
          ? `${years} · ${t("home.hoverNation")}`
          : t("tooltip.explore", { years })
        : greyed
          ? t("tooltip.explore", { years })
          : years,
    }),
  );
  tooltip.hidden = false;
  placeTooltip(x, y);
  scene.canvas.style.cursor = "pointer";
  mapCanvas.style.cursor = "pointer";
  render();
}

function hideTooltip() {
  tooltip.hidden = true;
  scene.canvas.style.cursor = "";
  mapCanvas.style.cursor = "";
  layer.setHovered(null);
  map.setHovered(null);
  render();
}

/** The [lon, lat] under a point of the globe's canvas, or null off the globe. */
function globeLonLat(position: { x: number; y: number }): [number, number] | null {
  const at = widget.camera.pickEllipsoid(new Cartesian2(position.x, position.y), scene.globe.ellipsoid);
  const place = at ? scene.globe.ellipsoid.cartesianToCartographic(at) : undefined;
  return place ? [CesiumMath.toDegrees(place.longitude), CesiumMath.toDegrees(place.latitude)] : null;
}

// Reviewed land with no realm drawn (inland Angola before the treaties) asks
// visitors for reputable sources to fill it. The sea is never asked about.
let blankAt: ((lon: number, lat: number, year: number) => boolean) | null = null;
let blankLoading = false;
/** Whether a point is land with no border drawn this year; the shapes load on first use. */
function isBlankLand(lonLat: [number, number] | null): boolean {
  if (!lonLat) return false;
  if (!blankAt) {
    if (!blankLoading && data) {
      blankLoading = true;
      data
        .blankLand()
        .then((f) => (blankAt = f))
        .catch(() => (blankLoading = false));
    }
    return false;
  }
  return blankAt(lonLat[0], lonLat[1], year);
}
// The shapes are small; fetch them once the page has settled, before the first hover.
window.setTimeout(() => isBlankLand([0, 0]), 3000);

/** The pointer is over no realm: on land, a tooltip says why it is empty. */
function hoverEmpty(lonLat: [number, number] | null, x: number, y: number) {
  // While the note is open, it says it already.
  if (!isBlankLand(lonLat) || travel?.active || !blankNote.hidden) {
    if (!tooltip.hidden) hideTooltip();
    return;
  }
  layer.setHovered(null);
  map.setHovered(null);
  tooltip.replaceChildren(
    Object.assign(document.createElement("strong"), { textContent: t("globe.blank.title") }),
    Object.assign(document.createElement("span"), { textContent: t("globe.blank.hover") }),
  );
  tooltip.hidden = false;
  placeTooltip(x, y);
  scene.canvas.style.cursor = "pointer";
  mapCanvas.style.cursor = "pointer";
  render();
}

/**
 * Over a lake, its name comes first in the tooltip, above the country that
 * holds that part of it; alone where no country is drawn.
 */
function addLake(lonLat: [number, number] | null, x: number, y: number) {
  const lake = lonLat && lakeAt(lakes, lonLat, year);
  if (!lake) return;
  const name = (lang === "fr" && lake.fr) || (lang === "es" && lake.es) || lake.name;
  const type = lake.kind === "sea" ? t("tooltip.lakeSea") : lake.kind === "lagoon" ? t("tooltip.lakeLagoon") : lake.made ? t("tooltip.lakeArtificial", { year: String(lake.made) }) : t("tooltip.lakeNatural");
  const block = Object.assign(document.createElement("span"), { className: "tooltip-lake" });
  if (name) block.append(Object.assign(document.createElement("strong"), { textContent: name }));
  block.append(Object.assign(document.createElement("span"), { textContent: type }));
  if (tooltip.hidden) tooltip.replaceChildren(block);
  else tooltip.prepend(block);
  tooltip.hidden = false;
  placeTooltip(x, y);
}

const blankNote = $("blank-note");
let blankPlace: [number, number] | null = null;
/** A click on empty land shows a note there asking for a source, with a button to share one. */
function offerSource(lonLat: [number, number] | null, x: number, y: number) {
  if (!isBlankLand(lonLat) || travel?.active) return;
  hideTooltip();
  blankPlace = lonLat;
  blankNote.hidden = false;
  const left = Math.max(8, Math.min(x + 8, innerWidth - blankNote.offsetWidth - 8));
  const top = Math.max(8, Math.min(y + 8, innerHeight - blankNote.offsetHeight - 8));
  blankNote.style.transform = `translate(${left}px, ${top}px)`;
  $("blank-source").focus({ preventScroll: true });
}
function hideBlankNote() {
  blankNote.hidden = true;
}
$("blank-source").addEventListener("click", () => {
  hideBlankNote();
  if (blankPlace) {
    feedback.open(
      { kind: "place", year: Math.round(year), lonLat: blankPlace },
      { type: "missing", message: t("globe.blank.message") },
    );
  }
});
blankNote.addEventListener("focusout", (e) => {
  if (!blankNote.contains(e.relatedTarget as Node | null)) window.setTimeout(hideBlankNote, 150);
});
blankNote.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideBlankNote();
});

const handler = new ScreenSpaceEventHandler(scene.canvas);
handler.setInputAction((event: ScreenSpaceEventHandler.PositionedEvent) => {
  const e = eventAt(event.position);
  if (e) detailsHere.hide();
  if (e && travel?.active) travel.pin(e as TravelEvent);
  else if (e) openEvent(e);
  else {
    const p = polityAt(event.position);
    tapRealm(p, globeLonLat(event.position));
    if (!p) offerSource(globeLonLat(event.position), event.position.x, event.position.y);
  }
}, ScreenSpaceEventType.LEFT_CLICK);

let hoverPosition: { x: number; y: number } | null = null;
let hoverFrame = 0;
handler.setInputAction((event: ScreenSpaceEventHandler.MotionEvent) => {
  hoverPosition = { x: event.endPosition.x, y: event.endPosition.y };
  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    if (!hoverPosition) return;
    const e = eventAt(hoverPosition);
    if (travel?.active) {
      // In the history travel, a badge opens its card rather than a tooltip.
      travel.hoverOnBadge((e as TravelEvent | undefined) ?? null);
      if (e) {
        hideTooltip();
        scene.canvas.style.cursor = "pointer";
        return;
      }
    }
    if (e) hoverEvent(e, hoverPosition.x, hoverPosition.y);
    else {
      const p = polityAt(hoverPosition);
      if (layer.signAt(hoverPosition.x, hoverPosition.y)) hoverSign(hoverPosition.x, hoverPosition.y);
      else {
        const at = globeLonLat(hoverPosition);
        if (p) hoverRealm(p, hoverPosition.x, hoverPosition.y);
        else hoverEmpty(at, hoverPosition.x, hoverPosition.y);
        addLake(at, hoverPosition.x, hoverPosition.y);
      }
    }
  });
}, ScreenSpaceEventType.MOUSE_MOVE);
// Visitors' reports, from the panels, the Sources list, the landing page, or
// "Report something here" on a right-click on the globe or map.
const feedback = new Feedback($("feedback"));
const hereButton = $<HTMLButtonElement>("here-report");
let hereContext: Parameters<Feedback["open"]>[0] | null = null;

function offerReportHere(x: number, y: number, lonLat: [number, number] | null, p: Polity | null | undefined) {
  if (!lonLat) return;
  hideTooltip();
  const civ = p ? civs?.ofRealm(p.name) : undefined;
  hereContext = { kind: "place", id: civ?.id, name: p?.name, year: Math.round(year), lonLat };
  hereButton.style.transform = `translate(${x + 8}px, ${y + 8}px)`;
  hereButton.hidden = false;
  hereButton.focus();
}

hereButton.addEventListener("click", () => {
  hereButton.hidden = true;
  if (hereContext) feedback.open(hereContext);
});
hereButton.addEventListener("blur", () => window.setTimeout(() => (hereButton.hidden = true), 150));

handler.setInputAction((event: ScreenSpaceEventHandler.PositionedEvent) => {
  offerReportHere(event.position.x, event.position.y, globeLonLat(event.position), polityAt(event.position));
}, ScreenSpaceEventType.RIGHT_CLICK);
scene.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
mapCanvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const box = mapCanvas.getBoundingClientRect();
  const x = e.clientX - box.left;
  const y = e.clientY - box.top;
  offerReportHere(e.clientX, e.clientY, map.lonLatAt(x, y), map.polityAt(x, y));
});

$("info-report").addEventListener("click", () => {
  const p = shownRealm;
  if (!p) return;
  const civ = civs?.ofRealm(p.name);
  feedback.open({ kind: "realm", id: civ?.id, name: p.name, year: Math.round(year), lonLat: p.label });
});
$("event-report").addEventListener("click", () => {
  const e = openedEvent;
  if (e) feedback.open({ kind: "event", id: e.id, name: e.title, year: e.year, lonLat: e.lonLat });
});
for (const id of ["sources-report", "landing-report"]) $(id).addEventListener("click", () => feedback.open({ kind: "app" }));

// The About pop-up, from the ? button beside the language menu.
const aboutButton = $("about-button");
$("about-version").textContent = t("about.version", { version: VERSION });

function closeAbout() {
  aboutEl.hidden = true;
  aboutButton.focus();
}

aboutButton.addEventListener("click", () => {
  aboutEl.hidden = false;
  aboutEl.querySelector<HTMLElement>("[role=dialog]")!.focus();
});
for (const button of aboutEl.querySelectorAll("[data-close]")) button.addEventListener("click", closeAbout);
aboutEl.addEventListener("click", (e) => {
  if (e.target === aboutEl) closeAbout();
});
aboutEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeAbout();
  }
});
$("about-report").addEventListener("click", () => {
  aboutEl.hidden = true;
  feedback.open({ kind: "app" });
});

// The Support pop-up: Ko-fi, GitHub Sponsors or a kind word (in the menu on phones).
const support = new Support($("support"));
$("support-button").addEventListener("click", () => support.open());

scene.canvas.addEventListener("pointerleave", () => {
  hoverPosition = null;
  travel?.hoverOnBadge(null);
  hideTooltip();
});

// Hovering a lane's before/after icon names that civilization and its years.
const trackEl = $("track");
trackEl.addEventListener("pointerover", (e) => {
  const mark = (e.target as HTMLElement).closest<HTMLElement>(".mark");
  const link = mark ?? (e.target as HTMLElement).closest<HTMLElement>(".lane-link");
  if (!link) return;
  if (mark) {
    tooltip.replaceChildren(
      Object.assign(document.createElement("strong"), { textContent: mark.dataset.label }),
      Object.assign(document.createElement("span"), {
        textContent: t(mark.classList.contains("cluster") ? "tooltip.zoomIn" : "tooltip.see", { detail: mark.dataset.detail ?? "" }),
      }),
    );
  } else {
    tooltip.replaceChildren(
      Object.assign(document.createElement("span"), { textContent: link.dataset.side === "before" ? t("tooltip.before") : t("tooltip.after") }),
      Object.assign(document.createElement("strong"), { textContent: link.dataset.name }),
      Object.assign(document.createElement("span"), { textContent: t("tooltip.open", { years: link.dataset.range ?? "" }) }),
    );
  }
  tooltip.hidden = false;
  const icon = link.getBoundingClientRect();
  const tip = tooltip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - tip.width - 8, Math.max(8, icon.left + icon.width / 2 - tip.width / 2));
  tooltip.style.transform = `translate(${x}px, ${icon.top - tip.height - 8}px)`;
});
trackEl.addEventListener("pointerout", (e) => {
  if ((e.target as HTMLElement).closest(".lane-link, .mark")) tooltip.hidden = true;
});

// The toolbar's "Info" menu: the tour, the sources and the code on GitHub.
const moreButton = $<HTMLButtonElement>("more-button");
const moreList = $("more-list");
function setMoreMenu(open: boolean) {
  moreList.hidden = !open;
  moreButton.setAttribute("aria-expanded", String(open));
}
moreButton.addEventListener("click", () => setMoreMenu(moreButton.getAttribute("aria-expanded") !== "true"));
moreList.addEventListener("click", (e) => {
  if ((e.target as Element).closest(".more-item")) setMoreMenu(false);
});
document.addEventListener("click", (e) => {
  if (!moreList.hidden && !(e.target as Element).closest(".toolbar-more")) setMoreMenu(false);
});
moreList.parentElement!.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || moreList.hidden) return;
  setMoreMenu(false);
  moreButton.focus();
});

$("sources-button").addEventListener("click", () => {
  info.hidden = true;
  sources.hidden = !sources.hidden;
  if (!sources.hidden) closeEvent();
});

// The text panel on the right: the view's overview, or the realm, event or
// sources picked.
const panel = new SidePanel({
  panel: $("panel"),
  opener: $("panel-open"),
  grip: $("panel-grip"),
  backdrop: $("panel-backdrop"),
  close: $("panel-close"),
  back: $("panel-back"),
  body: $("panel-body"),
  overview: $("overview-wrap"),
  details: [info, $("event"), sources],
  quiet: () => compactQuery.matches && quietInfo && !info.hidden,
  onBack: () => {
    info.hidden = true;
    sources.hidden = true;
    closeEvent();
  },
});
const overview = new Overview($("overview"), (c) => {
  if (playing) setPlaying(false);
  focusCiv(c);
});
let documentaries: Documentaries | null = null;
/** English country names, for their Wikipedia articles. */
const englishCountry = new Map<string, string>();

// On phones the title stays on one line, smaller when it is long.
const TITLE_SIZES = [26, 24, 22, 20, 18, 16];
const titleEl = $("civ-title");
function fitTitle() {
  titleEl.style.fontSize = "";
  if (!compactQuery.matches) return;
  for (const size of TITLE_SIZES) {
    titleEl.style.fontSize = `${size}px`;
    if (titleEl.scrollWidth <= titleEl.clientWidth) return;
  }
}
new MutationObserver(fitTitle).observe(titleEl, { childList: true, characterData: true, subtree: true });
window.addEventListener("resize", fitTitle);
document.fonts?.ready.then(fitTitle);

// Cards on phones sit just above the timeline, whose height changes as lanes fold.
const footer = document.querySelector("footer")!;
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--timeline-height", `${footer.offsetHeight}px`);
}).observe(footer);

// The highlighted civilization

/** Altitude that frames a realm of this many km². */
function altitudeFor(area: number): number {
  const altitude = Math.sqrt(area) * 1000 * 6 * (narrow ? 1.5 : 1);
  return Math.min(22_000_000, Math.max(2_500_000, altitude));
}

/** Years that frame these civilizations on the timeline. */
function focusView(list: Civilization[]): [number, number] {
  const from = Math.min(...list.map((c) => civYears(c)[0]));
  const to = Math.max(...list.map((c) => c.to));
  const pad = Math.max(60, (to - from) * (list.length > 1 ? 0.1 : 0.5));
  return [from - pad, to + pad];
}

/** The civilizations whose years the "Current Civilization Era" button frames. */
function chosen(): Civilization[] {
  return expanded && active ? [active] : highlighted;
}

function viewTitle(list: Civilization[]): string {
  if (list.length === 1) return list[0].name;
  if (list.length === 2) return t("masthead.two", { first: list[0].name, second: list[1].name });
  return t("masthead.more", { first: list[0].name, second: list[1].name, count: list.length - 2 });
}

// Bumped by each camera flight, so a realm's frame still waiting on its
// borders doesn't pull the camera away from a newer one.
let flight = 0;

/** Flies the camera over a place; on phones a little south of it, so the place sits higher on the screen. */
function flyCamera(lon: number, lat: number, height: number, duration = 1.4) {
  widget.camera.flyTo({
    destination: Cartesian3.fromDegrees(lon, lat - (narrow ? 6 : 0), height),
    orientation: orientation(),
    duration: lessMotion() ? 0 : duration,
  });
}

/** How long the map's flights take, in milliseconds: none when motion is reduced. */
function flightMs(seconds = 1.4): number {
  return lessMotion() ? 0 : seconds * 1000;
}

function flyToCiv(c: Civilization, target: [number, number] | null = c.home ?? c.center, keepHeight = false) {
  flight++;
  if (!target || cameraStays) return;
  if (map.active) return map.focus(target[0], target[1], keepHeight ? null : altitudeFor(c.area), flightMs());
  flyCamera(target[0], target[1], keepHeight ? widget.camera.positionCartographic.height : altitudeFor(c.area));
}

/**
 * Flies to a civilization as it stands this year: its heartland and the
 * holdings near it, once the year's borders are downloaded. Call it after
 * setYear(), which starts that download and draws what arrives.
 */
function flyToRealm(c: Civilization) {
  const mine = ++flight;
  if (cameraStays) return;
  const at = year;
  if (!data) return flyToCiv(c);
  data.load(at, at).then(
    (shapes) => {
      if (mine !== flight) return;
      // A group's members count as its land: Spain is the heart of the Spanish Empire.
      const ours = (p: Polity) => c.names.includes(p.name) || !!p.groups?.some((g) => c.names.includes(g));
      const rings = shapes.filter((p) => at >= p.from && at <= p.to && ours(p)).flatMap((p) => p.rings);
      const frame = frameRealm(rings, c.home);
      if (frame) flyToPlace(frame.center, frame.area);
      else flyToCiv(c);
    },
    () => mine === flight && flyToCiv(c),
  );
}

/** Points the camera so all these civilizations are in view at once. */
function flyToAll(list: Civilization[]) {
  flight++;
  if (cameraStays) return;
  const centers = list.map((c) => c.home ?? c.center).filter((p): p is [number, number] => !!p);
  if (centers.length < 2) return flyToCiv(list[0]);
  // Average on the sphere, so realms on either side of the antimeridian meet in the middle.
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [lon, lat] of centers) {
    const l = (lon * Math.PI) / 180;
    const p = (lat * Math.PI) / 180;
    x += Math.cos(p) * Math.cos(l);
    y += Math.cos(p) * Math.sin(l);
    z += Math.sin(p);
  }
  const lon = (Math.atan2(y, x) * 180) / Math.PI;
  const lat = (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI;
  // Widest angle from the middle to any realm, in kilometres along the ground.
  const spread = Math.max(
    ...centers.map(([a, b]) => {
      const cos =
        Math.sin((lat * Math.PI) / 180) * Math.sin((b * Math.PI) / 180) +
        Math.cos((lat * Math.PI) / 180) * Math.cos((b * Math.PI) / 180) * Math.cos(((a - lon) * Math.PI) / 180);
      return Math.acos(Math.min(1, Math.max(-1, cos))) * 6371;
    }),
  );
  const largest = Math.max(...list.map((c) => c.area));
  const height = Math.min(22_000_000, Math.max(altitudeFor(largest), spread * 1000 * (narrow ? 3.2 : 2.2)));
  if (map.active) return map.focus(lon, lat, height, flightMs());
  flyCamera(lon, lat, height);
}

/**
 * Puts a highlighted civilization in the middle of the screen: the year moves
 * into its lifetime if needed (to its largest extent), and the camera flies to
 * where it stands that year.
 */
function focusCiv(c: Civilization) {
  if (year < c.from || year > c.to) {
    timeline?.setView(...focusView([c]));
    setYearEverywhere(c.peakYear);
  }
  flyToRealm(c);
  // In a place's history every lane is the place: its panel, as a tap on the map shows.
  if (placeHistory()) return showPlace();
  // A realm's details left open would still describe the one tapped before.
  if (!info.hidden) showRealmOf(c);
}

let realmAsked = 0;
/** Opens the details of a civilization's realm as it stands this year, as a tap on it would. */
function showRealmOf(c: Civilization) {
  if (!data) return;
  const mine = ++realmAsked;
  const at = year;
  data.load(at, at).then(
    (shapes) => {
      if (mine !== realmAsked || at !== year) return;
      const alive = shapes.filter((p) => at >= p.from && at <= p.to);
      // The realm itself first, else a member of it: Spain stands for the Spanish Empire.
      const own = alive.filter((p) => c.names.includes(p.name));
      const pool = own.length ? own : alive.filter((p) => p.groups?.some((g) => c.names.includes(g)));
      const p = pool.reduce<Polity | null>((best, q) => (!best || q.area > best.area ? q : best), null);
      if (p) showInfo(p);
    },
    () => {},
  );
}

function setTilted(on: boolean, animate = true) {
  tilted = on;
  store(TILT_KEY, on ? "natural" : "free");
  $("axis-natural").setAttribute("aria-pressed", String(on));
  $("axis-free").setAttribute("aria-pressed", String(!on));
  axisLock.enabled = on;
  if (!animate) return;
  // Turn the picture about the point at the centre of the screen.
  const { lon, lat } = globeCentre();
  widget.camera.flyTo({
    destination: Cartesian3.fromDegrees(lon, lat, widget.camera.positionCartographic.height),
    orientation: orientation(),
    duration: lessMotion() ? 0 : 0.8,
  });
}

/** Picks an axis from the globe's submenu, bringing the globe back if the map is up. */
function chooseAxis(on: boolean) {
  openViewMenu(null);
  if (map.active) {
    setTilted(on, false);
    setMapMode(false);
  } else if (tilted !== on) setTilted(on);
}
$("axis-natural").addEventListener("click", () => chooseAxis(true));
$("axis-free").addEventListener("click", () => chooseAxis(false));
setTilted(tilted, false);

// Globe or flat map. The map opens on the place the globe was looking at, and
// the globe comes back to where the map was.
const MAP_KEY = "terra-tempora:view";
const PROJECTION_KEY = "terra-tempora:projection";

let projection = PROJECTIONS.some((p) => p.id === stored(PROJECTION_KEY)) ? stored(PROJECTION_KEY)! : PROJECTIONS[0].id;
const projectionButtons = PROJECTIONS.map((p) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = t(`projection.${p.id}` as MessageKey);
  button.dataset.track = `projection-${p.id}`;
  button.addEventListener("click", () => chooseProjection(p.id));
  return button;
});
$("projection-field").append(...projectionButtons);
function setProjection(id: string) {
  projection = id;
  map.setProjection(id);
  store(PROJECTION_KEY, id);
  PROJECTIONS.forEach((p, i) => projectionButtons[i].setAttribute("aria-pressed", String(p.id === id)));
}
setProjection(projection);

/** Picks a projection from the map's submenu, opening the map if the globe is up. */
function chooseProjection(id: string) {
  openViewMenu(null);
  if (!map.active) {
    setProjection(id);
    setMapMode(true);
    return;
  }
  if (id === projection) return;
  const { lon, lat, zoom } = map.centre();
  const height = map.altitude();
  setProjection(id);
  // Stay on the same place, at a comparable zoom.
  if (zoom > 1) map.focus(lon, lat, height, flightMs(0.7));
  else map.focus(lon, 0, null, flightMs(0.7));
}

/** The point at the middle of the globe and the realm size its altitude frames. */
function globeCentre(): { lon: number; lat: number; area: number } {
  const camera = widget.camera;
  const centre = camera.pickEllipsoid(
    new Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2),
    scene.globe.ellipsoid,
  );
  const at = centre ? scene.globe.ellipsoid.cartesianToCartographic(centre) : camera.positionCartographic;
  const side = camera.positionCartographic.height / 6000 / (narrow ? 1.5 : 1);
  return { lon: CesiumMath.toDegrees(at.longitude), lat: CesiumMath.toDegrees(at.latitude), area: side * side };
}

// The globe and the map take the keyboard when reached with the keyboard:
// arrow keys turn the globe (move the map), Shift for bigger steps, + and -
// zoom the globe. After a click on them the arrow keys change the year instead.
function globeKey(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey || travel?.active) return;
  if (e.key.startsWith("Arrow") && !(e.currentTarget as HTMLElement).matches(":focus-visible")) return;
  const turns: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  const zooms: Record<string, number> = { "+": 0.7, "=": 0.7, "-": 1 / 0.7 };
  const turn = turns[e.key];
  const zoom = zooms[e.key];
  if (!turn && !zoom) return;
  e.preventDefault();
  if (map.active) {
    if (!turn) return;
    const { lon, lat, zoom: z } = map.centre();
    const step = (e.shiftKey ? 30 : 10) / Math.max(1, z);
    map.focus(lon + turn[0] * step, Math.max(-80, Math.min(80, lat + turn[1] * step)), null, flightMs(0.7));
    return;
  }
  widget.camera.cancelFlight();
  const at = widget.camera.positionCartographic;
  const height = Math.max(300_000, Math.min(40_000_000, at.height * (zoom ?? 1)));
  // Steps shrink as the camera comes closer, so a turn moves the view about as much.
  const step = (e.shiftKey ? 30 : 10) * Math.max(0.05, Math.min(1.5, height / 14_500_000));
  const [dLon, dLat] = turn ?? [0, 0];
  widget.camera.setView({
    destination: Cartesian3.fromDegrees(
      CesiumMath.toDegrees(at.longitude) + dLon * step,
      Math.max(-80, Math.min(80, CesiumMath.toDegrees(at.latitude) + dLat * step)),
      height,
    ),
    orientation: orientation(),
  });
  scene.requestRender();
}
/** Arrow keys anywhere else: left and right go one year, up and down ten. */
const YEAR_KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 10, ArrowDown: -10 };
function yearKey(e: KeyboardEvent, step: (delta: number) => void) {
  const delta = YEAR_KEYS[e.key];
  // Controls that use the arrow keys themselves (the year slider, timeline
  // bars, side panel and timeline grips, the tour) have already taken them.
  if (!delta || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const target = e.target as HTMLElement;
  // Text fields, lists and pop-ups keep their arrow keys.
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable) return;
  if (target.closest('[role="listbox"], [role="menu"], [role="slider"], [role="radiogroup"], [role="tablist"], [role="dialog"], [aria-modal="true"]'))
    return;
  if (!landingEl.hidden || !$("feedback").hidden || !aboutEl.hidden || document.documentElement.classList.contains("touring")) return;
  e.preventDefault();
  step(delta);
}

$("globe").tabIndex = 0;
mapCanvas.tabIndex = 0;
$("globe").addEventListener("keydown", globeKey);
mapCanvas.addEventListener("keydown", globeKey);

function setMapMode(on: boolean, sync = true) {
  if (on === map.active && sync) return;
  hideTooltip();
  $("view-globe").setAttribute("aria-pressed", String(!on));
  $("view-map").setAttribute("aria-pressed", String(on));
  openViewMenu(null);
  $("globe").hidden = on;
  store(MAP_KEY, on ? "map" : "globe");
  setView(on ? "map" : "globe");
  if (on) {
    const { lon, lat } = globeCentre();
    map.show();
    if (sync) map.focus(lon, lat, widget.camera.positionCartographic.height, flightMs(0.7));
    render();
  } else {
    const { lon, lat } = map.centre();
    map.hide();
    if (sync) {
      const side = Math.min(22_000_000, Math.max(2_500_000, map.altitude()));
      widget.camera.setView({ destination: Cartesian3.fromDegrees(lon, lat, side), orientation: orientation() });
    }
    widget.resize();
    render();
  }
}

// Each view's settings sit in a submenu beside its button: the axis for the
// globe, the projection for the map. The buttons only open or close their
// submenu; picking an entry in it is what switches the view.
const viewMenus = {
  globe: { button: $("view-globe"), menu: $("axis-switch") },
  map: { button: $("view-map"), menu: $("projection-field") },
};
function openViewMenu(which: keyof typeof viewMenus | null) {
  for (const [key, { button, menu }] of Object.entries(viewMenus)) {
    menu.hidden = key !== which;
    button.setAttribute("aria-expanded", String(key === which));
  }
}
for (const [key, { button, menu }] of Object.entries(viewMenus) as [keyof typeof viewMenus, (typeof viewMenus)["globe"]][]) {
  button.addEventListener("click", () => openViewMenu(menu.hidden ? key : null));
}
document.addEventListener("click", (e) => {
  if (!(e.target as Element).closest(".view-item")) openViewMenu(null);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") openViewMenu(null);
});

// On phones the view buttons wait off screen on the left, behind an arrow tab
// that slides them in and out.
const globeTools = document.querySelector<HTMLElement>(".globe-tools")!;
const viewTab = $("view-tab");
const viewMode = document.querySelector<HTMLElement>(".view-mode")!;
function setViewTools(out: boolean) {
  globeTools.classList.toggle("out", out);
  viewTab.setAttribute("aria-expanded", String(out));
  viewMode.inert = !out && compactQuery.matches;
  if (!out) openViewMenu(null);
}
viewTab.addEventListener("click", () => setViewTools(!globeTools.classList.contains("out")));
compactQuery.addEventListener("change", () => setViewTools(globeTools.classList.contains("out")));
setViewTools(false);

// The side tabs sit just under the top bar, which grows with a long title or
// the way back, so they follow its bottom edge.
const topBars = [document.querySelector<HTMLElement>(".masthead")!, document.querySelector<HTMLElement>(".toolbar")!];
const placeSideTabs = () => {
  const bottom = Math.max(...topBars.map((bar) => bar.getBoundingClientRect().bottom));
  document.documentElement.style.setProperty("--side-tabs-top", `${Math.round(bottom + 16)}px`);
};
const topBarsObserver = new ResizeObserver(placeSideTabs);
for (const bar of topBars) topBarsObserver.observe(bar);
window.addEventListener("resize", placeSideTabs);

/** Civilizations Wikidata records before and after each one, by id. */
const neighbours = new Map<string, { before: Civilization[]; after: Civilization[] }>();
let neighbourFrame = 0;

/** Looks up the civilizations before and after these; lanes gain icons as answers arrive. */
function loadNeighbours(list: Civilization[]) {
  for (const c of list) {
    if (neighbours.has(c.id)) continue;
    neighbours.set(c.id, linkedCivs(c, { before: [], after: [] }));
    if (!c.wikidata) continue;
    realmFacts(c.wikidata, c.picture).then((facts) => {
      if (!facts || !civs) return;
      neighbours.set(c.id, linkedCivs(c, facts));
      if (!highlighted.includes(c)) return;
      cancelAnimationFrame(neighbourFrame);
      neighbourFrame = requestAnimationFrame(showHighlight);
    });
  }
}

/** Names of the realms and territories that held rebuilt land. */
let rebuiltNames: Set<string> | undefined;
function isRebuilt(c: Civilization): boolean {
  const places = data?.index.places;
  if (!places) return false;
  rebuiltNames ??= new Set(Object.values(places).flatMap((held) => held.map((h) => h.name)));
  return c.names.some((n) => rebuiltNames!.has(n));
}

/**
 * The civilizations before and after this one: on rebuilt land, those that
 * held the same land; otherwise those Wikidata names, leaving out rebuilt
 * realms the borders don't link to it (the Comoros were governed from
 * Madagascar, but never drawn as one with it).
 */
function linkedCivs(c: Civilization, facts: { before: string[]; after: string[] }) {
  const land = landNeighbours(c);
  const pick = (ids: string[]) =>
    [...new Set(ids.map((q) => civs?.ofWikidata(q)).filter((o): o is Civilization => !!o && o !== c && !isRebuilt(o)))].sort(
      (a, b) => a.from - b.from,
    );
  return {
    before: land.before.length ? land.before : pick(facts.before),
    after: land.after.length ? land.after : pick(facts.after),
  };
}

/** The civilizations before and after this one on the same land, from the rebuilt borders. */
function landNeighbours(c: Civilization): { before: Civilization[]; after: Civilization[] } {
  const lineage = data?.index.lineage;
  const side = (key: "before" | "after") => {
    if (!lineage || !civs) return [];
    const found = c.names.flatMap((n) => lineage[n]?.[key] ?? []).map((n) => civs!.ofRealm(n));
    return [...new Set(found)].filter((o): o is Civilization => !!o && o !== c).sort((a, b) => a.from - b.from);
  };
  return { before: side("before"), after: side("after") };
}

const toLink = (c: Civilization): LaneLink => ({ id: c.id, name: laneName(c), from: c.from, to: c.to });

/**
 * The civilizations on one side of this one: those it names, plus any already
 * looked up that name it on the other side, so a link always works both ways.
 */
function neighboursOf(c: Civilization, side: "before" | "after"): Civilization[] | undefined {
  const own = neighbours.get(c.id);
  if (!own || !civs) return own?.[side];
  const other = side === "before" ? "after" : "before";
  const back = [...neighbours]
    .filter(([id, n]) => id !== c.id && n[other].includes(c))
    .map(([id]) => civs!.get(id))
    .filter((o): o is Civilization => !!o);
  return [...new Set([...own[side], ...back])].sort((a, b) => a.from - b.from);
}

/**
 * A lane's years: in a rebuilt country, another realm's lane covers only the
 * years it held part of the country's land (Thailand in Cambodia, 1941 to 1946).
 */
function heldYears(c: Civilization): { from: number; to: number } {
  const own = country && civs?.get(country.civ);
  const history = placeHistory();
  if (!own || own === c || !history) return { from: c.from, to: c.to };
  const spans = history.filter((h) => c.names.includes(h.name));
  if (!spans.length) return { from: c.from, to: c.to };
  return { from: Math.max(c.from, Math.min(...spans.map((h) => h.from))), to: Math.min(c.to, Math.max(...spans.map((h) => h.to))) };
}

/** A civilization's name on its timeline lane, with the state a territory belonged to. */
const laneName = (c: Civilization) =>
  c.partOf && !c.partOfYears ? t("lanes.partOf", { name: c.name, owner: placeName(c.partOf) }) : c.name;

/**
 * The names along a lane: the realm's periods, and for a realm that was a
 * territory before it stood alone, "Bahrain (part of United Kingdom)" over
 * those years only. Qatar had two such owners, Bahrain and then the United
 * Kingdom, each over its own years.
 */
function lanePeriods(c: Civilization): Lane["periods"] {
  const periods = c.periods?.map((p) => ({ ...p, name: placeName(p.name) }));
  if (!c.partOf || !c.partOfYears) return periods;
  const [first, last] = c.partOfYears;
  return [...(c.partOfOthers ?? []), { from: first, to: last, name: c.partOf }].reduce(
    (lane, owner) => partOfOver(lane, owner),
    periods ?? [{ from: c.from, to: c.to, name: placeName(c.name) }],
  );
}

/** The periods of a lane with "part of" its owner written over the owner's years. */
function partOfOver(periods: NonNullable<Lane["periods"]>, span: { from: number; to: number; name: string; label?: string }) {
  const owner = placeName(span.label ?? span.name);
  const out: NonNullable<Lane["periods"]> = [];
  for (const p of periods) {
    const from = Math.max(p.from, span.from);
    const to = Math.min(p.to, span.to);
    if (from > to) {
      out.push(p);
      continue;
    }
    if (p.from < from) out.push({ ...p, to: from - 1 });
    out.push({ from, to, name: t("lanes.partOf", { name: p.name, owner }) });
    if (to < p.to) out.push({ ...p, from: to + 1 });
  }
  return out;
}

// The view's colours by realm, and the group territory picked out of them.
let viewColours = new Map<string, string>();
let focusedMember: string | null | undefined;
// The realms coloured in the year shown, so a change of year recolours only when they change.
let heldKey = "";
let heldAsked = 0;

/**
 * A country's view shows what it held in the year shown: the USA in 1833 is
 * the USA alone, not Mexico or the Alaska peoples on land it holds today. In a
 * year the country itself held none of its land (Honduras in 1833), the realm
 * that held most of it stands for it (the Federal Republic of Central
 * America). The land view (#t=) colours every realm on the land in the years
 * it held part of it. `drawn` is the realms drawn this year, once loaded.
 */
function heldNow(colours: Map<string, string>, drawn?: Set<string>): Map<string, string> {
  const own = country && civs?.get(country.civ);
  const history = placeHistory();
  if (!own || !history) return colours;
  const at = Math.round(year);
  const covering = history.filter((h) => h.from <= at && at <= h.to && colours.has(h.name));
  const keep = (names: Set<string>) => new Map([...colours].filter(([name]) => names.has(name)));
  if (countryView === "nationality" && drawn) {
    const mine = own.names.filter((n) => drawn.has(n));
    if (mine.length) return keep(new Set(mine));
    const holder = covering.filter((h) => drawn.has(h.name)).sort((a, b) => (b.share ?? 0) - (a.share ?? 0))[0];
    if (holder) return keep(new Set([holder.name]));
  }
  const out = new Map<string, string>();
  for (const [name, colour] of colours) {
    const spans = history.filter((h) => h.name === name);
    // Within a year of the span's ends: the history counts whole years.
    if (own.names.includes(name) || !spans.length || spans.some((h) => h.from - 1 < year && year < h.to + 1)) out.set(name, colour);
  }
  return out;
}

function applyHeld(colours: Map<string, string>) {
  const key = [...colours.keys()].join("|");
  if (key === heldKey) return;
  heldKey = key;
  layer.setHighlight(colours);
  map.setHighlight(colours);
  render();
}

/** Recolours the country's view for the year shown, once its borders are loaded. */
function refreshHeld() {
  if (!country || !active || focusedMember || !data) return;
  const asked = ++heldAsked;
  const borders = data;
  const settled = () => asked === heldAsked && !!country && !!active && !focusedMember;
  // Opening a country colours it, then sets its year: only that year is loaded.
  void Promise.resolve().then(async () => {
    if (!settled()) return;
    const at = Math.round(year);
    const shapes = await borders.load(at, at);
    if (!settled()) return;
    const drawn = new Set(shapes.filter((q) => !q.kind && q.from <= at && at <= q.to).map((q) => q.name));
    applyHeld(heldNow(viewColours, drawn));
  });
}

/**
 * A territory opened in a group (French Cochinchina in French Indochina)
 * stands alone in the view's colour, its neighbours in the group unselected;
 * closing it brings the whole group back.
 */
function focusMember(realm: string | null) {
  if (realm === focusedMember || !active) return;
  focusedMember = realm;
  const colours = realm ? new Map([[realm, colors.get(active.name) ?? [...viewColours.values()][0]]]) : heldNow(viewColours);
  heldKey = [...colours.keys()].join("|");
  if (!realm) refreshHeld();
  layer.setHighlight(colours);
  map.setHighlight(colours);
  render();
}

function showHighlight() {
  if (!active) return;
  colors = highlightColors(
    active,
    highlighted.filter((c) => c !== active),
  );
  const byRealm = new Map<string, string>();
  for (const c of highlighted) for (const n of c.names) byRealm.set(n, colors.get(c.name)!);
  viewColours = byRealm;
  focusedMember = undefined;
  focusMember(openedMember()?.realm ?? null);

  loadNeighbours(highlighted);
  // A territory's lane says whose it was: "Macau (part of China)".
  for (const c of highlighted) colors.set(laneName(c), colors.get(c.name)!);
  const lanes: Lane[] = highlighted.map((c) => ({
    name: laneName(c),
    ...heldYears(c),
    periods: lanePeriods(c),
    before: neighboursOf(c, "before")?.map(toLink),
    after: neighboursOf(c, "after")?.map(toLink),
  }));
  const label = country
    ? countryView === "territory"
      ? t("lanes.territory", { name: country.name })
      : t("lanes.nationality", { name: country.name })
    : !expanded
    ? t("lanes.count", { count: highlighted.length })
    : highlighted.length > 1
      ? t("lanes.related", { name: active.name })
      : active.name;
  timeline?.setFeatured(lanes, label);
  showEvents();
  render();
}

// Events: the badges of the highlighted civilizations' battles, treaties and
// so on, on the globe, the map and the timeline.
let allEvents: HistoryEvent[] = [];
// They are many, so the borders don't wait for them: the badges come after.
let eventsLoaded = false;
const eventsAsked = Promise.all([bordersOpened, drawn])
  .then(() => loadEvents(base))
  .catch((error: unknown) => (console.error(error), [] as HistoryEvent[]))
  .then((events) => {
    allEvents = events;
    eventsLoaded = true;
    if (civs && !travel?.active) showEvents();
  });
let shownEvents: HistoryEvent[] = [];
let openedEvent: HistoryEvent | null = null;

function eventWhen(e: HistoryEvent): string {
  return e.to && e.to !== e.year ? formatRange(e.year, e.to) : formatYear(e.year);
}

// Events from Wikidata, for civilizations without hand-written ones.
let fetchedEvents: HistoryEvent[] = [];

/** The events of the highlighted civilizations; hand-written ones win over Wikidata's. */
function highlightedEvents(): HistoryEvent[] {
  const ids = new Set(highlighted.map((c) => c.id));
  const ours = (e: HistoryEvent) => e.civs.some((id) => ids.has(id));
  const written = allEvents.filter(ours);
  const titles = new Set(written.map((e) => e.wikipedia));
  return [...written, ...fetchedEvents.filter((e) => ours(e) && !titles.has(e.wikipedia))];
}

function showEvents() {
  // Shown once they are here (eventsAsked).
  if (!eventsLoaded) return;
  renderEvents(highlightedEvents());
  const curated = new Set(allEvents.filter((e) => !e.alongside).flatMap((e) => e.civs));
  const wanted = highlighted.filter((c) => !curated.has(c.id));
  if (!wanted.length) return;
  const asked = highlighted;
  wikidataEvents(base, wanted).then((events) => {
    keepFetched(events);
    if (asked === highlighted && events.length) renderEvents(highlightedEvents());
  });
}

/** Adds Wikidata events to the ones already read, keeping those already shown; gives the kept ones. */
function keepFetched(events: HistoryEvent[]): HistoryEvent[] {
  const byId = new Map(fetchedEvents.map((e) => [e.id, e]));
  return events.map((e) => {
    const known = byId.get(e.id);
    // A battle between two realms is tied to both once both have been asked for.
    if (known) {
      known.civs = [...new Set([...known.civs, ...e.civs])];
      return known;
    }
    fetchedEvents.push(e);
    byId.set(e.id, e);
    return e;
  });
}

// Every event, for the search: the hand-written ones, Wikidata's for the
// realms without them, then the history travel's turning points not already
// among them. Downloaded once, when the search is first used.
let findable: Promise<FoundEvent[]> | undefined;
function findableEvents(): Promise<FoundEvent[]> {
  findable ??= (async () => {
    await eventsAsked;
    const curated = new Set(allEvents.filter((e) => !e.alongside).flatMap((e) => e.civs));
    const wanted = civs ? civs.list.filter((c) => !curated.has(c.id)) : [];
    const read = keepFetched(await wikidataEvents(base, wanted));
    const written = new Set(allEvents.map((e) => e.wikipedia));
    const realms = [...allEvents, ...read.filter((e) => !written.has(e.wikipedia))];
    const known = new Set(realms.map((e) => e.wikipedia));
    return [
      ...realms.map((event) => ({ event, travel: false })),
      ...travelEvents.filter((e) => !known.has(e.wikipedia)).map((event) => ({ event, travel: true })),
    ];
  })();
  return findable;
}

/**
 * Opens an event found by the search: a realm's event with its realm on show,
 * in its year, the globe turned to it and its story open; a turning point in
 * the history travel, stopped on its card.
 */
function openFound({ event: e, travel: inTravel }: FoundEvent) {
  if (playing) setPlaying(false);
  hideTooltip();
  if (inTravel) {
    go({ travel: true }, true);
    startTravel(e.year);
    travel?.seekTo(e as TravelEvent);
    return;
  }
  const realms = e.civs.map((id) => civs?.get(id)).filter((c): c is Civilization => !!c);
  // The realm that stood that year, if one did.
  const civ = realms.find((c) => c.from <= e.year && c.to >= e.year) ?? realms[0];
  if (!civ) return;
  openCiv(civ, { year: e.year, push: true, flyTo: null });
  flyToPoint(e.lonLat);
  openEvent(e);
}

function renderEvents(events: HistoryEvent[]) {
  shownEvents = events;
  eventLayer.set(shownEvents);
  eventLayer.update(year);
  map.setEvents(shownEvents);
  timeline?.setMarks(
    shownEvents.map((e) => ({
      id: e.id,
      year: e.year,
      icon: badgeSvg(e.kind, 14),
      label: e.title,
      detail: `${kindLabel(e.kind)} · ${eventWhen(e)}`,
    })),
  );
  if (openedEvent && !shownEvents.includes(openedEvent)) closeEvent();
}

const eventPanel = $("event");
function closeEvent() {
  openedEvent = null;
  eventPanel.hidden = true;
}

/** Opens the panel with an event's story, picture and further reading. */
function openEvent(e: HistoryEvent) {
  track("event", { subject: e.id, year: e.year });
  hideTooltip();
  info.hidden = true;
  sources.hidden = true;
  openedEvent = e;
  $("event-badge").innerHTML = badgeSvg(e.kind, 22);
  $("event-kind").textContent = kindLabel(e.kind);
  $("event-title").textContent = e.title;
  announce(t("panel.shown", { name: e.title }));
  const where = typeof e.approx === "string" ? e.approx : e.approx ? t("event.approximate", { place: e.place }) : e.place;
  $("event-when").textContent = `${eventWhen(e)} · ${where}`;
  $("event-summary").textContent = e.summary;
  $("event-summary").removeAttribute("lang");
  $("event-links").replaceChildren(
    ...eventLinks(e).map((l) => {
      const item = document.createElement("li");
      item.append(externalLink(l.url, l.label));
      if (l.note) item.append(Object.assign(document.createElement("small"), { textContent: l.note }));
      return item;
    }),
  );
  const eventDocs = { events: [e.id], civs: e.civs };
  renderDocumentaries($("event-docs"), documentaries?.about(eventDocs) ?? [], eventDocs);
  const gallery = $("event-gallery");
  renderGallery(gallery, []);
  eventPanel.hidden = false;
  panel.toTop();
  articleMedia(e.wikipedia).then((article) => {
    if (openedEvent !== e || !article) return;
    // The first link is the Wikipedia article; point it at the reader's language.
    $("event-links").querySelector("a")!.href = article.url;
    // Wikidata only gives a one-line description; the article's opening tells the story.
    if (e.fromWikidata && article.extract) {
      $("event-summary").textContent = article.extract;
      $("event-summary").lang = article.lang;
    }
    renderGallery(gallery, article.media);
  });
}

/** An active war zone's warning sign says, in large, that its lines are rough. */
function hoverSign(x: number, y: number) {
  layer.setHovered(null);
  map.setHovered(null);
  tooltip.replaceChildren(Object.assign(document.createElement("strong"), { className: "tooltip-warning", textContent: t("map.activeWar") }));
  tooltip.hidden = false;
  placeTooltip(x, y);
  scene.canvas.style.cursor = "";
  mapCanvas.style.cursor = "";
}

function hoverEvent(e: HistoryEvent, x: number, y: number) {
  layer.setHovered(null);
  map.setHovered(null);
  tooltip.replaceChildren(
    Object.assign(document.createElement("strong"), { textContent: e.title }),
    Object.assign(document.createElement("span"), { textContent: t("tooltip.event", { kind: kindLabel(e.kind), when: eventWhen(e) }) }),
  );
  tooltip.hidden = false;
  placeTooltip(x, y);
  scene.canvas.style.cursor = "pointer";
  mapCanvas.style.cursor = "pointer";
}

/** Turns the globe or map to a place, keeping the zoom unless it is too far out. */
function flyToPoint([lon, lat]: [number, number]) {
  flight++;
  if (map.active) return map.focus(lon, lat, null, flightMs(1.2));
  flyCamera(lon, lat, Math.min(widget.camera.positionCartographic.height, 9_000_000), 1.2);
}

function setYearEverywhere(next: number) {
  setYear(next);
  timeline?.setYear(year);
  writeHash();
}

/** The realm drawn on the open place in the year shown, from the place's history. */
function drawnOnPlace(): string | undefined {
  const at = Math.round(year);
  return placeHistory()?.find((h) => h.from <= at && at <= h.to)?.name;
}

// The realm the place's overview tells about, so it is told again only when it changes.
let toldRealm: string | undefined;
/** The spot of the place's land last clicked (Tangier in Morocco), so its panel tells what is drawn there. */
let placeSpot: [number, number] | undefined;

/**
 * A country's overview. A place whose land is rebuilt tells about the realm
 * drawn on it in the year shown, with that realm's own article: Portugal, or
 * Portuguese Timor in 1986.
 */
function renderCountryOverview(list: Civilization[], shape?: Polity | null) {
  if (!country) return;
  const english = englishCountry.get(country.id) ?? country.name;
  const history = `History of ${english}`;
  // The shape drawn, once loaded, names the period too: Estado Novo in 1950.
  const drawn = shape ? (shape.display ?? shape.name) : drawnOnPlace();
  toldRealm = drawn;
  const own = shape?.wikipedia ?? (drawn ? civs?.ofRealm(drawn)?.wikipedia : undefined);
  // Documentaries about today's country show only while the place is that
  // country itself: Uganda, not the Uganda Protectorate or the Lado Enclave.
  const realm = shape ? shape.name : drawn;
  const realmCiv = realm ? civs?.ofRealm(realm) : undefined;
  const isCountry = !realm || realm === english || realmCiv?.id === country.id;
  overview.render({
    kind: "country",
    country,
    view: countryView,
    civs: list,
    sub: $("civ-sub").textContent ?? "",
    articles: drawn ? [own ?? english, english] : countryView === "territory" ? [english, history] : [history, english],
    drawn: drawn ? placeName(drawn) : undefined,
    part: !!drawn && (!!(shape ? shape.partOf : civs?.ofRealm(drawn)?.partOf) || !!data?.index.notCountries?.includes(drawn)),
    docs: isCountry ? undefined : { civs: realmCiv ? [realmCiv.id] : [] },
  });
}

interface OpenOptions {
  year?: number;
  push?: boolean;
  /** Where to point the camera; defaults to the realm at its largest. */
  flyTo?: [number, number] | null;
}

function showMasthead() {
  const list = chosen();
  const from = Math.min(...list.map((c) => civYears(c)[0]));
  const to = Math.max(...list.map((c) => c.to));
  const title = country ? country.name : viewTitle(list);
  $("civ-title").textContent = title;
  const years = formatRange(from, to);
  // A country's masthead has its name only; its panel tells the rest.
  $("civ-sub").textContent = country
    ? ""
    : list.length === 1
      ? `${years} · ${civEraText(list[0])}`
      : t("masthead.several", { count: list.length, years });
  $("view-focus").title = t("masthead.focusLabel", { name: title });
  document.title = t("page.titleOf", { name: title });
  if (country) renderCountryOverview(list);
  else if (list.length === 1) overview.render({ kind: "civ", civ: list[0] });
  else overview.render({ kind: "several", civs: list, title, sub: $("civ-sub").textContent ?? "" });
  showPlaceNow();
  info.hidden = true;
  sources.hidden = true;
  closeEvent();
}

/** Shows a civilization on the globe, with its related realms highlighted. */
function openCiv(c: Civilization, options: OpenOptions = {}) {
  detailsHere.hide();
  if (openGroups.size) setOpenGroups([]);
  showPin(null);
  if (!civs) return;
  const list = civs;
  leaveTravel();
  const switching = active !== c || !expanded || !!country || home;
  leaveHome();
  country = null;
  showOutline(null);
  active = c;
  expanded = true;
  landingEl.hidden = true;

  if (switching) {
    track("open", { subject: c.id, detail: "civ", via: options.push ? "click" : "link" });
    highlighted = list.family(c);
    showMasthead();
    showHighlight();

    // Realms Wikidata records as this one's predecessors and successors join the highlight.
    if (c.wikidata) {
      realmFacts(c.wikidata, c.picture).then((facts) => {
        if (active !== c || !expanded || !facts) return;
        const sub = `${formatRange(...civYears(c))} · ${civEraText(c)}`;
        $("civ-sub").textContent = facts.figures.length ? `${sub} · ${facts.figures.join(", ")}` : sub;
        const near = linkedCivs(c, facts);
        const linked = [...near.before, ...near.after].filter((o) => !highlighted.includes(o));
        if (!linked.length) return;
        highlighted = [...highlighted, ...linked];
        showHighlight();
      });
    }

    if (options.flyTo !== undefined) flyToCiv(c, options.flyTo, true);
  }

  const next = Math.min(NOW, Math.max(FIRST_YEAR, options.year ?? c.peakYear));
  if (timeline && switching && (next < timeline.viewFrom || next > timeline.viewTo || options.year === undefined)) {
    timeline.setView(...focusView([c]));
  }
  setYear(next);
  timeline?.setYear(year);
  if (switching && options.flyTo === undefined) flyToRealm(c);
  go(currentRoute(), options.push ?? false);
}

interface ViewOptions {
  year?: number;
  push?: boolean;
  /** Move the camera to the first civilization (default true). */
  fly?: boolean;
  /** The country whose lineage or territory this is. */
  country?: Country;
  countryView?: CountryView;
}

/** Shows exactly these civilizations on the globe, each in its own colour. */
function openView(list: Civilization[], options: ViewOptions = {}) {
  showPin(null);
  const unique = [...new Set(list)];
  if (!unique.length) return;
  if (options.country) {
    if (options.country !== country || options.countryView !== countryView) {
      track("open", { subject: options.country.id, detail: options.countryView ?? "nationality", via: options.push ? "click" : "link" });
    }
  } else {
    for (const c of unique) {
      if (country || !highlighted.includes(c)) track("open", { subject: c.id, detail: "multi", via: options.push ? "click" : "link" });
    }
  }
  leaveTravel();
  leaveHome();
  active = unique[0];
  expanded = false;
  country = options.country ?? null;
  countryView = options.countryView ?? "nationality";
  showOutline(country && countryView === "territory" ? country : null);
  highlighted = unique;
  landingEl.hidden = true;
  showMasthead();
  showHighlight();
  if (options.fly ?? true) flyToAll(unique);

  // Stay on the year asked for if any of the civilizations existed then.
  const wanted = options.year;
  const fits = wanted !== undefined && unique.some((c) => wanted >= c.from && wanted <= c.to);
  timeline?.setView(...focusView(unique));
  setYear(Math.min(NOW, Math.max(FIRST_YEAR, fits ? wanted : active.peakYear)));
  timeline?.setYear(year);
  go(currentRoute(), options.push ?? false);
}

/** Shows the civilizations picked in the list: new ones join, unticked ones leave. */
function applyPicked(list: Civilization[]) {
  if (!list.length) return;
  const fresh = list.filter((c) => !highlighted.includes(c));
  if (!fresh.length) return openView(list, { year, push: true, fly: false });
  // Jump to the first new civilization's heyday unless one of them is already alive this year.
  const alive = fresh.some((c) => year >= c.from && year <= c.to);
  openView(list, { year: alive ? year : fresh[0].peakYear, push: true, fly: false });
  flyToRealm(fresh[0]);
}

/** Points the camera at a place, framing an area of so many km². */
function flyToPlace([lon, lat]: [number, number], area: number) {
  flight++;
  if (cameraStays) return;
  if (map.active) return map.focus(lon, lat, altitudeFor(area), flightMs());
  flyCamera(lon, lat, altitudeFor(area));
}

/** Outlines a country's present border on the globe and map, or clears it. */
let outlineFor: Country | null = null;
function showOutline(k: Country | null) {
  outlineFor = k;
  layer.setOutline(null);
  map.setOutline(null);
  const modern = k && civs?.get(k.civ);
  if (!k || !modern || !data) return;
  const names = new Set(modern.names);
  const last = data.to;
  data
    .load(last, last)
    .then((shapes) => {
      if (outlineFor !== k) return;
      const rings = shapes.filter((p) => p.to >= last && names.has(p.name)).flatMap((p) => p.rings);
      layer.setOutline(rings);
      map.setOutline(rings);
    })
    .catch((error: unknown) => console.error(error));
}

/**
 * Shows a country: as a nationality, every civilization that led to it; as a
 * territory, every civilization whose borders crossed its present land.
 */
function openCountry(k: Country, view: CountryView, options: { year?: number; push?: boolean } = {}) {
  detailsHere.hide();
  if (openGroups.size) setOpenGroups([]);
  if (!civs) return;
  const known = civs;
  const list = countryCivIds(k, view)
    .map((id) => known.get(id))
    .filter((c): c is Civilization => !!c);
  if (!list.length) return;
  // The timeline stays on the year shown when one of the realms stood then;
  // otherwise it goes to the year the most of them stood at once.
  const start = view === "territory" ? k.territoryYear : k.startYear;
  const now = list.some((c) => c.from <= year && c.to >= year) ? year : start;
  openView(list, { year: options.year ?? now, push: options.push, fly: false, country: k, countryView: view });
  // A territory is about the land, so it sits in the middle; a hand-picked
  // lineage centres on the realm it is built around.
  const focus = view === "nationality" && k.blurb ? known.get(k.focus) : undefined;
  if (focus) flyToRealm(focus);
  else flyToPlace(k.centre, k.area);
}

// Home: the globe opens on today's world, every country in its own colour,
// the timeline on the present. The old landing page is the explore page, a
// layer opened from the masthead's buttons or the panel and closed back onto
// the globe.
let home = false;
let homeVisited = false;

/** The country of today whose state this civilization is, if any. */
function countryOf(c: Civilization): Country | undefined {
  return countries.find((k) => k.civ === c.id);
}

// Colours of the realms on the home globe, by main name. They are given out
// as the timeline reaches each realm, and kept, so a country keeps its colour
// while the playhead moves.
let homeColours = new Map<string, string>();
// The same colours by full realm name, as handed to the layers.
let homeRealms = new Map<string, string>();
const homePlaced: { at: [number, number]; from: number; to: number; colour: string }[] = [];
// Decades whose realms have been coloured, so scrubbing does not redo them.
const homeDecades = new Set<number>();
// The colouring of the year the world opened on, which the other years wait for.
let homeColoured: Promise<void> = Promise.resolve();

/** The realm a shape is coloured as on the home globe: its largest group, or itself. */
const realmOf = (p: Polity) => p.groups?.[0] ?? p.partOf ?? p.name;

/** Colours the realms of these shapes that have none yet, neighbours apart where it can. */
function colourRealms(shapes: Polity[]) {
  // Members of a group (the Kingdom of Spain in the Spanish Empire) take the
  // group's colour. A realm's seat is where its own name is written, or a
  // member's for a group without a realm of its name.
  const seats = new Map<string, [number, number]>();
  const named = new Set<string>();
  // A realm's size is its largest snapshot, with its group's members.
  const snapshots = new Map<string, number>();
  const areas = new Map<string, number>();
  const spans = new Map<string, [number, number]>();
  for (const p of shapes) {
    const name = realmOf(p);
    if (p.kind || homeColours.has(name)) continue;
    const key = `${name}|${p.from}`;
    const area = (snapshots.get(key) ?? 0) + p.area;
    snapshots.set(key, area);
    areas.set(name, Math.max(areas.get(name) ?? 0, area));
    const span = spans.get(name);
    spans.set(name, span ? [Math.min(span[0], p.from), Math.max(span[1], p.to)] : [p.from, p.to]);
    if (p.label && !named.has(name) && (p.name === name || !seats.has(name))) {
      seats.set(name, p.label);
      if (p.name === name) named.add(name);
    }
  }
  if (!areas.size) return false;
  const palette = TODAY_COLOURS;
  const distance = ([a, b]: [number, number], [c, d]: [number, number]) =>
    Math.hypot((a - c) * Math.cos((((b + d) / 2) * Math.PI) / 180), b - d);
  // Largest first; each takes the colour its nearest coloured neighbours of
  // the same years use least.
  for (const name of [...areas.keys()].sort((a, b) => areas.get(b)! - areas.get(a)!)) {
    const at = seats.get(name);
    const [from, to] = spans.get(name)!;
    // The build gives every rebuilt realm its colour, the same on every visit.
    const fixed = data?.index.homeColours?.[name];
    let colour = palette[(fixed ?? homeColours.size) % palette.length];
    if (fixed !== undefined) {
      if (at) homePlaced.push({ at, from, to, colour });
    } else if (at) {
      const near = homePlaced
        .filter((x) => x.from <= to && x.to >= from)
        .map((x) => ({ colour: x.colour, d: distance(at, x.at) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 8);
      const score = (c: string) => near.reduce((sum, n, i) => sum + (n.colour === c ? 8 - i : 0), 0);
      colour = palette.reduce((best, c) => (score(c) < score(best) ? c : best), palette[0]);
      homePlaced.push({ at, from, to, colour });
    }
    homeColours.set(name, colour);
  }
  return true;
}

/** Highlights the coloured realms among these shapes. */
function showHomeColours(shapes: Polity[]) {
  for (const p of shapes) {
    // A holder with no land of its own in these years (the Chinese Communists,
    // Egypt under the Ottomans) has its colour from the build, so its hatching
    // stands apart from other holders'.
    for (const holder of p.kind === "hatch" ? [p.by, p.with] : []) {
      const fixed = holder ? data?.index.homeColours?.[holder] : undefined;
      if (holder && fixed !== undefined && !homeColours.has(holder) && !homeRealms.has(holder))
        homeRealms.set(holder, TODAY_COLOURS[fixed % TODAY_COLOURS.length]);
    }
    if (p.kind) continue;
    const colour = homeColours.get(realmOf(p));
    if (colour) homeRealms.set(realmOf(p), colour);
  }
  layer.setHighlight(homeRealms, true);
  map.setHighlight(homeRealms, true);
  render();
}

/**
 * Colours every realm standing in this year, then those around it as the
 * timeline moves (see colourAround), so the past is as coloured as today.
 */
function colourWorld(at: number): Promise<void> {
  if (!data) return Promise.resolve();
  homeColours = new Map();
  homeRealms = new Map();
  homePlaced.length = 0;
  homeDecades.clear();
  return (homeColoured = data
    .load(at, at)
    .then((shapes) => {
      if (!home) return;
      // The realms of this year first.
      colourRealms(shapes.filter((p) => p.from <= at && p.to >= at));
      colourRealms(shapes);
      showHomeColours(shapes);
    })
    .catch((error: unknown) => console.error(error)));
}

/** On the home globe, colours the realms of the decades around this year. */
function colourAround(at: number) {
  if (!data || !home) return;
  const decade = Math.floor(at / 10);
  if (homeDecades.has(decade)) return;
  // Until the reader reaches for the timeline, the year shown is enough.
  if (changesYears) homeDecades.add(decade);
  const borders = data;
  const run = homeColoured;
  const years: [number, number] = changesYears ? [decade * 10 - 10, decade * 10 + 19] : [at, at];
  run
    .then(() => borders.load(Math.max(borders.from, years[0]), Math.min(borders.to, years[1])))
    .then((shapes) => {
      // Skipped if the home globe was left, or opened again, meanwhile.
      if (home && run === homeColoured && colourRealms(shapes)) showHomeColours(shapes);
    })
    .catch((error: unknown) => {
      homeDecades.delete(decade);
      console.error(error);
    });
}

/** Shows the world with no country chosen, staying in the year shown; `fly` pulls out to see it all. */
function leaveForWorld(fly: boolean) {
  // The world shows every group closed again (French Indochina as one).
  if (openGroups.size) setOpenGroups([]);
  go({ year: Math.round(year) === latestYear() ? undefined : year }, true);
  showHome({ year, fly });
}

/**
 * The world with every country in its own colour and none chosen: in today's
 * year, or in `year` when one is given, as when leaving a country shown.
 * `fly: false` leaves the camera where it is.
 */
function showHome(options: { year?: number; fly?: boolean } = {}) {
  const fly = options.fly ?? true;
  detailsHere.hide();
  showPin(null);
  leaveTravel();
  if (playing && options.year === undefined) setPlaying(false);
  info.hidden = true;
  sources.hidden = true;
  closeEvent();
  hideTooltip();
  landingEl.hidden = true;
  home = true;
  layer.labelAll = map.labelAll = false;
  document.body.classList.add("home");
  active = undefined;
  country = null;
  highlighted = [];
  expanded = true;
  showOutline(null);
  const now = latestYear();
  renderEvents([]);
  timeline?.setFeatured([], t("lanes.today"));
  // Staying in a year keeps the timeline as it was.
  if (options.year === undefined) timeline?.setView(now - 400, NOW + 20);
  // Each realm's colour comes from the build, the same whichever year opens first.
  const coloured = colourWorld(options.year ?? now);
  setYear(options.year ?? now);
  timeline?.setYear(year);
  $("civ-title").textContent = t("page.title");
  $("civ-sub").textContent = t("landing.lede");
  overview.render({
    kind: "home",
    actions: [
      { label: t("travel.title"), text: t("home.modes.travel"), run: () => openExplore("travel") },
      { label: t("landing.civilizations"), text: t("home.modes.civilizations"), run: () => openExplore("civs") },
      { label: t("landing.countries"), text: t("home.modes.countries"), run: () => openExplore("countries") },
      { label: t("landing.nations"), text: t("home.modes.nations"), run: () => openExplore("nations") },
    ],
    report: () => feedback.open({ kind: "app" }),
  });
  document.title = t("page.home");
  // The first time, the globe turns to the visitor's part of the world once
  // the borders are in; coming back from a view, it pulls out to see the
  // whole world again.
  if (!fly) {
    // The camera stays where it is.
  } else if (!homeVisited && openingPlace && !map.active) {
    const place = openingPlace;
    void Promise.all([coloured, opened]).then(() => {
      // Wait until today's shapes are drawn, so the turn runs smoothly.
      const ready = () => {
        if (!home || !landingEl.hidden) return;
        if (drawing) requestAnimationFrame(ready);
        else spinTo(place);
      };
      requestAnimationFrame(ready);
    });
  } else if (homeVisited && !map.active) {
    const { lon, lat } = globeCentre();
    widget.camera.flyTo({
      destination: Cartesian3.fromDegrees(lon, lat, narrow ? 22_000_000 : 14_500_000),
      orientation: orientation(),
      duration: lessMotion() ? 0 : 1.2,
    });
  }
  homeVisited = true;
}

function leaveHome() {
  if (!home) return;
  home = false;
  layer.labelAll = map.labelAll = true;
  document.body.classList.remove("home");
}

type ExploreSection = "search" | "civs" | "countries" | "nations" | "travel";

const EXPLORE_TITLES: Record<Exclude<ExploreSection, "travel">, MessageKey> = {
  search: "search.title",
  civs: "landing.civilizations",
  countries: "landing.countries",
  nations: "landing.nations",
};

/**
 * Opens one list (civilizations, countries or nations) in a popup over the
 * globe, with its search, sort and filters; the history travel starts at once.
 */
function openExplore(section: ExploreSection) {
  track("list", { subject: section });
  if (section === "travel") {
    go({ travel: true }, true);
    return startTravel();
  }
  if (playing) setPlaying(false);
  hideTooltip();
  for (const part of landingEl.querySelectorAll<HTMLElement>(".explore-section")) {
    part.hidden = part.dataset.section !== section;
  }
  $("landing-title").textContent = t(EXPLORE_TITLES[section]);
  landingEl.dataset.section = section;
  landingEl.hidden = false;
  landing?.show();
  landingEl.querySelector(".landing-scroll")!.scrollTop = 0;
  // Ready to type a name, except on phones, where the keyboard would cover the
  // list; the search pop-up is for typing, so it takes the keyboard there too.
  const search = landingEl.querySelector<HTMLInputElement>(`.explore-section[data-section="${section}"] input[type="search"]`);
  if (search && (section === "search" || !compactQuery.matches)) search.focus({ preventScroll: true });
  else landingEl.querySelector<HTMLElement>(".landing-dialog")!.focus({ preventScroll: true });
}

function closeExplore() {
  if (landingEl.hidden) return;
  if (landing) landing.setMulti(false);
  landingEl.hidden = true;
}

$("landing-close").addEventListener("click", closeExplore);
// A click on the dimmed globe around the popup closes it.
landingEl.addEventListener("click", (e) => {
  if (e.target === landingEl) closeExplore();
});
// On phones the timeline starts as a slim bar (the year, play and the ruler);
// its tab unfolds the realms and events, and the speed joins the ⋯ menu.
const UNFOLDED_KEY = "terra-tempora:timeline-unfolded";
const timelineFold = $<HTMLButtonElement>("timeline-fold");
function setFolded(folded: boolean) {
  footer.classList.toggle("folded", folded);
  timelineFold.setAttribute("aria-expanded", String(!folded));
  timelineFold.setAttribute("aria-label", t(folded ? "timeline.unfold" : "timeline.fold"));
}
setFolded(!stored(UNFOLDED_KEY));
timelineFold.addEventListener("click", () => {
  // A drag on the tab resized the timeline; only a tap folds it.
  if (timelineFold.dataset.dragged !== undefined) return;
  const folded = !footer.classList.contains("folded");
  setFolded(folded);
  store(UNFOLDED_KEY, folded ? null : "1");
});
const speedLabel = speedSelect.closest("label")!;
const placeSpeed = () => {
  if (compactQuery.matches) $("timeline-views").append(speedLabel);
  else $("play").after(speedLabel);
};
compactQuery.addEventListener("change", placeSpeed);
placeSpeed();

// On phones the timeline's view buttons wait behind ⋯, in a small menu above it.
const timelineMore = $<HTMLButtonElement>("timeline-more");
function setTimelineMore(open: boolean) {
  footer.classList.toggle("more-open", open);
  timelineMore.setAttribute("aria-expanded", String(open));
}
timelineMore.addEventListener("click", () => setTimelineMore(!footer.classList.contains("more-open")));
document.addEventListener("click", (e) => {
  const target = e.target as Element;
  if (target.closest("#timeline-more, .zoom-chip")) return;
  if (!target.closest(".views") || target.closest("button")) setTimelineMore(false);
});

// The menu by the title: the explore page's sections and the history travel.
const exploreToggle = $<HTMLButtonElement>("explore-toggle");
const exploreList = $("explore-list");
function setMenu(open: boolean) {
  exploreList.hidden = !open;
  exploreToggle.setAttribute("aria-expanded", String(open));
}
exploreToggle.addEventListener("click", () => setMenu(exploreToggle.getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", (e) => {
  if (!exploreList.hidden && !(e.target as Element).closest(".explore-menu")) setMenu(false);
});
exploreList.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  setMenu(false);
  exploreToggle.focus();
});
// The search: in the toolbar on wide screens, by the menu on phones.
for (const id of ["search-button", "search-open"]) {
  $(id).addEventListener("click", () => {
    setMenu(false);
    openExplore("search");
  });
}
// The timeline's "Find an event": the search, listing the events.
// Filtered on the realms on show and the period of the year shown, as
// named under it (e.g. Antiquity).
$("find-event").addEventListener("click", () => {
  const { from, to } = eraAt(year);
  const realms = home ? [] : highlighted;
  openExplore("search");
  landing?.search.showEvents({
    name: country?.name ?? $("civ-title").textContent ?? undefined,
    civs: realms.map((c) => c.id),
    from: Math.max(FIRST_YEAR, from),
    to: Math.min(NOW, to),
  });
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-explore]")) {
  button.addEventListener("click", () => {
    setMenu(false);
    openExplore(button.dataset.explore as ExploreSection);
  });
}
// On phones the sources, Support and the About pop-up are in the menu, not the toolbar.
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-menu]")) {
  button.addEventListener("click", () => {
    setMenu(false);
    if (button.dataset.menu === "about") $("about-button").click();
    else if (button.dataset.menu === "tour") tour.start();
    else if (button.dataset.menu === "support") support.open();
    else if (sources.hidden) $("sources-button").click();
    else panel.setOpen(true);
  });
}

// The guided tour, offered by the loading screen on the first visit, then from
// the "Open tour" button (in the menu on phones).
const tour = new Tour({
  prepare: () => {
    setMenu(false);
    setViewTools(false);
    setTimelineMore(false);
    aboutEl.hidden = true;
    // On phones the text panel is a popup that would hide the page.
    if (compactQuery.matches) panel.setOpen(false, false);
  },
});
// On computers every pop-up moves by its header, to see the map behind it.
for (const panel of document.querySelectorAll<HTMLElement>(".picker-panel")) {
  makeDraggable(panel, panel.querySelector(".picker-head")!, panel.closest<HTMLElement>(".picker")!);
}
makeDraggable(landingEl.querySelector(".landing-dialog")!, landingEl.querySelector(".dialog-bar")!, landingEl);
void opened.then((tourAsked) => {
  $("tour-button").hidden = false;
  if (tourAsked) tour.start();
});
new MutationObserver(() => {
  // Once the panel is open, "More details" has done its work.
  if (panel.isOpen) detailsHere.hide();
}).observe($("panel"), { attributes: true, attributeFilter: ["hidden"] });
$("tour-button").addEventListener("click", () => tour.start());

// The history travel: time plays on its own through the turning points of
// world history, the globe turning to each as it comes.
let travel: Travel | undefined;
let travelEvents: TravelEvent[] = [];
let travelBadges = new Map<TravelEvent, number>();
const travelLayer = $("travel-layer");
let travelRealms = "";
let travelRealmsAt = 0;

function startTravel(at?: number) {
  if (!travelEvents.length || !timeline) return;
  if (playing) setPlaying(false);
  detailsHere.hide();
  leaveHome();
  const line = timeline;
  if (!travel) {
    travel = new Travel(
      travelEvents,
      {
        scene,
        end: NOW,
        setYear: (y) => {
          setYear(y);
          line.setYear(year);
        },
        baseSpeed: () => Number(speedSelect.value),
        showBadges: (opacity) => {
          travelBadges = opacity;
          eventLayer.update(year, (e) => opacity.get(e as TravelEvent) ?? 0);
          scene.requestRender();
        },
        showRealms: (events) => showTravelRealms(events),
        onPlaying: showPlaying,
        orientation,
        centre: () => {
          const { lon, lat } = globeCentre();
          return [lon, lat];
        },
        latOffset: narrow ? 8 : 0,
        narrow: compactQuery.matches,
        report: (e) => feedback.open({ kind: "turning-point", id: e.id, name: e.title, year: e.year, lonLat: e.lonLat }),
      },
      travelLayer,
    );
  }
  info.hidden = true;
  sources.hidden = true;
  closeEvent();
  hideTooltip();
  showOutline(null);
  if (map.active) setMapMode(false);
  landingEl.hidden = true;
  document.body.classList.add("traveling");
  active = undefined;
  country = null;
  highlighted = [];
  travelRealms = "";
  layer.setHighlight(new Map());
  map.setHighlight(new Map());
  $("civ-title").textContent = t("travel.title");
  $("civ-sub").textContent = t("travel.sub", { count: travelEvents.length });
  overview.render({ kind: "travel", sub: $("civ-sub").textContent });
  document.title = t("page.titleOf", { name: t("travel.title") });
  line.setFeatured([], "");
  line.setView(FIRST_YEAR, NOW);
  shownEvents = travelEvents;
  eventLayer.set(travelEvents);
  line.setMarks(
    travelEvents.map((e) => ({
      id: e.id,
      year: e.year,
      icon: badgeSvg(e.kind, 14),
      label: e.title,
      detail: `${kindLabel(e.kind)} · ${travelWhen(e)}`,
    })),
  );
  // Cruise at 50 years a second; the travel slows down by itself where history crowds.
  speedSelect.value = "50";
  // Pull back so whole regions show around each turning point.
  const { lon, lat } = globeCentre();
  widget.camera.setView({
    destination: Cartesian3.fromDegrees(lon, lat, narrow ? 18_000_000 : 13_000_000),
    orientation: orientation(),
  });
  go({ travel: true }, false);
  travel.start(at);
  // Opened from a link, time waits for the loading screen to lift.
  if (!lifted) {
    travel.setPlaying(false);
    void opened.then(() => travel?.active && travel.setPlaying(true));
  }
}

function leaveTravel() {
  if (!travel?.active) return;
  travel.stop();
  document.body.classList.remove("traveling");
  shownEvents = [];
  eventLayer.set([]);
  timeline?.setMarks([]);
}

/** Lights up the realms each turning point on screen happened in, newest in the accent colour. */
function showTravelRealms(events: TravelEvent[]) {
  const now = performance.now();
  if (now - travelRealmsAt < 300 && events.length) return;
  travelRealmsAt = now;
  const names = [...new Set(events.map((e) => layer.realmAt(e.lonLat[0], e.lonLat[1], year)).filter((n): n is string => !!n))];
  const key = names.join("|");
  if (key === travelRealms) return;
  travelRealms = key;
  // Keyed by realm name; no realm here has a set colour.
  const realms = names.map((name) => ({ id: name, name }));
  const byRealm = names.length ? highlightColors(realms[0], realms.slice(1)) : new Map<string, string>();
  layer.setHighlight(byRealm);
  map.setHighlight(byRealm);
  render();
}

function route() {
  if (!civs) return;
  const list = civs;
  const r = readHash();
  if (r.travel) return startTravel(r.year);
  const k = r.country ? countries.find((c) => c.id === r.country) : undefined;
  const found = (r.civs ?? []).map((id) => list.get(id)).filter((c): c is Civilization => !!c);
  if (k) openCountry(k, r.view ?? "nationality", { year: r.year });
  else if (!found.length) showHome({ year: r.year });
  else if (!r.multi) openCiv(found[0], { year: r.year });
  else openView(found, { year: r.year });
  // A report's link: the spot the visitor pointed at, pinned and in view.
  if (r.pin) {
    if (home && r.year !== undefined) {
      setYear(r.year);
      timeline?.setYear(year);
    }
    showPin(r.pin);
    writeHash();
    // Close enough to see the spot among its neighbours.
    flyToPlace(r.pin, 300_000);
  }
}

/** Marks the reported spot on the globe and the map, or clears it. */
function showPin(lonLat: [number, number] | null) {
  pinned = lonLat;
  pinLayer.set(lonLat);
  map.setPin(lonLat);
}

// The breadcrumb at the top left: World › the country or realm shown › the
// territory opened inside a group (World › French Indochina › French
// Cambodia). World leaves for the world with none chosen; the camera stays
// where it is (Edgar, 2026-11-21). On phones only the step back is shown.
const crumbList = $("crumbs").querySelector("ol")!;
/** The group member whose details are shown, as the breadcrumb's last step. */
let crumbMember: { name: string; realm: string; group: string } | null = null;
function crumb(text: string, onClick?: () => void, track?: string): HTMLLIElement {
  const li = document.createElement("li");
  if (onClick) {
    const a = el("a", "crumb", text) as HTMLAnchorElement;
    a.href = "#";
    if (track) a.dataset.track = track;
    a.addEventListener("click", (e) => {
      e.preventDefault();
      onClick();
    });
    li.append(a);
  } else {
    const span = el("span", "crumb", text);
    span.setAttribute("aria-current", "page");
    li.append(span);
  }
  return li;
}
/** The group territory whose details are open, if any. */
function openedMember() {
  return crumbMember && !info.hidden && openGroups.has(crumbMember.group) ? crumbMember : null;
}
function renderCrumbs() {
  const world = crumbList.firstElementChild!;
  const steps: HTMLLIElement[] = [];
  const title = $("civ-title").textContent ?? "";
  const member = openedMember();
  if (member) {
    steps.push(
      crumb(title, () => {
        info.hidden = true;
        renderCrumbs();
      }, "crumb-group"),
      crumb(member.name),
    );
  } else steps.push(crumb(title));
  if (!home) focusMember(member?.realm ?? null);
  crumbList.replaceChildren(world, ...steps);
  // The step back, which phones show alone.
  const parent = crumbList.children[crumbList.children.length - 2];
  for (const li of crumbList.children) li.classList.toggle("crumb-parent", li === parent);
}
new MutationObserver(renderCrumbs).observe($("civ-title"), { childList: true, characterData: true, subtree: true });
new MutationObserver(renderCrumbs).observe(info, { attributes: true, attributeFilter: ["hidden"] });
$("back").addEventListener("click", (e) => {
  e.preventDefault();
  leaveForWorld(false);
});
renderCrumbs();
// On phones the breadcrumb shares its row with the toolbar, whose width it needs.
const toolbarEl = document.querySelector<HTMLElement>(".toolbar");
if (toolbarEl) {
  new ResizeObserver(() => document.documentElement.style.setProperty("--toolbar-width", `${toolbarEl.offsetWidth}px`)).observe(toolbarEl);
}
window.addEventListener("popstate", route);

// Usage counts (src/analytics.ts): the controls pressed, the links followed
// out, and the time spent on each century.
document.addEventListener(
  "click",
  (e) => {
    const target = (e.target as Element).closest<HTMLElement>("[data-track], button[id], a[href]");
    if (!target) return;
    if (target instanceof HTMLAnchorElement && !target.id && !target.dataset.track) {
      if (target.hostname && target.hostname !== location.hostname) track("link", { subject: target.hostname.replace(/^www\./, "") });
      return;
    }
    track("feature", { subject: target.dataset.track ?? target.id });
  },
  true,
);
document.addEventListener(
  "change",
  (e) => {
    const target = e.target as HTMLElement;
    if (!(target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "checkbox"))) return;
    const name = target.dataset.track ?? target.id;
    if (!name) return;
    const value = target instanceof HTMLSelectElement ? target.value : target.checked ? "on" : "off";
    track("feature", { subject: name, detail: value });
  },
  true,
);
watchTime(
  () => year,
  () => (!civs ? "" : travel?.active ? "travel" : home ? "home" : "view"),
  () => playing || !!travel?.running,
);
{
  const first = readHash();
  track("visit", { subject: first.travel ? "travel" : first.country ? first.view : first.civs?.length ? "civ" : "home" });
}
window.addEventListener("hashchange", route);

showYear();

// Load the civilizations and the border index, then start.
Promise.all([
  Civilizations.load(base),
  // The names of the realms in the reader's language come with the borders.
  bordersOpened.then(async (borders) => (await borders.loadNames(lang), borders)),
  // The countries are a bonus; the page works without them.
  loadCountries(base)
    .then((list) => {
      for (const k of list) englishCountry.set(k.id, k.name);
      return withText(base, "countries.json", list);
    })
    .catch((error: unknown) => (console.error(error), [] as Country[])),
  loadTravel(base).catch((error: unknown) => (console.error(error), [] as TravelEvent[])),
  // Documentaries are a bonus too.
  Documentaries.load(base).catch((error: unknown) => (console.error(error), null)),
])
  .then(([list, borders, loaded, turningPoints, docs]) => {
    documentaries = overview.documentaries = docs;
    travelEvents = turningPoints;
    civs = list;
    // On today's map, countries go by their everyday names.
    layer.nameOf = map.nameOf = (realm) => {
      const civ = home ? list.ofRealm(realm) : undefined;
      return (civ && civ.names[0] === realm && countryOf(civ)?.name) || placeName(realm);
    };
    countries = loaded;
    data = borders;
    // Every downloaded window goes on the globe and the map, whichever part of
    // the page asked for it, so a download started elsewhere is never missed.
    borders.onShapes = (shapes) => {
      layer.add(shapes);
      map.add(shapes);
      render();
      window.terraTemporaLoading?.reach("borders");
    };
    borders.onFailure = updateHint;
    window.terraTemporaLoading?.reach("lists");
    statusEl.textContent = "";
    landing = new Landing(
      landingEl,
      list.list,
      (picked) => (picked.length === 1 ? openCiv(picked[0], { push: true }) : openView(picked, { push: true })),
      countries,
      (k, view) => openCountry(k, view, { push: true }),
      () => Civilizations.outlines(base),
      findableEvents,
      openFound,
      (query) =>
        feedback.open(
          { kind: "missing-event", name: query || undefined },
          { type: "missing", message: t("feedback.missingEvent", { name: query }) },
        ),
    );
    const picker = new Picker($("picker"), list.list, applyPicked);
    $("add-civs").addEventListener("click", () => picker.open(new Set(highlighted)));
    timeline = new Timeline({
      track: $("track"),
      min: FIRST_YEAR,
      max: NOW,
      year,
      view: [year - 200, year + 200],
      featured: [],
      featuredLabel: "",
      colorOf: (name) => colors.get(name) ?? "#9aa1a9",
      onMark: (id) => {
        const e = shownEvents.find((x) => x.id === id);
        if (!e) return;
        if (travel?.active) {
          tooltip.hidden = true;
          return travel.seekTo(e as TravelEvent);
        }
        if (playing) setPlaying(false);
        tooltip.hidden = true;
        setYearEverywhere(e.year);
        flyToPoint(e.lonLat);
        openEvent(e);
      },
      onLink: (id) => {
        if (playing) setPlaying(false);
        hideTooltip();
        const c = list.get(id);
        if (c) openCiv(c, { push: true });
      },
      onLane: (name) => {
        if (playing) setPlaying(false);
        const c = highlighted.find((h) => laneName(h) === name);
        if (c) focusCiv(c);
      },
      onYear: (next, settled) => {
        if (travel?.active) {
          travel.setPlaying(false, "timeline");
          return travel.seek(next);
        }
        if (playing) setPlaying(false);
        expectYears();
        setYear(next);
        if (settled) writeHash();
      },
    });
    const line = timeline;
    attachTimelineGrip($("timeline-grip"), footer, $("track"), line, {
      el: timelineFold,
      canDrag: () => !footer.classList.contains("folded"),
    });
    attachTimelineEdges($("timeline-left"), $("timeline-right"));
    $("view-focus").addEventListener("click", () => {
      if (!active) return;
      const list = chosen();
      line.setView(...focusView(list));
      if (!list.some((c) => year >= c.from && year <= c.to)) setYearEverywhere(list[0].peakYear);
    });
    $("view-all").addEventListener("click", () => line.setView(FIRST_YEAR, NOW));

    $("zoom-in").addEventListener("click", () => line.zoom(0.5));
    $("zoom-out").addEventListener("click", () => line.zoom(2));
    attachYearStep(yearPrevEl, -1, (delta) => line.step(delta));
    attachYearStep(yearNextEl, 1, (delta) => line.step(delta));
    document.addEventListener("keydown", (e) => yearKey(e, (delta) => line.step(delta)));
    if (stored(MAP_KEY) === "map") setMapMode(true, false);
    route();
    void liftLoading();
  })
  .catch((error: unknown) => {
    setDrawn();
    // The page says what went wrong, rather than a welcome.
    window.terraTemporaLoading?.close();
    statusEl.textContent = t("status.failed");
    console.error(error);
  });

/**
 * Lifts the loading screen once the year shown is fully drawn: its borders,
 * their shapes and the ground under them. Should the last two take too long
 * after the borders are in, the page shows as far as it got.
 */
async function liftLoading() {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  // The year's borders are here, or there are none to wait for: before the
  // first ones, or when their download failed (then nothing is asked for).
  const settled = () => {
    if (!data || year < data.from) return true;
    const years: [number, number] = [Math.min(data.to, Math.floor(year)), Math.min(data.to, Math.ceil(year))];
    return data.hasArrived(...years) || !data.hasYears(...years);
  };
  // Behind the loading screen nothing holds the drawing back: the graphics chip
  // would be left with a pile of frames to catch up on, and the page would
  // freeze as the screen lifts. Reading a pixel waits for each frame to be done.
  const gl = scene.canvas.getContext("webgl2") ?? scene.canvas.getContext("webgl");
  const pixel = new Uint8Array(4);
  const stopWaiting = scene.postRender.addEventListener(() => gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel));
  while (!settled()) await frame();
  const latest = performance.now() + 10_000;
  const settle = async () => {
    // A few frames in a row, as the ground under a new view is asked for while it draws.
    for (let steady = 0; steady < 3 && performance.now() < latest; ) {
      scene.requestRender();
      await frame();
      steady = map.active || (!drawing && scene.globe.tilesLoaded) ? steady + 1 : 0;
    }
  };
  await settle();
  // The globe opens by turning from the far side of the world to the visitor's
  // (showHome): the ground there is made ready too, so the turn shows it whole.
  const place = location.hash || map.active ? null : openingPlace;
  if (place) {
    spinView(...place);
    await settle();
    spinView(place[0] - 180, place[1]);
    await settle();
  }
  setDrawn();
  showSky();
  void opened.then(stopWaiting);
}

// A hook for automated checks.
(window as unknown as { terraTempora: unknown }).terraTempora = {
  setYear: (y: number) => {
    setYear(y);
    timeline?.setYear(year);
  },
  get timeline() {
    return timeline;
  },
  get landing() {
    return landing;
  },
  get travel() {
    return travel;
  },
  open: (id: string) => {
    const c = civs?.get(id);
    if (c) openCiv(c, { push: true });
  },
  scene,
};
