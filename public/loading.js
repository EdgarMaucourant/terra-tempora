// The loading screen: covers the page from its first moment until the globe
// has its borders, its ground and its names, so nobody watches the Earth being
// put together piece by piece. Like unsupported.js, it is plain old JavaScript
// that runs before the app's code arrives, which on a slow phone takes longest.
//
// The app says how far it is (src/main.ts): terraTemporaLoading.reach("code"),
// then "lists", "borders", and done(). Between two of these the browser doesn't
// say how much has come, so the bar keeps moving, ever slower, towards the next.
(function () {
  "use strict";
  var root = document.documentElement;
  if (root.hasAttribute("data-unsupported")) return;

  var TEXT = {
    en: {
      loading: "Loading experience",
      wait: "Please wait…",
      failed: "The site could not load. Check your connection, then try again.",
      reload: "Try again",
    },
    fr: {
      loading: "Chargement de l’expérience",
      wait: "Veuillez patienter…",
      failed: "Le site n’a pas pu se charger. Vérifiez votre connexion, puis réessayez.",
      reload: "Réessayer",
    },
    es: {
      loading: "Cargando la experiencia",
      wait: "Espera, por favor…",
      failed: "No se pudo cargar el sitio. Comprueba tu conexión e inténtalo de nuevo.",
      reload: "Reintentar",
    },
  };
  // How far along the bar each step is, about as much as is downloaded by then.
  var STEPS = { start: 0, code: 60, lists: 70, borders: 85, done: 100 };
  var ORDER = ["start", "code", "lists", "borders", "done"];

  var code = window.terraTemporaLanguage ? window.terraTemporaLanguage() : "en";
  var text = TEXT[code] || TEXT.en;

  function add(parent, tag, className, content) {
    var node = document.createElement(tag);
    node.className = className;
    if (content) node.textContent = content;
    parent.appendChild(node);
    return node;
  }
  var screen = document.createElement("div");
  screen.className = "loading-screen";
  screen.setAttribute("lang", code);
  var box = add(screen, "div", "loading-box");
  add(box, "p", "loading-title", "Terra Tempora");
  var message = add(box, "p", "loading-text", text.loading);
  message.setAttribute("role", "status");
  var bar = add(box, "div", "loading-bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", text.loading);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  var fill = add(bar, "div", "loading-fill");
  var wait = add(box, "p", "loading-wait", text.wait);
  root.setAttribute("data-loading", "");
  document.body.appendChild(screen);

  var step = 0;
  var base = 0; // where the bar stood when this step began
  var since = Date.now();
  var shown = 0;
  function draw() {
    var next = STEPS[ORDER[Math.min(step + 1, ORDER.length - 1)]];
    var seconds = (Date.now() - since) / 1000;
    shown = Math.max(shown, base + ((next - base) * seconds) / (seconds + 5));
    fill.style.transform = "scaleX(" + shown / 100 + ")";
    bar.setAttribute("aria-valuenow", String(Math.round(shown)));
  }
  draw();
  var timer = setInterval(draw, 200);

  function reach(name) {
    var at = ORDER.indexOf(name);
    if (at <= step) return;
    step = at;
    base = shown = Math.max(shown, STEPS[name]);
    since = Date.now();
    draw();
  }

  var over = false;
  function done() {
    if (over) return;
    over = true;
    reach("done");
    clearInterval(timer);
    root.removeAttribute("data-loading");
    screen.className += " loading-over";
    // Gone once it has faded out.
    setTimeout(function () {
      if (screen.parentNode) screen.parentNode.removeChild(screen);
    }, 600);
  }

  // The app's code, or a part of it, never came: say so rather than wait for good.
  function failed() {
    if (over) return;
    over = true;
    clearInterval(timer);
    bar.style.display = "none";
    message.textContent = text.failed;
    box.removeChild(wait);
    var button = add(box, "button", "loading-retry", text.reload);
    button.type = "button";
    button.onclick = function () {
      location.reload();
    };
  }
  window.addEventListener(
    "error",
    function (event) {
      if (event.target && event.target.tagName === "SCRIPT") failed();
      // Anything else that breaks while loading: show the page as far as it got.
      else if (event.error) done();
    },
    true
  );

  window.terraTemporaLoading = { reach: reach, done: done };
})();
