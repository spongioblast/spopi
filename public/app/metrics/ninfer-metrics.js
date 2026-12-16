// ABOUTME: Maps ninfer's Prometheus series onto the shared server sample.
// ABOUTME: The line parser and windowed rates stay in vllm-metrics.js.

/**
 * Pages ninfer reported for its KV pool. The caller turns them into one percent.
 * @typedef {{ used: number, capacity: number, seen: boolean }} NinferKvPages
 */

/**
 * Copy one ninfer series (name without the `ninfer_` prefix) onto the sample
 * vLLM fills. KV pages stay in `kv` so the percent is one division after the
 * loop, and only when ninfer reported its pool.
 *
 * @param {import("./vllm-metrics.js").VllmServerSample} server
 * @param {string} name
 * @param {number} value
 * @param {NinferKvPages} kv
 */
export function readNinferMetric(server, name, value, kv) {
  switch (name) {
    case "requests_running":
      server.running = value;
      break;
    case "requests_waiting":
      server.waiting = value;
      break;
    case "device_kv_used_pages":
      kv.used = value;
      kv.seen = true;
      break;
    case "device_kv_capacity_pages":
      kv.capacity = value;
      kv.seen = true;
      break;
    case "preemptions_total":
      server.preemptions = value;
      break;
    case "generation_tokens_total":
      server.generationTokens = value;
      break;
    case "prompt_tokens_total":
      server.promptTokens = value;
      break;
    case "prompt_tokens_cached_total":
      server.promptCached = value;
      break;
    case "prefill_tokens_total":
      server.promptCompute = value;
      break;
    case "spec_decode_rounds_total":
      // One round is one draft, same as vLLM's `num_drafts`: accept length is
      // accepted tokens per round.
      server.specDrafts = value;
      break;
    case "spec_decode_draft_tokens_total":
      server.specDraftTokens = value;
      break;
    case "spec_decode_accepted_tokens_total":
      server.specAcceptedTokens = value;
      break;
    case "time_to_first_token_seconds_sum":
      server.ttftSum = value;
      break;
    case "time_to_first_token_seconds_count":
      server.ttftCount = value;
      break;
    case "request_queue_seconds_sum":
      server.requestQueueTimeSum = value;
      break;
    case "request_queue_seconds_count":
      server.requestQueueTimeCount = value;
      break;
    // First-to-last output token time of settled requests and the tokens after
    // the first, so decode speed leaves out queue, preparation and prefill.
    case "request_decode_seconds_total":
      server.requestDecodeTimeSum = value;
      break;
    case "request_decode_tokens_total":
      server.requestGenerationTokensSum = value;
      break;
    default:
      break;
  }
}
