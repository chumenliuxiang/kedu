import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./styles/tokens.css";
import "./styles/base.css";
import { initializeTheme } from "./theme";

void initializeTheme();

const isMiniWindow = "__TAURI_INTERNALS__" in window && getCurrentWindow().label === "mini";
const loadView = isMiniWindow
  ? import("./MiniWindow").then(({ MiniWindow }) => MiniWindow)
  : import("./App").then(({ default: App }) => App);

void loadView.then(View => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <View />
    </React.StrictMode>,
  );
});
