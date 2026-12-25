const PLANS = {
  individual_1: { name: "Plano individual — 1 dispositivo — 1 dia", amount: 20.00 },
  individual_7: { name: "Plano individual — 1 dispositivo — 7 dias", amount: 40.00 },
  individual_15: { name: "Plano individual — 1 dispositivo — 15 dias", amount: 70.00 },
  individual_30: { name: "Plano individual — 1 dispositivo — 30 dias", amount: 100.00 },
  multi_15: { name: "Plano 5 acessos — até 5 dispositivos — 15 dias", amount: 99.00 },
  multi_30: { name: "Plano 5 acessos — até 5 dispositivos — 30 dias", amount: 149.00 }
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

function basicAuth(env) {
  if (!env.MISTIC_CLIENT_ID || !env.MISTIC_CLIENT_SECRET) throw new Error("Configure MISTIC_CLIENT_ID e MISTIC_CLIENT_SECRET nos Secrets do Worker.");
  return "Basic " + btoa(`${env.MISTIC_CLIENT_ID}:${env.MISTIC_CLIENT_SECRET}`);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/create" && request.method === "POST") {
        const body = await request.json();
        const plan = PLANS[body.planId];
        const name = String(body.payerName || "").trim().slice(0, 100);
        const document = String(body.payerDocument || "").replace(/\D/g, "");
        if (!plan) return json({ error: "Plano inválido." }, 400);
        if (name.length < 2 || document.length !== 11) return json({ error: "Informe nome e CPF válido para gerar o PIX." }, 400);
        const transactionId = `GSSTORE-${crypto.randomUUID()}`;
        const response = await fetch("https://api.misticpay.com/api/transactions/create", {
          method: "POST",
          headers: { "Authorization": basicAuth(env), "Content-Type": "application/json" },
          body: JSON.stringify({ amount: plan.amount, payerName: name, payerDocument: document, transactionId, description: `GSSTORE - ${plan.name}` })
        });
        const result = await response.json();
        if (!response.ok) return json({ error: result.message || result.code || "Não foi possível gerar o PIX." }, response.status);
        const data = result.data || {};
        return json({ transactionId: data.transactionId || transactionId, amount: plan.amount, planName: plan.name, copyPaste: data.copyPaste || null, qrCodeBase64: data.qrCodeBase64 || null, qrcodeUrl: data.qrcodeUrl || null });
      }
      if (url.pathname === "/api/check" && request.method === "POST") {
        const body = await request.json();
        const transactionId = String(body.transactionId || "").trim();
        if (!transactionId || !transactionId.startsWith("GSSTORE-") && !/^\d/.test(transactionId)) return json({ error: "Transação inválida." }, 400);
        const response = await fetch("https://api.misticpay.com/api/transactions/check", {
          method: "POST",
          headers: { "Authorization": basicAuth(env), "Content-Type": "application/json" },
          body: JSON.stringify({ transactionId })
        });
        const result = await response.json();
        if (!response.ok) return json({ error: result.message || result.code || "Falha ao consultar pagamento." }, response.status);
        const transaction = result.transaction || result.data?.transaction || {};
        return json({ paid: transaction.transactionState === "COMPLETO", status: transaction.transactionState || "PENDENTE" });
      }
      return url.pathname.startsWith("/api/") ? json({ error: "Rota não encontrada." }, 404) : env.ASSETS.fetch(request);
    } catch (error) {
      return json({ error: error.message || "Erro interno." }, 500);
    }
  }
};
