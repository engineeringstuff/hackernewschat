#!/usr/bin/env node

import { writeFile } from "node:fs/promises";

const API = "https://api.typesafe.ai/v1/systemone";
const MODEL = "jev-1.13.0";
const TIMEOUT_MS = 8000;
const key = process.env.TYPESAFE_API_KEY;
const recordArg = process.argv.find((arg) => arg.startsWith("--record="));
const recordPath = recordArg ? recordArg.slice("--record=".length) : null;

if (!key) {
  console.error("TYPESAFE_API_KEY is required.");
  process.exit(2);
}

const body = {
  model: MODEL,
  state: {
    title: "Show HN: I built a tiny Web Push service for Hacker News replies"
  },
  questions: {
    ai: {
      type: "noul",
      instructions:
        "Is this story title primarily about artificial intelligence or machine learning?",
      criteria: {
        true: "The title is mainly about AI, machine learning, models, or agents.",
        false: "AI is not the main subject, or the title is about another field."
      }
    },
    security: {
      type: "noul",
      instructions: "Is this story title primarily about computer security?",
      criteria: {
        true: "The title is mainly about vulnerabilities, breaches, or security tooling.",
        false: "Security is not the main subject."
      }
    }
  }
};

const started = Date.now();

try {
  const response = await fetch(API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const elapsed = Date.now() - started;
  const text = await response.text();

  console.log(`status=${response.status} latency_ms=${elapsed}`);
  console.log(text);

  if (response.status === 429 || response.status === 529 || response.status >= 500) {
    console.error("provider error; retry/backoff expected");
    process.exit(1);
  }

  if (!response.ok) {
    process.exit(1);
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    console.error("response is not JSON");
    process.exit(1);
  }

  for (const topic of Object.keys(body.questions)) {
    const value = json?.answers?.[topic]?.noul;
    if (typeof value !== "number" || value < 0 || value > 1) {
      console.error(`invalid answers.${topic}.noul: ${String(value)}`);
      process.exit(1);
    }
  }

  if (recordPath) {
    await writeFile(
      recordPath,
      `${JSON.stringify({ request: body, response: json }, null, 2)}\n`,
      "utf8"
    );
    console.log(`recorded ${recordPath}`);
  }

  console.log("contract OK");
} catch (error) {
  console.error(`request failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
