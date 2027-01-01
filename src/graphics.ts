import type { CesiumWidget } from "cesium";
import { trackError } from "./analytics";
import { store } from "./storage";

// Phones can take the WebGL context away (the tab goes to the background, the
// browser runs short of graphics memory). Its drawing buffer is then 0 pixels
// wide, Cesium fails to make its frame buffers and stops drawing for good.
// The page reloads instead, keeping its place from the address, as soon as the
// browser gives the context back (or when the page is shown again). A canvas
// laid out 0 pixels wide for a moment just draws again once it has a size; an
// error that keeps coming back still shows Cesium's error box.
// The time of the loss is noted: Chrome may then block WebGL for the site for
// a while, and the page that can't start explains it (public/unsupported.js).

// When the globe last lost its graphics memory (read by public/unsupported.js).
const GRAPHICS_LOST = "terra-tempora:graphics-lost";

/** Brings the globe back after the browser took its graphics away, or after a drawing error. */
export function keepDrawing(widget: CesiumWidget) {
  const scene = widget.scene;
  // The globe started, so an earlier loss of graphics memory is over.
  store(GRAPHICS_LOST, null);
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
}
