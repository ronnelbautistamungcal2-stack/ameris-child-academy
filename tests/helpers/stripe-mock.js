// A stand-in for the parts of Stripe that parent payments use, so tests never
// touch a real Stripe account. The app uses it when STRIPE_API_BASE points here
// (ignored in production). Run on its own for trying the pages by hand:
//   node tests/helpers/stripe-mock.js
const http = require("http");
const crypto = require("crypto");

const PORT = Number(process.env.STRIPE_MOCK_PORT || 12111);

function createStripeMock() {
  const state = { accounts: new Map(), sessions: new Map(), disputes: new Map(), idempotent: new Map(), requests: [], down: false };
  let n = 0;
  const id = (prefix) => `${prefix}_mock${Date.now().toString(36)}${(n += 1)}`;

  /** How the parent paid: "card", "bank" (processing), "bank_clears", "bank_fails". */
  function pay(sessionId, how) {
    const s = state.sessions.get(sessionId);
    s.status = "complete";
    const details = how === "card" ? { card: { brand: "visa", last4: "4242" } } : { us_bank_account: { last4: "6789" } };
    const intent = s.payment_intent || { id: id("pi"), object: "payment_intent" };
    const charge = { id: id("ch"), amount: s.amount_total, amount_refunded: 0, disputed: false, created: Math.floor(Date.now() / 1000), payment_method_details: details };
    if (how === "card" || how === "bank_clears") Object.assign(s, { payment_status: "paid", payment_intent: { ...intent, status: "succeeded", latest_charge: { ...charge, status: "succeeded" } } });
    if (how === "bank") Object.assign(s, { payment_status: "unpaid", payment_intent: { ...intent, status: "processing", latest_charge: { ...charge, status: "pending" } } });
    if (how === "bank_fails") {
      Object.assign(s, {
        payment_status: "unpaid",
        payment_intent: { ...intent, status: "requires_payment_method", last_payment_error: { message: "Insufficient funds" }, latest_charge: { ...charge, status: "failed" } },
      });
    }
    return s;
  }
  const refund = (sessionId, cents) => {
    state.sessions.get(sessionId).payment_intent.latest_charge.amount_refunded = cents;
  };
  const dispute = (sessionId, status = "needs_response") => {
    const s = state.sessions.get(sessionId);
    s.payment_intent.latest_charge.disputed = true;
    state.disputes.set(s.payment_intent.id, [{ id: id("dp"), amount: s.amount_total, status }]);
  };
  const ready = (accountId, on = true) => {
    const a = state.accounts.get(accountId);
    Object.assign(a, { details_submitted: on, charges_enabled: on, capabilities: { us_bank_account_ach_payments: on ? "active" : "inactive" } });
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://mock");
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    // Pages standing in for Stripe's own, for trying things by hand.
    if (url.pathname === "/page/pay") {
      const s = state.sessions.get(url.searchParams.get("id"));
      const how = url.searchParams.get("how");
      if (how) {
        if (how !== "cancel") pay(s.id, how);
        res.writeHead(302, { Location: how === "cancel" ? s.cancel_url : s.success_url });
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(`<h1>Stripe stand-in</h1><p>$${(s.amount_total / 100).toFixed(2)}</p>${["card", "bank", "cancel"].map((h) => `<p><a href="/page/pay?id=${s.id}&how=${h}">${h}</a></p>`).join("")}`);
    }
    if (url.pathname === "/page/onboard") {
      ready(url.searchParams.get("account"));
      res.writeHead(302, { Location: url.searchParams.get("back") });
      return res.end();
    }

    const account = req.headers["stripe-account"] || null;
    state.requests.push({ method: req.method, path: url.pathname, account, body: raw, idempotencyKey: req.headers["idempotency-key"] || null });
    if (state.down) return send(500, { error: { message: "mock is down" } });
    const key = req.headers["idempotency-key"];
    if (key && state.idempotent.has(key)) return send(200, state.idempotent.get(key));
    const keep = (body) => {
      if (key) state.idempotent.set(key, body);
      return send(200, body);
    };
    const base = `http://127.0.0.1:${server.address().port}`;

    if (req.method === "POST" && url.pathname === "/v2/core/accounts") {
      const a = { id: id("acct"), object: "account", details_submitted: false, charges_enabled: false, capabilities: {}, params: JSON.parse(raw) };
      state.accounts.set(a.id, a);
      return keep({ id: a.id, object: "v2.core.account" });
    }
    if (req.method === "POST" && url.pathname === "/v2/core/account_links") {
      const body = JSON.parse(raw);
      return send(200, { url: `${base}/page/onboard?account=${body.account}&back=${encodeURIComponent(body.use_case.account_onboarding.return_url)}` });
    }
    const accountId = /^\/v1\/accounts\/([^/]+)$/.exec(url.pathname)?.[1];
    if (accountId) return state.accounts.has(accountId) ? send(200, state.accounts.get(accountId)) : send(404, { error: { message: "No such account" } });

    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      const p = new URLSearchParams(raw);
      const s = {
        id: id("cs"),
        object: "checkout.session",
        account,
        status: "open",
        payment_status: "unpaid",
        payment_intent: null,
        amount_total: Number(p.get("line_items[0][price_data][unit_amount]")),
        success_url: p.get("success_url"),
        cancel_url: p.get("cancel_url"),
      };
      s.url = `${base}/page/pay?id=${s.id}`;
      state.sessions.set(s.id, s);
      return keep(s);
    }
    const [, sessionId, expire] = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(url.pathname) || [];
    if (sessionId) {
      const s = state.sessions.get(sessionId);
      // Like Stripe: a session only exists on the account that made it.
      if (!s || s.account !== account) return send(404, { error: { message: "No such checkout session" } });
      if (expire) {
        if (s.status !== "open") return send(400, { error: { message: "Only open sessions can be expired" } });
        s.status = "expired";
      }
      return send(200, s);
    }
    if (url.pathname === "/v1/disputes") return send(200, { data: state.disputes.get(url.searchParams.get("payment_intent")) || [] });
    return send(404, { error: { message: `mock: no ${req.method} ${url.pathname}` } });
  });

  return {
    state,
    pay,
    refund,
    dispute,
    ready,
    start: (port = PORT) =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      }),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** A Stripe-Signature header for a webhook body. */
function signWebhook(body, secret) {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

module.exports = { createStripeMock, signWebhook };

if (require.main === module) {
  createStripeMock()
    .start()
    .then(() => console.log(`Stripe stand-in on http://127.0.0.1:${PORT}`));
}
