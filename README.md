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

## Estado (Fase 1, 29/12/2026)
Nucleo funcional portado: 5 areas (Today/Bids/Projects/Library/Manage),
stepper de 8 passos do tender, takeoff, estimate com markups (so linhas
aprovadas contam), supplier quotes + scope-check copy-prompt, standards
check, proposal draft, documentos com extracao local offline + analise IA
(consentimento, fila de revisao), backup export/import JSON, audit trail,
configuracoes de IA com chave no Credential Manager e chamadas diretas
(Gemini/OpenAI/Anthropic/Ollama). Comeca vazio, sem dados inventados.

Dados: camada local interina (localStorage no WebView) + backup JSON.
Migracao para SQLite + pasta de arquivos em %APPDATA% e o proximo bloco
antes do release 1.0.

### Gaps honestos vs plataforma web
- Schedule/submittals/change orders, billing/SOV/holdback/job cost,
  safety & equipment: nao portados (Projects = titulo/cliente/status/budget)
- AI takeoff a partir de desenhos/PDF (viewer pdfjs), AI Prefill em 7 passes,
  consistency check, Ask AI sobre documentos: nao portados; analise de
  documento, scope-check e coverage-check existem via IA direta/copy-prompt
- Upload de arquivos/logo (blobs): substituido por colar texto do documento
- Automacoes/inbox avancado, relatorios, template editor, intake forms: nao portados

## Estrutura
- `src/` — interface (app.js, styles.css, updater.js, ai-settings.js)
- `src-tauri/` — shell Rust, Credential Manager + chamadas IA, icones, config
- `.github/workflows/release-windows.yml` — build + release (tag v*.*.*)
- `.github/workflows/build-test.yml` — build manual de teste (artefato, sem release)
- `version.json` — fonte unica de versao
