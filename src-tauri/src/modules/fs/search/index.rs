use std::borrow::Cow;
use std::collections::VecDeque;
use std::fs;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant, SystemTime};

use ignore::WalkState;
use memchr::memmem::Finder;
use parking_lot::Mutex;

use super::{walker, SearchHit, SearchResponse};

const MAX_INDEXES: usize = 3;
const MAX_PENDING_BUILDS: usize = 3;
const MAX_ENTRIES: usize = 100_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;

type CacheKey = (PathBuf, PathBuf, bool);
#[derive(Clone)]
enum Cached {
    Snapshot(Arc<Index>),
    SkipBuildUntil(Instant),
}
static CACHE: Mutex<VecDeque<(CacheKey, Cached)>> = Mutex::new(VecDeque::new());
static BUILDS: Mutex<Builds> = Mutex::new(Builds {
    running: false,
    active: None,
    pending: VecDeque::new(),
});
static THREADS: LazyLock<usize> =
    LazyLock::new(|| std::thread::available_parallelism().map_or(1, |n| n.get().min(8)));

struct Builds {
    running: bool,
    active: Option<(CacheKey, Arc<AtomicBool>)>,
    pending: VecDeque<CacheKey>,
}

pub(super) fn lowercase(text: &str) -> Cow<'_, str> {
    if text.is_ascii() {
        if text.bytes().any(|b| b.is_ascii_uppercase()) {
            Cow::Owned(text.to_ascii_lowercase())
        } else {
            Cow::Borrowed(text)
        }
    } else {
        Cow::Owned(text.to_lowercase())
    }
}

struct Key {
    original: Box<str>,
    folded: Option<Box<str>>,
}

impl Key {
    fn new(text: &str) -> Self {
        Self {
            original: text.into(),
            folded: match lowercase(text) {
                Cow::Owned(folded) if folded != text => Some(folded.into_boxed_str()),
                _ => None,
            },
        }
    }

    fn folded(&self) -> &[u8] {
        self.folded.as_deref().unwrap_or(&self.original).as_bytes()
    }
}

struct Entry {
    rel: Key,
    name: Key,
    relative_path: PathBuf,
    is_dir: bool,
    size: usize,
}

pub(super) struct Index {
    entries: Vec<Arc<Entry>>,
    names: Keys,
    paths: Keys,
    global: Dependencies,
    directories: Vec<Directory>,
    unreadable: usize,
}

pub(super) fn get(root: &Path, include_hidden: bool, cancelled: &AtomicBool) -> Option<Arc<Index>> {
    let key = cache_key(root, include_hidden)?;
    match cached(&key) {
        Some(Cached::Snapshot(index)) if index.valid(cancelled) => Some(index),
        _ => None,
    }
}

fn cache_key(root: &Path, include_hidden: bool) -> Option<CacheKey> {
    Some((std::path::absolute(root).ok()?, root.into(), include_hidden))
}

pub(super) fn warm(root: &Path, include_hidden: bool) {
    let Some(key) = cache_key(root, include_hidden) else {
        return;
    };
    if matches!(cached(&key), Some(Cached::SkipBuildUntil(until)) if Instant::now() < until) {
        return;
    }
    let mut builds = BUILDS.lock();
    if builds
        .active
        .as_ref()
        .is_some_and(|(active, _)| active == &key)
        || builds.pending.contains(&key)
    {
        return;
    }
    if builds.pending.len() == MAX_PENDING_BUILDS {
        builds.pending.pop_front();
        if let Some((_, cancelled)) = &builds.active {
            cancelled.store(true, Ordering::Release);
        }
    }
    builds.pending.push_back(key);
    if !builds.running {
        builds.running = std::thread::Builder::new()
            .name("filename-index".into())
            .spawn(run_builds)
            .is_ok();
        if !builds.running {
            builds.pending.clear();
        }
    }
}

#[cfg(test)]
pub(super) fn has_snapshot(root: &Path, include_hidden: bool) -> bool {
    cache_key(root, include_hidden)
        .is_some_and(|key| matches!(cached(&key), Some(Cached::Snapshot(_))))
}

