
const PLANS = {
  individual_1: { name: "Plano individual — 1 dispositivo — 1 dia", amount: 21.70 },
  individual_7: { name: "Plano individual — 1 dispositivo — 7 dias", amount: 41.70 },
  individual_15: { name: "Plano individual — 1 dispositivo — 15 dias", amount: 71.70 },
  individual_30: { name: "Plano individual — 1 dispositivo — 30 dias", amount: 101.70 },
  multi_15: { name: "Plano 5 acessos — até 5 dispositivos — 15 dias", amount: 100.70 },
  multi_30: { name: "Plano 5 acessos — até 5 dispositivos — 30 dias", amount: 150.70 }
};

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8"
    }
  });

function basicAuth(env) {
  if (!env.MISTIC_CLIENT_ID || !env.MISTIC_CLIENT_SECRET) {
    throw new Error("Configure os Secrets da MisticPay.");
  }

  return "Basic " + btoa(
    `${env.MISTIC_CLIENT_ID}:${env.MISTIC_CLIENT_SECRET}`
  );
}

function validarCPF(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;

  let soma = 0;

  for (let i = 0; i < 9; i++) {
    soma += Number(cpf[i]) * (10 - i);
  }

  let digito = (soma * 10) % 11;
  if (digito === 10) digito = 0;
  if (digito !== Number(cpf[9])) return false;

  soma = 0;

  for (let i = 0; i < 10; i++) {
    soma += Number(cpf[i]) * (11 - i);
  }

  digito = (soma * 10) % 11;
  if (digito === 10) digito = 0;

  return digito === Number(cpf[10]);
}

