// @ts-check
const { test, expect } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const { loginAsAdmin, loginAsCoach, loginAsParent } = require("../helpers/auth");
const { apiDelete, apiGet, apiPost } = require("../helpers/api");
const { createStripeMock, signWebhook } = require("../helpers/stripe-mock");

// Parents paying invoices online through each center's own Stripe account.
// Needs an app started against the stand-in Stripe, so it is skipped otherwise:
//   STRIPE_API_BASE=http://127.0.0.1:12111 STRIPE_SECRET_KEY=sk_test_mock
//   STRIPE_CONNECT_WEBHOOK_SECRET=whsec_mock   (app)
//   STRIPE_MOCK=1                              (tests)
const WEBHOOK_SECRET = "whsec_mock";
const prisma = new PrismaClient();
const mock = createStripeMock();

test.describe("Parent online payments @api", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(process.env.STRIPE_MOCK !== "1", "needs an app running against the Stripe stand-in");
  /** @type {any} */ let center;
  /** @type {any} */ let other;
  /** @type {any} */ let parent;
  /** @type {any} */ let adminCookies;
  /** @type {any} */ let parentCookies;
  let accountId = "";
  let month = 0;

  /** A new invoice for the demo parent. */
  async function newInvoice(amountCents, parentId = parent.id) {
    month += 1;
    const period = `2027-${String(month).padStart(2, "0")}`;
    return prisma.billingInvoice.create({
      data: {
        centerId: center.id,
        parentId,
        period,
        invoiceDate: new Date(`${period}-01T00:00:00Z`),
        dueDate: new Date(`${period}-15T00:00:00Z`),
        charges: { create: { centerId: center.id, date: new Date(`${period}-01T00:00:00Z`), description: "QA Tuition", amountCents } },
      },
    });
  }
  const pay = (request, invoice, body = {}, cookies = parentCookies) => apiPost(request, `/api/v1/billing/invoices/${invoice.id}/pay`, body, cookies);
  const last = (invoice) => prisma.onlinePayment.findFirst({ where: { invoiceId: invoice.id }, orderBy: { createdAt: "desc" } });
  const invoiceNow = async (request, invoice) => (await apiGet(request, `/api/v1/billing/invoices/${invoice.id}`, parentCookies)).json();
  async function webhook(request, type, object, { account = accountId, secret = WEBHOOK_SECRET } = {}) {
    const body = JSON.stringify({ id: "evt_1", type, account, data: { object } });
    return request.post("/api/v1/billing/stripe-webhook", { headers: { "Content-Type": "application/json", "Stripe-Signature": signWebhook(body, secret) }, data: Buffer.from(body) });
  }
  const notices = (where) => prisma.notification.count({ where });

  test.beforeAll(async ({ request }) => {
    await mock.start();
    adminCookies = await loginAsAdmin(request);
    center = await (await apiPost(request, "/api/v1/centers", { name: `QA Pay ${Date.now()}` }, adminCookies)).json();
    parent = await prisma.user.findUnique({ where: { email: "parent@demo.com" } });
    other = await prisma.user.create({ data: { email: `qa-pay-${Date.now()}@example.com`, name: "QA Other Parent", role: "PARENT" } });
    parentCookies = await loginAsParent(request);
  });

  test.afterAll(async ({ request }) => {
    const rows = await prisma.onlinePayment.findMany({ where: { invoice: { centerId: center?.id || "none" } }, select: { id: true } });
    for (const { id } of rows) await prisma.notification.deleteMany({ where: { metadata: { path: ["onlinePaymentId"], equals: id } } });
    if (center?.id) await apiDelete(request, `/api/v1/centers/${center.id}`, adminCookies);
    if (other?.id) await prisma.user.delete({ where: { id: other.id } });
    await mock.stop();
    await prisma.$disconnect();
  });

  test("an admin connects the center's own Stripe account", async ({ request }) => {
    const url = `/api/v1/billing/stripe-connect?centerId=${center.id}`;
    expect((await apiGet(request, url)).status()).toBe(401);
    expect((await apiGet(request, url, parentCookies)).status()).toBe(403);
    expect((await apiPost(request, "/api/v1/billing/stripe-connect", { centerId: center.id }, await loginAsCoach(request))).status()).toBe(403);
    expect((await (await apiGet(request, url, adminCookies)).json()).status).toBe("NOT_CONNECTED");

    // Not connected: parents can't pay yet.
    const invoice = await newInvoice(5000);
    expect((await pay(request, invoice)).status()).toBe(409);

    // A double click makes one account.
    const both = await Promise.all([1, 2].map(() => apiPost(request, "/api/v1/billing/stripe-connect", { centerId: center.id }, adminCookies)));
    expect(both.map((r) => r.status())).toEqual([200, 200]);
    expect(mock.state.accounts.size).toBe(1);
    accountId = [...mock.state.accounts.keys()][0];
    // The center is the merchant: its own dashboard and fees, and Stripe takes the loss risk.
    expect(mock.state.accounts.get(accountId).params).toMatchObject({ dashboard: "full", defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } } });

    expect((await (await apiGet(request, url, adminCookies)).json()).status).toBe("NEEDS_INFO");
    mock.ready(accountId);
    expect(await (await apiGet(request, `${url}&refresh=1`, adminCookies)).json()).toEqual({ status: "READY", bankEnabled: true, testMode: true });
  });

  test("a card payment settles the invoice once, on the center's account", async ({ request }) => {
    const invoice = await newInvoice(10000);
    const res = await pay(request, invoice);
    expect(res.status(), await res.text()).toBe(200);
    const row = await last(invoice);
    const call = mock.state.requests.filter((r) => r.method === "POST" && r.path === "/v1/checkout/sessions").pop();
    expect(call?.account).toBe(accountId);
    // Ameris takes no fee, and no child's name goes to Stripe.
    expect(call?.body).not.toContain("application_fee");
    expect(decodeURIComponent(call?.body || "")).not.toContain("QA Tuition");

    // Nothing is paid until Stripe says so.
    expect((await invoiceNow(request, invoice)).balanceCents).toBe(10000);
    mock.pay(row.checkoutSessionId, "card");
    // The parent returning and two webhooks, all at once.
    const results = await Promise.all([
      apiPost(request, `/api/v1/billing/online-payments/${row.id}`, {}, parentCookies),
      webhook(request, "checkout.session.completed", { id: row.checkoutSessionId }),
      webhook(request, "checkout.session.completed", { id: row.checkoutSessionId }),
    ]);
    expect(results.map((r) => r.status())).toEqual([200, 200, 200]);
    const now = await invoiceNow(request, invoice);
    expect(now).toMatchObject({ status: "PAID", paidCents: 10000, balanceCents: 0 });
    expect(now.payments).toHaveLength(1);
    expect(now.payments[0]).toMatchObject({ method: "Visa •••• 4242", online: true });
    expect(await notices({ recipientId: parent.id, title: "Payment received", metadata: { path: ["onlinePaymentId"], equals: row.id } })).toBe(1);

    expect((await pay(request, invoice)).status()).toBe(409);
    // Admins can't delete money Stripe holds a record of.
    expect((await apiDelete(request, `/api/v1/billing/invoices/${invoice.id}/payments?paymentId=${now.payments[0].id}`, adminCookies)).status()).toBe(409);
  });

  test("part payments are checked, and only the billed parent can pay", async ({ request, playwright, baseURL }) => {
    const invoice = await newInvoice(10000);
    for (const amount of ["0", "0.25", "100.01", "99.80", "abc", -5]) {
      expect((await pay(request, invoice, { amount })).status(), String(amount)).toBe(400);
    }
    expect((await pay(request, invoice, {}, adminCookies)).status()).toBe(403);
    const signedOut = await playwright.request.newContext({ baseURL });
    expect((await pay(signedOut, invoice, {}, "")).status()).toBe(401);
    await signedOut.dispose();
    const theirs = await newInvoice(1000, other.id);
    expect((await pay(request, theirs)).status()).toBe(403);

    expect((await pay(request, invoice, { amount: "40" })).status()).toBe(200);
    const row = await last(invoice);
    expect((await apiPost(request, `/api/v1/billing/online-payments/${row.id}`, {}, adminCookies)).status()).toBe(404);
    mock.pay(row.checkoutSessionId, "card");
    await apiPost(request, `/api/v1/billing/online-payments/${row.id}`, {}, parentCookies);
    expect(await invoiceNow(request, invoice)).toMatchObject({ paidCents: 4000, balanceCents: 6000 });
  });

  test("opening a second checkout closes the first, so nobody pays twice", async ({ request }) => {
    const invoice = await newInvoice(3000);
    await pay(request, invoice);
    const first = await last(invoice);
    expect((await pay(request, invoice)).status()).toBe(200);
    expect(mock.state.sessions.get(first.checkoutSessionId).status).toBe("expired");
    expect((await prisma.onlinePayment.findUnique({ where: { id: first.id } }))?.status).toBe("EXPIRED");

    // Paid in another tab just before clicking again.
    const second = await last(invoice);
    mock.pay(second.checkoutSessionId, "card");
    expect((await pay(request, invoice)).status()).toBe(409);
    expect(await invoiceNow(request, invoice)).toMatchObject({ status: "PAID", paidCents: 3000 });

    // Two clicks at the same moment leave one open page at most.
    const quick = await newInvoice(2000);
    await Promise.all([pay(request, quick), pay(request, quick)]);
    expect(await prisma.onlinePayment.count({ where: { invoiceId: quick.id, status: "STARTED" } })).toBeLessThanOrEqual(1);
    expect([...mock.state.sessions.values()].filter((s) => s.status === "open" && s.amount_total === 2000).length).toBeLessThanOrEqual(1);
  });

  test("a bank payment shows Processing, can't be paid again, then clears or fails", async ({ request }) => {
    const clears = await newInvoice(8000);
    await pay(request, clears);
    const a = await last(clears);
    mock.pay(a.checkoutSessionId, "bank");
    await webhook(request, "checkout.session.completed", { id: a.checkoutSessionId });
    expect(await invoiceNow(request, clears)).toMatchObject({ status: "PROCESSING", balanceCents: 8000, processingCents: 8000, payableCents: 0 });
    expect((await (await pay(request, clears)).json()).error).toContain("still processing");
    mock.pay(a.checkoutSessionId, "bank_clears");
    await webhook(request, "checkout.session.async_payment_succeeded", { id: a.checkoutSessionId });
    expect(await invoiceNow(request, clears)).toMatchObject({ status: "PAID", balanceCents: 0, processingCents: 0 });

    const fails = await newInvoice(9000);
    await pay(request, fails);
    const b = await last(fails);
    mock.pay(b.checkoutSessionId, "bank");
    await webhook(request, "checkout.session.completed", { id: b.checkoutSessionId });
    mock.pay(b.checkoutSessionId, "bank_fails");
    await webhook(request, "checkout.session.async_payment_failed", { id: b.checkoutSessionId });
    await webhook(request, "checkout.session.async_payment_failed", { id: b.checkoutSessionId });
    expect(await invoiceNow(request, fails)).toMatchObject({ balanceCents: 9000, paidCents: 0, payableCents: 9000 });
    const about = { metadata: { path: ["onlinePaymentId"], equals: b.id } };
    expect(await notices({ ...about, recipientId: parent.id, title: "Your payment didn't go through" })).toBe(1);
    const admin = await prisma.user.findUnique({ where: { email: "admin@demo.com" } });
    expect(await notices({ ...about, recipientId: admin?.id, title: "A parent's payment failed" })).toBe(1);
    // They can try again.
    expect((await pay(request, fails)).status()).toBe(200);
  });

  test("refunds and bank returns put the money back on the invoice", async ({ request }) => {
    const invoice = await newInvoice(10000);
    await pay(request, invoice);
    const row = await last(invoice);
    const session = mock.pay(row.checkoutSessionId, "card");
    await webhook(request, "checkout.session.completed", { id: row.checkoutSessionId });

    mock.refund(row.checkoutSessionId, 2500);
    await webhook(request, "charge.refunded", { id: "ch", payment_intent: session.payment_intent.id });
    expect(await invoiceNow(request, invoice)).toMatchObject({ paidCents: 7500, balanceCents: 2500 });

    mock.dispute(row.checkoutSessionId);
    await webhook(request, "charge.dispute.created", { id: "dp", payment_intent: session.payment_intent.id });
    expect(await invoiceNow(request, invoice)).toMatchObject({ paidCents: 0, balanceCents: 10000 });
    expect(await notices({ recipientId: parent.id, title: "A payment was returned", metadata: { path: ["onlinePaymentId"], equals: row.id } })).toBe(1);

    // The center wins the dispute.
    mock.dispute(row.checkoutSessionId, "won");
    await webhook(request, "charge.dispute.closed", { id: "dp", payment_intent: session.payment_intent.id });
    expect(await invoiceNow(request, invoice)).toMatchObject({ paidCents: 7500, balanceCents: 2500 });
  });

  test("webhooks must be signed and from the right account", async ({ request }) => {
    const invoice = await newInvoice(1500);
    await pay(request, invoice);
    const row = await last(invoice);
    mock.pay(row.checkoutSessionId, "card");
    expect((await webhook(request, "checkout.session.completed", { id: row.checkoutSessionId }, { secret: "whsec_wrong" })).status()).toBe(400);
    expect((await webhook(request, "checkout.session.completed", { id: row.checkoutSessionId }, { account: "acct_someone_else" })).status()).toBe(200);
    expect((await invoiceNow(request, invoice)).paidCents).toBe(0);

    // Stripe being down says so, and the webhook asks Stripe to retry.
    mock.state.down = true;
    expect((await webhook(request, "checkout.session.completed", { id: row.checkoutSessionId })).status()).toBe(500);
    expect((await apiPost(request, `/api/v1/billing/online-payments/${row.id}`, {}, parentCookies)).status()).toBe(502);
    mock.state.down = false;
    expect((await webhook(request, "checkout.session.completed", { id: row.checkoutSessionId })).status()).toBe(200);
    expect((await invoiceNow(request, invoice)).paidCents).toBe(1500);
  });
});
