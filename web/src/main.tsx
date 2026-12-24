import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { App } from "./app/App"
import "./global.css"

async function boot() {
  // The mock API exists only with VITE_MOCK=1; without it the condition is
  // false at build time and the import is dropped.
  if (import.meta.env.VITE_MOCK === "1") {
    await import("@/data/mock")
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

void boot()
