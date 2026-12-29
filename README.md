# ESTIMATOR HUB — Windows 11 App

Aplicativo Windows da plataforma ESTIMATOR HUB (casework/millwork estimating,
do tender ao closeout), com download publico e atualizacao automatica que
instala por cima sem duplicar e sem tocar nos dados do usuario.

**Plano completo:** `~/workspace/your_files/estimator-hub-windows/plano-windows-app.md`

## Decisoes travadas
- **Tauri 2** (instalador leve, WebView2 do Windows 11, updater oficial assinado)
- **Dados separados do programa:** `%APPDATA%\ESTIMATOR HUB\` (SQLite + arquivos + backups)
- **Updates:** GitHub Releases + `latest.json`, assinatura minisign verificada no app
- **Build Windows:** GitHub Actions (`windows-latest`) — a VM de desenvolvimento e Linux
- **IA:** padrao gratuito; cada usuario com a propria chave no Windows Credential
  Manager, ou Ollama local, ou copy-prompt, ou sem IA. Nenhuma chave embutida.
  Ver `docs/IA.md`.

## Estado (Fase 0, 29/12/2026)
Scaffold criado e configuracoes validadas localmente. Nada publicado,
nenhuma conta criada, nenhum custo. Proximos passos dependem de:
1. Conta/repositorio GitHub do dono do produto
2. Confirmacao do identificador final do app
3. Geracao das chaves do atualizador
4. Decisao sobre assinatura de codigo (Azure Artifact Signing, US$ 9,99/mes, ou comecar sem)

## Estrutura
- `src/` — interface (placeholder; Fase 1 porta a plataforma)
- `src/updater.js` — verificacao/instalacao de atualizacao
- `src/ai-settings.js` — regras e provedores de IA
- `src-tauri/` — shell Rust, configuracao, permissoes
- `.github/workflows/release-windows.yml` — build + release Windows
- `version.json` — fonte unica de versao
