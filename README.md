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

## Estado (Fases 1-3, 29/12/2026)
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
v2) com migracoes transacionais e **backup automatico do arquivo antes de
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

### Gaps honestos vs plataforma web
- **Fase 4:** AI takeoff a partir de desenhos, PDF viewer, AI Prefill em 7
  passes, consistency check, Ask AI sobre documentos, upload de
  arquivos/logo (hoje: colar texto)
- **Fase 5:** automacoes/inbox avancado, relatorios, template editor,
  intake forms
- Safety & equipment: safety basico portado; equipment nao

## Estrutura
- `src/` — interface (app.js, styles.css, updater.js, ai-settings.js)
- `src-tauri/` — shell Rust, Credential Manager + chamadas IA, icones, config
- `.github/workflows/release-windows.yml` — build + release (tag v*.*.*)
- `.github/workflows/build-test.yml` — build manual de teste (artefato, sem release)
- `version.json` — fonte unica de versao
