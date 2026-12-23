import { useState } from "react";
import { Regression } from "./Regression";
import { MobileRegression } from "./MobileRegression";
export function RegressionWorkspace({ project }: { project: string }) {
  const [mode, setMode] = useState(project === "JM3" ? "mobile" : "web");
  return (
    <>
      <div className="inline" role="group" aria-label="Regression platform">
        <button
          className={mode === "web" ? "" : "secondary"}
          aria-pressed={mode === "web"}
          onClick={() => setMode("web")}
        >
          Web / Playwright
        </button>
        <button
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
