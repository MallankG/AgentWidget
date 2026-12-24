import "@agentwidget/pets/pets.css";
import "./styles/base.css";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { connectBridge } from "./bridge/index.ts";
import { createStore } from "./logic/store.ts";
import { StoreProvider } from "./ui/context.tsx";

export async function mount(page: ReactNode): Promise<void> {
  const store = createStore(await connectBridge());
  createRoot(document.getElementById("root")!).render(<StoreProvider store={store}>{page}</StoreProvider>);
}
