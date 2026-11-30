//! Crash-consistency state machine for the transfer journal: random sequences
//! of journal edits, app restarts and crashed saves never lose a committed
//! state, never resurrect an unpaused record after restart, and never let a
//! commit intent exist without its final hash or two records own one partial.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use proptest::prelude::*;

use super::*;

fn temp_journal() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    std::env::temp_dir()
        .join(format!(
            "tunara-journal-prop-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
        .join(FILE_NAME)
}

fn sha(seed: u8) -> String {
    hex(&Sha256::digest([seed]))
}

fn record(id: usize, partial: u8) -> TransferJournalRecord {
    TransferJournalRecord {
        recovery_id: format!("r{id}"),
        transfer_id: format!("t{id}"),
        attempt: 1,
        direction: "download".into(),
        session: None,
        endpoint: "e".into(),
        user: "u".into(),
        host_key: "h".into(),
        source: "s".into(),
        source_identity: SourceIdentity::Remote {
            path: "s".into(),
            size: 3,
            permissions: None,
        },
        final_path: "f".into(),
        overwrite: Some(false),
        partial: PartialIdentity::Local {
            path: format!("/partials/.f.tunara-{partial}.partial"),
            size: 0,
            dev: None,
            ino: None,
        },
        phase: "transferring".into(),
        bytes: 0,
        prefix_sha256: sha(0),
        final_sha256: None,
        commit_intent: false,
        paused: false,
        needs_reconcile: false,
    }
}

#[derive(Clone, Debug)]
enum Op {
    Create(u8),
    Checkpoint(usize, u64, u8),
    CommitIntent(usize, u8),
    Pause(usize, bool),
    Remove(usize),
    Reactivate(usize),
    Restart,
    /// A save that died before its rename: a partial temp file is left behind.
    CrashedSave(Vec<u8>),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (0u8..4).prop_map(Op::Create),
        (any::<usize>(), 1u64..1_000, any::<u8>()).prop_map(|(i, b, h)| Op::Checkpoint(i, b, h)),
        (any::<usize>(), any::<u8>()).prop_map(|(i, h)| Op::CommitIntent(i, h)),
        (any::<usize>(), any::<bool>()).prop_map(|(i, r)| Op::Pause(i, r)),
        any::<usize>().prop_map(Op::Remove),
        any::<usize>().prop_map(Op::Reactivate),
        Just(Op::Restart),
        prop::collection::vec(any::<u8>(), 0..64).prop_map(Op::CrashedSave),
    ]
}

/// Mirrors the AppHandle-bound transaction bodies in this module.
fn apply(
    records: &mut Vec<TransferJournalRecord>,
    op: &Op,
    next_id: &mut usize,
) -> Result<(), String> {
    let pick = |records: &Vec<TransferJournalRecord>, i: usize| {
        (!records.is_empty()).then(|| records[i % records.len()].recovery_id.clone())
    };
    match op {
        Op::Create(partial) => {
            let candidate = record(*next_id, *partial);
            if records
                .iter()
                .any(|r| same_partial_owner(&r.partial, &candidate.partial))
            {
                return Err("transfer partial already has a journal owner".into());
            }
            *next_id += 1;
            records.push(candidate);
        }
        Op::Checkpoint(i, bytes, seed) => {
            let Some(id) = pick(records, *i) else {
                return Ok(());
            };
            let r = find(records, &id)?;
            r.bytes = *bytes;
            r.prefix_sha256 = sha(*seed);
        }
        Op::CommitIntent(i, seed) => {
            let Some(id) = pick(records, *i) else {
                return Ok(());
            };
            let r = find(records, &id)?;
            r.final_sha256 = Some(sha(*seed));
            r.commit_intent = true;
            r.phase = "committing".into();
        }
        Op::Pause(i, reconcile) => {
            let Some(id) = pick(records, *i) else {
                return Ok(());
            };
            let r = find(records, &id)?;
            r.paused = true;
            r.needs_reconcile |= *reconcile;
            r.phase = "paused".into();
        }
        Op::Remove(i) => {
            let Some(id) = pick(records, *i) else {
                return Ok(());
            };
            records.retain(|r| r.recovery_id != id);
        }
        Op::Reactivate(i) => {
            let Some(id) = pick(records, *i) else {
                return Ok(());
            };
            let expected = records
                .iter()
                .find(|r| r.recovery_id == id)
                .unwrap()
                .clone();
            reactivate_record(
                records,
                &id,
                &expected,
                "t-resumed",
                expected.attempt + 1,
                "s",
            )?;
        }
        Op::Restart => interrupt_records(records),
        Op::CrashedSave(_) => {}
    }
    Ok(())
}