fn run_builds() {
    loop {
        let (key, cancelled) = {
            let mut builds = BUILDS.lock();
            let Some(key) = builds.pending.pop_back() else {
                builds.running = false;
                return;
            };
            let cancelled = Arc::new(AtomicBool::new(false));
            builds.active = Some((key.clone(), cancelled.clone()));
            (key, cancelled)
        };
        build_one(key, &cancelled);
        BUILDS.lock().active = None;
    }
}

fn build_one(key: CacheKey, cancelled: &Arc<AtomicBool>) {
    let (root, _, include_hidden) = &key;
    let previous = match cached(&key) {
        Some(Cached::Snapshot(index)) => Some(index),
        _ => None,
    };
    let dirty = previous
        .as_ref()
        .and_then(|index| index.dirty(root, cancelled));
    if matches!(&dirty, Some(dirs) if dirs.is_empty()) {
        return;
    }
    match Index::build(
        root,
        *include_hidden,
        previous.as_deref().zip(dirty),
        cancelled,
    ) {
        Ok(Some(index)) if index.unreadable == 0 && index.unchanged(cancelled) => {
            remember(key, Cached::Snapshot(Arc::new(index)));
        }
        Ok(None) => {
            // Oversized roots still get a fresh streaming search on every query.
            remember(
                key,
                Cached::SkipBuildUntil(Instant::now() + Duration::from_secs(30)),
            );
        }
        _ => {}
    }
}

fn cached(key: &CacheKey) -> Option<Cached> {
    let mut cache = CACHE.lock();
    let pos = cache.iter().position(|(k, _)| k == key)?;
    let pair = cache.remove(pos)?;
    let index = pair.1.clone();
    cache.push_front(pair);
    Some(index)
}

fn remember(key: CacheKey, value: Cached) {
    let mut cache = CACHE.lock();
    cache.retain(|(other, _)| other != &key);
    cache.push_front((key, value));
    cache.truncate(MAX_INDEXES);
}

impl Index {
    fn unchanged(&self, cancelled: &AtomicBool) -> bool {
        self.global.unchanged(cancelled)
            && self
                .directories
                .iter()
                .all(|dir| dir.stamps.unchanged(cancelled))
    }

    fn valid(&self, cancelled: &AtomicBool) -> bool {
        self.global.valid(cancelled)
            && self
                .directories
                .iter()
                .all(|dir| dir.stamps.valid(cancelled))
    }

    fn dirty(&self, root: &Path, cancelled: &AtomicBool) -> Option<Vec<PathBuf>> {
        if !self.global.valid(cancelled) {
            return None;
        }
        let mut dirty = Vec::new();
        for dir in &self.directories {
            if !dir.stamps.valid(cancelled) {
                if dir.path == root || dirty.len() == 8 {
                    return None;
                }
                dirty.push(dir.path.clone());
            }
        }
        Some(dirty)
    }

