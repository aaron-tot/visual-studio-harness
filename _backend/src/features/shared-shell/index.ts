export type { Shell, ShellStatus, ShellUpdate, ShellSnapshot } from "./types";
export {
  createShell,
  writeToShell,
  resizeShell,
  closeShell,
  listShells,
  getShellOutput,
  setShellSnapshot,
  getShellSnapshot,
  getShellForSession,
  closeAllShellsForSession,
  closeAllShells,
  runShellCommandResult,
  getShellsIdleInfo,
} from "./manager";
export {
  setShellIdleTtl,
  getShellIdleTtl,
  sweepIdleShells as sweepIdleShellsNow,
  startShellIdleSweep,
  stopShellIdleSweep,
  DEFAULT_IDLE_TTL_MS,
} from "./lifecycle";
export { registerSharedShellRoutes } from "./rest";
