// ESTIMATOR HUB - Phase 2 local data layer.
// SQLite database + files under the OS app-data dir (%APPDATA% on Windows),
// fully separate from the program files: updating the app never touches data.
// Schema is versioned (meta.schema_version). Before any migration runs, the
// current database file is copied to backups/ with a timestamp. Records keep
// the Phase 1 shape (kind/opp_id/project_id/title/status + JSON data) so the
// frontend model and JSON backup format stay compatible.
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::Manager;

pub const SCHEMA_VERSION: i64 = 2;

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir.join("files")).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir.join("backups")).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("estimator-hub.db"))
}

fn backup_before_migration(app: &tauri::AppHandle, from_version: i64) -> Result<(), String> {
    let path = db_path(app)?;
    if !path.exists() {
        return Ok(());
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let dest = data_dir(app)?
        .join("backups")
        .join(format!("estimator-hub-pre-migration-v{from_version}-{stamp}.db"));
    std::fs::copy(&path, &dest).map_err(|e| e.to_string())?;
    Ok(())
}

/// Open the database and apply migrations. Each migration step runs in a
/// transaction after a file backup of the pre-migration database.
fn open(app: &tauri::AppHandle) -> Result<Connection, String> {
    let path = db_path(app)?;
    let existed = path.exists();
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
        .map_err(|e| e.to_string())?;
    let current: i64 = conn
        .query_row(
            "SELECT value FROM meta WHERE key='schema_version'",
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if current < SCHEMA_VERSION {
        if existed && current > 0 {
            backup_before_migration(app, current)?;
        }
        migrate(&conn, current)?;
    }
    Ok(conn)
}

fn migrate(conn: &Connection, from: i64) -> Result<(), String> {
    // v1: core tables (records/audit/settings/meta).
    if from < 1 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS records (
               id TEXT PRIMARY KEY,
               kind TEXT NOT NULL,
               opp_id TEXT,
               project_id TEXT,
               title TEXT NOT NULL DEFAULT '',
               status TEXT NOT NULL DEFAULT '',
               data_json TEXT NOT NULL DEFAULT '{}',
               created_at TEXT NOT NULL DEFAULT '',
               updated_at TEXT NOT NULL DEFAULT ''
             );
             CREATE INDEX IF NOT EXISTS idx_records_kind ON records(kind);
             CREATE INDEX IF NOT EXISTS idx_records_opp ON records(opp_id);
             CREATE INDEX IF NOT EXISTS idx_records_project ON records(project_id);
             CREATE TABLE IF NOT EXISTS audit (
               id TEXT PRIMARY KEY,
               action TEXT NOT NULL DEFAULT '',
               summary TEXT NOT NULL DEFAULT '',
               at TEXT NOT NULL DEFAULT ''
             );
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
             INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version','1');
             COMMIT;",
        )
        .map_err(|e| e.to_string())?;
    }
    // v2: Phase 3 project-execution records are plain `records` rows
    // (schedule_task/submittal/change_order/sov_line/job_cost/safety_item);
    // add a kind+project index and record the upgrade. No data rewrite.
    if from < 2 {
        conn.execute_batch(
            "BEGIN;
             CREATE INDEX IF NOT EXISTS idx_records_kind_project ON records(kind, project_id);
             INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version','2');
             COMMIT;",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn load_state(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id,kind,opp_id,project_id,title,status,data_json,created_at,updated_at \
             FROM records ORDER BY created_at, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "kind": r.get::<_, String>(1)?,
                "opp_id": r.get::<_, Option<String>>(2)?,
                "project_id": r.get::<_, Option<String>>(3)?,
                "title": r.get::<_, String>(4)?,
                "status": r.get::<_, String>(5)?,
                "data": serde_json::from_str::<Value>(&r.get::<_, String>(6)?)
                    .unwrap_or_else(|_| json!({})),
                "created_at": r.get::<_, String>(7)?,
                "updated_at": r.get::<_, String>(8)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(|e| e.to_string())?);
    }
    let mut stmt = conn
        .prepare("SELECT id,action,summary,at FROM audit ORDER BY at DESC LIMIT 500")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "action": r.get::<_, String>(1)?,
                "summary": r.get::<_, String>(2)?,
                "at": r.get::<_, String>(3)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut audit = Vec::new();
    for row in rows {
        audit.push(row.map_err(|e| e.to_string())?);
    }
    let settings: Value = conn
        .query_row("SELECT value_json FROM settings WHERE key='app'", [], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    Ok(json!({ "records": records, "audit": audit, "settings": settings }))
}

/// Returns the full app state plus storage info. `empty: true` means the
/// database has no records yet (frontend may then import legacy localStorage).
#[tauri::command]
pub fn db_load(app: tauri::AppHandle) -> Result<Value, String> {
    let path = db_path(&app)?;
    let conn = open(&app)?;
    let state = load_state(&conn)?;
    let empty = state["records"].as_array().map(|a| a.is_empty()).unwrap_or(true);
    Ok(json!({
        "state": state,
        "empty": empty,
        "schemaVersion": SCHEMA_VERSION,
        "dbPath": path.to_string_lossy(),
    }))
}

/// Transactionally replaces the stored state with the frontend state.
/// The whole replace is one transaction: a crash mid-save cannot leave a
/// half-written database.
#[tauri::command]
pub fn db_save(app: tauri::AppHandle, state: Value) -> Result<(), String> {
    let mut conn = open(&app)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM records", []).map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM audit", []).map_err(|e| e.to_string())?;
    if let Some(records) = state["records"].as_array() {
        let mut stmt = tx
            .prepare(
                "INSERT INTO records(id,kind,opp_id,project_id,title,status,data_json,created_at,updated_at) \
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            )
            .map_err(|e| e.to_string())?;
        for r in records {
            stmt.execute(params![
                r["id"].as_str().unwrap_or_default(),
                r["kind"].as_str().unwrap_or_default(),
                r["opp_id"].as_str(),
                r["project_id"].as_str(),
                r["title"].as_str().unwrap_or_default(),
                r["status"].as_str().unwrap_or_default(),
                r["data"].to_string(),
                r["created_at"].as_str().unwrap_or_default(),
                r["updated_at"].as_str().unwrap_or_default(),
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    if let Some(audit) = state["audit"].as_array() {
        let mut stmt = tx
            .prepare("INSERT INTO audit(id,action,summary,at) VALUES(?1,?2,?3,?4)")
            .map_err(|e| e.to_string())?;
        for a in audit.iter().take(500) {
            stmt.execute(params![
                a["id"].as_str().unwrap_or_default(),
                a["action"].as_str().unwrap_or_default(),
                a["summary"].as_str().unwrap_or_default(),
                a["at"].as_str().unwrap_or_default(),
            ])
            .map_err(|e| e.to_string())?;
        }
    }
    tx.execute(
        "INSERT OR REPLACE INTO settings(key,value_json) VALUES('app',?1)",
        params![state["settings"].to_string()],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn db_info(app: tauri::AppHandle) -> Result<Value, String> {
    let path = db_path(&app)?;
    let conn = open(&app)?;
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM records", [], |r| r.get(0))
        .unwrap_or(0);
    Ok(json!({
        "schemaVersion": SCHEMA_VERSION,
        "dbPath": path.to_string_lossy(),
        "records": count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn, 0).unwrap();
        conn
    }

    #[test]
    fn migration_creates_schema_v2() {
        let conn = temp_conn();
        let v: String = conn
            .query_row("SELECT value FROM meta WHERE key='schema_version'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, "2");
    }

    #[test]
    fn migration_is_idempotent() {
        let conn = temp_conn();
        migrate(&conn, 2).unwrap();
        migrate(&conn, 0).unwrap(); // re-running from scratch must not error
    }

    #[test]
    fn record_round_trip() {
        let conn = temp_conn();
        conn.execute(
            "INSERT INTO records(id,kind,opp_id,project_id,title,status,data_json,created_at,updated_at) \
             VALUES('r1','change_order',NULL,'p1','CO 1','Approved','{\"amount\":100}','2026-01-01','2026-01-01')",
            [],
        )
        .unwrap();
        let state = load_state(&conn).unwrap();
        assert_eq!(state["records"][0]["kind"], "change_order");
        assert_eq!(state["records"][0]["data"]["amount"], 100);
        assert_eq!(state["records"][0]["project_id"], "p1");
    }
}
