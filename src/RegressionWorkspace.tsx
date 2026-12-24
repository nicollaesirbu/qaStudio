import { useAccess } from "./workspace";
import { useState } from "react";
import { Regression } from "./Regression";
import { MobileRegression } from "./MobileRegression";
export function RegressionWorkspace({ project }: { project: string }) {
  const { can } = useAccess();
  const [mode, setMode] = useState(
    can("mobile") && (project === "JM3" || !can("regress")) ? "mobile" : "web",
  );
  return (
    <>
      <div className="inline" role="group" aria-label="Regression platform">
        <button
          disabled={!can("regress")}
          className={mode === "web" ? "" : "secondary"}
          aria-pressed={mode === "web"}
          onClick={() => setMode("web")}
        >
          Web / Playwright
        </button>
        <button
          disabled={!can("mobile")}
          className={mode === "mobile" ? "" : "secondary"}
          aria-pressed={mode === "mobile"}
          onClick={() => setMode("mobile")}
        >
          Mobile / Unity
        </button>
      </div>
      {mode === "mobile" ? (
        <MobileRegression project={project} />
      ) : (
        <Regression project={project} />
      )}
    </>
  );
}
