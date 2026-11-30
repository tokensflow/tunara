//! No-escape invariant for SFTP download targets: whatever path the frontend
//! (or a compromised remote's suggested name) supplies, an accepted target is a
//! fresh file whose real parent is inside home and outside ~/.ssh, ~/.config
//! and ~/.gnupg, and never a home-root shell startup file.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use proptest::prelude::*;

use crate::modules::ssh::transfer::download_target::validate_download_target;

const RC_FILES: [&str; 6] = [
    ".zshrc", ".zshenv", ".bashrc", ".profile", ".inputrc", ".login",
];

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    /// `root/{a,b}/`, `root/a/file`, `root/out -> <outside home>`, `root/in -> root/a`.
    fn new(outside: &Path) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let home = dirs::home_dir().expect("home dir");
        let root = home.join(format!(
            ".tunara-sandbox-prop-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(root.join("a")).unwrap();
        fs::create_dir_all(root.join("b")).unwrap();
        fs::write(root.join("a/file"), b"existing").unwrap();
        symlink(outside, root.join("out")).unwrap();
        symlink(root.join("a"), root.join("in")).unwrap();
        Self { root }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn segment() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec!["a", "b", "in", "out", "..", ".", "missing"])
}

fn leaf() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("file".to_string()),
        "[a-z0-9._-]{1,12}".prop_filter("a real file name", |n| n != "." && n != ".."),
    ]
}

fn outside_home() -> PathBuf {
    let home = fs::canonicalize(dirs::home_dir().unwrap()).unwrap();
    let tmp = fs::canonicalize(std::env::temp_dir()).unwrap();
    if tmp.starts_with(&home) {
        PathBuf::from("/")
    } else {
        tmp
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn accepted_targets_never_escape_home_or_clobber(
        segments in prop::collection::vec(segment(), 0..5),
        leaf in leaf(),
    ) {
        let outside = outside_home();
        let fixture = Fixture::new(&outside);
        let mut candidate = fixture.root.clone();
        for segment in &segments {
            candidate.push(segment);
        }
        candidate.push(&leaf);
        let raw = candidate.to_string_lossy().into_owned();

        match validate_download_target(&raw) {
            Ok(target) => {
                let real_home = fs::canonicalize(dirs::home_dir().unwrap()).unwrap();
                let real_parent = fs::canonicalize(target.parent().unwrap()).unwrap();
                prop_assert!(real_parent.starts_with(&real_home), "{raw} -> {target:?}");
                prop_assert!(!real_parent.starts_with(&outside) || outside.starts_with(&real_home));
                for sensitive in [".ssh", ".config", ".gnupg"] {
                    prop_assert!(!real_parent.starts_with(real_home.join(sensitive)));
                }
                prop_assert!(!target.exists(), "accepted an existing file: {target:?}");
                prop_assert!(!segments.contains(&".."));
                prop_assert!(!segments.contains(&"out"));
            }
            Err(_) => {
                // Every rejection has a reason the invariant names.
                let through_parent = segments.contains(&"..");
                let through_escape = segments.contains(&"out");
                let missing_parent = segments.contains(&"missing")
                    || !candidate.parent().is_some_and(Path::is_dir);
                let clobber = candidate.exists();
                prop_assert!(
                    through_parent || through_escape || missing_parent || clobber,
                    "rejected a safe fresh target: {raw}"
                );
            }
        }
    }

    #[test]
    fn home_root_shell_startup_files_are_refused_in_any_case(
        name in prop::sample::select(RC_FILES.to_vec()),
        upper in prop::collection::vec(any::<bool>(), 16),
    ) {
        let cased: String = name
            .chars()
            .zip(upper.iter().cycle())
            .map(|(ch, up)| if *up { ch.to_ascii_uppercase() } else { ch })
            .collect();
        let target = dirs::home_dir().unwrap().join(cased);
        prop_assert!(validate_download_target(&target.to_string_lossy()).is_err());
    }

    #[test]
    fn relative_and_outside_home_paths_are_refused(
        parts in prop::collection::vec("[a-z0-9._-]{1,8}", 1..4),
        absolute in any::<bool>(),
    ) {
        let joined = parts.join("/");
        let raw = if absolute {
            format!("{}/{joined}", outside_home().display())
        } else {
            joined
        };
        prop_assert!(validate_download_target(&raw).is_err(), "{raw}");
    }
}
