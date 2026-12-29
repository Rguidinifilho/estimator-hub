// Configuracoes de IA — regras permanentes do projeto:
// 1. Padrao: IA gratuita / sem custo para o dono do produto.
//    Nenhum usuario gasta tokens/login de outra pessoa. Nunca.
// 2. Cada usuario traz a PROPRIA chave (OpenAI/Anthropic/Gemini),
//    guardada SOMENTE no Windows Credential Manager da maquina dele.
//    Nunca em arquivo de texto, nunca em backup exportado, nunca em log.
// 3. Ollama local (gratuito, offline) e copy-prompt sao alternativas.
// 4. Modo sem IA e totalmente funcional. IA e acelerador, nao requisito.
// 5. NENHUMA chave embutida no instalador publico — seria extraida
//    e a conta cobrada seria a do dono da chave. Proibido, sem excecao.
// 6. Antes de enviar documento para IA em nuvem: mostrar o que sera
//    enviado e para qual provedor; so enviar com consentimento do usuario.

export const AI_PROVIDERS = [
  { id: "none",   label: "Sem IA (tudo funciona manualmente)", needsKey: false, online: false },
  { id: "local",  label: "Extracao local sem IA (offline)",    needsKey: false, online: false },
  { id: "ollama", label: "Ollama local (gratuito, offline)",   needsKey: false, online: false, endpoint: "http://localhost:11434" },
  { id: "gemini", label: "Google Gemini (sua chave; tem camada gratuita)", needsKey: true, online: true },
  { id: "openai", label: "OpenAI (sua chave, custo seu)",      needsKey: true, online: true },
  { id: "anthropic", label: "Anthropic Claude (sua chave, custo seu)", needsKey: true, online: true },
  { id: "copy-prompt", label: "Copy-prompt (colar no seu ChatGPT/Claude/Gemini)", needsKey: false, online: false },
];

// Fase 1: comandos Tauri (Rust) para o cofre seguro:
//   ai_key_set(provider, key) -> Windows Credential Manager
//   ai_key_remove(provider)
//   ai_key_test(provider)     -> chamada minima, chave nunca logada
// A chave nunca volta para a interface depois de salva (so "salva/nao salva").
