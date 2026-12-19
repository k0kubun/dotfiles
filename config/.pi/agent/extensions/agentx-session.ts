// Tells tmux which pi session this pane runs, so agentx (and tmux-agent) can find its
// transcript: the window option @agent_pi_session follows the session through startup,
// /new, /resume, /fork and /reload. It stays after pi quits (tmux-agent's --fork reads it
// from a finished worker's window). Does nothing outside tmux, and fails silently when tmux
// can't be run.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const pane = process.env.TMUX_PANE;
  if (!pane) return;

  const tmux = (args: string[]) => {
    pi.exec("tmux", args, { timeout: 3000 }).catch(() => {});
  };

  pi.on("session_start", async (_event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    // An in-memory session (--no-session) has no transcript to point at.
    if (!id || !ctx.sessionManager.getSessionFile()) return;
    tmux(["set-option", "-w", "-t", pane, "@agent_pi_session", id]);
  });
}
