use rusqlite::{Connection, params, types::Value};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const SEARCH_DB_FILENAME: &str = "search_index.sqlite3";
const BATCH_INSERT_SIZE: usize = 5_000;

const EXCLUDED_DIR_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
    "appdata",
    "$recycle.bin",
    "system volume information",
    "windows",
    "programdata",
    ".cargo",
    ".rustup",
    "dist",
    "build",
    ".next",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexedScope {
    pub path: String,
    pub entry_count: u64,
    pub last_indexed_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
    pub indexing: bool,
    pub paused: bool,
    pub active_scope: Option<String>,
    pub indexed_count: u64,
    pub scopes: Vec<IndexedScope>,
    pub last_indexed_ms: Option<u64>,
    pub last_error: Option<String>,
    pub watcher_count: usize,
    pub live_updates_count: u64,
}

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchQueryRequest {
    pub query: String,
    pub extension: Option<String>,
    pub category: Option<String>,
    pub kind: Option<String>,
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    pub modified_after_ms: Option<u64>,
    pub scope_prefix: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub path: String,
    pub name: String,
    pub parent_path: String,
    pub kind: String,
    pub extension: String,
    pub size: Option<u64>,
    pub modified_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQueryResponse {
    pub items: Vec<SearchResultItem>,
    pub total_indexed: u64,
    pub elapsed_ms: u64,
}

#[derive(Default)]
struct IndexerRuntime {
    indexing: bool,
    active_scope: Option<String>,
    last_error: Option<String>,
}

static INDEXER_RUNTIME: LazyLock<Mutex<IndexerRuntime>> =
    LazyLock::new(|| Mutex::new(IndexerRuntime::default()));
static INDEX_CANCEL: AtomicBool = AtomicBool::new(false);
static INDEX_PAUSE: AtomicBool = AtomicBool::new(false);
static WATCHERS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static LIVE_UPDATES_COUNT: AtomicU64 = AtomicU64::new(0);

struct PendingEntry {
    path: String,
    name: String,
    parent_path: String,
    kind: &'static str,
    extension: String,
    size: Option<i64>,
    modified_ms: Option<i64>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn search_db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Cannot resolve app data directory: {err}"))?;
    Ok(dir.join(SEARCH_DB_FILENAME))
}

fn clean_path_string(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = raw.strip_prefix("\\\\?\\UNC\\") {
            return format!("\\\\{stripped}");
        }
        if let Some(stripped) = raw.strip_prefix("\\\\?\\") {
            return stripped.to_owned();
        }
    }
    raw.into_owned()
}

fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn metadata_modified_ms(metadata: &fs::Metadata) -> Option<i64> {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
}

fn is_excluded_dir_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    EXCLUDED_DIR_NAMES.iter().any(|item| *item == lower)
}

pub fn open_search_db(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Cannot create search database folder: {err}"))?;
    }
    let conn = Connection::open(db_path)
        .map_err(|err| format!("Cannot open search database: {err}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|err| format!("Cannot configure search database timeout: {err}"))?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -32000;

        CREATE TABLE IF NOT EXISTS search_scopes (
            path TEXT PRIMARY KEY,
            entry_count INTEGER NOT NULL,
            last_indexed_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY,
            scope_root TEXT NOT NULL,
            path TEXT NOT NULL,
            name TEXT NOT NULL,
            parent_path TEXT NOT NULL,
            kind TEXT NOT NULL,
            extension TEXT NOT NULL,
            size INTEGER,
            modified_ms INTEGER,
            generation INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_entries_scope_gen ON entries(scope_root, generation);
        CREATE INDEX IF NOT EXISTS idx_entries_path ON entries(path);
        CREATE INDEX IF NOT EXISTS idx_entries_ext ON entries(extension);

        CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
            name,
            path,
            content='entries',
            content_rowid='id',
            tokenize='trigram'
        );

        CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
            INSERT INTO entries_fts(rowid, name, path) VALUES (new.id, new.name, new.path);
        END;

        CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
            INSERT INTO entries_fts(entries_fts, rowid, name, path) VALUES ('delete', old.id, old.name, old.path);
        END;

        CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE ON entries BEGIN
            INSERT INTO entries_fts(entries_fts, rowid, name, path) VALUES ('delete', old.id, old.name, old.path);
            INSERT INTO entries_fts(rowid, name, path) VALUES (new.id, new.name, new.path);
        END;
        ",
    )
    .map_err(|err| format!("Failed to initialize search FTS5 schema: {err}"))?;
    Ok(conn)
}

fn check_walk_control(cancel: &AtomicBool, pause: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("cancelled".to_owned());
    }
    while pause.load(Ordering::Relaxed) {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".to_owned());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Ok(())
}

fn flush_batch(
    conn: &mut Connection,
    scope_root: &str,
    generation: i64,
    batch: &mut Vec<PendingEntry>,
) -> Result<(), String> {
    if batch.is_empty() {
        return Ok(());
    }
    let tx = conn
        .transaction()
        .map_err(|err| format!("Failed to begin search index batch: {err}"))?;
    {
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO entries (scope_root, path, name, parent_path, kind, extension, size, modified_ms, generation)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )
            .map_err(|err| format!("Failed to prepare search insert statement: {err}"))?;
        for item in batch.iter() {
            stmt.execute(params![
                scope_root,
                item.path,
                item.name,
                item.parent_path,
                item.kind,
                item.extension,
                item.size,
                item.modified_ms,
                generation,
            ])
            .map_err(|err| format!("Failed to insert indexed entry: {err}"))?;
        }
    }
    tx.commit()
        .map_err(|err| format!("Failed to commit search index batch: {err}"))?;
    batch.clear();
    Ok(())
}

