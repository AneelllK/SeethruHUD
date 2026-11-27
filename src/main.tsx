import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { windowLabel } from "./lib/tauri";
import "./index.css";

// One bundle, two windows. Each window only downloads its own code (three.js
// is a further dynamic import, loaded by the HUD only while the nebula is on).
const views = {
  main: lazy(() => import("./App")),
  hud: lazy(() => import("./hud/HudApp")),
  // Browser-only preview of the ambient weather layer: ?view=weather&effect=snow
  weather: lazy(() => import("./hud/WeatherPreview")),
};

const View = views[windowLabel as keyof typeof views] ?? views.main;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <View />
    </Suspense>
  </StrictMode>,
);
