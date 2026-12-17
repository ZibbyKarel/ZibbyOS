/** The warning shown before a switch to a remote instance stops this machine's API. */
export function describeLeavingLocal(busy: number | null): { message: string; detail: string } {
  if (busy === null)
    return {
      message: "Runs or downloads may be active",
      detail:
        "ZibbyOS couldn't check for active runs or downloads. Switching restarts the app and stops this computer's API, which interrupts any run or download in progress.",
    };
  return {
    message: `${busy} ${busy === 1 ? "run or download" : "runs or downloads"} active`,
    detail:
      "Switching restarts the app and stops this computer's API, which interrupts these runs and downloads (a download may have to start over).",
  };
}