/// Indexes `scope` into `db_path` using a generation-swapped transaction so interrupted walks
/// never discard previously committed search entries for `scope`.
pub fn index_directory_blocking(
    db_path: &Path,
    scope: &Path,
    cancel: &AtomicBool,
    pause: &AtomicBool,
) -> Result<IndexedScope, String> {
    let scope_meta = fs::symlink_metadata(scope)
        .map_err(|err| format!("Cannot inspect folder {}: {err}", scope.display()))?;
    if !scope_meta.is_dir() {
        return Err(format!("{} is not a directory.", scope.display()));
    }
    if is_reparse_or_symlink(&scope_meta) {
        return Err(format!(
            "Refusing to index symlink or reparse point {}.",
            scope.display()
        ));
    }

    let scope_root = clean_path_string(scope);
    let mut conn = open_search_db(db_path)?;
    let max_gen: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(generation), 0) FROM entries WHERE scope_root = ?1",
            params![&scope_root],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let generation = max_gen.max(now_ms() as i64).saturating_add(1);

    let mut stack: Vec<PathBuf> = vec![scope.to_path_buf()];
    let mut batch: Vec<PendingEntry> = Vec::with_capacity(BATCH_INSERT_SIZE);
    let mut entry_count: u64 = 0;

    while let Some(dir_path) = stack.pop() {
        if let Err(reason) = check_walk_control(cancel, pause) {
            let _ = conn.execute(
                "DELETE FROM entries WHERE scope_root = ?1 AND generation = ?2",
                params![&scope_root, generation],
            );
            return Err(reason);
        }

        let read_dir = match fs::read_dir(&dir_path) {
            Ok(rd) => rd,
            Err(_) => continue,
        };

        let parent_string = clean_path_string(&dir_path);

        for child in read_dir.flatten() {
            if let Err(reason) = check_walk_control(cancel, pause) {
                let _ = conn.execute(
                    "DELETE FROM entries WHERE scope_root = ?1 AND generation = ?2",
                    params![&scope_root, generation],
                );
                return Err(reason);
            }

            let child_path = child.path();
            let meta = match child.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if is_reparse_or_symlink(&meta) {
                continue;
            }

            let name = child.file_name().to_string_lossy().into_owned();
            if name.is_empty() {
                continue;
            }

            let is_dir = meta.is_dir();
            let is_file = meta.is_file();
            if !is_dir && !is_file {
                continue;
            }

            if is_dir && is_excluded_dir_name(&name) {
                continue;
            }

            let extension = if is_dir {
                String::new()
            } else {
                child_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default()
            };

            let size = if is_file {
                i64::try_from(meta.len()).ok()
            } else {
                None
            };

            batch.push(PendingEntry {
                path: clean_path_string(&child_path),
                name,
                parent_path: parent_string.clone(),
                kind: if is_dir { "directory" } else { "file" },
                extension,
                size,
                modified_ms: metadata_modified_ms(&meta),
            });
            entry_count = entry_count.saturating_add(1);

            if is_dir {
                stack.push(child_path);
            }

            if batch.len() >= BATCH_INSERT_SIZE {
                if let Err(err) = flush_batch(&mut conn, &scope_root, generation, &mut batch) {
                    let _ = conn.execute(
                        "DELETE FROM entries WHERE scope_root = ?1 AND generation = ?2",
                        params![&scope_root, generation],
                    );
                    return Err(err);
                }
            }
        }
    }

    if let Err(err) = check_walk_control(cancel, pause) {
        let _ = conn.execute(
            "DELETE FROM entries WHERE scope_root = ?1 AND generation = ?2",
            params![&scope_root, generation],
        );
        return Err(err);
    }

    if let Err(err) = flush_batch(&mut conn, &scope_root, generation, &mut batch) {
        let _ = conn.execute(
            "DELETE FROM entries WHERE scope_root = ?1 AND generation = ?2",
            params![&scope_root, generation],
        );
        return Err(err);
    }

    let completed_ms = now_ms();
    let swap_tx = conn
        .transaction()
        .map_err(|err| format!("Failed to begin index generation swap: {err}"))?;
    swap_tx
        .execute(
            "DELETE FROM entries WHERE scope_root = ?1 AND generation != ?2",
            params![&scope_root, generation],
        )
        .map_err(|err| format!("Failed to prune superseded index entries: {err}"))?;
    swap_tx
        .execute(
            "INSERT OR REPLACE INTO search_scopes (path, entry_count, last_indexed_ms) VALUES (?1, ?2, ?3)",
            params![&scope_root, i64::try_from(entry_count).unwrap_or(i64::MAX), i64::try_from(completed_ms).unwrap_or(i64::MAX)],
        )
        .map_err(|err| format!("Failed to record indexed scope metadata: {err}"))?;
    swap_tx
        .commit()
        .map_err(|err| format!("Failed to commit indexed scope update: {err}"))?;

    Ok(IndexedScope {
        path: scope_root,
        entry_count,
        last_indexed_ms: completed_ms,
    })
}

