//! Compare-and-swap state machine for `replace`: a writer holding a stale
//! revision never overwrites, a successful replace is read back exactly, and
//! crashed writers' temp files never change what a reader or writer sees.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use proptest::prelude::*;

use super::{read, replace, revision, Error, Revision};

fn fixture() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let base = fs::canonicalize(std::env::temp_dir()).unwrap();
    let dir = base.join(format!(
        "tunara-safe-write-prop-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&dir).unwrap();
    dir
}

fn temp_files(dir: &Path) -> usize {
    fs::read_dir(dir)
        .unwrap()
        .filter(|entry| {
            let name = entry.as_ref().unwrap().file_name();
            let name = name.to_string_lossy();
            name.starts_with(".tunara-") && name.ends_with(".tmp")
        })
        .count()
}

#[derive(Clone, Debug)]
enum Op {
    /// Replace using the revision last observed by this writer.
    Write(Vec<u8>),
    /// Another process edits or deletes the file behind the writer's back.
    External(Option<Vec<u8>>),
    /// The writer re-reads and refreshes its revision.
    Refresh,
    /// A writer crashed after creating its temp file.
    Crash(u32, Vec<u8>),
}

fn op() -> impl Strategy<Value = Op> {
    let bytes = || prop::collection::vec(any::<u8>(), 0..48);
    prop_oneof![
        3 => bytes().prop_map(Op::Write),
        1 => proptest::option::of(bytes()).prop_map(Op::External),
        2 => Just(Op::Refresh),
        1 => (any::<u32>(), bytes()).prop_map(|(n, b)| Op::Crash(n, b)),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn replace_is_compare_and_swap_under_crashes_and_external_edits(
        ops in prop::collection::vec(op(), 1..30),
    ) {
        let dir = fixture();
        let target = dir.join("hosts.toml");
        let mut disk: Option<Vec<u8>> = None;
        let mut observed = Revision::Missing;
        let mut leftovers = 0;
        for op in &ops {
            match op {
                Op::Write(bytes) => {
                    let current = disk.as_deref().map_or(Revision::Missing, revision);
                    let result = replace(&target, bytes, &observed);
                    if current == observed {
                        prop_assert!(result.is_ok(), "{:?}", result.err());
                        disk = Some(bytes.clone());
                        observed = revision(bytes);
                    } else {
                        prop_assert!(matches!(result, Err(Error::Conflict)), "{:?}", result);
                    }
                }
                Op::External(Some(bytes)) => {
                    fs::write(&target, bytes).unwrap();
                    disk = Some(bytes.clone());
                }
                Op::External(None) => {
                    let _ = fs::remove_file(&target);
                    disk = None;
                }
                Op::Refresh => {
                    observed = read(&target)
                        .unwrap()
                        .as_deref()
                        .map_or(Revision::Missing, revision);
                }
                Op::Crash(n, bytes) => {
                    let name = dir.join(format!(".tunara-crashed{n:x}.tmp"));
                    if !name.exists() {
                        leftovers += 1;
                    }
                    fs::write(name, bytes).unwrap();
                }
            }
            prop_assert_eq!(read(&target).unwrap(), disk.clone());
            prop_assert_eq!(temp_files(&dir), leftovers, "replace leaked a temp file");
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
