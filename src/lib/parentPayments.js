// Parents paying invoices online. Each center connects its own Stripe account
// (Stripe Connect, direct charges): the money goes straight to the center, the
// center pays Stripe's fees and Ameris takes nothing (client 2026-12-01).
// Server only. CommonJS so the background job (server.js) can use it too.
//
// syncOnlinePayment() is the only place a payment changes state. It re-reads
// the payment from Stripe every time, so the parent coming back, the webhook
// and the job can all call it, in any order, any number of times.

const prisma = require("./prisma");
const { emitNotification } = require("./socket");
const stripe = require("./stripe");

const MIN_CENTS = 50; // Stripe's smallest card payment
const CHECKOUT_MINUTES = 31; // Stripe's minimum is 30
const DAY = 86400000;

const money = (cents) => `$${((cents || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const invoiceNumber = (invoice) => `INV-${10000 + invoice.number}`;

/* ------------------------- the center's account ------------------------- */

/**
 * Off on the live site until PARENT_PAYMENTS=on, so it can't show up (or take
 * test cards as money) before the live keys and webhook are in place.
 */
const switchedOn = () => stripe.stripeConfigured() && (process.env.NODE_ENV !== "production" || process.env.PARENT_PAYMENTS === "on");

/** A row only counts for the kind of key in use (test or live). */
const sameMode = (row) => Boolean(row) && stripe.stripeConfigured() && row.livemode === !stripe.stripeTestMode();

/** NOT_AVAILABLE | NOT_CONNECTED | NEEDS_INFO | REVIEW | READY */
function connectionStatus(row) {
  if (!switchedOn()) return "NOT_AVAILABLE";
  if (!sameMode(row)) return "NOT_CONNECTED";
  if (row.chargesEnabled) return "READY";
  return row.detailsSubmitted ? "REVIEW" : "NEEDS_INFO";
}

function serializeConnection(row) {
  const status = connectionStatus(row);
  return {
    status,
    bankEnabled: status === "READY" && row.bankEnabled,
    testMode: stripe.stripeTestMode(),
  };
}

/** Re-reads the center's account from Stripe. */
async function refreshConnection(row) {
  const account = await stripe.getConnectedAccount(row.accountId);
  return prisma.centerStripeAccount.update({
    where: { id: row.id },
    data: {
      detailsSubmitted: account.details_submitted === true,
      chargesEnabled: account.charges_enabled === true,
      bankEnabled: account.capabilities?.us_bank_account_ach_payments === "active",
      checkedAt: new Date(),
    },
  });
}

async function getConnection(centerId, { refresh = false } = {}) {
  const row = await prisma.centerStripeAccount.findUnique({ where: { centerId } });
  return refresh && sameMode(row) ? refreshConnection(row) : row;
}

/** Sends the admin to Stripe's own page to set up (or finish) the account. */
async function startConnection({ center, user, returnUrl }) {
  if (!switchedOn()) throw fail(503, "Online payments aren't set up on this site yet.");
  let row = await prisma.centerStripeAccount.findUnique({ where: { centerId: center.id } });
  if (!sameMode(row)) {
    const mode = stripe.stripeTestMode() ? "test" : "live";
    // The center is the merchant: full Stripe dashboard, its own fees, and
    // Stripe (not Ameris) answers for a negative balance.
    const account = await stripe.createConnectedAccount(
      {
        contact_email: center.contactEmail || user.email,
        display_name: center.name,
        dashboard: "full",
        identity: { country: "us" },
        configuration: { merchant: { capabilities: { card_payments: { requested: true }, ach_debit_payments: { requested: true } } } },
        defaults: { currency: "usd", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
        metadata: { centerId: center.id },
      },
      // Two quick clicks make one account. Moving from test to live makes a new one.
      `connect-${mode}-${center.id}-${row?.accountId || "first"}`,
    );
    const data = {
      accountId: account.id,
      livemode: mode === "live",
      detailsSubmitted: false,
      chargesEnabled: false,
      bankEnabled: false,
      connectedById: user.id,
      checkedAt: null,
    };
    try {
      row = await prisma.centerStripeAccount.upsert({ where: { centerId: center.id }, update: data, create: { ...data, centerId: center.id } });
    } catch (err) {
      // The other of two quick clicks saved the same account first.
      if (err?.code !== "P2002") throw err;
      row = await prisma.centerStripeAccount.findUniqueOrThrow({ where: { centerId: center.id } });
    }
  }
  const link = await stripe.createOnboardingLink({
    account: row.accountId,
    use_case: {
      type: "account_onboarding",
      account_onboarding: { configurations: ["merchant"], collection_options: { fields: "eventually_due" }, refresh_url: returnUrl, return_url: returnUrl },
    },
  });
  return link.url;
}

/* ------------------------------ paying ------------------------------ */

async function amounts(db, invoiceId) {
  const [charges, payments, processing] = await Promise.all([
    db.billingCharge.aggregate({ where: { invoiceId }, _sum: { amountCents: true } }),
    db.billingPayment.aggregate({ where: { invoiceId }, _sum: { amountCents: true, returnedCents: true } }),
    db.onlinePayment.aggregate({ where: { invoiceId, status: "PROCESSING" }, _sum: { amountCents: true } }),
  ]);
  const paid = (payments._sum.amountCents || 0) - (payments._sum.returnedCents || 0);
  const balanceCents = Math.max(0, (charges._sum.amountCents || 0) - paid);
  const processingCents = processing._sum.amountCents || 0;
  return { balanceCents, processingCents, payableCents: Math.max(0, balanceCents - processingCents) };
}

/** Closes checkout pages left open, so one invoice can't be paid twice. */
async function closeOpenCheckouts(invoiceId) {
  const open = await prisma.onlinePayment.findMany({ where: { invoiceId, status: "STARTED" } });
  for (const row of open) {
    const expire = () => prisma.onlinePayment.updateMany({ where: { id: row.id, status: "STARTED" }, data: { status: "EXPIRED" } });
    if (!row.checkoutSessionId) {
      // Stripe never answered for this one.
      if (Date.now() - row.createdAt.getTime() > 2 * 60000) await expire();
      continue;
    }
    if (!sameMode(row)) {
      await expire();
      continue;
    }
    const synced = await syncOnlinePayment(row);
    if (synced.status !== "STARTED") continue;
    try {
      await stripe.expireCheckoutSession(row.checkoutSessionId, row.accountId);
    } catch (err) {
      // Usually paid in this very moment, which the sync below picks up.
      console.warn("expire checkout", err?.stripe?.message || err?.message);
    }
    await syncOnlinePayment(synced);
  }
}

/**
 * Opens Stripe Checkout for an invoice (with its center). amountCents null
 * pays everything still owed. Returns { id, url }.
 */
async function startPayment({ invoice, user, amountCents, backUrl }) {
  const connection = await getConnection(invoice.centerId);
  if (connectionStatus(connection) !== "READY") throw fail(409, "This center doesn't take online payments yet. Please contact the center.");
  await closeOpenCheckouts(invoice.id);

  const row = await prisma.$transaction(async (tx) => {
    // One at a time per invoice, so two clicks can't both start.
    await tx.$queryRaw`SELECT "id" FROM "BillingInvoice" WHERE "id" = ${invoice.id} FOR UPDATE`;
    if (await tx.onlinePayment.count({ where: { invoiceId: invoice.id, status: "STARTED" } })) {
      throw fail(409, "A payment for this invoice is already open. Please wait a moment and try again.");
    }
    const { balanceCents, processingCents, payableCents } = await amounts(tx, invoice.id);
    if (!balanceCents) throw fail(409, "This invoice is already paid.");
    if (!payableCents) throw fail(409, `Your payment of ${money(processingCents)} is still processing. You don't need to pay again.`);
    const amount = amountCents ?? payableCents;
    if (amount > payableCents) throw fail(400, `You can pay up to ${money(payableCents)} on this invoice.`);
    if (amount < MIN_CENTS) throw fail(400, `The smallest online payment is ${money(MIN_CENTS)}.`);
    // Don't leave a few cents nobody can pay online.
    const left = payableCents - amount;
    if (left > 0 && left < MIN_CENTS) throw fail(400, `That would leave ${money(left)}, which is too small to pay online. Please pay the full ${money(payableCents)}.`);
    return tx.onlinePayment.create({
      data: { invoiceId: invoice.id, payerId: user.id, accountId: connection.accountId, livemode: connection.livemode, amountCents: amount },
    });
  });

  const number = invoiceNumber(invoice);
  const metadata = { onlinePaymentId: row.id, invoiceNumber: number };
  try {
    const session = await stripe.createCheckoutSession(
      {
        mode: "payment",
        adaptive_pricing: { enabled: false },
        // Bank first: it costs the center far less than a card.
        payment_method_types: connection.bankEnabled ? ["us_bank_account", "card"] : ["card"],
        customer_email: user.email,
        client_reference_id: row.id,
        metadata,
        line_items: [
          {
            price_data: { currency: "usd", unit_amount: row.amountCents, product_data: { name: `Invoice ${number}`, description: invoice.center.name } },
            quantity: 1,
          },
        ],
        payment_intent_data: { metadata, description: `${invoice.center.name}: invoice ${number}` },
        ...(connection.bankEnabled ? { custom_text: { submit: { message: "Bank payments take a few business days to clear. Your invoice shows Processing until then." } } } : {}),
        expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
        success_url: `${backUrl}?payment=${row.id}`,
        cancel_url: `${backUrl}?payment=${row.id}&canceled=1`,
      },
      { account: connection.accountId, idempotencyKey: `invoice-payment-${row.id}` },
    );
    await prisma.onlinePayment.update({ where: { id: row.id }, data: { checkoutSessionId: session.id } });
    return { id: row.id, url: session.url };
  } catch (err) {
    await prisma.onlinePayment.updateMany({ where: { id: row.id, checkoutSessionId: null }, data: { status: "EXPIRED" } });
    throw err;
  }
}

