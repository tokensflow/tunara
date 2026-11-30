//! `git_diff` matches the requested file as a literal path: names with glob
//! metacharacters never pull in the files their pattern would match.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use git2::{Repository, Signature};
use proptest::prelude::*;

use super::{git_diff, FileDiff};

fn temp_repo() -> (PathBuf, Repository) {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!(
        "tunara-git-prop-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&path).unwrap();
    let repo = Repository::init(&path).unwrap();
    (path, repo)
}

fn commit_all(repo: &Repository, names: &[String]) {
    let mut index = repo.index().unwrap();
    for name in names {
        index.add_path(Path::new(name)).unwrap();
    }
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let sig = Signature::now("Tunara", "tunara@example.test").unwrap();
    repo.commit(Some("HEAD"), &sig, &sig, "base", &tree, &[])
        .unwrap();
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn diff_of_a_glob_like_name_contains_only_that_file(
        stems in prop::collection::btree_set("[ab]{1,2}", 1..4),
        pick in any::<prop::sample::Index>(),
        meta in prop::sample::select(vec!["[ab]", "*", "?", "[!a]"]),
        stage in prop::sample::select(vec![None, Some("unstaged"), Some("staged")]),
    ) {
        let (dir, repo) = temp_repo();
        let stems: Vec<String> = stems.into_iter().collect();
        let mut names: Vec<String> = stems.iter().map(|s| format!("{s}.txt")).collect();
        let target = format!("{}{meta}.txt", pick.get(&stems));
        names.push(target.clone());
        names.sort();
        names.dedup();
        for name in &names {
            std::fs::write(dir.join(name), format!("{name} base\n")).unwrap();
        }
        commit_all(&repo, &names);
        for name in &names {
            std::fs::write(dir.join(name), format!("{name} change\n")).unwrap();
        }
        if stage == Some("staged") {
            let mut index = repo.index().unwrap();
            for name in &names {
                index.add_path(Path::new(name)).unwrap();
            }
            index.write().unwrap();
        }

        let diff = git_diff(
            dir.to_string_lossy().into_owned(),
            target.clone(),
            stage.map(Into::into),
        );
        let _ = std::fs::remove_dir_all(&dir);
        let FileDiff::Text { patch, .. } = diff.unwrap() else {
            panic!("expected a text diff for {target}");
        };
        let target_change = format!("+{target} change");
        prop_assert!(patch.contains(&target_change), "{}", patch);
        for other in names.iter().filter(|name| **name != target) {
            let other_change = format!("+{other} change");
            prop_assert!(!patch.contains(&other_change), "{} leaked into {}:\n{}", other, target, patch);
        }
    }
}
