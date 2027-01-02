// The loading screen: a see-through cover over the page from its first moment
// until the part of the globe in view has its borders, so nobody uses a page
// that is not ready. Meanwhile it has something to read: a welcome on the first
// visit, the latest changes on the next ones.
//
// Like public/unsupported.js, it is plain old JavaScript that runs before the
// app's code arrives, which on a slow phone takes longest. The build adds its
// words, taken from src/locales and src/changelog.json, and serves it as
// /loading.js (scripts/loading-screen.ts).
//
// The app says how far it is (src/main.ts): terraTemporaLoading.reach("code"),
// then "lists", "borders", and done(). Between two of these the browser doesn't
// say how much has come, so the bar keeps moving, ever slower, towards the next.
(function () {
  "use strict";
  var root = document.documentElement;
  if (root.hasAttribute("data-unsupported")) return;

  var WORDS = __LOADING_WORDS__;
  /** The last version this browser was shown. None means a first visit. */
  var SEEN_KEY = "terra-tempora:version-seen";
  /** Set when the visitor asked not to be shown the changes again. */
  var OFF_KEY = "terra-tempora:whats-new-off";
  // How far along the bar each step is, about as much as is downloaded by then.
  var STEPS = { start: 0, code: 60, lists: 70, borders: 85, done: 100 };
  var ORDER = ["start", "code", "lists", "borders", "done"];

  function stored(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }
  function store(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) {}
  }
  /** Whether version a ("1.9.0") is newer than b. */
  function newer(a, b) {
    var x = a.split(".");
    var y = b.split(".");
    for (var i = 0; i < 3; i++) {
      if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]);
    }
    return false;
  }

  var code = window.terraTemporaLanguage ? window.terraTemporaLanguage() : "en";
  var text = WORDS.text[code] || WORDS.text.en;
  var seen = stored(SEEN_KEY);
  var first = seen === null;
  var unseen = first
    ? []
    : text.releases.filter(function (r) {
        return newer(r.version, seen);
      });
  var changes = first || stored(OFF_KEY) ? [] : unseen.length ? unseen : text.releases.slice(0, 1);
  // A welcome or new changes stay until the visitor moves on, however fast the
  // globe comes; changes already seen leave with the loading. The history
  // travel starts at once, as its link promises.
  var stays = (first || (changes.length > 0 && unseen.length > 0)) && !/^#travel/.test(location.hash);

  function add(parent, tag, className, content) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    parent.appendChild(node);
    return node;
  }
  var screen = document.createElement("div");
  screen.className = "loading-screen";
  screen.setAttribute("lang", code);
  screen.setAttribute("role", "dialog");
  screen.setAttribute("aria-label", "Terra Tempora");
  var head = add(screen, "div", "loading-head");
  if (first) add(head, "p", "loading-eyebrow", text.welcome);
  add(head, "p", "loading-title", "Terra Tempora");
  if (first || changes.length) {
    var message = add(head, "div", "loading-message");
    // Long texts scroll, with the keyboard too.
    message.tabIndex = 0;
    if (first) add(message, "p", "", text.about);
    else {
      add(message, "h2", "", text.news);
      if (unseen.length) add(message, "p", "loading-since", text.since);
      changes.forEach(function (r) {
        var title = add(message, "h3", "", r.title + " ");
        add(title, "span", "", r.date);
        var list = add(message, "ul");
        r.changes.forEach(function (change) {
          add(list, "li", "", change);
        });
      });
      var all = add(add(message, "p", "loading-all"), "a", "", text.all);
      all.href = "versions.html";
      all.target = "_blank";
      all.rel = "noopener";
    }
  }
  var foot = add(screen, "div", "loading-foot");
  var status = add(foot, "p", "loading-text", text.loading);
  status.setAttribute("role", "status");
  var bar = add(foot, "div", "loading-bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", text.loading);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  var fill = add(bar, "div", "loading-fill");
  add(foot, "p", "loading-wait", text.wait);
  root.setAttribute("data-loading", "");
  document.body.appendChild(screen);

  // The page's keyboard shortcuts wait too, such as the arrows that change the year.
  function hold(event) {
    if (!screen.contains(event.target)) event.stopPropagation();
  }
  window.addEventListener("keydown", hold, true);
  screen.addEventListener("keydown", function (event) {
    event.stopPropagation();
  });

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

  /** The page behind is filled in: it shows through, but can't be used yet. */
  function showPage() {
    if (closed) return;
    page = Array.prototype.filter.call(document.body.children, function (part) {
      return part !== screen && !part.inert;
    });
    page.forEach(function (part) {
      part.inert = true;
    });
    root.setAttribute("data-loading", "page");
  }

  function button(className, content, onClick) {
    var node = add(foot, "button", className, content);
    node.type = "button";
    node.onclick = onClick;
    return node;
  }

  var ready = false; // nothing left to wait for, or given up
  var closed = false;
  var page = []; // the parts of the page behind, once it is filled in
  var tour = false; // the visitor asked to be shown around
  var waiting = [];
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    store(SEEN_KEY, WORDS.version);
    root.removeAttribute("data-loading");
    page.forEach(function (part) {
      part.inert = false;
    });
    window.removeEventListener("keydown", hold, true);
    screen.className += " loading-over";
    // Gone once it has faded out.
    setTimeout(function () {
      if (screen.parentNode) screen.parentNode.removeChild(screen);
    }, 600);
    waiting.forEach(function (run) {
      run(tour);
    });
  }

  /** The globe is ready: lifts the screen, or asks the visitor to move on. */
  function done(onClosed) {
    if (closed) return onClosed(tour);
    waiting.push(onClosed);
    if (ready) return;
    ready = true;
    reach("done");
    clearInterval(timer);
    if (!stays) return close();
    foot.textContent = "";
    var main;
    if (first) {
      add(foot, "p", "loading-text", text.tourQuestion).setAttribute("role", "status");
      main = button("loading-go", text.tourYes, function () {
        tour = true;
        close();
      });
      button("loading-other", text.tourNo, close);
    } else {
      main = button("loading-go", text.ok, close);
      var label = add(foot, "label", "loading-off");
      var off = add(label, "input");
      off.type = "checkbox";
      off.onchange = function () {
        store(OFF_KEY, off.checked ? "1" : null);
      };
      add(label, "span", "", text.off);
    }
    main.focus({ preventScroll: true });
    screen.addEventListener("keydown", function (event) {
      if (event.key === "Escape") close();
    });
  }

  // The app's code, or a part of it, never came: say so rather than wait for good.
  function failed() {
    if (ready || closed) return;
    ready = true;
    clearInterval(timer);
    foot.textContent = "";
    add(foot, "p", "loading-text", text.failed).setAttribute("role", "alert");
    button("loading-go", text.retry, function () {
      location.reload();
    });
  }
  window.addEventListener(
    "error",
    function (event) {
      if (event.target && event.target.tagName === "SCRIPT") failed();
      // Anything else that breaks while loading: show the page as far as it got.
      else if (event.error && !ready) close();
    },
    true
  );

  window.terraTemporaLoading = { reach: reach, showPage: showPage, done: done, close: close };
})();
