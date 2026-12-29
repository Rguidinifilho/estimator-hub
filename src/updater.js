// Verificacao de atualizacao (Tauri updater via global bridge).
// So anda para frente, verifica assinatura, instala por cima sem duplicar.
// Dados do usuario nao sao tocados.
export async function checkForUpdates() {
  try {
    const updater = window.__TAURI__?.updater;
    if (!updater) return { available: false, error: "browser preview" };
    const update = await updater.check();
    if (!update) return { available: false };
    return { available: true, version: update.version, notes: update.body ?? "" };
  } catch (e) {
    return { available: false, error: String(e) };
  }
}
export async function installUpdate() {
  const updater = window.__TAURI__?.updater;
  const process = window.__TAURI__?.process;
  if (!updater) return false;
  const update = await updater.check();
  if (!update) return false;
  await update.downloadAndInstall();
  if (process?.relaunch) await process.relaunch();
  return true;
}