function normalizarNome(nome) {
  return nome.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

async function hashCPF(cpf, env) {
  if (!env.CPF_HASH_SECRET) {
    throw new Error("Configure o segredo CPF_HASH_SECRET.");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.CPF_HASH_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(cpf)
  );

  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

// Consulta o pagamento na MisticPay
async function consultarMisticPay(transactionId, env) {
  const response = await fetch(
    "https://api.misticpay.com/api/transactions/check",
    {
      method: "POST",
      headers: {
        "Authorization": basicAuth(env),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ transactionId })
    }
  );

  const result = await response.json();

  if (!response.ok) {
    throw new Error(
      result.message || result.code || "Falha ao consultar a MisticPay."
    );
  }

  const transaction =
    result.transaction ||
    result.data?.transaction ||
    result.data ||
    {};

  return String(
    transaction.transactionState ||
    transaction.status ||
    "PENDENTE"
  ).toUpperCase();
}

// Atualiza o pedido sem rebaixar um pagamento já aprovado
async function atualizarStatus(transactionId, status, env) {
  const atual = await env.DB.prepare(
    "SELECT status FROM pedidos WHERE transaction_id = ?"
  ).bind(transactionId).first();

  if (!atual) return;

  const statusFinal =
    atual.status === "COMPLETO" ? "COMPLETO" : status;

  await env.DB.prepare(
    "UPDATE pedidos SET status = ? WHERE transaction_id = ?"
  ).bind(statusFinal, transactionId).run();
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith("/api/") && !env.DB) {
        return json({ error: "Banco de dados não conectado." }, 500);
      }

      // CRIAR PEDIDO E PIX
      if (url.pathname === "/api/create" && request.method === "POST") {
        const body = await request.json();

        const plan = PLANS[body.planId];
        const name = String(body.payerName || "").trim().slice(0, 100);
        const document = String(body.payerDocument || "").replace(/\D/g, "");

        if (!plan) return json({ error: "Plano inválido." }, 400);

        if (name.length < 2 || !validarCPF(document)) {
          return json({ error: "Informe nome e CPF válido." }, 400);
        }

        const cpfHash = await hashCPF(document, env);
        const transactionId = `GSSTORE-${crypto.randomUUID()}`;

        await env.DB.prepare(`
          INSERT INTO pedidos
          (transaction_id, nome, cpf_hash, plano, valor, status)
          VALUES (?, ?, ?, ?, ?, 'PENDENTE')
        `).bind(
          transactionId,
          name,
          cpfHash,
          plan.name,
          plan.amount
        ).run();

        try {
          const response = await fetch(
            "https://api.misticpay.com/api/transactions/create",
            {
              method: "POST",
              headers: {
                "Authorization": basicAuth(env),
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                amount: plan.amount,
                payerName: name,
                payerDocument: document,
                transactionId,
                description: `GSSTORE - ${plan.name}`
              })
            }
          );

          const result = await response.json();

          if (!response.ok) {
            await env.DB.prepare(
              "DELETE FROM pedidos WHERE transaction_id = ?"
            ).bind(transactionId).run();

            return json({
              error: result.message || result.code || "Erro ao gerar PIX."
            }, response.status);
          }

          const data = result.data || {};
          const providerId = String(data.transactionId || transactionId);

          await env.DB.prepare(
            "UPDATE pedidos SET transaction_id = ? WHERE transaction_id = ?"
          ).bind(providerId, transactionId).run();

          return json({
            transactionId: providerId,
            amount: plan.amount,
            planName: plan.name,
            copyPaste: data.copyPaste || null,
            qrCodeBase64: data.qrCodeBase64 || null,
            qrcodeUrl: data.qrcodeUrl || null
          });

        } catch (error) {
          await env.DB.prepare(
            "DELETE FROM pedidos WHERE transaction_id = ?"
          ).bind(transactionId).run();

          throw error;
        }
      }

      // CONSULTAR PAGAMENTO
      if (url.pathname === "/api/check" && request.method === "POST") {
        const body = await request.json();
        const transactionId = String(body.transactionId || "").trim();

        if (!/^[A-Za-z0-9_-]{1,150}$/.test(transactionId)) {
          return json({ error: "Transação inválida." }, 400);
        }

        // Só permite consultar transações registradas na GSSTORE
        const pedido = await env.DB.prepare(
          "SELECT status FROM pedidos WHERE transaction_id = ?"
        ).bind(transactionId).first();

        if (!pedido) {
          return json({ error: "Pedido não encontrado." }, 404);
        }

        if (pedido.status === "COMPLETO") {
          return json({ paid: true, status: "COMPLETO" });
        }

        const status = await consultarMisticPay(transactionId, env);

        await atualizarStatus(transactionId, status, env);

        const statusFinal = status === "COMPLETO"
          ? "COMPLETO"
          : status;

        return json({
          paid: statusFinal === "COMPLETO",
          status: statusFinal
        });
      }

      // HISTÓRICO DE COMPRAS POR NOME E CPF
      if (url.pathname === "/api/history" && request.method === "POST") {
        const body = await request.json();

        const name = String(body.name || "").trim().slice(0, 100);
        const document = String(body.cpf || "").replace(/\D/g, "");

        if (name.length < 2 || !validarCPF(document)) {
          return json({ error: "Informe nome e CPF válidos." }, 400);
        }

        const cpfHash = await hashCPF(document, env);
        const nomeBusca = normalizarNome(name);

        const result = await env.DB.prepare(`
          SELECT transaction_id, nome, plano, valor, status, criado_em
          FROM pedidos
          WHERE cpf_hash = ?
          ORDER BY criado_em DESC
          LIMIT 20
        `).bind(cpfHash).all();

        const encontrados = (result.results || [])
          .filter(p => normalizarNome(p.nome) === nomeBusca);

        const pedidos = [];

        // Reconsulta os pedidos pendentes na MisticPay
        for (const p of encontrados) {
          let status = p.status;

          if (status !== "COMPLETO") {
            try {
              status = await consultarMisticPay(p.transaction_id, env);
              await atualizarStatus(p.transaction_id, status, env);
            } catch (error) {
              // Se a consulta falhar, mantém o status salvo.
              status = p.status;
            }
          }

          pedidos.push({
            plano: p.plano,
            valor: p.valor,
            status,
            data: p.criado_em
          });
        }

        return json({ pedidos });
      }

      return url.pathname.startsWith("/api/")
        ? json({ error: "Rota não encontrada." }, 404)
        : env.ASSETS.fetch(request);

    } catch (error) {
      return json({
        error: error.message || "Erro interno."
      }, 500);
    }
  }
};
