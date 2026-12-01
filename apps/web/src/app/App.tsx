import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { BrowserRouter } from "react-router-dom";
import { AppRouter } from "./router";
import { socketClient } from "../transport/socket-client";
import { SetupWizard, type SetupStatus, setupStorePayload } from "../components/setup/SetupWizard";
import { DesktopMenuBridge } from "../components/desktop/DesktopMenuBridge";
import { useAgentStore } from "../stores/agent-store";
import { applyTheme, readTheme } from "../lib/theme";
import { readDesktopUiError, retryDesktopUiState, subscribeDesktopUiError } from "../lib/desktop-ui-state";
import { isEditableTarget } from "../lib/hotkeys";

export function App() {
  const storageError = useSyncExternalStore(subscribeDesktopUiError, readDesktopUiError);
  const needsSetup = useAgentStore((state) => state.needsSetup);
  const [checked, setChecked] = useState(false);
  const [initialSetup, setInitialSetup] = useState<SetupStatus>();

  useLayoutEffect(() => {
    applyTheme(readTheme());
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const pointerFocus = () => root.setAttribute("data-pointer-focus", "");
    const keyboardFocus = (event: KeyboardEvent) => {
      // Typing into a clicked field should keep its resting appearance.
      if (event.key === "Tab" || !isEditableTarget(event.target)) root.removeAttribute("data-pointer-focus");
    };
    document.addEventListener("pointerdown", pointerFocus, true);
    document.addEventListener("keydown", keyboardFocus, true);
    return () => {
      document.removeEventListener("pointerdown", pointerFocus, true);
      document.removeEventListener("keydown", keyboardFocus, true);
      root.removeAttribute("data-pointer-focus");
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    let mounted = true;
    void socketClient.connect();
    void (async () => {
      try {
        const response = await fetch("/api/setup", { credentials: "same-origin", signal: controller.signal });
        if (response.ok) {
          const setup = (await response.json()) as SetupStatus;
          if (mounted) {
            useAgentStore.getState().setSetupState(setupStorePayload(setup));
            if (setup.needsSetup) setInitialSetup(setup);
          }
        }
      } catch {
        // Socket connect will surface connection issues.
      } finally {
        clearTimeout(timeout);
        if (mounted) setChecked(true);
      }
    })();
    return () => {
      mounted = false;
      clearTimeout(timeout);
      controller.abort();
      socketClient.disconnect();
    };
  }, []);

  return (
    <BrowserRouter>
      <DesktopMenuBridge />
      {storageError ? <div role="alert" className="fixed bottom-3 left-3 right-3 z-50 flex max-w-lg items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 text-sm text-danger">{storageError}<button className="btn btn-secondary shrink-0" onClick={retryDesktopUiState}>重试保存</button></div> : null}
      <AppRouter />
      {checked && (initialSetup || needsSetup) ? (
        <SetupWizard
          initialStatus={initialSetup}
          onFinished={(status) => {
            useAgentStore.getState().setSetupState(setupStorePayload(status));
            setInitialSetup(undefined);
            // A reconnect publishes the current snapshot when the socket next opens.
            void socketClient.send("snapshot.request").catch(() => undefined);
          }}
        />
      ) : null}
    </BrowserRouter>
  );
}