/* ---------------------------- following up ---------------------------- */

function methodLabel(charge) {
  const d = charge?.payment_method_details;
  if (d?.card) return `${(d.card.brand || "card").replace(/^./, (c) => c.toUpperCase())} •••• ${d.card.last4 || "----"}`;
  if (d?.us_bank_account) return `Bank •••• ${d.us_bank_account.last4 || "----"}`;
  return "Online";
}

/** Money a parent's bank is holding or took back. A dispute the center won doesn't count. */
async function takenBackCents(charge, paymentIntentId, account) {
  if (charge?.status === "failed") return charge.amount || 0;
  if (!charge?.disputed) return 0;
  const { data = [] } = await stripe.listDisputes(paymentIntentId, account);
  return data.filter((d) => d.status !== "won" && !String(d.status).startsWith("warning")).reduce((s, d) => s + (d.amount || 0), 0);
}

/**
 * Brings one payment up to date with Stripe and tells people when it was paid,
 * failed or was taken back. Returns the row.
 */
async function syncOnlinePayment(row) {
  if (!row.checkoutSessionId || !sameMode(row)) return row;
  const session = await stripe.getPaymentSession(row.checkoutSessionId, row.accountId);
  const intent = session.payment_intent || null;
  const charge = intent?.latest_charge || null;
  const paymentIntentId = intent?.id || row.paymentIntentId;
  const base = { paymentIntentId, checkedAt: new Date() };
  const open = { id: row.id, status: { in: ["STARTED", "PROCESSING"] } };

  if (session.status === "complete" && session.payment_status === "paid") {
    const amountCents = session.amount_total || row.amountCents;
    const disputedCents = Math.min(amountCents, await takenBackCents(charge, paymentIntentId, row.accountId));
    const refundedCents = Math.min(amountCents, charge?.amount_refunded || 0);
    const label = methodLabel(charge);

    const result = await prisma.$transaction(async (tx) => {
      const paid = await tx.onlinePayment.updateMany({
        where: { id: row.id, status: { not: "PAID" } },
        data: { status: "PAID", amountCents, methodLabel: label, failureMessage: null },
      });
      if (paid.count) {
        await tx.billingPayment.create({
          data: {
            invoiceId: row.invoiceId,
            amountCents,
            paidAt: charge?.created ? new Date(charge.created * 1000) : new Date(),
            method: label,
            note: "Paid online",
            recordedById: row.payerId,
            onlinePaymentId: row.id,
          },
        });
      }
      // Only the caller that raises the number sends the notice.
      const tookBack = await tx.onlinePayment.updateMany({ where: { id: row.id, disputedCents: { lt: disputedCents } }, data: { disputedCents } });
      await tx.onlinePayment.update({ where: { id: row.id }, data: { ...base, refundedCents, disputedCents } });
      await tx.billingPayment.updateMany({ where: { onlinePaymentId: row.id }, data: { returnedCents: Math.min(amountCents, refundedCents + disputedCents) } });
      return { paid: paid.count > 0, tookBack: tookBack.count > 0 };
    });
    if (result.paid) await tellPaid({ ...row, amountCents });
    if (result.tookBack) await tellTakenBack(row, disputedCents);
  } else if (session.status === "complete" && ["requires_payment_method", "canceled"].includes(intent?.status)) {
    // A bank payment that didn't clear.
    const failureMessage = String(intent.last_payment_error?.message || charge?.failure_message || "").slice(0, 300) || null;
    const changed = await prisma.onlinePayment.updateMany({ where: open, data: { ...base, status: "FAILED", methodLabel: methodLabel(charge), failureMessage } });
    if (changed.count) await tellFailed(row);
  } else if (session.status === "complete") {
    await prisma.onlinePayment.updateMany({ where: open, data: { ...base, status: "PROCESSING", methodLabel: methodLabel(charge) } });
  } else {
    await prisma.onlinePayment.updateMany({ where: { id: row.id, status: "STARTED" }, data: { ...base, ...(session.status === "expired" ? { status: "EXPIRED" } : {}) } });
  }
  return prisma.onlinePayment.findUnique({ where: { id: row.id } });
}

