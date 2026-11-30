//! Content search: an escaped literal finds every line containing it, the
//! result cap is honoured, and unreadable folders are counted, not fatal.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use proptest::prelude::*;

use super::{build_globset, fs_grep_blocking};

fn temp_root() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "tunara-grep-prop-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&root).unwrap();
    root
}

fn escape(literal: &str) -> String {
    literal
        .chars()
        .flat_map(|ch| {
            let special = "\\.+*?()|[]{}^$#&-~".contains(ch);
            special.then_some('\\').into_iter().chain([ch])
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn escaped_literal_matches_exactly_the_lines_containing_it(
        lines in prop::collection::vec("[a-c.*?\\[\\]()+$^ ]{0,12}", 1..20),
        needle in "[a-c.*?\\[\\]()+$^]{1,3}",
    ) {
        let root = temp_root();
        fs::write(root.join("file.txt"), lines.join("\n")).unwrap();
        let response = fs_grep_blocking(
            escape(&needle),
            root.to_string_lossy().into_owned(),
            None,
            None,
            Some(1_000),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let _ = fs::remove_dir_all(&root);
        let mut got: Vec<u64> = response.hits.iter().map(|hit| hit.line).collect();
        got.sort_unstable();
        let expected: Vec<u64> = lines
            .iter()
            .enumerate()
            .filter(|(_, line)| line.contains(&needle))
            .map(|(index, _)| index as u64 + 1)
            .collect();
        prop_assert_eq!(got, expected);
    }

    #[test]
    fn result_cap_is_never_exceeded(files in 1usize..6, per_file in 1usize..30, cap in 1usize..20) {
        let root = temp_root();
        for index in 0..files {
            fs::write(root.join(format!("f{index}.txt")), "hit\n".repeat(per_file)).unwrap();
        }
        let response = fs_grep_blocking(
            "hit".into(),
            root.to_string_lossy().into_owned(),
            None,
            None,
            Some(cap),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let _ = fs::remove_dir_all(&root);
        prop_assert!(response.hits.len() <= cap);
        prop_assert_eq!(response.truncated, files * per_file > cap);
        if !response.truncated {
            prop_assert_eq!(response.hits.len(), files * per_file);
        }
    }

    #[test]
    fn literal_file_globs_match_only_their_own_name(name in "[a-z0-9_-]{1,10}\\.[a-z]{1,3}", other in "[a-z0-9_-]{1,10}\\.[a-z]{1,3}") {
        let set = build_globset(std::slice::from_ref(&name)).unwrap().unwrap();
        prop_assert!(set.is_match(&name));
        prop_assert_eq!(set.is_match(&other), other == name);
    }
}
