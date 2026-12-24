import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Settings, Snapshot } from "@agentwidget/protocol";
import type { Bridge } from "./types.ts";

export function createTauriBridge(): Bridge {
  return {
    getSnapshot: () => invoke("get_snapshot"),
    answerRequest: (requestId, answer) => invoke("answer_request", { requestId, answer }),
    markSeen: (sessionId) => invoke("mark_seen", { sessionId }),
    openSession: (sessionId) => invoke("open_session", { sessionId }),
    getSettings: () => invoke("get_settings"),
    updateSettings: (patch) => invoke("update_settings", { patch }),
    detectAgents: () => invoke("detect_agents"),
    previewConnect: (agent) => invoke("preview_connect", { agent }),
    previewDisconnect: (agent) => invoke("preview_disconnect", { agent }),
    connectAgent: (agent, previewHash) => invoke("connect_agent", { agent, previewHash }),
    disconnectAgent: (agent, previewHash) => invoke("disconnect_agent", { agent, previewHash }),
    sendTestRequest: () => invoke("send_test_request"),
    setHitRegions: (regions) => invoke("set_hit_regions", { regions }),
    beginTextInput: () => invoke("begin_text_input"),
    endTextInput: () => invoke("end_text_input"),
    openPanel: (page) => invoke("open_panel", { page }),
    onSnapshot: (listener) => listen<Snapshot>("snapshot", (e) => listener(e.payload)),
    onSettings: (listener) => listen<Settings>("settings", (e) => listener(e.payload)),
    startDragging: () => getCurrentWindow().startDragging(),
  };
}
