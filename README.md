# HyperCopy: copy-trading dos melhores traders da Hyperliquid

Bot que escolhe automaticamente os melhores traders do leaderboard da Hyperliquid, calcula a exposição média ponderada deles e replica-a na tua conta, com limites de risco. Inclui um dashboard em estilo glassy para acompanhar tudo em tempo real.

> ⚠️ **Não é aconselhamento financeiro.** Desempenho passado não garante resultados futuros. Perps alavancados podem perder todo o capital. Começa sempre em `MODE=paper`, depois testnet, e só depois mainnet com pouco dinheiro.

## Como funciona

1. **Seleção de líderes** (a cada `LEADER_REFRESH_MINUTES`): lê o leaderboard público e filtra quem tem:
   - lucro positivo na semana, no mês e desde sempre;
   - capital ≥ `MIN_ACCOUNT_VALUE` e volume mensal ≥ `MIN_MONTH_VOLUME`;
   - rotação (volume/capital) ≤ `MAX_TURNOVER`, para excluir market makers e HFT, cujas posições mudam depressa demais para serem copiadas.

   A pontuação combina ROI do mês, da semana e total (com `tanh` para que ROIs absurdos de contas com sorte não dominem). Os `TOP_N` melhores ficam com peso proporcional à pontuação.
2. **Portefólio-alvo** (a cada `POLL_SECONDS`): para cada líder calcula `notional / capital` por moeda e faz a média ponderada. Multiplica pelo teu capital × `COPY_SCALE`.
3. **Risco**: máximo por moeda (`MAX_POSITION_PCT`), alavancagem total (`MAX_LEVERAGE`), consenso mínimo (`MIN_LEADERS_AGREE`), lista de moedas bloqueadas e um **kill-switch** que fecha tudo se perderes mais de `MAX_DAILY_LOSS_PCT` num dia.
4. **Execução**: ordens de mercado só quando a diferença para o alvo ultrapassa `REBALANCE_THRESHOLD`. Primeiro as reduções, depois os aumentos.

## Começar (modo paper, sem chave)

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env             # Windows: copy .env.example .env
python -m bot
```

Abre **http://127.0.0.1:8000**. O modo paper usa preços e posições reais dos líderes, mas simula as tuas ordens (com taxas de taker). O estado fica guardado em `data/`.

Para ver só o design do dashboard com dados fictícios, abre `dashboard/index.html` diretamente no browser.

## Passar a live

1. Em [app.hyperliquid.xyz/API](https://app.hyperliquid.xyz/API) cria uma **API wallet**. Pode negociar mas **não pode levantar fundos**. Nunca uses a chave privada da tua carteira principal.
2. No `.env`:
   ```
   MODE=live
   NETWORK=testnet          # testa primeiro!
   HL_PRIVATE_KEY=0x...     # chave da API wallet
   HL_ACCOUNT_ADDRESS=0x... # endereço da conta principal
   ```
3. `python -m bot`. Quando estiver tudo bem em testnet, muda para `NETWORK=mainnet`.

O `.env` está no `.gitignore`. **Nunca faças commit da chave.**

## Correr 24/7

O bot tem de estar sempre ligado, por isso o GitHub serve para guardar o código e correr os testes (CI), não para o executar. Usa um VPS ou um servidor caseiro:

```bash
docker build -t hypercopy .
docker run -d --restart unless-stopped --env-file .env \
  -e DASHBOARD_TOKEN=um-token-longo -p 127.0.0.1:8000:8000 -v $(pwd)/data:/app/data hypercopy
```

Se expuseres o dashboard à internet, define `DASHBOARD_TOKEN` (é obrigatório fora de localhost) e põe-no atrás de HTTPS.

## Dashboard

- **Capital e gráfico** com 1h / 24h / 7d / tudo e tooltip.
- **PnL do dia, alavancagem, posições, líderes** em cartões.
- **Posições**: tamanho, entrada, preço, PnL e uma barra com o progresso face ao alvo.
- **Traders seguidos**: peso, ROI da semana e do mês, capital e posições atuais, com link para o explorer.
- **Atividade**: ordens executadas e eventos do bot.
- Botões **Pausar/Retomar**, **Atualizar líderes** e **Fechar tudo** (com confirmação).

## Estrutura

```
bot/
  config.py       configuração (.env)
  hl_client.py    API pública da Hyperliquid (só leitura)
  leaderboard.py  filtros e pontuação dos traders
  strategy.py     portefólio-alvo e ordens (lógica pura, testada)
  executor.py     PaperExecutor e LiveExecutor (SDK oficial)
  engine.py       ciclo principal, risco, histórico
  server.py       API FastAPI + dashboard
dashboard/        HTML/CSS/JS sem dependências
tests/            pytest
```

## Testes

```bash
pip install pytest
python -m pytest -q
```

## Limitações conhecidas

- Copiar com 15 s de atraso tem custo: os líderes entram a preços melhores do que tu.
- O leaderboard (`stats-data.hyperliquid.xyz`) é o endpoint usado pelo site oficial, mas não está documentado e pode mudar.
- Só perps (não spot). Margem cruzada, modo one-way.
