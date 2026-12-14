import { apiJson } from "@/lib/api";
import { useRouter } from "next/router";
import { useCallback, useEffect, useState } from "react";

// Admin Billing: the center connects its own Stripe account here so parents can
// pay online. Business and bank details are typed on Stripe's page, never here.

const COPY = {
  NOT_CONNECTED: {
    label: "Not connected",
    tone: "bg-gray-100 text-gray-700",
    text: "Let parents pay their invoices by card or bank account. Payments go straight to this center's own Stripe account, and the center pays Stripe's fees.",
    action: "Connect Stripe",
  },
  NEEDS_INFO: {
    label: "Needs more info",
    tone: "bg-amber-100 text-amber-800",
    text: "Stripe still needs some details before parents can pay online.",
    action: "Finish Setup",
  },
  REVIEW: {
    label: "Stripe is reviewing",
    tone: "bg-sky-100 text-sky-800",
    text: "Stripe has this center's details and is checking them. Parents can pay online once that's done.",
    action: "Review Details",
  },
  READY: { label: "Ready", tone: "bg-emerald-100 text-emerald-800" },
};

export default function OnlinePaymentsCard({ centerId }) {
  const router = useRouter();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(
    (refresh) => apiJson(`/api/v1/billing/stripe-connect?centerId=${encodeURIComponent(centerId)}${refresh ? "&refresh=1" : ""}`),
    [centerId],
  );

  // Shows what we know, then asks Stripe while the setup isn't finished.
  const returned = router.query.stripe === "return";
  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setError("");
    (async () => {
      try {
        const first = await load(false);
        if (cancelled) return;
        setInfo(first);
        if (returned || ["NEEDS_INFO", "REVIEW"].includes(first.status)) {
          const fresh = await load(true);
          if (!cancelled) setInfo(fresh);
        }
      } catch (e) {
        if (!cancelled) setError(e.message || "Failed to check online payments");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load, returned]);

  async function connect() {
    setBusy("connect");
    setError("");
    try {
      const { url } = await apiJson("/api/v1/billing/stripe-connect", { method: "POST", body: JSON.stringify({ centerId }) });
      window.location.assign(url);
    } catch (e) {
      setError(e.message || "Failed to open Stripe");
      setBusy("");
    }
  }

  async function refresh() {
    setBusy("refresh");
    setError("");
    try {
      setInfo(await load(true));
    } catch (e) {
      setError(e.message || "Failed to check online payments");
    }
    setBusy("");
  }

  // Nothing to offer until the site itself has Stripe keys.
  if ((!info && !error) || info?.status === "NOT_AVAILABLE") return null;
  const copy = COPY[info?.status];
  const secondary = "rounded-lg border border-blue-300 px-4 py-2 text-sm font-bold text-blue-700 hover:bg-blue-50 disabled:opacity-60 dark:text-blue-200 dark:hover:bg-gray-800";

  return (
    <section aria-label="Online payments" className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 max-w-2xl flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-black text-[#0b2a5b] dark:text-blue-100">Online Payments</h2>
            {copy ? <span className={`rounded-md px-2.5 py-1 text-xs font-bold ${copy.tone}`}>{copy.label}</span> : null}
            {info?.testMode ? <span className="rounded-md bg-purple-100 px-2.5 py-1 text-xs font-bold text-purple-800">Test mode</span> : null}
          </div>
          {copy ? (
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
              {info.status === "READY"
                ? `Parents can pay by ${info.bankEnabled ? "card or bank account" : "card"}. Refunds and payouts are in your Stripe account.`
                : copy.text}
            </p>
          ) : null}
          {error ? <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300">{error}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {["NEEDS_INFO", "REVIEW"].includes(info?.status) ? (
            <button type="button" onClick={refresh} disabled={Boolean(busy)} className={secondary}>{busy === "refresh" ? "Checking..." : "Check Again"}</button>
          ) : null}
          {info?.status === "READY" ? (
            <a href="https://dashboard.stripe.com" target="_blank" rel="noreferrer" className={secondary}>Open Stripe</a>
          ) : null}
          {copy?.action ? (
            <button type="button" onClick={connect} disabled={Boolean(busy)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">
              {busy === "connect" ? "Opening Stripe..." : copy.action}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
