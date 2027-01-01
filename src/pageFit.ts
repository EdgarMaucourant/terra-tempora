// Fits the page around the globe: the title on phones, the slim timeline and
// its menu, and the sizes of the bars that the cards and side tabs stand against.
import { byId as $ } from "./dom";
import { t } from "./i18n";
import { compactQuery } from "./layout";
import { store, stored } from "./storage";

const UNFOLDED_KEY = "terra-tempora:timeline-unfolded";
const TITLE_SIZES = [26, 24, 22, 20, 18, 16];

/** Keeps the title, the side tabs and the breadcrumb clear of their neighbours. */
export function fitTopBars() {
  // On phones the title stays on one line, smaller when it is long.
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

  // On phones the breadcrumb shares its row with the toolbar, whose width it needs.
  const toolbarEl = document.querySelector<HTMLElement>(".toolbar");
  if (toolbarEl) {
    new ResizeObserver(() => document.documentElement.style.setProperty("--toolbar-width", `${toolbarEl.offsetWidth}px`)).observe(toolbarEl);
  }
}

/** The timeline's panel, its fold tab, and `setMore`, which opens or closes its ⋯ menu on phones. */
export function setUpTimelinePanel() {
  const footer = document.querySelector("footer")!;
  const timelineFold = $<HTMLButtonElement>("timeline-fold");

  // Cards on phones sit just above the timeline, whose height changes as lanes fold.
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--timeline-height", `${footer.offsetHeight}px`);
  }).observe(footer);

  // On phones the timeline starts as a slim bar (the year, play and the ruler);
  // its tab unfolds the realms and events, and the speed joins the ⋯ menu.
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
  const speedLabel = $("speed").closest("label")!;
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

  return { footer, fold: timelineFold, setMore: setTimelineMore };
}
