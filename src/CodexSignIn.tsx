export function CodexSignInGuide({ code }: { code?: string }) {
  return (
    <section className="codexGuide" aria-label="Codex sign-in instructions">
      {!code && (
        <>
          <p>
            You can use ChatGPT Free with usage limits. No paid subscription or
            software installation is required.
          </p>
          <ol>
            <li>
              Open{" "}
              <a
                href="https://chatgpt.com/"
                target="_blank"
                rel="noopener noreferrer"
              >
                ChatGPT
              </a>{" "}
              and sign in or create a free account.
            </li>
            <li>
              In ChatGPT, go to <strong>Settings → Security</strong> and enable
              device code login.
            </li>
            <li>
              Return to QA Studio and select <strong>Connect Codex</strong>.
            </li>
          </ol>
        </>
      )}
      {code ? (
        <>
          <h2>Finish signing in to Codex</h2>
          <p>
            One-time device code <strong className="deviceCode">{code}</strong>
          </p>
          <FinishSignIn showLink />
        </>
      ) : (
        <details>
          <summary>How to finish signing in</summary>
          <FinishSignIn showLink={false} />
        </details>
      )}
    </section>
  );
}

function FinishSignIn({ showLink }: { showLink: boolean }) {
  return (
    <>
      <ol start={4}>
        <li>
          Open the{" "}
          {showLink ? (
            <a
              href="https://auth.openai.com/codex/device"
              target="_blank"
              rel="noopener noreferrer"
            >
              OpenAI device sign-in
            </a>
          ) : (
            <strong>OpenAI device sign-in</strong>
          )}{" "}
          link and sign in with your ChatGPT account if prompted.
        </li>
        <li>
          Enter the one-time device code shown in QA Studio and approve the
          request.
        </li>
        <li>
          Return to QA Studio and wait for <strong>Codex · Connected</strong>.
          You can then chat with the QA agents.
        </li>
      </ol>
      <p>
        <strong>Never share your device code.</strong> Enter it only on
        auth.openai.com.
      </p>
    </>
  );
}