fn read_status_from_db(db_path: &Path) -> Result<SearchIndexStatus, String> {
    let runtime = INDEXER_RUNTIME
        .lock()
        .map_err(|_| "Indexer status lock unavailable.".to_owned())?;
    let indexing = runtime.indexing;
    let active_scope = runtime.active_scope.clone();
    let last_error = runtime.last_error.clone();
    drop(runtime);

    let paused = INDEX_PAUSE.load(Ordering::Relaxed);
    let watcher_count = WATCHERS.lock().map(|w| w.len()).unwrap_or(0);
    let live_updates_count = LIVE_UPDATES_COUNT.load(Ordering::Relaxed);

    if !db_path.exists() {
        return Ok(SearchIndexStatus {
            indexing,
            paused,
            active_scope,
            indexed_count: 0,
            scopes: Vec::new(),
            last_indexed_ms: None,
            last_error,
            watcher_count,
            live_updates_count,
        });
    }

    let conn = open_search_db(db_path)?;
    let indexed_count: u64 = conn
        .query_row("SELECT COUNT(*) FROM entries", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap_or(0)
        .max(0) as u64;

    let mut stmt = conn
        .prepare("SELECT path, entry_count, last_indexed_ms FROM search_scopes ORDER BY path ASC")
        .map_err(|err| format!("Cannot read search scopes: {err}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(IndexedScope {
                path: row.get(0)?,
                entry_count: row.get::<_, i64>(1)?.max(0) as u64,
                last_indexed_ms: row.get::<_, i64>(2)?.max(0) as u64,
            })
        })
        .map_err(|err| format!("Cannot decode search scopes: {err}"))?;

    let mut scopes = Vec::new();
    let mut last_indexed_ms: Option<u64> = None;
    for row in rows {
        if let Ok(scope) = row {
            last_indexed_ms = Some(
                last_indexed_ms
                    .map(|prev| prev.max(scope.last_indexed_ms))
                    .unwrap_or(scope.last_indexed_ms),
            );
            scopes.push(scope);
        }
    }

    Ok(SearchIndexStatus {
        indexing,
        paused,
        active_scope,
        indexed_count,
        scopes,
        last_indexed_ms,
        last_error,
        watcher_count,
        live_updates_count,
    })
}

fn escape_like_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len() + 4);
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            other => escaped.push(other),
        }
    }
    escaped
}

