# Red Sea Push — alarme da Agenda com o app fechado

Robô na Cloudflare (grátis) que roda **a cada minuto**, lê as agendas no Firestore e manda um push (Firebase Cloud Messaging) na hora certa.
Sem este robô, o alarme só toca com o Red Sea aberto.

## Passo a passo

### 1) Firebase (projeto `redsea-digital`)
1. Console do Firebase → ⚙️ Configurações do projeto → aba **Cloud Messaging**.
2. Em **Certificados push da Web**, clique em **Gerar par de chaves** e copie a **chave pública** (começa com `B`). Ela é pública: pode mandar no chat. Ela entra na constante `PUSH_VAPID` do `index.html`.
3. Confira que a **API Firebase Cloud Messaging (V1)** está **Ativada** (na mesma aba).
4. Console do Google Cloud (mesmo projeto) → **IAM e administrador → Contas de serviço → Criar conta de serviço** (nome: `redsea-push`).
   Funções: **Usuário do Cloud Datastore** e **Administrador da API Firebase Cloud Messaging**.
5. Abra a conta criada → **Chaves → Adicionar chave → JSON**. Um arquivo `.json` é baixado.
   ⚠️ Esse arquivo é um **segredo**: não envie no chat, não suba no GitHub.

### 2) Cloudflare
1. Crie a conta grátis em dash.cloudflare.com → **Workers & Pages → Create → Create Worker** (nome `redsea-push`) → **Deploy** → **Edit code**.
2. Apague o código de exemplo e cole o conteúdo de `push-worker/worker.js` → **Deploy**.
3. **Storage & Databases → KV → Create** (nome `redsea-push-state`). Volte ao Worker → **Settings → Bindings → Add → KV namespace**: variável `STATE`, escolha o namespace criado.
4. **Settings → Variables and Secrets → Add**: tipo **Secret**, nome `SA_JSON`, valor = **todo o conteúdo** do arquivo `.json` baixado.
5. **Settings → Trigger Events → Cron Triggers → Add**: `* * * * *`.

### 3) No Red Sea
1. Em cada aparelho: aba **Agenda → 📲 Ativar alarme com o app fechado** e permitir as notificações.
2. Teste: crie um compromisso para daqui a 3 minutos, **feche o Red Sea** e aguarde.

## Como funciona
- O app guarda o token do aparelho em `usuarios/{uid}.pushTokens`.
- O robô busca os usuários com `pushOn = true`, vê os compromissos de cada um e dispara quando chega a hora (ou o "avisar antes").
- Também envia os compromissos criados na aba **Agendamento** para o analista e o consultor, mesmo que eles ainda não tenham aberto o app.
- Se o Red Sea estiver aberto e visível, o próprio app toca o alarme na tela e o push não duplica.
- Cada aviso é registrado no KV para não repetir.

## Limites
- Computador: o Chrome/Edge precisa estar rodando (pode não ter nenhuma aba do Red Sea).
- iPhone: só com o Red Sea adicionado à tela de início (iOS 16.4+).
- Precisão: ±1 minuto.
