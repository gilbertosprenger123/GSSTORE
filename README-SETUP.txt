GSSTORE — publicação Cloudflare Workers + MisticPay

IMPORTANTE
- Nunca coloque a chave secreta sk_ no index.html, GitHub ou neste pacote.
- A MisticPay não oferece sandbox segundo a documentação atual. Testes podem gerar cobranças reais; use cautela.
- A confirmação usa POST /api/transactions/check e só considera pago quando transactionState = COMPLETO.

CONFIGURAÇÃO
1. Publique este projeto como Worker na Cloudflare.
2. Em Worker > Settings > Variables and Secrets, adicione:
   MISTIC_CLIENT_ID = sua chave pública pk_...
   MISTIC_CLIENT_SECRET = sua chave secreta sk_...
   Marque MISTIC_CLIENT_SECRET como Secret.
3. Faça redeploy.
4. No index.html, os botões de compra chamam /api/create, exibem QR/copia-e-cola e consultam /api/check. Após confirmação, abrem o WhatsApp com o plano.

A chave criada no painel precisa ter TRANSACTION_CREATE e TRANSACTION_READ.
