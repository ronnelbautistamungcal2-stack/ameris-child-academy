import { Modal } from "@/components/training/trainingUi";
import { apiJson } from "@/lib/api";
import { formatLongDate, formatMoney } from "@/lib/tuitionBilling";
import { useState } from "react";

// A parent chooses the invoice and amount, then pays on Stripe's own page.
// statements: the ones that can be paid now (payableCents above zero).

const control = "mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800";

export default function PayInvoiceDialog({ statements, initialId, payByBank, onClose }) {
  const [invoiceId, setInvoiceId] = useState(initialId || statements[0]?.invoiceId || "");
  const chosen = statements.find((s) => s.invoiceId === invoiceId) || statements[0];
  const [mode, setMode] = useState("full");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const severalCenters = new Set(statements.map((s) => s.centerName)).size > 1;

  async function pay() {
    setOpening(true);
    setError("");
    try {
      const { url } = await apiJson(`/api/v1/billing/invoices/${chosen.invoiceId}/pay`, {
        method: "POST",
        body: JSON.stringify(mode === "part" ? { amount: amount || "0" } : {}),
      });
      window.location.assign(url);
    } catch (e) {
      setError(e.message || "Failed to open the payment page");
      setOpening(false);
    }
  }

  return (
    <Modal
      title="Pay Invoice"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-5 py-2 text-sm font-bold">Cancel</button>
          <button type="button" onClick={pay} disabled={opening || !chosen} className="rounded-lg bg-[#0f2d57] px-5 py-2 text-sm font-bold text-white disabled:opacity-60">
            {opening ? "Opening..." : "Continue to Payment"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div> : null}
        <label className="block text-sm font-bold">
          Invoice
          <select value={chosen?.invoiceId || ""} onChange={(e) => { setInvoiceId(e.target.value); setError(""); }} className={control}>
            {statements.map((s) => (
              <option key={s.invoiceId} value={s.invoiceId}>
                {s.number} · {severalCenters ? `${s.centerName} · ` : ""}due {formatLongDate(s.dueDate)} · {formatMoney(s.payableCents)}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend className="text-sm font-bold">Amount</legend>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="radio" name="pay-amount" checked={mode === "full"} onChange={() => setMode("full")} />
            Everything owed: <strong>{formatMoney(chosen?.payableCents)}</strong>
          </label>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="radio" name="pay-amount" checked={mode === "part"} onChange={() => setMode("part")} />
            Another amount
          </label>
          {mode === "part" ? (
            <input type="number" min="0.5" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to pay ($)" placeholder="0.00" className={`${control} max-w-[12rem]`} />
          ) : null}
        </fieldset>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          You&apos;ll pay on Stripe&apos;s secure page {payByBank ? "by card or bank account. Bank payments take a few business days to clear." : "by card."}
        </p>
      </div>
    </Modal>
  );
}