    fn build(
        root: &Path,
        include_hidden: bool,
        refresh: Option<(&Self, Vec<PathBuf>)>,
        cancelled: &Arc<AtomicBool>,
    ) -> Result<Option<Self>, String> {
        check_cancelled(cancelled)?;
        let (global, mut directories, mut entries, dirty) = if let Some((old, dirty)) = refresh {
            let relative: Vec<_> = dirty
                .iter()
                .map(|path| {
                    path.strip_prefix(root)
                        .expect("indexed directory is under root")
                })
                .collect();
            let entries = old
                .entries
                .iter()
                .filter(|entry| {
                    !relative
                        .iter()
                        .any(|dir| entry.relative_path.starts_with(dir))
                })
                .cloned()
                .collect::<Vec<_>>();
            let directories = old
                .directories
                .iter()
                .filter(|dir| !dirty.iter().any(|parent| dir.path.starts_with(parent)))
                .cloned()
                .collect::<Vec<_>>();
            (
                old.global.clone(),
                directories,
                entries,
                Some(Arc::<[PathBuf]>::from(dirty)),
            )
        } else {
            let Ok(canonical) = root.canonicalize() else {
                return Ok(None);
            };
            let mut global = Dependencies::default();
            global.global_ignore();
            for parent in canonical.ancestors().skip(1) {
                global.ignore_files(parent, true);
            }
            (global, vec![Directory::new(root)], Vec::new(), None)
        };
        let bytes = Arc::new(AtomicUsize::new(
            entries.iter().map(|entry| entry.size).sum::<usize>()
                + directories.iter().map(Directory::size).sum::<usize>(),
        ));
        let directories = Arc::new(Mutex::new(std::mem::take(&mut directories)));
        let for_filter = directories.clone();
        let filter_cancelled = cancelled.clone();
        let dirty_filter = dirty.clone();
        let filter_bytes = bytes.clone();
        let walk = walker(root, include_hidden)
            .threads(*THREADS)
            .filter_entry(move |entry| {
                if filter_cancelled.load(Ordering::Relaxed) {
                    return false;
                }
                // The filter is called before the directory is read; by the
                // time the visitor sees it, its contents were already listed.
                let is_dir = entry.file_type().is_some_and(|kind| kind.is_dir());
                if !affected(dirty_filter.as_deref(), entry.path()) {
                    return is_dir
                        && dirty_filter.as_deref().is_some_and(|dirty| {
                            dirty.iter().any(|path| path.starts_with(entry.path()))
                        });
                }
                if is_dir {
                    let directory = Directory::new(entry.path());
                    let size = directory.size();
                    if filter_bytes.fetch_add(size, Ordering::Relaxed) + size > MAX_BYTES {
                        return false;
                    }
                    for_filter.lock().push(directory);
                }
                true
            })
            .build_parallel();
        let batches = Mutex::new(Vec::new());
        let count = AtomicUsize::new(entries.len());
        walk.run(|| {
            let mut batch = Batch {
                sink: &batches,
                entries: Vec::new(),
                unreadable: 0,
            };
            let count = &count;
            let bytes = &bytes;
            let dirty = dirty.as_deref();
            Box::new(move |result| {
                if cancelled.load(Ordering::Relaxed) {
                    return WalkState::Quit;
                }
                let dent = match result {
                    Ok(dent) => dent,
                    Err(err) => {
                        batch.unreadable += usize::from(err.io_error().is_some());
                        return WalkState::Continue;
                    }
                };
                if dent.depth() == 0 || !affected(dirty, dent.path()) {
                    return WalkState::Continue;
                }
                let Ok(rel) = dent.path().strip_prefix(root) else {
                    return WalkState::Continue;
                };
                let relative_path = rel.to_path_buf();
                let rel = Key::new(&rel.to_string_lossy());
                let name = Key::new(&dent.file_name().to_string_lossy());
                let size = std::mem::size_of::<Entry>()
                    + relative_path.as_os_str().len()
                    + rel.original.len()
                    + name.original.len()
                    + rel.folded.as_deref().map_or(0, str::len)
                    + name.folded.as_deref().map_or(0, str::len)
                    + 2 * std::mem::size_of::<usize>()
                    + rel.folded().len()
                    + name.folded().len()
                    + 2;
                if count.fetch_add(1, Ordering::Relaxed) >= MAX_ENTRIES
                    || bytes.fetch_add(size, Ordering::Relaxed) + size > MAX_BYTES
                {
                    return WalkState::Quit;
                }
                batch.push(Arc::new(Entry {
                    rel,
                    name,
                    relative_path,
                    is_dir: dent.file_type().is_some_and(|kind| kind.is_dir()),
                    size,
                }));
                WalkState::Continue
            })
        });
        check_cancelled(cancelled)?;
        if count.into_inner() > MAX_ENTRIES || bytes.load(Ordering::Relaxed) > MAX_BYTES {
            return Ok(None);
        }
        let mut unreadable = 0;
        for (batch, errors) in batches.into_inner() {
            entries.extend(batch);
            unreadable += errors;
        }
        entries.sort_unstable_by(|a, b| {
            a.rel
                .original
                .len()
                .cmp(&b.rel.original.len())
                .then(a.rel.original.cmp(&b.rel.original))
        });
        let directories = Arc::into_inner(directories)
            .expect("the walker released its filter")
            .into_inner();
        Ok(Some(Self {
            names: Keys::new(entries.iter().map(|entry| entry.name.folded())),
            paths: Keys::new(entries.iter().map(|entry| entry.rel.folded())),
            entries,
            global,
            directories,
            unreadable,
        }))
    }