fn assert_invariants(records: &[TransferJournalRecord]) -> Result<(), TestCaseError> {
    for (i, r) in records.iter().enumerate() {
        prop_assert!(!r.commit_intent || r.final_sha256.is_some(), "{:?}", r);
        prop_assert!(!r.paused || r.phase == "paused" || r.commit_intent);
        for other in &records[i + 1..] {
            prop_assert!(!same_partial_owner(&r.partial, &other.partial));
            prop_assert_ne!(&r.recovery_id, &other.recovery_id);
        }
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn journal_survives_any_sequence_of_edits_restarts_and_crashes(
        ops in prop::collection::vec(op(), 1..40),
    ) {
        let path = temp_journal();
        let mut committed: Vec<TransferJournalRecord> = Vec::new();
        let mut next_id = 0;
        for op in &ops {
            if let Op::CrashedSave(bytes) = op {
                let temp = path.with_file_name(format!(".{FILE_NAME}.{}.tmp", hex(bytes)));
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(temp, bytes).unwrap();
            }
            let mut working = load_unlocked(&path).unwrap();
            prop_assert_eq!(&working, &committed, "load after {:?}", op);
            let before = working.clone();
            match apply(&mut working, op, &mut next_id) {
                Ok(()) => {
                    save_unlocked(&path, &working).unwrap();
                    committed = working;
                }
                Err(_) => prop_assert_eq!(&working, &before, "failed {:?} mutated state", op),
            }
            if matches!(op, Op::Restart) {
                prop_assert!(committed.iter().all(|r| r.paused));
            }
            assert_invariants(&committed)?;
        }
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn committing_records_are_never_resumable(seed in any::<u8>(), bytes in 0u64..1_000) {
        let mut records = vec![record(0, 0)];
        records[0].bytes = bytes;
        records[0].final_sha256 = Some(sha(seed));
        records[0].commit_intent = true;
        interrupt_records(&mut records);
        let expected = records[0].clone();
        let before = records.clone();
        prop_assert!(reactivate_record(&mut records, "r0", &expected, "t", 2, "s").is_err());
        prop_assert_eq!(records, before);
    }

    #[test]
    fn normalize_is_idempotent_and_load_save_roundtrips(
        ops in prop::collection::vec(op(), 0..20),
        corrupt_hash in any::<bool>(),
    ) {
        let mut records = Vec::new();
        let mut next_id = 0;
        for op in &ops {
            let _ = apply(&mut records, op, &mut next_id);
        }
        if corrupt_hash {
            if let Some(first) = records.first_mut() {
                first.prefix_sha256 = "not-a-hash".into();
            }
        }
        let once = normalize(records).unwrap();
        prop_assert_eq!(normalize(once.clone()).unwrap(), once.clone());
        let path = temp_journal();
        save_unlocked(&path, &once).unwrap();
        prop_assert_eq!(load_unlocked(&path).unwrap(), once);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn truncated_journal_fails_closed(
        ops in prop::collection::vec(op(), 1..20),
        cut in any::<prop::sample::Index>(),
    ) {
        let mut records = Vec::new();
        let mut next_id = 0;
        for op in &ops {
            let _ = apply(&mut records, op, &mut next_id);
        }
        let path = temp_journal();
        save_unlocked(&path, &records).unwrap();
        let bytes = fs::read(&path).unwrap();
        let cut = cut.index(bytes.len());
        fs::write(&path, &bytes[..cut]).unwrap();
        // A torn journal is refused, never read as fewer or altered records.
        prop_assert!(load_unlocked(&path).is_err());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
