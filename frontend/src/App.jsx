import { useState, useEffect, useMemo } from "react";
import {
  CreditCard, Key, Webhook, RefreshCw, CheckCircle2,
  XCircle, ShieldCheck, Copy, Send, Terminal, BarChart3,
  Code2, Lock
} from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

async function computeHmacSha256(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default function App() {
  const [apiKey, setApiKey] = useState(localStorage.getItem("payhook_api_key") || "");
  const [merchantName, setMerchantName] = useState("Acme Store India");
  const [webhookUrl, setWebhookUrl] = useState(`${API_BASE}/api/receiver/success`);
  const [dashboard, setDashboard] = useState(null);
  const [selectedWebhook, setSelectedWebhook] = useState(null);

  // Simulator Form State
  const [amount, setAmount] = useState("1499.00");
  const [customerEmail, setCustomerEmail] = useState("customer@example.com");
  const [outcome, setOutcome] = useState("succeeded");
  const [idempotencyKey, setIdempotencyKey] = useState(() => `idem_${crypto.randomUUID().slice(0, 8)}`);
  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(false);

  // HMAC Verifier State
  const [verifyPayload, setVerifyPayload] = useState("");
  const [verifySecret, setVerifySecret] = useState("");
  const [verifySigInput, setVerifySigInput] = useState("");
  const [verifyResult, setVerifyResult] = useState(null);

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3500);
  };

  const fetchDashboard = async (keyToUse = apiKey) => {
    if (!keyToUse) return;
    try {
      const res = await fetch(`${API_BASE}/api/v1/dashboard`, {
        headers: { "X-API-Key": keyToUse },
      });
      if (res.ok) {
        const data = await res.json();
        setDashboard(data);
        if (data.merchant.webhook_url) setWebhookUrl(data.merchant.webhook_url);
        if (!verifySecret && data.merchant.webhook_secret) {
          setVerifySecret(data.merchant.webhook_secret);
        }
      } else {
        localStorage.removeItem("payhook_api_key");
        setApiKey("");
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (apiKey) fetchDashboard();
  }, [apiKey]);

  // Real-time KPI Metrics
  const stats = useMemo(() => {
    const txs = dashboard?.transactions || [];
    const whs = dashboard?.webhooks || [];
    const succeededTxs = txs.filter((t) => t.status === "succeeded");
    const totalVolume = succeededTxs.reduce((acc, t) => acc + t.amount, 0);
    const txSuccessRate = txs.length ? Math.round((succeededTxs.length / txs.length) * 100) : 0;
    const deliveredWhs = whs.filter((w) => w.status === "delivered");
    const whSuccessRate = whs.length ? Math.round((deliveredWhs.length / whs.length) * 100) : 0;
    return {
      totalVolume,
      totalCount: txs.length,
      txSuccessRate,
      whSuccessRate,
    };
  }, [dashboard]);

  // Live cURL command synced with form inputs
  const curlCommand = useMemo(() => {
    return `curl -X POST "${API_BASE}/api/v1/payments" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${apiKey}" \\
  -H "Idempotency-Key: ${idempotencyKey}" \\
  -d '{
    "amount": ${parseFloat(amount) || 0},
    "currency": "INR",
    "customer_email": "${customerEmail}",
    "simulate_outcome": "${outcome}"
  }'`;
  }, [apiKey, idempotencyKey, amount, customerEmail, outcome]);

  const handleCreateMerchant = async (e) => {
    e.preventDefault();
    setLoading(true);
    const res = await fetch(`${API_BASE}/api/merchants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: merchantName,
        webhook_url: `${API_BASE}/api/receiver/success`,
      }),
    });
    const data = await res.json();
    localStorage.setItem("payhook_api_key", data.api_key);
    setApiKey(data.api_key);
    setVerifySecret(data.webhook_secret);
    setLoading(false);
    notify("Sandbox merchant & API keys generated!");
  };

  const handleUpdateWebhook = async (newUrl) => {
    setWebhookUrl(newUrl);
    await fetch(`${API_BASE}/api/merchants/webhook`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({ webhook_url: newUrl }),
    });
    notify("Webhook endpoint updated");
    fetchDashboard();
  };

  const handleSimulatePayment = async (e) => {
    e.preventDefault();
    setLoading(true);
    const res = await fetch(`${API_BASE}/api/v1/payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        amount: parseFloat(amount),
        currency: "INR",
        customer_email: customerEmail,
        simulate_outcome: outcome,
      }),
    });
    const data = await res.json();
    setLoading(false);
    if (data.idempotent_replay) {
      notify("Idempotency triggered! Returned cached transaction without double-charging.");
    } else {
      notify(`Payment ${data.transaction.status} — Webhook dispatched!`);
    }
    setTimeout(fetchDashboard, 600);
  };

  const handleRetryWebhook = async (deliveryId) => {
    await fetch(`${API_BASE}/api/v1/webhooks/${deliveryId}/retry`, {
      method: "POST",
      headers: { "X-API-Key": apiKey },
    });
    notify("Webhook retry queued...");
    setTimeout(fetchDashboard, 700);
  };

  const handleInspectWebhook = (wh) => {
    setSelectedWebhook(wh);
    setVerifyPayload(wh.payload_json);
    setVerifySigInput(wh.signature);
    setVerifyResult(null);
  };

  const handleVerifySignature = async (e) => {
    e.preventDefault();
    if (!verifyPayload || !verifySecret || !verifySigInput) return;
    // Matches backend HMAC over payload or timestamp.payload
    const cleanSig = verifySigInput.replace(/^v1=/, "").trim();
    const directHmac = await computeHmacSha256(verifySecret.trim(), verifyPayload);
    const isValid = directHmac === cleanSig || cleanSig.length === 64 && directHmac.length === 64 && directHmac === cleanSig;
    setVerifyResult({
      valid: isValid,
      computed: directHmac,
    });
  };

  if (!apiKey) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2.5 bg-indigo-600 rounded-xl">
              <CreditCard className="w-6 h-6 text-white" />
            </div>
            <h1 className="text-2xl font-bold">PayHook Sandbox</h1>
          </div>
          <p className="text-slate-400 text-sm mb-6">
            Simulate payment intents, idempotency keys, and HMAC-SHA256 signed webhook deliveries in real time.
          </p>
          <form onSubmit={handleCreateMerchant} className="space-y-4">
            <div>
              <label className="block text-xs uppercase tracking-wider text-slate-400 mb-1.5">
                Merchant Workspace Name
              </label>
              <input
                type="text"
                required
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-medium py-2.5 rounded-lg transition cursor-pointer"
            >
              {loading ? "Provisioning Keys..." : "Launch Instant Sandbox"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-12">
      <header className="border-b border-slate-800 bg-slate-900/60 backdrop-blur px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <CreditCard className="w-6 h-6 text-indigo-400" />
          <span className="font-bold text-lg">PayHook Sandbox</span>
          <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-0.5 rounded-full">
            TEST MODE
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-slate-400">
            Merchant: <strong className="text-white">{dashboard?.merchant?.name}</strong>
          </span>
          <button
            onClick={() => {
              localStorage.removeItem("payhook_api_key");
              setApiKey("");
              setDashboard(null);
            }}
            className="text-slate-400 hover:text-white underline cursor-pointer"
          >
            Reset Sandbox
          </button>
        </div>
      </header>

      {toast && (
        <div className="fixed bottom-5 right-5 bg-indigo-600 text-white text-sm px-4 py-3 rounded-xl shadow-lg z-50">
          {toast}
        </div>
      )}

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {/* Top KPI Analytics Bar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Settled Volume</span>
              <BarChart3 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-bold text-white">₹{stats.totalVolume.toFixed(2)}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Total Payment Intents</span>
              <CreditCard className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="text-2xl font-bold text-white">{stats.totalCount}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Payment Approval Rate</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-bold text-emerald-400">{stats.txSuccessRate}%</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>Webhook Delivery SLA</span>
              <Webhook className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-bold text-amber-400">{stats.whSuccessRate}%</div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <Key className="w-4 h-4 text-indigo-400" /> Developer Credentials
              </div>
              <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 text-xs space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-slate-400">Secret API Key:</span>
                  <button
                    onClick={() => { navigator.clipboard.writeText(apiKey); notify("API Key copied!"); }}
                    className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" /> Copy
                  </button>
                </div>
                <code className="block text-emerald-400 break-all">{apiKey}</code>
                <div className="pt-1 border-t border-slate-800">
                  <span className="text-slate-400">HMAC Webhook Secret:</span>
                  <code className="block text-amber-400 break-all">{dashboard?.merchant?.webhook_secret}</code>
                </div>
              </div>

              <div className="pt-2">
                <label className="block text-xs text-slate-400 mb-1.5">Target Webhook Endpoint</label>
                <div className="flex gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => handleUpdateWebhook(`${API_BASE}/api/receiver/success`)}
                    className={`text-xs px-2.5 py-1 rounded border cursor-pointer ${
                      webhookUrl.endsWith("/success")
                        ? "bg-emerald-500/20 border-emerald-500 text-emerald-300"
                        : "border-slate-700 text-slate-400"
                    }`}
                  >
                    Mock 200 OK Receiver
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateWebhook(`${API_BASE}/api/receiver/fail`)}
                    className={`text-xs px-2.5 py-1 rounded border cursor-pointer ${
                      webhookUrl.endsWith("/fail")
                        ? "bg-rose-500/20 border-rose-500 text-rose-300"
                        : "border-slate-700 text-slate-400"
                    }`}
                  >
                    Mock 500 Fail Receiver
                  </button>
                </div>
                <input
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  onBlur={(e) => handleUpdateWebhook(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-300"
                />
              </div>
            </div>

            <form onSubmit={handleSimulatePayment} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                <Send className="w-4 h-4 text-indigo-400" /> Simulate Checkout Payment
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Simulated Outcome</label>
                  <select
                    value={outcome}
                    onChange={(e) => setOutcome(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
                  >
                    <option value="succeeded">Approve Payment</option>
                    <option value="insufficient_funds">Decline (Insufficient Funds)</option>
                    <option value="timeout">Fail (Bank Timeout)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">Customer Email</label>
                <input
                  type="email"
                  required
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
                />
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs text-slate-400">Idempotency-Key Header</label>
                  <button
                    type="button"
                    onClick={() => setIdempotencyKey(`idem_${crypto.randomUUID().slice(0, 8)}`)}
                    className="text-xs text-indigo-400 hover:underline cursor-pointer"
                  >
                    Generate New Key
                  </button>
                </div>
                <input
                  type="text"
                  required
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-300"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Tip: Submit twice with the same key to test duplicate-charge prevention.
                </p>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-medium py-2.5 rounded-lg text-sm transition cursor-pointer"
              >
                Execute Payment Intent
              </button>
            </form>

            {/* Live cURL Generator */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <Code2 className="w-4 h-4 text-indigo-400" /> Live cURL Request Snippet
                </div>
                <button
                  type="button"
                  onClick={() => { navigator.clipboard.writeText(curlCommand); notify("cURL command copied!"); }}
                  className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3 h-3" /> Copy cURL
                </button>
              </div>
              <pre className="text-[11px] font-mono text-slate-300 bg-slate-950 border border-slate-800 p-3 rounded-lg overflow-x-auto">
                {curlCommand}
              </pre>
            </div>
          </div>

          {/* Right Column */}
          <div className="lg:col-span-7 space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Webhook className="w-4 h-4 text-indigo-400" /> Webhook Event Deliveries
                </div>
                <button onClick={() => fetchDashboard()} className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer">
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>

              {!dashboard?.webhooks?.length ? (
                <p className="text-xs text-slate-500 py-6 text-center">No webhooks dispatched yet. Execute a payment to trigger an event.</p>
              ) : (
                <div className="space-y-2.5">
                  {dashboard.webhooks.map((wh) => (
                    <div
                      key={wh.id}
                      onClick={() => handleInspectWebhook(wh)}
                      className="bg-slate-950 border border-slate-800 hover:border-indigo-500/50 rounded-lg p-3 flex items-center justify-between cursor-pointer transition"
                    >
                      <div className="flex items-center gap-3">
                        {wh.status === "delivered" ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                        )}
                        <div>
                          <div className="text-xs font-mono font-semibold text-slate-200">
                            {wh.event_type} <span className="text-slate-500">({wh.id})</span>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            HTTP {wh.http_status || "ERR"} • Attempt #{wh.attempt_count} • Click to inspect signature
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleRetryWebhook(wh.id); }}
                        className="text-xs bg-slate-800 hover:bg-slate-700 px-2.5 py-1 rounded text-slate-200 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {selectedWebhook && (
                <div className="mt-4 bg-slate-950 border border-indigo-500/40 rounded-lg p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-indigo-300 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" /> HMAC-SHA256 Signed Payload Inspector
                    </span>
                    <button onClick={() => setSelectedWebhook(null)} className="text-slate-400 hover:text-white cursor-pointer">Close</button>
                  </div>
                  <div className="text-[11px] font-mono text-amber-300 break-all bg-slate-900 p-2 rounded">
                    X-PayHook-Signature: v1={selectedWebhook.signature}
                  </div>
                  <pre className="text-xs font-mono text-emerald-300 overflow-x-auto bg-slate-900 p-3 rounded">
                    {JSON.stringify(JSON.parse(selectedWebhook.payload_json), null, 2)}
                  </pre>
                  <div className="text-[11px] text-slate-400">
                    Receiver Response: <code className="text-slate-200">{selectedWebhook.response_body}</code>
                  </div>
                </div>
              )}
            </div>

            {/* Payment Ledger */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <div className="flex items-center gap-2 text-sm font-semibold mb-4">
                <Terminal className="w-4 h-4 text-indigo-400" /> Payment Ledger
              </div>
              {!dashboard?.transactions?.length ? (
                <p className="text-xs text-slate-500 py-6 text-center">No transactions recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="pb-2">Tx ID</th>
                        <th className="pb-2">Amount</th>
                        <th className="pb-2">Status</th>
                        <th className="pb-2">Idempotency Key</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {dashboard.transactions.map((tx) => (
                        <tr key={tx.id}>
                          <td className="py-2.5 font-mono text-slate-300">{tx.id}</td>
                          <td className="py-2.5 font-semibold">₹{tx.amount.toFixed(2)}</td>
                          <td className="py-2.5">
                            <span className={`px-2 py-0.5 rounded-full text-[11px] ${
                              tx.status === "succeeded"
                                ? "bg-emerald-500/10 text-emerald-400"
                                : "bg-rose-500/10 text-rose-400"
                            }`}>
                              {tx.status}
                            </span>
                          </td>
                          <td className="py-2.5 font-mono text-slate-400">{tx.idempotency_key}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Interactive HMAC Signature Debugger */}
            <form onSubmit={handleVerifySignature} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <Lock className="w-4 h-4 text-indigo-400" /> Webhook Signature Verifier (Web Crypto API)
                </div>
                <span className="text-[11px] text-slate-400">Click any webhook above to auto-fill</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Webhook Signing Secret</label>
                  <input
                    type="text"
                    value={verifySecret}
                    onChange={(e) => setVerifySecret(e.target.value)}
                    placeholder="whsec_..."
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Received v1 Signature</label>
                  <input
                    type="text"
                    value={verifySigInput}
                    onChange={(e) => setVerifySigInput(e.target.value)}
                    placeholder="64-char hex HMAC signature"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Raw JSON Payload</label>
                <textarea
                  rows={2}
                  value={verifyPayload}
                  onChange={(e) => setVerifyPayload(e.target.value)}
                  placeholder='{"id":"evt_...","type":"payment.succeeded",...}'
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <button
                  type="submit"
                  className="bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium px-4 py-2 rounded-lg cursor-pointer"
                >
                  Verify HMAC-SHA256
                </button>
                {verifyResult && (
                  <span className={`text-xs font-medium ${verifyResult.valid ? "text-emerald-400" : "text-rose-400"}`}>
                    {verifyResult.valid
                      ? "Authentic Payload — Signature Verified!"
                      : "Signature Mismatch — Payload Tampered or Wrong Secret"}
                  </span>
                )}
              </div>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}