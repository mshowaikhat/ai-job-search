import { Art } from "../art/Art.tsx";
import type { ApiError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { navigate } from "../lib/nav.ts";
import { setMode, useLook } from "../lib/theme.ts";
import type { Screen } from "../screens.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import { State } from "../ui/State.tsx";

// Before /setup has run there is nothing to show: one panel says how to run it, and nothing else is on screen. The
// page moves on by itself when setup finishes (the server tells every open page when its files change).
export function SetupNeeded() {
  const { t } = useLang();
  const { mode } = useLook();
  return (
    <main className="solo">
      <Art scene="inbox" />
      <Panel className="solo-panel" aria-labelledby="setup-title">
        <h1 id="setup-title" className="solo-title">
          {t("setup.title")}
        </h1>
        <p className="solo-body">{t("setup.body")}</p>
        <ol className="steps">
          <li>{t("setup.step1")}</li>
          <li>{t("setup.step2")}</li>
        </ol>
        <div className="solo-foot">
          <span>{t("setup.wait")}</span>
          <IconButton icon={mode === "dark" ? "sun" : "moon"} label={t(mode === "dark" ? "mode.toLight" : "mode.toDark")} tip="top" onClick={() => setMode(mode === "dark" ? "light" : "dark")} />
        </div>
      </Panel>
    </main>
  );
}

// The app itself could not load: say which kind of failure, and offer the one thing to do.
export function LoadFailed({ error, retry }: { error: ApiError | null; retry: () => void }) {
  const { t } = useLang();
  const kind = error?.code === "offline" ? "offline" : error?.code === "bad_files" ? "files" : "generic";
  return (
    <main className="solo">
      <Panel className="solo-panel">
        <State tone="error" title={t(`error.${kind}.title`)} body={t(`error.${kind}.body`)}>
          <Button variant="primary" onClick={retry}>
            {t("common.retry")}
          </Button>
        </State>
      </Panel>
    </main>
  );
}

// A screen another change is rebuilding: it sits in the shared frame, with its scenery, and says so plainly.
export function Rebuilding({ screen }: { screen: Screen }) {
  const { t } = useLang();
  return (
    <Frame scene={screen.scene} cols="minmax(0, 720px) minmax(0, 1fr)">
      <Panel className="rebuild">
        <State title={t("rebuild.title")} body={t("rebuild.body")}>
          <Button onClick={() => navigate("/")}>{t("rebuild.inbox")}</Button>
        </State>
      </Panel>
      <OpenSpace />
    </Frame>
  );
}
