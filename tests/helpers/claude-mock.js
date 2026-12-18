// A stand-in for the Claude API's Messages endpoint, so tests never call the
// real AI. The app uses it when FORM_AI_API_BASE points here (ignored in
// production). It answers every request with state.reply (what Claude
// would return) and keeps each request so tests can check what was sent.
const http = require("http");

const PORT = Number(process.env.CLAUDE_MOCK_PORT || 12112);

function createClaudeMock() {
  const state = { requests: [], reply: { fields: [] }, status: 200, stopReason: "end_turn" };
  // state.reply: the JSON Claude answers with, a string, or a function of the request body.
  const replyText = (body) => {
    const reply = typeof state.reply === "function" ? state.reply(body) : state.reply;
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let json = null;
      try {
        json = JSON.parse(body || "null");
      } catch {
        json = null;
      }
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body: json });
      res.setHeader("content-type", "application/json");
      if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "Not found" } }));
      }
      if (state.status !== 200) {
        res.statusCode = state.status;
        return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "Mock failure" } }));
      }
      res.end(
        JSON.stringify({
          id: `msg_mock${state.requests.length}`,
          type: "message",
          role: "assistant",
          model: json?.model || "claude-opus-5-5",
          content: [{ type: "text", text: replyText(json) }],
          stop_reason: state.stopReason,
          stop_details: null,
          usage: { input_tokens: 1000, output_tokens: 200 },
        }),
      );
    });
  });
  return {
    state,
    listen: (port = PORT) => new Promise((resolve) => server.listen(port, "127.0.0.1", resolve)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { createClaudeMock, PORT };

if (require.main === module) {
  createClaudeMock()
    .listen()
    .then(() => console.log(`Claude stand-in on http://127.0.0.1:${PORT}`));
}
