import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "@/app";
import { BASE } from "@/lib/api";
import { showScrollbarsWhileScrolling } from "@/lib/scrollbars";
import { startTheme } from "@/lib/theme";
import "./index.css";

startTheme();
showScrollbarsWhileScrolling();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter basename={BASE || "/"}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
