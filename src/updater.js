// Verificacao de atualizacao (Tauri updater).
// So anda para frente, verifica assinatura, instala por cima sem duplicar.
// Dados em %APPDATA% nao sao tocados.
export async function checkForUpdates() {
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) return { available: false };
    return { available: true, version: update.version, notes: update.body ?? "" };
  } catch (e) {
    return { available: false, error: String(e) };
  }
}

export async function installUpdate() {
  const { check } = await import("@tauri-apps/plugin-updater");
  const { relaunch } = await import("@tauri-apps/plugin-process");
  const update = await check();
  if (!update) return false;
  await update.downloadAndInstall();
  await relaunch();
  return true;
}
