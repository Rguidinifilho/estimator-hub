# ESTIMATOR HUB — Windows 11 App

Aplicativo Windows da plataforma ESTIMATOR HUB (casework/millwork estimating,
do tender ao closeout), com download publico e atualizacao automatica que
instala por cima sem duplicar e sem tocar nos dados do usuario.

**Plano completo:** `~/workspace/your_files/estimator-hub-windows/plano-windows-app.md`
**Repositorio:** https://github.com/Rguidinifilho/estimator-hub

## Decisoes travadas
- **Tauri 2** (instalador leve, WebView2 do Windows 11, updater oficial assinado)
- **Custo zero:** sem assinatura de codigo por enquanto (aviso SmartScreen aceito)
- **Updates:** GitHub Releases + `latest.json`, assinatura minisign verificada no app.
  Chave publica no `tauri.conf.json`; privada so nos segredos do GitHub + copia
  segura com o dono. Nunca no repositorio.
- **Build Windows:** GitHub Actions (`windows-latest`)
- **IA:** padrao gratuito (No AI); cada usuario com a propria chave no Windows
  Credential Manager, ou Ollama local, ou copy-prompt. Nenhuma chave embutida,
  ninguem gasta tokens de outra pessoa. Ver `docs/IA.md`.

## Estado (Fases 1-5, v0.3.0, 29/12/2026)
**Fase 1:** nucleo funcional — 5 areas (Today/Bids/Projects/Library/Manage),
stepper de 8 passos do tender, takeoff, estimate com markups (so linhas
aprovadas contam), supplier quotes + scope-check copy-prompt, standards
check, proposal draft, documentos com extracao local offline + analise IA
(consentimento, fila de revisao), backup export/import JSON, audit trail,
configuracoes de IA com chave no Credential Manager e chamadas diretas
(Gemini/OpenAI/Anthropic/Ollama). Comeca vazio, sem dados inventados.

**Fase 2 — dados locais robustos:** SQLite (rusqlite bundled) em
`%APPDATA%/com.estimatorhub.app/estimator-hub.db`, separado do programa —
atualizar nunca toca dados. Schema versionado (`meta.schema_version`, atual
v3) com migracoes transacionais e **backup automatico do arquivo antes de
qualquer migracao** (`backups/`). Importacao unica dos dados da Fase 1
(localStorage) na primeira abertura. Export/import JSON mantido (chaves de
IA nunca incluidas). Salvamento transacional (replace completo numa
transacao). Pastas `files/` e `backups/` criadas no app-data.

**Fase 3 — execucao de projeto (aba Projects > projeto):** Overview com
KPIs, Schedule, Submittals, Change Orders (so aprovados mudam o valor do
contrato), Billing/SOV com holdback % (earned, holdback, net, current due,
balance to finish), Job Cost (budget/committed/actual/variance por
categoria) e Safety (inspecoes/toolbox/incidentes/acoes). Matematica
deterministica em `src/project-math.js`, testada em
`tests/project-math.test.mjs`. Tudo comeca vazio; nada e enviado
automaticamente.

**Fase 4 — documentos e IA avancada (`src/phase4.js`):** upload de
arquivos/desenhos/logo (binarios em `%APPDATA%/files/`, metadados no
SQLite, max 50 MB), PDF viewer nativo do WebView2 (sem CDN; extracao de
texto de PDF nao disponivel offline — colar texto ou copy-prompt), AI
Prefill em 7 passes, consistency check deterministico + IA, Ask AI com
citacoes, AI takeoff de desenho/foto (visao com a chave do usuario ou
Ollama vision, ou copy-prompt; quantidades rascunho, aceite linha a
linha). Schema v3.

**Fase 5 — gestao (`src/phase5.js`):** automacoes locais (regras ->
alertas in-app, nada enviado), relatorios imprimiveis (bid/estimate/
proposal/project/library) + export CSV, template editor com
`{{placeholders}}`, intake forms locais + submissoes, equipment register
com vencimentos, bulk import CSV com preview/validacao e validacao JSON.

**Paridade extra portada:** busca global, registros RFI/compliance/
risco/addenda, procurement/POs, field logs, timecards, punch list,
closeout, assemblies Div 06/11/12, cenarios, alternates/VE, historico
de estimate, quote leveling + award, proposal studio (logo, template,
versoes, print/PDF), bid/no-bid score, OpenRouter (chave do usuario).
Inventario completo em `docs/PARITY.md`.

### Limites honestos (nao portavel standalone / nao incluido)
- IA da plataforma/dono, viewers compartilhados/permissoes, URL publica
  de intake, blobs na nuvem, email automatico, automacao com app
  fechado — nao existem num app local de usuario unico.
- Sem parser de PDF/DOCX offline (viewer nativo + colar texto), sem
  plan-room de medicao sobre desenho (AI takeoff + manual), sem
  Gantt/CPM, sem integracao contabil/GPS (eram roadmap na web).

## Estrutura
- `src/` — interface (app.js, phase4.js, phase5.js, project-math.js, styles.css, updater.js)
- `tests/` — testes Node (project-math, phase4, phase5)
- `docs/PARITY.md` — inventario de paridade web x Windows
- `src-tauri/` — shell Rust, Credential Manager + chamadas IA, icones, config
- `.github/workflows/release-windows.yml` — build + release (tag v*.*.*)
- `.github/workflows/build-test.yml` — build manual de teste (artefato, sem release)
- `version.json` — fonte unica de versao
