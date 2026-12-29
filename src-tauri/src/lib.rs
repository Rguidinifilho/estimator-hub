// ESTIMATOR HUB - shell Tauri 2
// Regras permanentes:
// - Dados do usuario ficam separados do programa: atualizar nunca toca dados.
// - NENHUMA chave de IA embutida. Cada usuario usa a propria chave, guardada
//   no Windows Credential Manager (keyring), ou Ollama local, ou copy-prompt,
//   ou modo sem IA (totalmente funcional). A chave nunca entra na camada web:
//   as chamadas de IA sao feitas aqui, no Rust, e a chave nunca e logada.
use serde_json::{json, Value};

mod db;

const SERVICE: &str = "com.estimatorhub.app.ai";

fn entry(provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, provider).map_err(|e| e.to_string())
}

#[tauri::command]
fn ai_key_set(provider: String, key: String) -> Result<(), String> {
    entry(&provider)?.set_password(&key).map_err(|e| e.to_string())
}

#[tauri::command]
fn ai_key_status(provider: String) -> bool {
    entry(&provider).and_then(|e| e.get_password().map_err(|e| e.to_string())).is_ok()
}

#[tauri::command]
fn ai_key_remove(provider: String) -> Result<(), String> {
    match entry(&provider)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn post_json(url: &str, headers: &[(&str, String)], body: &Value) -> Result<Value, String> {
    let mut req = ureq::post(url).set("Content-Type", "application/json");
    for (k, v) in headers {
        req = req.set(k, v);
    }
    match req.send_json(body.clone()) {
        Ok(resp) => resp.into_json::<Value>().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(code, _)) => Err(format!("HTTP {code} from provider")),
        Err(e) => Err(e.to_string()),
    }
}

/// Direct AI call from this machine with the user's own key (Credential
/// Manager). The key is read here and never returned to the frontend.
#[tauri::command]
fn ai_call(provider: String, model: String, prompt: String) -> Result<String, String> {
    let key = entry(&provider)?.get_password().map_err(|_| {
        "No API key saved for this provider. Add yours in Manage > Settings > AI.".to_string()
    })?;
    match provider.as_str() {
        "gemini" => {
            let model = if model.is_empty() { "gemini-2.0-flash" } else { &model };
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
            );
            let v = post_json(&url, &[], &json!({"contents":[{"parts":[{"text":prompt}]}]}))?;
            Ok(v["candidates"][0]["content"]["parts"]
                .as_array()
                .map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(""))
                .unwrap_or_default())
        }
        "anthropic" => {
            let model = if model.is_empty() { "claude-sonnet-4-5" } else { &model };
            let v = post_json(
                "https://api.anthropic.com/v1/messages",
                &[("x-api-key", key), ("anthropic-version", "2023-06-01".into())],
                &json!({"model":model,"max_tokens":2048,"messages":[{"role":"user","content":prompt}]}),
            )?;
            Ok(v["content"].as_array()
                .map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(""))
                .unwrap_or_default())
        }
        "openai" => {
            let model = if model.is_empty() { "gpt-4o-mini" } else { &model };
            let v = post_json(
                "https://api.openai.com/v1/chat/completions",
                &[("Authorization", format!("Bearer {key}"))],
                &json!({"model":model,"messages":[{"role":"user","content":prompt}]}),
            )?;
            Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string())
        }
        other => Err(format!("Unknown provider: {other}")),
    }
}


/// Vision AI call (drawing/photo takeoff) with the user's own key. Image is
/// base64 from the webview; consent is handled in the frontend before this
/// is invoked. Results are drafts for human review, never auto-applied.
#[tauri::command]
fn ai_call_image(provider: String, model: String, prompt: String, mime: String, base64: String) -> Result<String, String> {
    let key = entry(&provider)?.get_password().map_err(|_| {
        "No API key saved for this provider. Add yours in Manage > Settings > AI.".to_string()
    })?;
    match provider.as_str() {
        "gemini" => {
            let model = if model.is_empty() { "gemini-2.0-flash" } else { &model };
            let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}");
            let v = post_json(&url, &[], &json!({"contents":[{"parts":[{"text":prompt},{"inline_data":{"mime_type":mime,"data":base64}}]}]}))?;
            Ok(v["candidates"][0]["content"]["parts"].as_array()
                .map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(""))
                .unwrap_or_default())
        }
        "anthropic" => {
            let model = if model.is_empty() { "claude-sonnet-4-5" } else { &model };
            let v = post_json("https://api.anthropic.com/v1/messages",
                &[("x-api-key", key), ("anthropic-version", "2023-06-01".into())],
                &json!({"model":model,"max_tokens":4096,"messages":[{"role":"user","content":[
                    {"type":"image","source":{"type":"base64","media_type":mime,"data":base64}},
                    {"type":"text","text":prompt}]}]}))?;
            Ok(v["content"].as_array()
                .map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(""))
                .unwrap_or_default())
        }
        "openai" => {
            let model = if model.is_empty() { "gpt-4o-mini" } else { &model };
            let data_url = format!("data:{mime};base64,{base64}");
            let v = post_json("https://api.openai.com/v1/chat/completions",
                &[("Authorization", format!("Bearer {key}"))],
                &json!({"model":model,"messages":[{"role":"user","content":[
                    {"type":"text","text":prompt},
                    {"type":"image_url","image_url":{"url":data_url}}]}]}))?;
            Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string())
        }
        "openrouter" => {
            let model = if model.is_empty() { "openai/gpt-4o-mini" } else { &model };
            let data_url = format!("data:{mime};base64,{base64}");
            let v = post_json("https://openrouter.ai/api/v1/chat/completions",
                &[("Authorization", format!("Bearer {key}"))],
                &json!({"model":model,"messages":[{"role":"user","content":[
                    {"type":"text","text":prompt},
                    {"type":"image_url","image_url":{"url":data_url}}]}]}))?;
            Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string())
        }
        other => Err(format!("Unknown provider: {other}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            ai_key_set,
            ai_key_status,
            ai_key_remove,
            ai_call,
            ai_call_image,
            db::file_save,
            db::file_load,
            db::file_delete,
            db::db_load,
            db::db_save,
            db::db_info
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o ESTIMATOR HUB");
}