    pub(super) fn search(
        &self,
        root: &Path,
        query: &str,
        cap: usize,
        cancelled: &AtomicBool,
    ) -> Result<SearchResponse, String> {
        let finder = Finder::new(query);
        check_cancelled(cancelled)?;
        let hits = self
            .names
            .matches(&finder)
            .chain(
                self.paths
                    .matches(&finder)
                    .filter(|&index| finder.find(self.entries[index].name.folded()).is_none()),
            )
            .take(cap)
            .map(|index| {
                let entry = &self.entries[index];
                SearchHit {
                    path: root
                        .join(&entry.relative_path)
                        .to_string_lossy()
                        .into_owned(),
                    rel: entry.rel.original.to_string(),
                    name: entry.name.original.to_string(),
                    is_dir: entry.is_dir,
                }
            })
            .collect();
        check_cancelled(cancelled)?;
        Ok(SearchResponse {
            hits,
            unreadable: self.unreadable,
        })
    }
}

struct Keys {
    bytes: Vec<u8>,
    ends: Vec<usize>,
}

impl Keys {
    fn new<'a>(keys: impl ExactSizeIterator<Item = &'a [u8]>) -> Self {
        let mut bytes = Vec::new();
        let mut ends = Vec::with_capacity(keys.len());
        for key in keys {
            bytes.extend_from_slice(key);
            // A UTF-8 query cannot match across two keys.
            bytes.push(0xff);
            ends.push(bytes.len());
        }
        Self { bytes, ends }
    }

    fn matches<'a>(&'a self, finder: &'a Finder<'_>) -> impl Iterator<Item = usize> + 'a {
        let mut start = 0;
        std::iter::from_fn(move || {
            let found = start + finder.find(&self.bytes[start..])?;
            let index = self.ends.partition_point(|&end| end <= found);
            start = self.ends[index];
            Some(index)
        })
    }
}

type Entries = Vec<Arc<Entry>>;

struct Batch<'a> {
    sink: &'a Mutex<Vec<(Entries, usize)>>,
    entries: Vec<Arc<Entry>>,
    unreadable: usize,
}

impl Batch<'_> {
    fn push(&mut self, entry: Arc<Entry>) {
        self.entries.push(entry);
    }
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        self.sink
            .lock()
            .push((std::mem::take(&mut self.entries), self.unreadable));
    }
}

fn check_cancelled(cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::Acquire) {
        Err("search cancelled".into())
    } else {
        Ok(())
    }
}

fn affected(dirty: Option<&[PathBuf]>, path: &Path) -> bool {
    dirty.is_none_or(|dirs| dirs.iter().any(|dir| path.starts_with(dir)))
}

#[derive(Clone, PartialEq, Eq)]
struct Fingerprint {
    modified: SystemTime,
    len: u64,
    #[cfg(unix)]
    identity_and_change_time: (u64, u64, i64, i64),
    #[cfg(windows)]
    created_and_attributes: (u64, u32),
}

impl Fingerprint {
    fn read(path: &Path) -> io::Result<Option<Self>> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        #[cfg(windows)]
        use std::os::windows::fs::MetadataExt;

        match fs::metadata(path) {
            Ok(meta) => Ok(Some(Self {
                modified: meta.modified()?,
                len: meta.len(),
                #[cfg(unix)]
                identity_and_change_time: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
                #[cfg(windows)]
                created_and_attributes: (meta.creation_time(), meta.file_attributes()),
            })),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    fn recently_changed(&self) -> bool {
        #[cfg(unix)]
        let changed = {
            let (_, _, seconds, nanos) = self.identity_and_change_time;
            let Ok(seconds) = u64::try_from(seconds) else {
                return false;
            };
            SystemTime::UNIX_EPOCH + Duration::new(seconds, nanos as u32)
        };
        #[cfg(not(unix))]
        let changed = self.modified;

        // Some filesystems round successive changes to the same timestamp.
        // A snapshot taken within that window must not be reused, even if
        // its stamps still compare equal on the next search.
        SystemTime::now().duration_since(changed).is_ok_and(|age| {
            let window = if changed
                .duration_since(SystemTime::UNIX_EPOCH)
                .is_ok_and(|timestamp| timestamp.subsec_nanos() == 0)
            {
                Duration::from_secs(2)
            } else {
                Duration::from_millis(10)
            };
            age < window
        })
    }
}

#[derive(Clone)]
struct Directory {
    path: PathBuf,
    stamps: Dependencies,
}

impl Directory {
    fn new(path: &Path) -> Self {
        let mut stamps = Dependencies::default();
        stamps.watch(path.to_path_buf());
        stamps.ignore_files(path, false);
        Self {
            path: path.into(),
            stamps,
        }
    }

