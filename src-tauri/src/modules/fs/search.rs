use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use ignore::WalkBuilder;
use serde::Serialize;
use tauri::State;

use super::grep::{validate_request_id, FsSearchCancellationState};

mod index;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    /// Absolute path of the matched file.
    pub path: String,
    /// Path relative to the search root, for display.
    pub rel: String,
    /// File name only.
    pub name: String,
    pub is_dir: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub hits: Vec<SearchHit>,
    pub unreadable: usize,
}

fn fs_search_blocking(
    root: String,
    query: String,
    limit: Option<usize>,
    include_hidden: Option<bool>,
    cancelled: Arc<AtomicBool>,
) -> Result<SearchResponse, String> {
    let q = index::lowercase(query.trim());
    if q.is_empty() {
        return Ok(SearchResponse {
            hits: Vec::new(),
            unreadable: 0,
        });
    }
    let cap = limit.unwrap_or(200).min(1000);
    let include_hidden = include_hidden.unwrap_or(false);
    let root_path = super::expand_tilde(&root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("search cancelled".into());
    }

    if cap == 0 {
        return Ok(SearchResponse {
            hits: Vec::new(),
            unreadable: 0,
        });
    }
    if let Some(index) = index::get(&root_path, include_hidden, &cancelled) {
        return index.search(&root_path, &q, cap, &cancelled);
    }
    let response = search_uncached(&root_path, &q, cap, include_hidden, &cancelled)?;
    if !cancelled.load(Ordering::Acquire) {
        index::warm(&root_path, include_hidden);
    }
    Ok(response)
}

fn walker(root: &Path, include_hidden: bool) -> WalkBuilder {
    let mut walker = WalkBuilder::new(root);
    walker
        .hidden(!include_hidden)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .ignore(true)
        .parents(true)
        .follow_links(false);
    walker
}

