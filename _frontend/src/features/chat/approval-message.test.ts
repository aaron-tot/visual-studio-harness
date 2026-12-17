import { describe, expect, test } from "bun:test";
import type { SessionConfig } from "../../../../_shared/types";
import { APPROVAL_MESSAGE, APPROVAL_SEND_OPTIONS, sendApproval } from "./approval-message";

const config: SessionConfig = {
  agentName: null,
  providerName: "prov",
  modelName: "model",
  thinkingEffort: "off",
};

describe("approval message", () => {
  test("states commit, push and deploy approval", () => {
    expect(APPROVAL_MESSAGE.toLowerCase()).toContain("approved");
    expect(APPROVAL_MESSAGE.toLowerCase()).toContain("commit");
    expect(APPROVAL_MESSAGE.toLowerCase()).toContain("push");
    expect(APPROVAL_MESSAGE.toLowerCase()).toContain("deploy");
  });

  test("sendApproval sends the fixed message with the composer config and preserveDraft", () => {
    const calls: Array<[string, SessionConfig, unknown]> = [];
    const sendMessage = (content: string, cfg: SessionConfig, options?: unknown) => {
      calls.push([content, cfg, options]);
    };
    sendApproval(sendMessage, config);
    expect(calls).toEqual([[APPROVAL_MESSAGE, config, APPROVAL_SEND_OPTIONS]]);
    expect(APPROVAL_SEND_OPTIONS).toEqual({ preserveDraft: true });
  });
});
