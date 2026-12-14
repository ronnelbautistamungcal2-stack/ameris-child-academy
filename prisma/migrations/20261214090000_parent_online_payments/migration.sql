-- Parent online payments: each center's own Stripe account, and the payments
-- parents make with it. Adds only; existing payments are unchanged.
CREATE TABLE "CenterStripeAccount" (
    "id" TEXT NOT NULL,
    "centerId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "detailsSubmitted" BOOLEAN NOT NULL DEFAULT false,
    "chargesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "bankEnabled" BOOLEAN NOT NULL DEFAULT false,
    "connectedById" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CenterStripeAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CenterStripeAccount_centerId_key" ON "CenterStripeAccount"("centerId");
CREATE UNIQUE INDEX "CenterStripeAccount_accountId_key" ON "CenterStripeAccount"("accountId");
ALTER TABLE "CenterStripeAccount" ADD CONSTRAINT "CenterStripeAccount_centerId_fkey" FOREIGN KEY ("centerId") REFERENCES "Center"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "OnlinePayment" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "payerId" TEXT,
    "accountId" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "checkoutSessionId" TEXT,
    "paymentIntentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "methodLabel" TEXT,
    "failureMessage" TEXT,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "disputedCents" INTEGER NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OnlinePayment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OnlinePayment_checkoutSessionId_key" ON "OnlinePayment"("checkoutSessionId");
CREATE INDEX "OnlinePayment_invoiceId_idx" ON "OnlinePayment"("invoiceId");
CREATE INDEX "OnlinePayment_paymentIntentId_idx" ON "OnlinePayment"("paymentIntentId");
CREATE INDEX "OnlinePayment_status_idx" ON "OnlinePayment"("status");
ALTER TABLE "OnlinePayment" ADD CONSTRAINT "OnlinePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "BillingInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Money returned on an online payment (refunds and bank reversals).
ALTER TABLE "BillingPayment" ADD COLUMN "onlinePaymentId" TEXT;
ALTER TABLE "BillingPayment" ADD COLUMN "returnedCents" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX "BillingPayment_onlinePaymentId_key" ON "BillingPayment"("onlinePaymentId");
ALTER TABLE "BillingPayment" ADD CONSTRAINT "BillingPayment_onlinePaymentId_fkey" FOREIGN KEY ("onlinePaymentId") REFERENCES "OnlinePayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
