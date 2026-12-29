// ESTIMATOR HUB - shell Tauri 2
// Regras permanentes:
// - Dados do usuario ficam em %APPDATA%\ESTIMATOR HUB (fora da pasta do programa):
//   atualizar o app nunca toca nos dados.
// - NENHUMA chave de IA embutida. Cada usuario usa a propria chave,
//   guardada no Windows Credential Manager, ou Ollama local, ou copy-prompt,
//   ou modo sem IA (totalmente funcional).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o ESTIMATOR HUB");
}
