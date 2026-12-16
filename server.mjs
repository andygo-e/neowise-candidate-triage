import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { json as readJson } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const topics = new Set(["delivery", "pricing", "other"]);
const manualReview = { status: "manual_review", topic: null, draft: null };

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function triage(text) {
  let result;
  try {
    const raw = await classify(text, { signal: AbortSignal.timeout(300) });
    result = JSON.parse(raw);
  } catch {
    return manualReview;
  }

  if (!topics.has(result?.topic) || typeof result.draft !== "string" || !result.draft.trim()) {
    return manualReview;
  }
  return { status: "ready", topic: result.topic, draft: result.draft.trim() };
}

async function handleTriage(request, response) {
  let body;
  try {
    body = await readJson(request);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }

  if (typeof body?.text !== "string" || !body.text.trim()) {
    return json(response, 400, { status: "invalid_input" });
  }
  return json(response, 200, await triage(body.text.trim()));
}

export const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
