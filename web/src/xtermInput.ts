import type { IDisposable, IEvent, Terminal } from "@xterm/xterm";

/**
 * Calls `listener` with everything the terminal sends, and whether it sent it by itself
 * (answers to tmux's queries) rather than for the owner's key, paste, click or extra key.
 * It decides whether the input claims the Session's window (ADR 0011) and whether an armed
 * Ctrl applies. xterm.js knows which, but says so only internally: its core fires
 * `onUserInput` just before `onData` for the owner's input. This is the one place k-bench
 * reads that internal, so an xterm.js upgrade means checking here. Should it move, this
 * warns and everything counts as the owner's (and the phone test of an armed Ctrl through a
 * reconnect fails).
 */
export function onTerminalInput(
  terminal: Terminal,
  listener: (data: string, automatic: boolean) => void,
): IDisposable {
  const internals = terminal as unknown as {
    _core?: { coreService?: { onUserInput?: IEvent<void> } };
  };
  const onUserInput = internals._core?.coreService?.onUserInput;
  if (!onUserInput) {
    console.warn("xterm.js no longer reports user input; treating all input as typed");
    return terminal.onData((data) => listener(data, false));
  }
  let fromOwner = false;
  const owner = onUserInput(() => {
    fromOwner = true;
  });
  const sent = terminal.onData((data) => {
    const automatic = !fromOwner;
    fromOwner = false;
    listener(data, automatic);
  });
  return {
    dispose: () => {
      owner.dispose();
      sent.dispose();
    },
  };
}