/** A webhook event from a center's account. Anything not ours is ignored. */
async function handleConnectEvent(event) {
  const account = event.account;
  const object = event.data?.object || {};
  const type = String(event.type || "");
  if (!account) return false;
  if (type === "account.updated") {
    const row = await prisma.centerStripeAccount.findUnique({ where: { accountId: account } });
    if (!sameMode(row)) return false;
    await refreshConnection(row);
    return true;
  }
  let row = null;
  if (type.startsWith("checkout.session.")) {
    row = await prisma.onlinePayment.findFirst({ where: { checkoutSessionId: String(object.id || ""), accountId: account } });
  } else if (type.startsWith("charge.")) {
    const intent = typeof object.payment_intent === "string" ? object.payment_intent : object.payment_intent?.id;
    if (intent) row = await prisma.onlinePayment.findFirst({ where: { paymentIntentId: intent, accountId: account } });
  }
  if (!row) return false;
  await syncOnlinePayment(row);
  return true;
}

/**
 * The background check, for anything the webhook missed: open payments every
 * time, and paid ones once a day for 120 days (refunds and bank returns).
 */
async function checkOnlinePayments() {
  if (!stripe.stripeConfigured()) return { checked: 0, failed: 0 };
  const livemode = !stripe.stripeTestMode();
  const now = Date.now();
  const rows = [
    ...(await prisma.onlinePayment.findMany({
      where: { livemode, checkoutSessionId: { not: null }, status: { in: ["STARTED", "PROCESSING"] } },
      orderBy: { checkedAt: { sort: "asc", nulls: "first" } },
      take: 50,
    })),
    ...(await prisma.onlinePayment.findMany({
      where: { livemode, status: "PAID", createdAt: { gte: new Date(now - 120 * DAY) }, checkedAt: { lt: new Date(now - DAY) } },
      orderBy: { checkedAt: "asc" },
      take: 50,
    })),
  ];
  let failed = 0;
  for (const row of rows) {
    try {
      await syncOnlinePayment(row);
    } catch (err) {
      failed += 1;
      console.error("online payment check", row.id, err?.stripe?.message || err?.message);
      // To the back of the line, so one bad row can't block the rest.
      await prisma.onlinePayment.updateMany({ where: { id: row.id }, data: { checkedAt: new Date() } });
    }
  }
  return { checked: rows.length, failed };
}

