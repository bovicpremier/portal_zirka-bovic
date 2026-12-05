import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { SessionProvider } from "./session";
import { Celebration, ToastProvider } from "./ui";
import { ConnectionBanner, TopProgress } from "./net";
import { Seasonal } from "./season";
import { installTilt } from "./motion3d";
import "./styles.css";

installTilt();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <ToastProvider>
          <TopProgress />
          <ConnectionBanner />
          <Celebration />
          <Seasonal />
          <App />
        </ToastProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>
);
