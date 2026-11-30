//! Filename search treats the query as a literal substring (glob/regex
//! metacharacters included) and keeps readable matches when a folder is
//! unreadable.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use proptest::prelude::*;

use super::fs_search_blocking;

fn temp_root() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "tunara-search-prop-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&root).unwrap();
    root
}

fn names() -> impl Strategy<Value = BTreeSet<String>> {
    prop::collection::btree_set("[a-z0-9\\[\\]*?{}()+^$|-]{1,10}", 1..10)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn literal_query_finds_exactly_the_names_containing_it(
        names in names(),
        pick in any::<prop::sample::Index>(),
        span in (any::<prop::sample::Index>(), any::<prop::sample::Index>()),
    ) {
        let root = temp_root();
        for name in &names {
            fs::write(root.join(name), b"x").unwrap();
        }
        let picked: Vec<char> = pick.get(&names.iter().collect::<Vec<_>>()).chars().collect();
        let start = span.0.index(picked.len());
        let end = start + 1 + span.1.index(picked.len() - start);
        let query: String = picked[start..end].iter().collect();

        let response = fs_search_blocking(
            root.to_string_lossy().into_owned(),
            query.clone(),
            Some(1_000),
            Some(true),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let _ = fs::remove_dir_all(&root);

        let found: BTreeSet<String> = response.hits.iter().map(|hit| hit.rel.clone()).collect();
        let expected: BTreeSet<String> =
            names.iter().filter(|name| name.contains(&query)).cloned().collect();
        prop_assert_eq!(found, expected, "query {:?}", query);
        prop_assert_eq!(response.unreadable, 0);
    }

    #[test]
    fn hits_respect_the_limit_and_rank_filename_matches_first(
        names in names(),
        limit in 1usize..6,
    ) {
        let root = temp_root();
        fs::create_dir_all(root.join("q-dir")).unwrap();
        for name in &names {
            fs::write(root.join(name), b"x").unwrap();
            fs::write(root.join("q-dir").join(name), b"x").unwrap();
        }
        let response = fs_search_blocking(
            root.to_string_lossy().into_owned(),
            "q".into(),
            Some(limit),
            Some(true),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let _ = fs::remove_dir_all(&root);
        prop_assert!(response.hits.len() <= limit);
        let name_match: Vec<bool> = response.hits.iter().map(|hit| hit.name.contains('q')).collect();
        prop_assert!(name_match.windows(2).all(|w| w[0] >= w[1]), "{:?}", name_match);
        prop_assert!(response.hits.iter().all(|hit| hit.rel.contains('q')));
    }
}

#[cfg(unix)]
proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]

    #[test]
    fn unreadable_folders_never_hide_readable_matches(
        readable in prop::collection::btree_set("needle[a-z0-9]{0,6}", 1..6),
        locked in 1usize..4,
    ) {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_root();
        for name in &readable {
            fs::write(root.join(name), b"x").unwrap();
        }
        let locked_dirs: Vec<PathBuf> = (0..locked).map(|i| root.join(format!("locked{i}"))).collect();
        for dir in &locked_dirs {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("needle-hidden"), b"x").unwrap();
            fs::set_permissions(dir, fs::Permissions::from_mode(0o0)).unwrap();
        }
        let enforced = fs::read_dir(&locked_dirs[0]).is_err();
        let response = fs_search_blocking(
            root.to_string_lossy().into_owned(),
            "needle".into(),
            Some(1_000),
            Some(true),
            Arc::new(AtomicBool::new(false)),
        );
        for dir in &locked_dirs {
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let _ = fs::remove_dir_all(&root);
        let response = response.unwrap();
        let found: BTreeSet<String> = response.hits.iter().map(|hit| hit.rel.clone()).collect();
        prop_assert!(readable.is_subset(&found));
        if enforced {
            prop_assert_eq!(response.unreadable, locked);
            prop_assert_eq!(found.len(), readable.len());
        }
    }
}