fn category_extensions(category: &str) -> Option<&'static [&'static str]> {
    match category {
        "code" => Some(&[
            "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "java", "c", "cpp", "h",
            "hpp", "cs", "css", "scss", "html", "json", "toml", "yaml", "yml", "sql", "sh", "ps1",
        ]),
        "docs" => Some(&[
            "pdf", "md", "markdown", "txt", "doc", "docx", "rtf", "odt", "csv", "xls", "xlsx",
            "ppt", "pptx",
        ]),
        "images" => Some(&[
            "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "tif", "tiff", "avif",
        ]),
        "archives" => Some(&["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "zst", "tgz"]),
        "media" => Some(&[
            "mp3", "wav", "flac", "aac", "ogg", "m4a", "mp4", "mkv", "mov", "avi", "webm",
        ]),
        _ => None,
    }
}

pub fn query_index_at(
    db_path: &Path,
    req: &SearchQueryRequest,
) -> Result<SearchQueryResponse, String> {
    let started = Instant::now();
    if !db_path.exists() {
        return Ok(SearchQueryResponse {
            items: Vec::new(),
            total_indexed: 0,
            elapsed_ms: 0,
        });
    }

    let conn = open_search_db(db_path)?;
    let total_indexed: u64 = conn
        .query_row("SELECT COUNT(*) FROM entries", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap_or(0)
        .max(0) as u64;

    if total_indexed == 0 {
        return Ok(SearchQueryResponse {
            items: Vec::new(),
            total_indexed: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
        });
    }

    let trimmed = req.query.trim();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let trigram_tokens: Vec<&str> = tokens
        .iter()
        .copied()
        .filter(|tok| tok.chars().count() >= 3)
        .collect();
    let short_tokens: Vec<&str> = tokens
        .iter()
        .copied()
        .filter(|tok| tok.chars().count() < 3)
        .collect();

    let mut sql = String::from(
        "SELECT e.path, e.name, e.parent_path, e.kind, e.extension, e.size, e.modified_ms FROM entries e",
    );
    let mut params_vec: Vec<Value> = Vec::new();
    let mut clauses: Vec<String> = Vec::new();

    if !trigram_tokens.is_empty() {
        sql.push_str(" JOIN entries_fts f ON f.rowid = e.id");
        let fts_expr = trigram_tokens
            .iter()
            .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" ");
        clauses.push("entries_fts MATCH ?".to_owned());
        params_vec.push(Value::Text(fts_expr));
    }

    for tok in &short_tokens {
        let pattern = format!("%{}%", escape_like_pattern(&tok.to_lowercase()));
        clauses.push("(LOWER(e.name) LIKE ? ESCAPE '\\' OR LOWER(e.path) LIKE ? ESCAPE '\\')".to_owned());
        params_vec.push(Value::Text(pattern.clone()));
        params_vec.push(Value::Text(pattern));
    }

    if let Some(kind) = req.kind.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        clauses.push("e.kind = ?".to_owned());
        params_vec.push(Value::Text(kind.to_owned()));
    }

    if let Some(ext) = req
        .extension
        .as_deref()
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        clauses.push("e.extension = ?".to_owned());
        params_vec.push(Value::Text(ext));
    }

    if let Some(cat) = req
        .category
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "all")
    {
        if cat == "folders" {
            clauses.push("e.kind = 'directory'".to_owned());
        } else if let Some(exts) = category_extensions(&cat) {
            let placeholders = vec!["?"; exts.len()].join(", ");
            clauses.push(format!("e.extension IN ({placeholders})"));
            for ext in exts {
                params_vec.push(Value::Text((*ext).to_owned()));
            }
        }
    }

    if let Some(min_size) = req.min_size {
        clauses.push("e.size IS NOT NULL AND e.size >= ?".to_owned());
        params_vec.push(Value::Integer(i64::try_from(min_size).unwrap_or(i64::MAX)));
    }

    if let Some(max_size) = req.max_size {
        clauses.push("e.size IS NOT NULL AND e.size <= ?".to_owned());
        params_vec.push(Value::Integer(i64::try_from(max_size).unwrap_or(i64::MAX)));
    }

    if let Some(after_ms) = req.modified_after_ms {
        clauses.push("e.modified_ms IS NOT NULL AND e.modified_ms >= ?".to_owned());
        params_vec.push(Value::Integer(i64::try_from(after_ms).unwrap_or(i64::MAX)));
    }

    if let Some(scope_prefix) = req
        .scope_prefix
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let normalized_prefix = scope_prefix.trim_end_matches(['\\', '/']).to_lowercase();
        let slash = if normalized_prefix.contains('\\') {
            '\\'
        } else {
            '/'
        };
        let with_sep = format!("{normalized_prefix}{slash}");
        let pattern = format!("{}%", escape_like_pattern(&with_sep));
        clauses.push("LOWER(e.path) LIKE ? ESCAPE '\\'".to_owned());
        params_vec.push(Value::Text(pattern));
    }

    if !clauses.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&clauses.join(" AND "));
    }

    if trimmed.is_empty() {
        sql.push_str(" ORDER BY COALESCE(e.modified_ms, 0) DESC, e.name ASC");
    } else {
        let lower_q = trimmed.to_lowercase();
        let prefix_pattern = format!("{}%", escape_like_pattern(&lower_q));
        let contains_pattern = format!("%{}%", escape_like_pattern(&lower_q));
        sql.push_str(
            " ORDER BY
              CASE
                WHEN LOWER(e.name) = ? THEN 0
                WHEN LOWER(e.name) LIKE ? ESCAPE '\\' THEN 1
                WHEN LOWER(e.name) LIKE ? ESCAPE '\\' THEN 2
                ELSE 3
              END ASC,
              COALESCE(e.modified_ms, 0) DESC,
              e.name ASC",
        );
        params_vec.push(Value::Text(lower_q));
        params_vec.push(Value::Text(prefix_pattern));
        params_vec.push(Value::Text(contains_pattern));
    }

    let limit = req.limit.unwrap_or(60).clamp(1, 200) as i64;
    sql.push_str(" LIMIT ?");
    params_vec.push(Value::Integer(limit));

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|err| format!("Failed to prepare search query: {err}"))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(params_vec.iter()), |row| {
            Ok(SearchResultItem {
                path: row.get(0)?,
                name: row.get(1)?,
                parent_path: row.get(2)?,
                kind: row.get(3)?,
                extension: row.get(4)?,
                size: row.get::<_, Option<i64>>(5)?.map(|v| v.max(0) as u64),
                modified_ms: row.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u64),
            })
        })
        .map_err(|err| format!("Search query execution failed: {err}"))?;

    let mut items = Vec::new();
    for row in rows {
        if let Ok(item) = row {
            items.push(item);
        }
    }

    Ok(SearchQueryResponse {
        items,
        total_indexed,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

fn spawn_index_job(db_path: PathBuf, scopes: Vec<PathBuf>) -> Result<(), String> {
    if scopes.is_empty() {
        return Err("No folders to index.".to_owned());
    }
    {
        let mut runtime = INDEXER_RUNTIME
            .lock()
            .map_err(|_| "Indexer state lock unavailable.".to_owned())?;
        if runtime.indexing {
            return Err("An index update is already running.".to_owned());
        }
        runtime.indexing = true;
        runtime.active_scope = Some(clean_path_string(&scopes[0]));
        runtime.last_error = None;
    }
    INDEX_CANCEL.store(false, Ordering::Relaxed);
    INDEX_PAUSE.store(false, Ordering::Relaxed);

    std::thread::spawn(move || {
        let mut error_msg: Option<String> = None;
        let mut completed_scopes: Vec<PathBuf> = Vec::new();
        for scope in scopes {
            if let Ok(mut runtime) = INDEXER_RUNTIME.lock() {
                runtime.active_scope = Some(clean_path_string(&scope));
            }
            if let Err(err) = index_directory_blocking(&db_path, &scope, &INDEX_CANCEL, &INDEX_PAUSE)
            {
                if err != "cancelled" {
                    error_msg = Some(err);
                }
                break;
            }
            completed_scopes.push(scope);
        }
        if let Ok(mut runtime) = INDEXER_RUNTIME.lock() {
            runtime.indexing = false;
            runtime.active_scope = None;
            runtime.last_error = error_msg;
        }
        INDEX_PAUSE.store(false, Ordering::Relaxed);
        INDEX_CANCEL.store(false, Ordering::Relaxed);

        for scope in completed_scopes {
            ensure_scope_watcher(&db_path, &scope);
        }
    });

    Ok(())
}

fn path_has_excluded_component(scope: &Path, candidate: &Path) -> bool {
    if let Ok(rel) = candidate.strip_prefix(scope) {
        for comp in rel.components() {
            let text = comp.as_os_str().to_string_lossy();
            if is_excluded_dir_name(&text) {
                return true;
            }
        }
    }
    false
}

/// Applies one incremental file or folder change (`removed` or upsert) inside `scope_root`
/// to `entries` and updates `search_scopes` counters. Returns `true` when an index row changed.
pub fn apply_incremental_path_change(
    db_path: &Path,
    scope: &Path,
    abs_path: &Path,
    removed: bool,
) -> Result<bool, String> {
    if abs_path == scope || path_has_excluded_component(scope, abs_path) {
        return Ok(false);
    }

    let scope_root = clean_path_string(scope);
    let abs_clean = clean_path_string(abs_path);
    let mut conn = open_search_db(db_path)?;

    let existing_meta = if removed {
        None
    } else {
        match fs::symlink_metadata(abs_path) {
            Ok(m) => {
                if is_reparse_or_symlink(&m) {
                    None
                } else {
                    Some(m)
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Ok(false),
        }
    };

    let tx = conn
        .transaction()
        .map_err(|err| format!("Incremental index tx failed: {err}"))?;

    match existing_meta {
        None => {
            let lower = abs_clean.to_lowercase();
            let slash = if lower.contains('\\') { '\\' } else { '/' };
            let child_pattern = format!("{}%", escape_like_pattern(&format!("{lower}{slash}")));
            let deleted = tx
                .execute(
                    "DELETE FROM entries WHERE scope_root = ?1 AND (LOWER(path) = ?2 OR LOWER(path) LIKE ?3 ESCAPE '\\')",
                    params![&scope_root, lower, child_pattern],
                )
                .map_err(|err| format!("Incremental delete failed: {err}"))?;
            if deleted > 0 {
                let updated_ms = now_ms() as i64;
                tx.execute(
                    "UPDATE search_scopes SET entry_count = (SELECT COUNT(*) FROM entries WHERE scope_root = ?1), last_indexed_ms = ?2 WHERE path = ?1",
                    params![&scope_root, updated_ms],
                )
                .map_err(|err| format!("Scope count update failed: {err}"))?;
            }
            tx.commit()
                .map_err(|err| format!("Incremental commit failed: {err}"))?;
            Ok(deleted > 0)
        }
        Some(meta) => {
            let is_dir = meta.is_dir();
            let is_file = meta.is_file();
            if !is_dir && !is_file {
                return Ok(false);
            }
            let name = abs_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if name.is_empty() {
                return Ok(false);
            }
            let parent_path = abs_path
                .parent()
                .map(clean_path_string)
                .unwrap_or_else(|| scope_root.clone());
            let extension = if is_dir {
                String::new()
            } else {
                abs_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default()
            };
            let size = if is_file {
                i64::try_from(meta.len()).ok()
            } else {
                None
            };
            let mod_ms = metadata_modified_ms(&meta);
            let generation = now_ms() as i64;

            tx.execute(
                "DELETE FROM entries WHERE scope_root = ?1 AND LOWER(path) = ?2",
                params![&scope_root, abs_clean.to_lowercase()],
            )
            .map_err(|err| format!("Incremental upsert cleanup failed: {err}"))?;

            tx.execute(
                "INSERT INTO entries (scope_root, path, name, parent_path, kind, extension, size, modified_ms, generation)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    &scope_root,
                    abs_clean,
                    name,
                    parent_path,
                    if is_dir { "directory" } else { "file" },
                    extension,
                    size,
                    mod_ms,
                    generation,
                ],
            )
            .map_err(|err| format!("Incremental insert failed: {err}"))?;

            tx.execute(
                "UPDATE search_scopes SET entry_count = (SELECT COUNT(*) FROM entries WHERE scope_root = ?1), last_indexed_ms = ?2 WHERE path = ?1",
                params![&scope_root, generation],
            )
            .map_err(|err| format!("Scope count update failed: {err}"))?;

            tx.commit()
                .map_err(|err| format!("Incremental commit failed: {err}"))?;
            Ok(true)
        }
    }
}

#[cfg(windows)]
pub struct WatcherStopHandle(Arc<AtomicBool>);

#[cfg(windows)]
impl WatcherStopHandle {
    pub fn stop(self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[cfg(windows)]
pub fn start_scope_watcher_handle(db_path: PathBuf, scope: PathBuf) -> Option<WatcherStopHandle> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_IO_PENDING, GetLastError, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ACTION_ADDED, FILE_ACTION_MODIFIED, FILE_ACTION_REMOVED,
        FILE_ACTION_RENAMED_NEW_NAME, FILE_ACTION_RENAMED_OLD_NAME, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME,
        FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_NOTIFY_INFORMATION, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING, ReadDirectoryChangesW,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};

    let meta = fs::symlink_metadata(&scope).ok()?;
    if !meta.is_dir() || is_reparse_or_symlink(&meta) {
        return None;
    }

    let wide_path: Vec<u16> = scope
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dir_raw = unsafe {
        CreateFileW(
            wide_path.as_ptr(),
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
            std::ptr::null_mut(),
        )
    };
    if dir_raw == INVALID_HANDLE_VALUE || dir_raw.is_null() {
        return None;
    }

    let event_raw = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if event_raw.is_null() {
        unsafe {
            CloseHandle(dir_raw);
        }
        return None;
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop_flag);
    let dir_addr = dir_raw as usize;
    let event_addr = event_raw as usize;

    std::thread::spawn(move || {
        let dir_handle = dir_addr as windows_sys::Win32::Foundation::HANDLE;
        let event_handle = event_addr as windows_sys::Win32::Foundation::HANDLE;
        let mut aligned_buf = vec![0_u32; 16 * 1024]; // 64 KB DWORD-aligned
        let buf_byte_len = (aligned_buf.len() * std::mem::size_of::<u32>()) as u32;
        let notify_mask = FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_SIZE
            | FILE_NOTIFY_CHANGE_LAST_WRITE;

        while !thread_stop.load(Ordering::Relaxed) {
            unsafe {
                ResetEvent(event_handle);
            }
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = event_handle;

            let issued = unsafe {
                ReadDirectoryChangesW(
                    dir_handle,
                    aligned_buf.as_mut_ptr().cast(),
                    buf_byte_len,
                    1,
                    notify_mask,
                    std::ptr::null_mut(),
                    &mut overlapped,
                    None,
                )
            };

            if issued == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
                break;
            }

            let mut ready = false;
            while !thread_stop.load(Ordering::Relaxed) {
                let wait = unsafe { WaitForSingleObject(event_handle, 200) };
                if wait == 0 {
                    ready = true;
                    break;
                }
            }

            if !ready || thread_stop.load(Ordering::Relaxed) {
                unsafe {
                    CancelIoEx(dir_handle, &overlapped);
                    let mut ignored = 0_u32;
                    GetOverlappedResult(dir_handle, &overlapped, &mut ignored, 1);
                }
                break;
            }

            let mut transferred = 0_u32;
            let got = unsafe { GetOverlappedResult(dir_handle, &overlapped, &mut transferred, 0) };
            if got == 0 || transferred == 0 {
                continue;
            }

            let bytes = unsafe {
                std::slice::from_raw_parts(aligned_buf.as_ptr() as *const u8, transferred as usize)
            };
            let mut offset = 0usize;
            while offset + std::mem::size_of::<FILE_NOTIFY_INFORMATION>() <= bytes.len() {
                let info_ptr = unsafe { bytes.as_ptr().add(offset) as *const FILE_NOTIFY_INFORMATION };
                let next_offset = unsafe { (*info_ptr).NextEntryOffset } as usize;
                let action = unsafe { (*info_ptr).Action };
                let name_byte_len = unsafe { (*info_ptr).FileNameLength } as usize;
                let name_offset =
                    offset + std::mem::offset_of!(FILE_NOTIFY_INFORMATION, FileName);

                if name_offset + name_byte_len <= bytes.len() && name_byte_len >= 2 {
                    let units_len = name_byte_len / 2;
                    let units_ptr = unsafe { bytes.as_ptr().add(name_offset) as *const u16 };
                    let mut wide = Vec::with_capacity(units_len);
                    for i in 0..units_len {
                        wide.push(unsafe { std::ptr::read_unaligned(units_ptr.add(i)) });
                    }
                    let rel_name = String::from_utf16_lossy(&wide);
                    if !rel_name.is_empty() {
                        let abs_path = scope.join(&rel_name);
                        let is_removed = matches!(
                            action,
                            FILE_ACTION_REMOVED | FILE_ACTION_RENAMED_OLD_NAME
                        );
                        let is_upsert = matches!(
                            action,
                            FILE_ACTION_ADDED | FILE_ACTION_MODIFIED | FILE_ACTION_RENAMED_NEW_NAME
                        );
                        if is_removed || is_upsert {
                            if let Ok(true) =
                                apply_incremental_path_change(&db_path, &scope, &abs_path, is_removed)
                            {
                                LIVE_UPDATES_COUNT.fetch_add(1, Ordering::Relaxed);
                            }
                        }
                    }
                }

                if next_offset == 0 {
                    break;
                }
                offset += next_offset;
            }
        }

        unsafe {
            CloseHandle(event_handle);
            CloseHandle(dir_handle);
        }
    });

    Some(WatcherStopHandle(stop_flag))
}

fn ensure_scope_watcher(db_path: &Path, scope: &Path) {
    #[cfg(windows)]
    {
        let key = clean_path_string(scope).to_lowercase();
        let already = WATCHERS
            .lock()
            .map(|guard| guard.contains_key(&key))
            .unwrap_or(true);
        if already {
            return;
        }
        if let Some(handle) = start_scope_watcher_handle(db_path.to_path_buf(), scope.to_path_buf())
        {
            if let Ok(mut guard) = WATCHERS.lock() {
                if guard.contains_key(&key) {
                    handle.stop();
                } else {
                    guard.insert(key, handle.0);
                }
            } else {
                handle.stop();
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (db_path, scope);
}

fn stop_scope_watcher(path: &str) {
    let key = clean_path_string(Path::new(path)).to_lowercase();
    if let Ok(mut guard) = WATCHERS.lock() {
        if let Some(flag) = guard.remove(&key) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn search_index_status(app: AppHandle) -> Result<SearchIndexStatus, String> {
    let db_path = search_db_path(&app)?;
    let status = read_status_from_db(&db_path)?;
    for scope in &status.scopes {
        ensure_scope_watcher(&db_path, Path::new(&scope.path));
    }
    read_status_from_db(&db_path)
}

#[tauri::command]
pub fn start_index_scope(app: AppHandle, path: String) -> Result<SearchIndexStatus, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Open a folder before indexing it.".to_owned());
    }
    let scope = PathBuf::from(trimmed);
    let meta = fs::symlink_metadata(&scope)
        .map_err(|err| format!("Cannot inspect folder {trimmed}: {err}"))?;
    if !meta.is_dir() || is_reparse_or_symlink(&meta) {
        return Err("Only regular local folders can be indexed.".to_owned());
    }

    let db_path = search_db_path(&app)?;
    spawn_index_job(db_path.clone(), vec![scope])?;
    read_status_from_db(&db_path)
}

#[tauri::command]
pub fn remove_index_scope(app: AppHandle, path: String) -> Result<SearchIndexStatus, String> {
    {
        let runtime = INDEXER_RUNTIME
            .lock()
            .map_err(|_| "Indexer state lock unavailable.".to_owned())?;
        if runtime.indexing {
            return Err("Wait for indexing to finish or cancel it before removing a scope.".to_owned());
        }
    }
    stop_scope_watcher(&path);
    let db_path = search_db_path(&app)?;
    if db_path.exists() {
        let mut conn = open_search_db(&db_path)?;
        let tx = conn
            .transaction()
            .map_err(|err| format!("Failed to begin scope removal: {err}"))?;
        tx.execute("DELETE FROM entries WHERE scope_root = ?1", params![&path])
            .map_err(|err| format!("Failed to remove indexed entries: {err}"))?;
        tx.execute("DELETE FROM search_scopes WHERE path = ?1", params![&path])
            .map_err(|err| format!("Failed to remove scope record: {err}"))?;
        tx.commit()
            .map_err(|err| format!("Failed to commit scope removal: {err}"))?;
    }
    read_status_from_db(&db_path)
}

#[tauri::command]
pub fn pause_index_walk() -> Result<bool, String> {
    INDEX_PAUSE.store(true, Ordering::Relaxed);
    Ok(true)
}

#[tauri::command]
pub fn resume_index_walk() -> Result<bool, String> {
    INDEX_PAUSE.store(false, Ordering::Relaxed);
    Ok(true)
}

#[tauri::command]
pub fn cancel_index_walk() -> Result<bool, String> {
    INDEX_CANCEL.store(true, Ordering::Relaxed);
    Ok(true)
}

#[tauri::command]
pub fn rebuild_search_index(app: AppHandle) -> Result<SearchIndexStatus, String> {
    let db_path = search_db_path(&app)?;
    let status = read_status_from_db(&db_path)?;
    if status.scopes.is_empty() {
        return Err("Add at least one indexed folder before rebuilding.".to_owned());
    }
    let scopes: Vec<PathBuf> = status
        .scopes
        .into_iter()
        .map(|s| PathBuf::from(s.path))
        .filter(|p| p.exists())
        .collect();
    spawn_index_job(db_path.clone(), scopes)?;
    read_status_from_db(&db_path)
}

#[tauri::command]
pub async fn search_indexed_files(
    app: AppHandle,
    request: SearchQueryRequest,
) -> Result<SearchQueryResponse, String> {
    let db_path = search_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || query_index_at(&db_path, &request))
        .await
        .map_err(|err| format!("Search worker failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::{SearchQueryRequest, index_directory_blocking, query_index_at};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "veyra-search-test-{label}-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp test dir");
            Self(path)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn index_and_fts5_trigram_query_finds_files_and_skips_excluded_dirs() {
        let root = TempDirGuard::new("query");
        let db_dir = TempDirGuard::new("db1");
        let db_path = db_dir.0.join("search_index.sqlite3");

        let docs_dir = root.0.join("finance");
        let git_dir = root.0.join(".git");
        let nm_dir = root.0.join("node_modules").join("pkg");
        fs::create_dir_all(&docs_dir).expect("create docs");
        fs::create_dir_all(&git_dir).expect("create git");
        fs::create_dir_all(&nm_dir).expect("create node_modules");

        fs::write(docs_dir.join("annual_budget_2026.csv"), vec![b'a'; 2048]).expect("write csv");
        fs::write(docs_dir.join("notes.md"), b"# Notes").expect("write md");
        fs::write(git_dir.join("config"), b"[core]").expect("write excluded git file");
        fs::write(nm_dir.join("index.js"), b"export {}").expect("write excluded nm file");

        let cancel = AtomicBool::new(false);
        let pause = AtomicBool::new(false);
        let indexed = index_directory_blocking(&db_path, &root.0, &cancel, &pause)
            .expect("indexing temp tree should succeed");
        // finance dir + annual_budget_2026.csv + notes.md = 3 entries (.git and node_modules skipped)
        assert_eq!(indexed.entry_count, 3);

        // Trigram substring match (>= 3 chars)
        let res = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: "budget".to_owned(),
                ..Default::default()
            },
        )
        .expect("trigram query should succeed");
        assert_eq!(res.items.len(), 1);
        assert_eq!(res.items[0].name, "annual_budget_2026.csv");
        assert_eq!(res.items[0].extension, "csv");

        // Excluded directories must never appear
        let excluded = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: "index.js".to_owned(),
                ..Default::default()
            },
        )
        .expect("query for excluded file should succeed");
        assert!(excluded.items.is_empty());

        // Short 2-char token + extension + size filters
        let short_res = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: "md".to_owned(),
                extension: Some("md".to_owned()),
                kind: Some("file".to_owned()),
                max_size: Some(100),
                ..Default::default()
            },
        )
        .expect("short filtered query should succeed");
        assert_eq!(short_res.items.len(), 1);
        assert_eq!(short_res.items[0].name, "notes.md");

        // Scope prefix filter
        let scoped = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: String::new(),
                scope_prefix: Some(docs_dir.to_string_lossy().into_owned()),
                kind: Some("file".to_owned()),
                ..Default::default()
            },
        )
        .expect("scoped listing query should succeed");
        assert_eq!(scoped.items.len(), 2);
    }

    #[test]
    fn rebuild_clears_deleted_entries_and_reindexes_freshly() {
        let root = TempDirGuard::new("rebuild");
        let db_dir = TempDirGuard::new("db2");
        let db_path = db_dir.0.join("search_index.sqlite3");

        let stale = root.0.join("obsolete_report.txt");
        let kept = root.0.join("stable_spec.md");
        fs::write(&stale, b"old").expect("write stale");
        fs::write(&kept, b"keep").expect("write kept");

        let cancel = AtomicBool::new(false);
        let pause = AtomicBool::new(false);
        let first = index_directory_blocking(&db_path, &root.0, &cancel, &pause)
            .expect("initial index succeeds");
        assert_eq!(first.entry_count, 2);

        fs::remove_file(&stale).expect("remove stale file");
        fs::write(root.0.join("fresh_architecture.md"), b"new").expect("write fresh file");

        let second = index_directory_blocking(&db_path, &root.0, &cancel, &pause)
            .expect("rebuild index succeeds");
        assert_eq!(second.entry_count, 2);

        let stale_hits = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: "obsolete".to_owned(),
                ..Default::default()
            },
        )
        .expect("query stale");
        assert!(stale_hits.items.is_empty(), "deleted file must be purged");

        let fresh_hits = query_index_at(
            &db_path,
            &SearchQueryRequest {
                query: "fresh_architecture".to_owned(),
                ..Default::default()
            },
        )
        .expect("query fresh");
        assert_eq!(fresh_hits.items.len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn live_watcher_updates_fts5_index_on_file_create_and_delete() {
        let root = TempDirGuard::new("watcher");
        let db_dir = TempDirGuard::new("watcher_db");
        let db_path = db_dir.0.join("search_index.sqlite3");

        let cancel = AtomicBool::new(false);
        let pause = AtomicBool::new(false);
        index_directory_blocking(&db_path, &root.0, &cancel, &pause)
            .expect("initial watcher scope index succeeds");

        let stop_handle = super::start_scope_watcher_handle(db_path.clone(), root.0.clone())
            .expect("watcher should start on temp folder");
        // Give the watcher thread a brief moment to post ReadDirectoryChangesW.
        std::thread::sleep(std::time::Duration::from_millis(80));

        let created_file = root.0.join("realtime_signal_2026.txt");
        fs::write(&created_file, b"live fs watch").expect("create test file");

        let mut found = false;
        for _ in 0..30 {
            std::thread::sleep(std::time::Duration::from_millis(80));
            let res = query_index_at(
                &db_path,
                &SearchQueryRequest {
                    query: "realtime_signal_2026".to_owned(),
                    ..Default::default()
                },
            )
            .expect("query live created file");
            if res.items.len() == 1 {
                found = true;
                break;
            }
        }
        assert!(found, "ReadDirectoryChangesW watcher should index created file");

        fs::remove_file(&created_file).expect("remove watched test file");
        let mut removed = false;
        for _ in 0..30 {
            std::thread::sleep(std::time::Duration::from_millis(80));
            let res = query_index_at(
                &db_path,
                &SearchQueryRequest {
                    query: "realtime_signal_2026".to_owned(),
                    ..Default::default()
                },
            )
            .expect("query live removed file");
            if res.items.is_empty() {
                removed = true;
                break;
            }
        }
        stop_handle.stop();
        std::thread::sleep(std::time::Duration::from_millis(120));
        assert!(removed, "ReadDirectoryChangesW watcher should purge deleted file");
    }
}
