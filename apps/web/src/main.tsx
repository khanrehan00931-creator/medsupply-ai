import React from "react";
import { createRoot } from "react-dom/client";
import { DashboardView } from "./DashboardView.js";
import "./dashboard.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <DashboardView />
  </React.StrictMode>
);