import { useEffect, useRef, useState } from "react";
import { Brand } from "./Icons";
import { teamApi } from "./team-api";

export function TeamGoogleLogin() {
  const button = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Loading Google sign-in…");
  useEffect(() => {
    let live = true;
    const script = document.createElement("script");
    const fail = () =>
      setError(
        "Google sign-in is unavailable. Check your connection and try again.",
      );
    teamApi("google")
      .then(({ clientId, domain, nonce }) => {
        if (!live) return;
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onerror = fail;
        script.onload = () => {
          if (!live || !button.current) return;
          const google = (window as any).google?.accounts?.id;
          if (!google) return fail();
          google.initialize({
            client_id: clientId,
            hd: domain,
            nonce,
            auto_select: false,
            callback: async ({ credential }: { credential: string }) => {
              if (!live) return;
              setStatus("Signing in…");
              try {
                await teamApi("google", { credential });
                // Start a fresh page without the identity script before handling personal credentials.
                location.replace("/");
              } catch (e) {
                setError(
                  e instanceof Error ? e.message : "Google sign-in failed.",
                );
              }
            },
          });
          google.renderButton(button.current, {
            type: "standard",
            theme: "outline",
            size: "large",
            text: "signin_with",
            locale: "en",
          });
          setStatus("");
        };
        document.head.appendChild(script);
      })
      .catch(fail);
    return () => {
      live = false;
      script.remove();
    };
  }, []);
  return (
    <main className="teamPage googleLogin">
      <Brand />
      <section className="teamPanel">
        <h1>Sign in to QA Studio</h1>
        <p>
          Use your <strong>@avantajprim.com</strong> Google Workspace account.
        </p>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={() => location.reload()}>Try again</button>
          </>
        ) : (
          <>
            <div ref={button} hidden={status !== ""} />
            {status && <p role="status">{status}</p>}
          </>
        )}
        <p>
          Need access? Ask the workspace owner to assign you a project role.
        </p>
      </section>
    </main>
  );
}