/* ------------------------------ notices ------------------------------ */

async function noticeContext(row) {
  const invoice = await prisma.billingInvoice.findUnique({
    where: { id: row.invoiceId },
    select: { number: true, parentId: true, centerId: true, parent: { select: { name: true, email: true } }, center: { select: { subscriberAccountId: true } } },
  });
  return invoice && { ...invoice, label: invoiceNumber(invoice), parentName: invoice.parent.name || invoice.parent.email };
}

/** The center's admins: its own, and its subscriber account's. */
async function centerAdminIds(invoice) {
  const users = await prisma.user.findMany({
    where: {
      disabled: false,
      id: { not: invoice.parentId },
      AND: [
        { OR: [{ role: "ADMIN" }, { roles: { has: "ADMIN" } }] },
        {
          OR: [
            { centers: { some: { centerId: invoice.centerId } } },
            ...(invoice.center.subscriberAccountId ? [{ subscriberAccountId: invoice.center.subscriberAccountId }] : []),
          ],
        },
      ],
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

/** In-app notice to each person. Never fails the payment. */
async function tell(ids, row, { title, body, link }) {
  for (const recipientId of ids) {
    try {
      const notification = await prisma.notification.create({ data: { recipientId, type: "SYSTEM", title, body, link, metadata: { onlinePaymentId: row.id } } });
      emitNotification(recipientId, notification);
    } catch (err) {
      console.error("online payment notice", err?.message);
    }
  }
}

async function tellPaid(row) {
  const invoice = await noticeContext(row);
  if (!invoice) return;
  await tell([invoice.parentId], row, { title: "Payment received", body: `Thank you. ${money(row.amountCents)} was paid on invoice ${invoice.label}.`, link: "/parent/billing" });
}

async function tellFailed(row) {
  const invoice = await noticeContext(row);
  if (!invoice) return;
  const amount = money(row.amountCents);
  await tell([invoice.parentId], row, {
    title: "Your payment didn't go through",
    body: `The ${amount} payment on invoice ${invoice.label} failed. Please pay again from your Billing page.`,
    link: "/parent/billing",
  });
  await tell(await centerAdminIds(invoice), row, {
    title: "A parent's payment failed",
    body: `${invoice.parentName}: ${amount} on invoice ${invoice.label} didn't go through.`,
    link: `/admin/billing?centerId=${invoice.centerId}`,
  });
}

async function tellTakenBack(row, cents) {
  const invoice = await noticeContext(row);
  if (!invoice) return;
  await tell([invoice.parentId], row, {
    title: "A payment was returned",
    body: `${money(cents)} on invoice ${invoice.label} was returned or disputed through your bank, so it shows as owed again.`,
    link: "/parent/billing",
  });
  await tell(await centerAdminIds(invoice), row, {
    title: "A parent's payment was returned",
    body: `${invoice.parentName}: ${money(cents)} on invoice ${invoice.label} was returned or disputed. Check it in your Stripe account.`,
    link: `/admin/billing?centerId=${invoice.centerId}`,
  });
}

/* ------------------------------ helpers ------------------------------ */

/** What to show for an error: our own messages as they are, Stripe's go to the log. */
function paymentError(err) {
  if (err?.expose) return { status: err.status, error: err.message };
  const code = String(err?.stripe?.code || "");
  const message = String(err?.stripe?.message || err?.message || "");
  console.error("stripe", code, message);
  if (code.startsWith("non_connect_platform") || message.includes("signed up for Connect")) {
    return { status: 503, error: "Ameris Solutions hasn't turned on center payments in Stripe yet. Please contact Ameris support." };
  }
  return { status: 502, error: "Stripe couldn't complete that just now. Please try again in a few minutes." };
}

/** The address the person is using, so Stripe sends them back still signed in. */
function requestOrigin(req) {
  const first = (value) => String(value || "").split(",")[0].trim();
  const host = first(req.headers["x-forwarded-host"]) || first(req.headers.host);
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  return `${local ? first(req.headers["x-forwarded-proto"]) || "http" : "https"}://${host}`;
}

module.exports = {
  checkOnlinePayments,
  connectionStatus,
  getConnection,
  handleConnectEvent,
  paymentError,
  requestOrigin,
  serializeConnection,
  startConnection,
  startPayment,
  syncOnlinePayment,
};
