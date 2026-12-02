// ABOUTME: Tests which /metrics text the Cockpit treats as a model server.
// ABOUTME: Tests metrics-scraper.js.
import { describe, expect, it } from "vitest";
import { createMetricsScraper } from "./metrics-scraper.js";

/**
 * @param {string} text
 */
function scrape(text) {
  /** @type {string[]} */
  const recorded = [];
  /** @type {unknown[]} */
  const failures = [];
  const scraper = createMetricsScraper({
    model: {
      recordServerScrape: (body) => {
        recorded.push(body);
      },
      recordServerFailure: (error) => {
        failures.push(error);
      },
    },
    getModelInfo: () => null,
    getMetricsUrl: () => "http://127.0.0.1:8003/metrics",
    isOpen: () => true,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => text,
    }),
    scrapeFn: null,
  });
  return scraper.scrape().then(() => ({ recorded, failures }));
}

describe("hasServerMetrics", () => {
  it("accepts ninfer /metrics text", async () => {
    const { recorded, failures } = await scrape(
      "# TYPE ninfer_requests_running gauge\nninfer_requests_running 0\n",
    );
    expect(failures).toEqual([]);
    expect(recorded).toHaveLength(1);
  });

  it("still accepts vLLM /metrics text", async () => {
    const { recorded, failures } = await scrape("vllm:num_requests_running 1\n");
    expect(failures).toEqual([]);
    expect(recorded).toHaveLength(1);
  });

  it("rejects text without a vllm: or ninfer_ line", async () => {
    const { recorded, failures } = await scrape(
      "# HELP process_resident_memory_bytes Resident memory.\nprocess_resident_memory_bytes 123\nollama_up 1\n",
    );
    expect(recorded).toEqual([]);
    expect(failures).toEqual(["no server metrics"]);
  });
});