    fn size(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.path.as_os_str().len()
            + self
                .stamps
                .stamps
                .iter()
                .map(|(path, _)| {
                    std::mem::size_of::<(PathBuf, Option<Fingerprint>)>() + path.as_os_str().len()
                })
                .sum::<usize>()
    }
}

#[derive(Clone, Default)]
struct Dependencies {
    stamps: Vec<(PathBuf, Option<Fingerprint>)>,
    incomplete: bool,
    recent: bool,
}

impl Dependencies {
    fn valid(&self, cancelled: &AtomicBool) -> bool {
        !self.recent && self.unchanged(cancelled)
    }

    fn unchanged(&self, cancelled: &AtomicBool) -> bool {
        !self.incomplete
            && self.stamps.iter().all(|(path, before)| {
                !cancelled.load(Ordering::Relaxed)
                    && Fingerprint::read(path).is_ok_and(|now| &now == before)
            })
    }

    fn watch(&mut self, path: PathBuf) {
        match Fingerprint::read(&path) {
            Ok(fingerprint) => {
                self.recent |= fingerprint
                    .as_ref()
                    .is_some_and(Fingerprint::recently_changed);
                self.stamps.push((path, fingerprint));
            }
            Err(_) => self.incomplete = true,
        }
    }

    fn ignore_files(&mut self, dir: &Path, ancestor: bool) {
        for name in [".ignore", ".gitignore"] {
            let path = dir.join(name);
            // A directory stamp catches creation/removal inside the tree.
            // Ancestors have no directory stamp (unrelated edits are common).
            if ancestor || exists_or_inaccessible(&path) {
                self.watch(path);
            }
        }
        let dot_git = dir.join(".git");
        match fs::symlink_metadata(&dot_git) {
            Ok(meta) if meta.is_file() => {
                self.watch(dot_git.clone());
                if let Some(line) = first_line(&dot_git) {
                    if let Some(path) = line.strip_prefix("gitdir: ") {
                        let git_dir = PathBuf::from(path);
                        let common = git_dir.join("commondir");
                        self.watch(common.clone());
                        if let Some(line) = first_line(&common) {
                            let dir = if line.starts_with('.') {
                                git_dir.join(line)
                            } else {
                                PathBuf::from(line)
                            };
                            self.watch(dir.join("info/exclude"));
                        }
                    }
                }
            }
            Ok(_) => {
                if ancestor {
                    self.watch(dot_git.clone());
                }
                self.watch(dot_git.join("info/exclude"));
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                if ancestor {
                    self.watch(dot_git);
                }
            }
            Err(_) => self.incomplete = true,
        }
    }

    fn global_ignore(&mut self) {
        for key in ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"] {
            if let Some(path) = std::env::var_os(key).filter(|path| !path.is_empty()) {
                self.watch(path.into());
            } else if key == "GIT_CONFIG_SYSTEM" {
                self.watch("/etc/gitconfig".into());
            }
        }
        let home = dirs::home_dir();
        if let Some(path) = &home {
            self.watch(path.join(".gitconfig"));
        }
        if let Some(config) = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
            .or_else(|| home.map(|path| path.join(".config")))
        {
            self.watch(config.join("git/config"));
        }
        if let Some(path) = ignore::gitignore::gitconfig_excludes_path() {
            self.watch(path);
        }
    }
}

fn exists_or_inaccessible(path: &Path) -> bool {
    !fs::symlink_metadata(path).is_err_and(|err| err.kind() == io::ErrorKind::NotFound)
}

fn first_line(path: &Path) -> Option<String> {
    io::BufReader::new(fs::File::open(path).ok()?)
        .lines()
        .next()?
        .ok()
}