fn search_uncached(
    root_path: &Path,
    q: &str,
    cap: usize,
    include_hidden: bool,
    cancelled: &AtomicBool,
) -> Result<SearchResponse, String> {
    // On cold or oversized trees, keep the streaming walk's bounded candidate pool.
    let scan_cap = (cap * 5).min(1000);
    let query_is_ascii = q.is_ascii();
    let mut out: Vec<SearchHit> = Vec::with_capacity(cap.min(64));
    let mut unreadable = 0;
    for dent in walker(root_path, include_hidden).build() {
        if cancelled.load(Ordering::Acquire) {
            return Err("search cancelled".into());
        }
        if out.len() >= scan_cap {
            break;
        }
        let dent = match dent {
            Ok(dent) => dent,
            Err(err) => {
                if err.io_error().is_some() {
                    unreadable += 1;
                }
                continue;
            }
        };
        let path = dent.path();
        if path == root_path {
            continue;
        }
        let rel = match path.strip_prefix(root_path) {
            Ok(r) => r.to_string_lossy(),
            Err(_) => continue,
        };
        if (!query_is_ascii && rel.is_ascii()) || !index::lowercase(&rel).contains(q) {
            continue;
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let is_dir = dent.file_type().map(|t| t.is_dir()).unwrap_or(false);
        out.push(SearchHit {
            path: path.to_string_lossy().into_owned(),
            rel: rel.into_owned(),
            name,
            is_dir,
        });
    }

    // Rank: filename matches first, then shorter relative paths — then hand
    // back only the response cap. The frontend infers "more results exist"
    // from hitting `limit` exactly, so the truncation must land on `cap`.
    out.sort_by(|a, b| {
        let an = index::lowercase(&a.name).contains(q);
        let bn = index::lowercase(&b.name).contains(q);
        bn.cmp(&an).then(a.rel.len().cmp(&b.rel.len()))
    });
    out.truncate(cap);

    if cancelled.load(Ordering::Acquire) {
        return Err("search cancelled".into());
    }

    Ok(SearchResponse {
        hits: out,
        unreadable,
    })
}

#[tauri::command]
pub async fn fs_search(
    root: String,
    query: String,
    limit: Option<usize>,
    include_hidden: Option<bool>,
    request_id: String,
    state: State<'_, FsSearchCancellationState>,
) -> Result<SearchResponse, String> {
    validate_request_id(&request_id)?;
    let cancelled = state.register(&request_id);
    let worker_cancelled = cancelled.clone();
    let worker_result = tauri::async_runtime::spawn_blocking(move || {
        fs_search_blocking(root, query, limit, include_hidden, worker_cancelled)
    })
    .await;
    state.finish(&request_id, &cancelled);
    worker_result.map_err(|error| format!("filename search worker failed: {error}"))?
}

#[cfg(test)]
mod proptests;

#[cfg(test)]
mod tests {
    use super::{fs_search_blocking, index};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    struct SearchRoot(PathBuf);

    impl SearchRoot {
        fn new(suffix: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "tunara-search-index-{}-{suffix}",
                std::process::id()
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn search(&self, query: &str, limit: usize, hidden: bool) -> Vec<String> {
            fs_search_blocking(
                self.0.to_string_lossy().into_owned(),
                query.to_string(),
                Some(limit),
                Some(hidden),
                Arc::new(AtomicBool::new(false)),
            )
            .unwrap()
            .hits
            .into_iter()
            .map(|hit| hit.name)
            .collect()
        }

        fn wait_for_index(&self, hidden: bool) {
            let deadline = Instant::now() + Duration::from_secs(5);
            // At least one snapshot must have been created by the cold query.
            while !index::has_snapshot(&self.0, hidden) {
                assert!(
                    Instant::now() < deadline,
                    "cold search did not warm the index"
                );
                std::thread::sleep(Duration::from_millis(10));
                if !index::has_snapshot(&self.0, hidden) {
                    // Other test roots can fill the bounded build queue.
                    self.search("index-handoff", 1, hidden);
                }
            }
            // A snapshot built in the filesystem's timestamp rounding window
            // may require refreshing before it can be used by another query.
            while index::get(&self.0, hidden, &AtomicBool::new(false)).is_none() {
                assert!(Instant::now() < deadline, "index did not become usable");
                index::warm(&self.0, hidden);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }

    impl Drop for SearchRoot {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn cold_search_returns_hits_and_hands_off_to_a_background_index() {
        let root = SearchRoot::new("handoff");
        fs::write(root.0.join("Cafe"), "").unwrap();
        fs::write(root.0.join("Café"), "").unwrap();
        assert!(index::get(&root.0, false, &AtomicBool::new(false)).is_none());
        assert_eq!(root.search("CAFÉ", 10, false), ["Café"]);
        root.wait_for_index(false);
        assert_eq!(root.search("café", 10, false), ["Café"]);
    }

    #[test]
    fn cached_search_reflects_create_rename_and_delete_in_nested_directories() {
        let root = SearchRoot::new("mutations");
        let nested = root.0.join("src/nested");
        fs::create_dir_all(&nested).unwrap();
        assert!(root.search("needle", 10, false).is_empty());
        root.wait_for_index(false);

        let original = nested.join("needle-original");
        let renamed = root.0.join("src/needle-renamed");
        fs::write(&original, "").unwrap();
        assert_eq!(root.search("needle", 10, false), ["needle-original"]);
        root.wait_for_index(false);
        fs::rename(&original, &renamed).unwrap();
        assert_eq!(root.search("needle", 10, false), ["needle-renamed"]);
        root.wait_for_index(false);
        fs::remove_file(&renamed).unwrap();
        assert!(root.search("needle", 10, false).is_empty());
    }

    #[test]
    fn cached_search_reloads_ignore_rules_and_separates_hidden_modes() {
        let root = SearchRoot::new("filters");
        fs::write(root.0.join("Needle"), "").unwrap();
        fs::write(root.0.join(".needle"), "").unwrap();
        let ignore = root.0.join(".ignore");
        fs::write(&ignore, "other\n").unwrap();
        assert_eq!(root.search("needle", 10, false), ["Needle"]);
        root.wait_for_index(false);
        assert_eq!(root.search("needle", 10, true), ["Needle", ".needle"]);
        root.wait_for_index(true);
        fs::write(&ignore, "Needle\n").unwrap();
        assert!(root.search("needle", 10, false).is_empty());
        assert_eq!(root.search("needle", 10, true), [".needle"]);
    }

    #[test]
    fn indexed_search_ranks_filename_matches_beyond_the_old_scan_cap() {
        let root = SearchRoot::new("ranking");
        let noise = root.0.join("a-needle");
        let genuine = root.0.join("some/longer/path");
        fs::create_dir_all(&noise).unwrap();
        fs::create_dir_all(&genuine).unwrap();
        for i in 0..50 {
            fs::write(noise.join(format!("{i}.txt")), "").unwrap();
        }
        fs::write(genuine.join("needle"), "").unwrap();
        assert_eq!(root.search("needle", 1, false), ["a-needle"]);
        root.wait_for_index(false);
        assert_eq!(root.search("needle", 2, false), ["a-needle", "needle"]);
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_folder_preserves_readable_matches() {
        use std::os::unix::fs::PermissionsExt;
        let root =
            std::env::temp_dir().join(format!("tunara-search-unreadable-{}", std::process::id()));
        std::fs::create_dir_all(root.join("locked")).unwrap();
        std::fs::write(root.join("needle.txt"), "needle").unwrap();
        std::fs::write(root.join("locked/needle.txt"), "needle").unwrap();
        std::fs::set_permissions(root.join("locked"), std::fs::Permissions::from_mode(0o0))
            .unwrap();
        if std::fs::read_dir(root.join("locked")).is_ok() {
            std::fs::set_permissions(root.join("locked"), std::fs::Permissions::from_mode(0o700))
                .unwrap();
            std::fs::remove_dir_all(&root).unwrap();
            return;
        }
        let result = fs_search_blocking(
            root.to_string_lossy().into_owned(),
            "needle".into(),
            Some(20),
            None,
            Arc::new(AtomicBool::new(false)),
        );
        std::fs::set_permissions(root.join("locked"), std::fs::Permissions::from_mode(0o700))
            .unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        let response = result.unwrap();
        println!(
            "search: hits={} unreadable={}",
            response.hits.len(),
            response.unreadable
        );
        assert_eq!(response.hits.len(), 1);
        assert_eq!(response.unreadable, 1);
    }

    #[test]
    fn cancelled_filename_search_quits_before_scanning() {
        let result = fs_search_blocking(
            std::env::temp_dir().to_string_lossy().into_owned(),
            "definitely-not-empty".into(),
            Some(20),
            None,
            Arc::new(AtomicBool::new(true)),
        );

        assert_eq!(result.err().as_deref(), Some("search cancelled"));
    }
}
