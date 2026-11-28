// ABOUTME: Tests config gateway readiness.
// ABOUTME: A disconnect is reported to the caller.
import { describe, expect, it, vi } from "vitest";

import { createConfigGatewayConnectionListener } from "./config-gateway-readiness.js";

describe("config gateway readiness", () => {
  it("reports a disconnect", () => {
    /** @type {((connected: boolean) => void) | undefined} */
    let listener;
    const adapter = {
      setConnectionListener: vi.fn((nextListener) => {
        listener = nextListener;
      }),
    };
    const onDisconnected = vi.fn();

    createConfigGatewayConnectionListener({ adapter, onDisconnected });
    listener?.(true);
    expect(onDisconnected).not.toHaveBeenCalled();

    listener?.(false);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });
});
