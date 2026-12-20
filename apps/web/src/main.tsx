import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { showScrollbarsWhileScrolling } from "./lib/scrollbars";
import { restoreTheme } from "./lib/theme";
import "./index.css";

restoreTheme();
showScrollbarsWhileScrolling();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
