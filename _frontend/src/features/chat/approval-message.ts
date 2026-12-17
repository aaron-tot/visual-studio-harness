import type { SessionConfig } from "../../../../_shared/types";
import type { SendMessageOptions } from "./types";

/** Fixed user message sent by the composer approval button. */
export const APPROVAL_MESSAGE = "You are approved to commit, push, and deploy.";

/** The approval button never reads or clears the composer textarea/draft. */
export const APPROVAL_SEND_OPTIONS: SendMessageOptions = { preserveDraft: true };

export type SendMessageFn = (
  content: string,
  config: SessionConfig,
  options?: SendMessageOptions,
) => void;

/** Sends the fixed approval message using the composer's current config. */
export function sendApproval(sendMessage: SendMessageFn, config: SessionConfig): void {
  sendMessage(APPROVAL_MESSAGE, config, APPROVAL_SEND_OPTIONS);
}
