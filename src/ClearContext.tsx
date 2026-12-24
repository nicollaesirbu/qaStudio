import { useAccess } from "./workspace";
import { api, type Agent } from "./workspace";

export function ClearContext({
  project,
  agent,
  storyId,
  lastMessageId,
  pending,
  busy,
  act,
  onCleared,
}: {
  project: string;
  agent: Agent;
  storyId?: string;
  lastMessageId?: string;
  pending: boolean;
  busy: boolean;
  act: (fn: () => Promise<void>) => Promise<void>;
  onCleared: () => void;
}) {
  const { viewer } = useAccess();
  return (
    <button
      type="button"
      className="clearContext"
      disabled={viewer || busy || pending || !lastMessageId}
      title={
        pending
          ? "Wait for the active request or test run to finish"
          : "Start a new conversation. Saved cases and results are kept."
      }
      onClick={() =>
        void act(async () => {
          await api("/projects/" + project + "/messages/clear", {
            agent,
            storyId,
            lastMessageId,
          });
          onCleared();
        })
      }
    >
      Clear Context
    </button>
  );
}
