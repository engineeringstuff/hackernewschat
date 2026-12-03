export interface StatusReport {
  failures: string[];
  topicQueue: number | null;
  topicJev: {
    today: { requests: number; inputTokens: number; outputTokens: number };
    estimatedCostUsd: number | null;
  };
  [key: string]: unknown;
}

export function buildStatusReport(options: Record<string, unknown>): StatusReport;

export function reportFromEnv(input: string, env?: NodeJS.ProcessEnv): StatusReport;
