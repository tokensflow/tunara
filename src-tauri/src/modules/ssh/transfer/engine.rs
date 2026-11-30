//! Unified lifecycle, progress, and cancellation seam for SSH transfers.
//!
//! `resolve_session` validates A0's stable `SessionBindingV1` before returning
//! an SFTP channel, keeping session ownership out of queue and recovery code.

use russh_sftp::protocol::{FileAttributes, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Notify;

use super::super::connection::await_stage;
use super::super::diagnostics::SessionBindingV1;
use super::super::safe_write::{allocate_remote_temporary, remote_creation_collision};
use super::super::sftp::{sftp_for, validate_remote_edit_path};
use super::super::sftp_common;
use super::super::transfer_journal::{
    self, PartialIdentity, RecoveryObservation, RecoveryPreparation, SourceIdentity,
    TransferJournalRecord,
};
use super::download_target::{ensure_download_parents, validate_download_target};
use crate::modules::pty::{PtyState, Session};

const EVENT_INTERVAL: Duration = Duration::from_millis(100);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(15);
const CHUNK_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_DOWNLOAD_BYTES: u64 = 100 * 1024 * 1024;
const REGISTRY_TOMBSTONE_TTL: Duration = Duration::from_secs(30);
const MAX_REGISTRY_TOMBSTONES: usize = 256;

#[derive(Clone, Debug, Hash, Eq, PartialEq)]
struct TransferKey {
    transfer_id: String,
    attempt: u32,
}

#[derive(Clone, Copy, PartialEq)]
enum AttemptStatus {
    Active,
    Committing,
}

#[derive(Default)]
struct Registry {
    active: HashMap<TransferKey, (AttemptStatus, Arc<AtomicBool>)>,
    uploads: HashMap<String, Arc<AtomicBool>>,
    pending_cancels: VecDeque<(Instant, TransferKey)>,
    completed: VecDeque<(Instant, TransferKey)>,
}

static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

#[derive(Default)]
struct PermitState {
    global: usize,
    connections: HashMap<u32, usize>,
}

struct PermitCoordinator {
    state: Mutex<PermitState>,
    changed: Notify,
}

static PERMITS: OnceLock<PermitCoordinator> = OnceLock::new();

fn permits() -> &'static PermitCoordinator {
    PERMITS.get_or_init(|| PermitCoordinator {
        state: Mutex::new(PermitState::default()),
        changed: Notify::new(),
    })
}

struct TransferPermit(u32);

impl Drop for TransferPermit {
    fn drop(&mut self) {
        let coordinator = permits();
        let mut state = coordinator.state.lock().unwrap_or_else(|p| p.into_inner());
        state.global -= 1;
        if let Some(count) = state.connections.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                state.connections.remove(&self.0);
            }
        }
        drop(state);
        coordinator.changed.notify_waiters();
    }
}

async fn acquire_permit(connection: u32, cancelled: &AtomicBool) -> Result<TransferPermit, ()> {
    let coordinator = permits();
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err(());
        }
        // Register for notification before inspecting counters. Both counters
        // are reserved in one critical section, so a waiter never hoards one
        // permit while waiting for the other.
        let notified = coordinator.changed.notified();
        {
            let mut state = coordinator.state.lock().unwrap_or_else(|p| p.into_inner());
            let per_connection = state.connections.get(&connection).copied().unwrap_or(0);
            if state.global < 4 && per_connection < 2 {
                state.global += 1;
                *state.connections.entry(connection).or_default() += 1;
                return Ok(TransferPermit(connection));
            }
        }
        tokio::select! {
            _ = notified => {},
            _ = tokio::time::sleep(Duration::from_millis(25)) => {},
        }
    }
}

fn registry() -> &'static Mutex<Registry> {
    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn prune_tombstones(registry: &mut Registry) {
    let now = Instant::now();
    for tombstones in [&mut registry.pending_cancels, &mut registry.completed] {
        while tombstones
            .front()
            .is_some_and(|(created, _)| now.duration_since(*created) > REGISTRY_TOMBSTONE_TTL)
        {
            tombstones.pop_front();
        }
        while tombstones.len() > MAX_REGISTRY_TOMBSTONES {
            tombstones.pop_front();
        }
    }
}

struct Registration {
    key: TransferKey,
    cancelled: Arc<AtomicBool>,
}

impl Registration {
    fn register(key: TransferKey) -> Result<Self, String> {
        if key.transfer_id.is_empty()
            || key.transfer_id.len() > 128
            || key.attempt == 0
            || !key.transfer_id.chars().all(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '-' | '_')
            })
        {
            return Err("invalid transfer attempt identity".into());
        }

        let mut registry = registry()
            .lock()
            .map_err(|_| "transfer registry unavailable".to_string())?;
        prune_tombstones(&mut registry);
        if registry.active.contains_key(&key)
            || registry
                .completed
                .iter()
                .any(|(_, completed)| completed == &key)
        {
            return Err("transfer attempt identity already used".into());
        }

        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some(index) = registry
            .pending_cancels
            .iter()
            .position(|(_, pending)| pending == &key)
        {
            registry.pending_cancels.remove(index);
            cancelled.store(true, Ordering::Release);
        }
        registry
            .active
            .insert(key.clone(), (AttemptStatus::Active, Arc::clone(&cancelled)));
        Ok(Self { key, cancelled })
    }

    /// Atomically closes the cancellation window before a publish mutation.
    fn begin_commit(&self) -> bool {
        let mut registry = registry()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.cancelled.load(Ordering::Acquire) {
            return false;
        }
        let Some((status, _)) = registry.active.get_mut(&self.key) else {
            return false;
        };
        *status = AttemptStatus::Committing;
        true
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut registry = registry()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        registry.active.remove(&self.key);
        registry
            .completed
            .push_back((Instant::now(), self.key.clone()));
        prune_tombstones(&mut registry);
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferEvent {
    transfer_id: String,
    attempt: u32,
    sequence: u64,
    phase: TransferPhase,
    bytes_transferred: u64,
    total_bytes: Option<u64>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum TransferPhase {
    Preparing,
    Transferring,
    Committing,
    Terminal,
}

struct EventEmitter {
    channel: Channel<TransferEvent>,
    key: TransferKey,
    sequence: u64,
    last_progress: Option<Instant>,
}

impl EventEmitter {
    fn emit(
        &mut self,
        phase: TransferPhase,
        bytes_transferred: u64,
        total_bytes: Option<u64>,
        force: bool,
    ) {
        let now = Instant::now();
        if !force
            && self
                .last_progress
                .is_some_and(|last| now.duration_since(last) < EVENT_INTERVAL)
        {
            return;
        }
        self.sequence = self.sequence.saturating_add(1);
        self.last_progress = Some(now);
        let _ = self.channel.send(TransferEvent {
            transfer_id: self.key.transfer_id.clone(),
            attempt: self.key.attempt,
            sequence: self.sequence,
            phase,
            bytes_transferred,
            total_bytes,
        });
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum TransferOutcome {
    Completed {
        bytes_transferred: u64,
    },
    Cancelled {
        bytes_transferred: u64,
        residue_path: Option<String>,
    },
    Failed {
        bytes_transferred: u64,
        code: TransferFailureCode,
        message: &'static str,
        residue_path: Option<String>,
    },
    OutcomeUnknown {
        bytes_transferred: u64,
        code: TransferFailureCode,
        message: &'static str,
        residue_path: Option<String>,
    },
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransferFailureCode {
    TransferFailed,
    OutcomeUnknown,
}

#[derive(Serialize)]
pub struct TransferResponse {
    outcome: TransferOutcome,
}

const TRANSFER_FAILED_MESSAGE: &str =
    "The transfer failed safely. Review the recovery state before retrying.";
const TRANSFER_OUTCOME_UNKNOWN_MESSAGE: &str =
    "The transfer outcome is unknown. Reconcile recovery state before retrying.";

fn failed_outcome<M: AsRef<str>>(
    bytes_transferred: u64,
    _private_message: M,
    residue_path: Option<String>,
) -> TransferOutcome {
    TransferOutcome::Failed {
        bytes_transferred,
        code: TransferFailureCode::TransferFailed,
        message: TRANSFER_FAILED_MESSAGE,
        residue_path,
    }
}

fn unknown_outcome<M: AsRef<str>>(
    bytes_transferred: u64,
    _private_message: M,
    residue_path: Option<String>,
) -> TransferOutcome {
    TransferOutcome::OutcomeUnknown {
        bytes_transferred,
        code: TransferFailureCode::OutcomeUnknown,
        message: TRANSFER_OUTCOME_UNKNOWN_MESSAGE,
        residue_path,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CancelResult {
    Accepted,
    TooLate,
    NotFound,
}

fn transfer_key(transfer_id: String, attempt: u32) -> TransferKey {
    TransferKey {
        transfer_id,
        attempt,
    }
}

#[tauri::command]
pub fn ssh_transfer_cancel(transfer_id: String, attempt: u32) -> CancelResult {
    let key = transfer_key(transfer_id.clone(), attempt);
    let mut registry = registry()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    prune_tombstones(&mut registry);

    if let Some((status, cancelled)) = registry.active.get(&key) {
        if *status == AttemptStatus::Committing {
            return CancelResult::TooLate;
        }
        cancelled.store(true, Ordering::Release);
        permits().changed.notify_waiters();
        return CancelResult::Accepted;
    }
    if registry
        .completed
        .iter()
        .any(|(_, completed)| completed == &key)
    {
        return CancelResult::NotFound;
    }
    if !registry
        .pending_cancels
        .iter()
        .any(|(_, pending)| pending == &key)
    {
        registry.pending_cancels.push_back((Instant::now(), key));
        prune_tombstones(&mut registry);
    }
    CancelResult::Accepted
}

/// The only binding resolver used by transfer operations. A0's authoritative
/// registry validates logical id, physical id, and backend generation together.
async fn resolve_session(
    state: &tauri::State<'_, PtyState>,
    binding: &SessionBindingV1,
) -> Result<Arc<russh_sftp::client::SftpSession>, String> {
    sftp_common::session_for_binding(state, binding).await
}

fn random_partial_sibling(target: &Path) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .ok_or_else(|| "destination has no parent directory".to_string())?;
    let name = target
        .file_name()
        .ok_or_else(|| "destination must name a file".to_string())?
        .to_string_lossy();
    for _ in 0..16 {
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random).map_err(|error| format!("randomness unavailable: {error}"))?;
        let token = random
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let candidate = parent.join(format!(".{name}.tunara-{token}.partial"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("could not allocate a local download partial after 16 attempts".into())
}

/// A same-directory hard link is an atomic no-replace publish primitive on the
/// local filesystems supported by Tauri. The partial is never renamed over an
/// existing destination.
async fn publish_no_replace(partial: &Path, target: &Path) -> Result<(), (String, bool)> {
    tokio::fs::hard_link(partial, target)
        .await
        .map_err(|error| {
            (
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    "destination already exists".to_string()
                } else {
                    format!("secure no-replace publish failed: {error}")
                },
                false,
            )
        })?;
    tokio::fs::remove_file(partial).await.map_err(|error| {
        (
            format!("download published but partial cleanup failed: {error}"),
            true,
        )
    })
}

fn local_identity(path: &Path, size: u64) -> Result<PartialIdentity, String> {
    let md = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if md.file_type().is_symlink() || !md.is_file() || md.len() != size {
        return Err("local partial identity changed".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(PartialIdentity::Local {
            path: path.display().to_string(),
            size,
            dev: Some(md.dev()),
            ino: Some(md.ino()),
        })
    }
    #[cfg(not(unix))]
    {
        Ok(PartialIdentity::Local {
            path: path.display().to_string(),
            size,
            dev: None,
            ino: None,
        })
    }
}

async fn download_checkpoint_identity(
    local: &mut tokio::fs::File,
    path: &Path,
    size: u64,
) -> Result<PartialIdentity, String> {
    local
        .flush()
        .await
        .map_err(|error| format!("flush local download partial failed: {error}"))?;
    local_identity(path, size)
}

fn local_snapshot(path: &Path) -> Result<(u64, String, PartialIdentity), String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut bytes = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        bytes = bytes.saturating_add(count as u64);
        hash.update(&buffer[..count]);
    }
    Ok((
        bytes,
        format!("{:x}", hash.finalize()),
        local_identity(path, bytes)?,
    ))
}

fn validated_resume_record(
    preparation: RecoveryPreparation,
    direction: &str,
    source: &str,
    final_path: &str,
) -> Result<TransferJournalRecord, String> {
    let record = preparation.record;
    if preparation.observation != RecoveryObservation::PartialMatches
        || !record.paused
        || record.commit_intent
        || record.bytes == 0
        || record.direction != direction
        || record.source != source
        || record.final_path != final_path
    {
        return Err("recovery record does not match the requested transfer".into());
    }
    let expected_shape = match direction {
        "download" => {
            matches!(&record.source_identity, SourceIdentity::Remote { .. })
                && matches!(&record.partial, PartialIdentity::Local { .. })
                && !record.overwrite.unwrap_or(false)
        }
        "upload" => {
            matches!(&record.source_identity, SourceIdentity::Local { .. })
                && matches!(&record.partial, PartialIdentity::Remote { .. })
        }
        _ => false,
    };
    if !expected_shape {
        return Err("recovery record direction or path ownership is invalid".into());
    }
    Ok(record)
}

fn upload_overwrite(record: Option<&TransferJournalRecord>, requested: bool) -> bool {
    record.map_or(requested, |record| {
        record.overwrite.unwrap_or_else(|| {
            matches!(&record.partial, PartialIdentity::Remote { path, .. } if path != &record.final_path)
        })
    })
}

fn validate_download_completion(bytes_transferred: u64, expected: u64) -> Result<(), String> {
    if bytes_transferred == expected {
        Ok(())
    } else {
        Err(format!(
            "remote download ended early: received {bytes_transferred} of {expected} bytes"
        ))
    }
}

pub(super) struct OpenedUploadSource {
    pub(super) file: std::fs::File,
    pub(super) length: u64,
    initial_hash: String,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

impl OpenedUploadSource {
    pub(super) fn open(path: &Path) -> Result<Self, String> {
        if !path.is_absolute() {
            return Err("upload source path must be absolute".into());
        }
        if path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        {
            return Err("upload source path must not contain '..'".into());
        }
        let path_metadata = std::fs::symlink_metadata(path)
            .map_err(|error| format!("inspect upload source failed: {error}"))?;
        if !path_metadata.file_type().is_file() {
            return Err("upload source must be a regular file (symlinks are not followed)".into());
        }
        let mut file = std::fs::File::open(path)
            .map_err(|error| format!("open upload source failed: {error}"))?;
        let metadata = file
            .metadata()
            .map_err(|error| format!("inspect opened upload source failed: {error}"))?;
        if !metadata.is_file() {
            return Err("opened upload source is not a regular file".into());
        }
        let (snapshot_bytes, initial_hash) = Self::hash_from_start(&mut file)?;
        if snapshot_bytes != metadata.len() {
            return Err("upload source changed while its initial snapshot was read".into());
        }
        let snapshot_metadata = file
            .metadata()
            .map_err(|error| format!("revalidate upload source snapshot failed: {error}"))?;
        if !snapshot_metadata.is_file() || snapshot_metadata.len() != metadata.len() {
            return Err("upload source changed while its initial snapshot was read".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if !super::manifest::same_identity(&path_metadata, &metadata)
                || !super::manifest::same_identity(&snapshot_metadata, &metadata)
            {
                return Err("upload source changed while it was being opened".into());
            }
            Ok(Self {
                file,
                length: metadata.len(),
                initial_hash,
                dev: metadata.dev(),
                ino: metadata.ino(),
            })
        }
        #[cfg(not(unix))]
        Ok(Self {
            file,
            length: metadata.len(),
            initial_hash,
        })
    }

    fn hash_from_start(file: &mut std::fs::File) -> Result<(u64, String), String> {
        file.seek(SeekFrom::Start(0))
            .map_err(|error| format!("rewind opened upload source failed: {error}"))?;
        let mut hash = Sha256::new();
        let mut bytes = 0_u64;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let count = file
                .read(&mut buffer)
                .map_err(|error| format!("snapshot opened upload source failed: {error}"))?;
            if count == 0 {
                break;
            }
            bytes = bytes.saturating_add(count as u64);
            hash.update(&buffer[..count]);
        }
        file.seek(SeekFrom::Start(0))
            .map_err(|error| format!("rewind opened upload source failed: {error}"))?;
        Ok((bytes, format!("{:x}", hash.finalize())))
    }

    /// Validate through the retained descriptor, rather than reopening a path
    /// which may now name a different file.
    pub(super) fn validate_before_commit(
        &mut self,
        transferred: u64,
        streamed_hash: &str,
    ) -> Result<(), String> {
        if transferred != self.length {
            return Err(format!(
                "upload source changed during transfer: transferred {transferred} of {} initial bytes",
                self.length
            ));
        }
        let metadata = self
            .file
            .metadata()
            .map_err(|error| format!("revalidate opened upload source failed: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.dev() != self.dev || metadata.ino() != self.ino {
                return Err("upload source identity changed during transfer".into());
            }
        }
        if !metadata.is_file() || metadata.len() != self.length {
            return Err("upload source length or type changed during transfer".into());
        }
        let (final_bytes, final_hash) = Self::hash_from_start(&mut self.file)?;
        if final_bytes != self.length
            || streamed_hash != self.initial_hash
            || final_hash != self.initial_hash
        {
            return Err("upload source contents changed during transfer".into());
        }
        Ok(())
    }
}

pub(super) struct DownloadCheckpoint<'a> {
    app: &'a tauri::AppHandle,
    recovery_id: &'a str,
    partial: &'a Path,
    hasher: &'a mut Sha256,
    emitter: &'a mut EventEmitter,
    total: u64,
    last: Instant,
}

impl DownloadCheckpoint<'_> {
    pub(super) async fn record(
        &mut self,
        local: &mut tokio::fs::File,
        chunk: &[u8],
        bytes: u64,
    ) -> Result<(), String> {
        self.hasher.update(chunk);
        if self.last.elapsed() >= EVENT_INTERVAL {
            transfer_journal::checkpoint(
                self.app,
                self.recovery_id,
                bytes,
                format!("{:x}", self.hasher.clone().finalize()),
                download_checkpoint_identity(local, self.partial, bytes).await?,
            )?;
            self.last = Instant::now();
        }
        self.emitter
            .emit(TransferPhase::Transferring, bytes, Some(self.total), false);
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ssh_transfer_download(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyState>,
    binding: SessionBindingV1,
    transfer_id: String,
    attempt: u32,
    remote_path: String,
    local_path: String,
    recovery_id: Option<String>,
    create_parents: Option<bool>,
    on_event: Channel<TransferEvent>,
) -> Result<TransferResponse, String> {
    (async {
        let key = transfer_key(transfer_id.clone(), attempt);
        let registration = Registration::register(key.clone())?;
        let mut emitter = EventEmitter {
            channel: on_event,
            key: key.clone(),
            sequence: 0,
            last_progress: None,
        };
        emitter.emit(TransferPhase::Preparing, 0, None, true);

        let _permit = match acquire_permit(binding.physical_pty_id, &registration.cancelled).await {
            Ok(permit) => permit,
            Err(()) => {
                emitter.emit(TransferPhase::Terminal, 0, None, true);
                return Ok(TransferResponse {
                    outcome: TransferOutcome::Cancelled {
                        bytes_transferred: 0,
                        residue_path: None,
                    },
                });
            }
        };

        if create_parents == Some(true) {
            ensure_download_parents(&local_path)?;
        }
        let target = validate_download_target(&local_path)?;
        let resume_record = match recovery_id.as_deref() {
            Some(recovery_id) => Some(validated_resume_record(
                transfer_journal::ssh_transfer_recovery_prepare(
                    app.clone(),
                    state.clone(),
                    binding.clone(),
                    recovery_id.into(),
                )
                .await?,
                "download",
                &remote_path,
                &target.display().to_string(),
            )?),
            None => None,
        };
        let resume_offset = resume_record.as_ref().map_or(0, |record| record.bytes);
        let partial = match resume_record.as_ref().map(|record| &record.partial) {
            Some(PartialIdentity::Local { path, .. }) => PathBuf::from(path),
            Some(PartialIdentity::Remote { .. }) => {
                return Err("download recovery partial must be local".into())
            }
            None => random_partial_sibling(&target)?,
        };
        let sftp = resolve_session(&state, &binding).await?;
        let remote_metadata = await_stage(
            "stat remote download",
            CONTROL_TIMEOUT,
            sftp.symlink_metadata(&remote_path),
        )
        .await?;
        if remote_metadata.is_symlink() || !remote_metadata.is_regular() {
            return Err("download source must be a non-symlink regular file".into());
        }
        let total = remote_metadata
            .size
            .ok_or("remote download size is unknown")?;
        let session = state
            .get_for_ssh_binding(&binding)
            .ok_or("stale or invalid SSH session binding")?;
        let (endpoint, user, host_key) = match session.as_ref() {
            Session::Ssh(ssh) => ssh.transfer_identity(),
            Session::Local(_) => return Err("not a remote session".into()),
        };
        let (mut remote, mut local) = open_download(&sftp, &remote_path, &partial, resume_offset, false).await?;

        let initial_identity = local_identity(&partial, resume_offset)?;
        if resume_record
            .as_ref()
            .is_some_and(|record| record.partial != initial_identity)
        {
            return Err("download recovery partial identity changed before claim".into());
        }
        let mut hasher = Sha256::new();
        if resume_offset > 0 {
            let mut existing = std::fs::File::open(&partial)
                .map_err(|error| format!("read download partial for resume failed: {error}"))?;
            let mut buffer = vec![0_u8; 64 * 1024];
            let mut hashed = 0_u64;
            loop {
                let count = existing
                    .read(&mut buffer)
                    .map_err(|error| format!("hash download partial for resume failed: {error}"))?;
                if count == 0 {
                    break;
                }
                hasher.update(&buffer[..count]);
                hashed += count as u64;
            }
            if hashed != resume_offset {
                return Err("download partial size does not match resume offset".into());
            }
            if resume_record.as_ref().is_some_and(|record| {
                format!("{:x}", hasher.clone().finalize()) != record.prefix_sha256
            }) {
                return Err("download recovery partial hash changed before claim".into());
            }
        }
        let recovery_id = if let Some(record) = &resume_record {
            transfer_journal::reactivate(
                &app,
                &record.recovery_id,
                record,
                &transfer_id,
                attempt,
                &binding.logical_session_id,
            )?
            .recovery_id
        } else {
            match transfer_journal::create(
                &app,
                TransferJournalRecord {
                    recovery_id: String::new(),
                    transfer_id: transfer_id.clone(),
                    attempt,
                    direction: "download".into(),
                    session: Some(binding.logical_session_id.clone()),
                    endpoint,
                    user,
                    host_key,
                    source: remote_path.clone(),
                    source_identity: SourceIdentity::Remote {
                        path: remote_path.clone(),
                        size: total,
                        permissions: remote_metadata.permissions,
                    },
                    final_path: target.display().to_string(),
                    overwrite: Some(false),
                    partial: initial_identity,
                    phase: "transferring".into(),
                    bytes: 0,
                    prefix_sha256: format!("{:x}", Sha256::digest([])),
                    final_sha256: None,
                    commit_intent: false,
                    paused: false,
                    needs_reconcile: false,
                },
            ) {
                Ok(recovery_id) => recovery_id,
                Err(error) => {
                    emitter.emit(TransferPhase::Terminal, 0, Some(total), true);
                    return Ok(TransferResponse {
                        outcome: failed_outcome(
                            0,
                            format!("download journal allocation failed: {error}"),
                            Some(partial.display().to_string()),
                        ),
                    });
                }
            }
        };

        let mut bytes_transferred = resume_offset;
        emitter.emit(
            TransferPhase::Transferring,
            resume_offset,
            Some(total),
            true,
        );
        let transfer_result: Result<(), String> = async {
            stream_download(
                &mut remote,
                &mut local,
                &mut bytes_transferred,
                Some(&registration.cancelled),
                "write local download partial failed",
                Some(&mut DownloadCheckpoint {
                    app: &app,
                    recovery_id: &recovery_id,
                    partial: &partial,
                    hasher: &mut hasher,
                    emitter: &mut emitter,
                    total,
                    last: Instant::now(),
                }),
            )
            .await?;
            local
                .sync_all()
                .await
                .map_err(|error| format!("sync local download partial failed: {error}"))?;
            validate_download_completion(bytes_transferred, total)?;
            let after = await_stage(
                "revalidate remote download source",
                CONTROL_TIMEOUT,
                sftp.symlink_metadata(&remote_path),
            )
            .await?;
            if after.is_symlink()
                || !after.is_regular()
                || after.size != remote_metadata.size
                || after.permissions != remote_metadata.permissions
            {
                return Err("remote download source changed during transfer".into());
            }
            // Metadata cannot detect an in-place, same-size source mutation.
            // Re-read the same open handle before publishing every download so
            // neither a fresh nor resumed transfer can commit torn content.
            use tokio::io::AsyncSeekExt;
            remote
                .seek(std::io::SeekFrom::Start(0))
                .await
                .map_err(|error| format!("rewind remote download for readback failed: {error}"))?;
            verify_remote_content(
                &mut remote,
                bytes_transferred,
                &format!("{:x}", hasher.clone().finalize()),
                "remote download verification",
            )
            .await
        }
        .await;

        let flush_result = local
            .flush()
            .await
            .map_err(|error| format!("flush local download partial failed: {error}"));
        let transfer_result = transfer_result.and(flush_result);
        drop(local);
        let outcome = if let Err(message) = transfer_result {
            let persistence =
                local_snapshot(&partial).and_then(|(actual_bytes, hash, identity)| {
                    bytes_transferred = actual_bytes;
                    transfer_journal::checkpoint(&app, &recovery_id, actual_bytes, hash, identity)
                        .and_then(|_| transfer_journal::pause(&app, &recovery_id, false))
                });
            let residue_path = Some(partial.display().to_string());
            if let Err(error) = persistence {
                unknown_outcome(
                    bytes_transferred,
                    format!("{message}; recovery state could not be persisted: {error}"),
                    residue_path,
                )
            } else if registration.cancelled.load(Ordering::Acquire) {
                TransferOutcome::Cancelled {
                    bytes_transferred,
                    residue_path,
                }
            } else {
                failed_outcome(bytes_transferred, message, residue_path)
            }
        } else if registration.cancelled.load(Ordering::Acquire) {
            let residue_path = Some(partial.display().to_string());
            let persistence = local_identity(&partial, bytes_transferred).and_then(|identity| {
                transfer_journal::checkpoint(
                    &app,
                    &recovery_id,
                    bytes_transferred,
                    format!("{:x}", hasher.clone().finalize()),
                    identity,
                )
                .and_then(|_| transfer_journal::pause(&app, &recovery_id, false))
            });
            match persistence {
                Ok(()) => TransferOutcome::Cancelled {
                    bytes_transferred,
                    residue_path,
                },
                Err(message) => {
                    let _ = transfer_journal::pause(&app, &recovery_id, true);
                    unknown_outcome(
                        bytes_transferred,
                        format!("download cancellation recovery state is unknown: {message}"),
                        residue_path,
                    )
                }
            }
        } else {
            let final_hash = format!("{:x}", hasher.finalize());
            let persistence = local_identity(&partial, bytes_transferred).and_then(|identity| {
                transfer_journal::checkpoint(
                    &app,
                    &recovery_id,
                    bytes_transferred,
                    final_hash.clone(),
                    identity,
                )
                .and_then(|_| {
                    transfer_journal::commit_intent(&app, &recovery_id, final_hash.clone())
                })
            });
            if let Err(message) = persistence {
                let _ = transfer_journal::pause(&app, &recovery_id, true);
                unknown_outcome(
                    bytes_transferred,
                    format!("download commit intent could not be persisted: {message}"),
                    Some(partial.display().to_string()),
                )
            } else if !registration.begin_commit() {
                match transfer_journal::pause(&app, &recovery_id, false) {
                    Ok(()) => TransferOutcome::Cancelled {
                        bytes_transferred,
                        residue_path: Some(partial.display().to_string()),
                    },
                    Err(message) => unknown_outcome(
                        bytes_transferred,
                        format!("cancelled download recovery state is unknown: {message}"),
                        Some(partial.display().to_string()),
                    ),
                }
            } else {
                emitter.emit(
                    TransferPhase::Committing,
                    bytes_transferred,
                    Some(total),
                    true,
                );
                match state.acquire_commit_lease(&binding) {
                    Err(message) => match transfer_journal::pause(&app, &recovery_id, false) {
                        Ok(()) => failed_outcome(
                            bytes_transferred,
                            message,
                            Some(partial.display().to_string()),
                        ),
                        Err(pause_error) => unknown_outcome(
                            bytes_transferred,
                            format!("{message}; recovery state could not be persisted: {pause_error}"),
                            Some(partial.display().to_string()),
                        ),
                    },
                    Ok(_commit_lease) => match publish_no_replace(&partial, &target).await {
                        Ok(()) => {
                            // The hard link publishes the exact partial inode,
                            // but another local process can write that inode.
                            // Verify the final path before reporting Completed.
                            match local_snapshot(&target) {
                                Ok((published_bytes, published_hash, _))
                                    if published_bytes == bytes_transferred
                                        && published_hash == final_hash =>
                                {
                                    match transfer_journal::remove(&app, &recovery_id) {
                                        Ok(()) => {
                                            TransferOutcome::Completed { bytes_transferred }
                                        }
                                        Err(message) => {
                                            let _ = transfer_journal::pause(
                                                &app,
                                                &recovery_id,
                                                true,
                                            );
                                            unknown_outcome(
                                                bytes_transferred,
                                                format!(
                                                    "download published but journal removal failed: {message}"
                                                ),
                                                None,
                                            )
                                        }
                                    }
                                }
                                Ok(_) => {
                                    let _ =
                                        transfer_journal::pause(&app, &recovery_id, true);
                                    unknown_outcome(
                                        bytes_transferred,
                                        "published download failed final SHA-256 verification",
                                        Some(target.display().to_string()),
                                    )
                                }
                                Err(message) => {
                                    let _ =
                                        transfer_journal::pause(&app, &recovery_id, true);
                                    unknown_outcome(
                                        bytes_transferred,
                                        format!(
                                            "published download could not be verified: {message}"
                                        ),
                                        Some(target.display().to_string()),
                                    )
                                }
                            }
                        },
                        Err((message, mutated)) if mutated => {
                            let pause_error =
                                transfer_journal::pause(&app, &recovery_id, true).err();
                            unknown_outcome(
                                bytes_transferred,
                                pause_error.map_or(message.clone(), |error| {
                                    format!(
                                        "{message}; recovery state could not be persisted: {error}"
                                    )
                                }),
                                partial.exists().then(|| partial.display().to_string()),
                            )
                        }
                        Err((message, _)) => {
                            match transfer_journal::pause(&app, &recovery_id, false) {
                                Ok(()) => failed_outcome(
                                    bytes_transferred,
                                    message,
                                    Some(partial.display().to_string()),
                                ),
                                Err(pause_error) => unknown_outcome(
                                    bytes_transferred,
                                    format!(
                                        "{message}; recovery state could not be persisted: {pause_error}"
                                    ),
                                    Some(partial.display().to_string()),
                                ),
                            }
                        }
                    },
                }
            }
        };
        emitter.emit(
            TransferPhase::Terminal,
            bytes_transferred,
            Some(total),
            true,
        );
        Ok(TransferResponse { outcome })
    })
    .await
    .map_err(|error: String| {
        crate::modules::ssh::safe_ipc_error(crate::modules::ssh::SshIpcErrorKind::Transfer, error)
    })
}

struct UploadRegistration<'a> {
    id: &'a str,
    attempt: Option<&'a Registration>,
    cancelled: Arc<AtomicBool>,
}

impl<'a> UploadRegistration<'a> {
    fn register(id: &'a str, attempt: Option<&'a Registration>) -> Result<Self, String> {
        if id.is_empty() || id.len() > 128 {
            return Err("invalid upload transfer id".into());
        }
        let mut registry = registry().lock().unwrap_or_else(|p| p.into_inner());
        if registry.uploads.contains_key(id) {
            return Err("upload transfer id is already active".into());
        }
        let cancelled = attempt.map_or_else(Arc::<AtomicBool>::default, |attempt| {
            Arc::clone(&attempt.cancelled)
        });
        registry.uploads.insert(id.into(), Arc::clone(&cancelled));
        Ok(Self {
            id,
            attempt,
            cancelled,
        })
    }

    fn begin_commit(&self) -> Result<(), String> {
        let mut registry = registry().lock().unwrap_or_else(|p| p.into_inner());
        if self.cancelled.load(Ordering::Acquire) {
            return Err("upload cancelled".into());
        }
        if let Some(attempt) = self.attempt {
            let (status, _) = registry
                .active
                .get_mut(&attempt.key)
                .ok_or("upload attempt no longer active")?;
            *status = AttemptStatus::Committing;
        }
        registry.uploads.remove(self.id);
        Ok(())
    }
}

impl Drop for UploadRegistration<'_> {
    fn drop(&mut self) {
        let mut registry = registry().lock().unwrap_or_else(|p| p.into_inner());
        if registry
            .uploads
            .get(self.id)
            .is_some_and(|flag| Arc::ptr_eq(flag, &self.cancelled))
        {
            registry.uploads.remove(self.id);
        }
    }
}

pub(crate) fn cancel_upload(transfer_id: String) -> bool {
    let registry = registry().lock().unwrap_or_else(|p| p.into_inner());
    if let Some(cancelled) = registry.uploads.get(&transfer_id) {
        cancelled.store(true, Ordering::Release);
        true
    } else {
        false
    }
}

#[derive(Clone, Serialize)]
pub struct UploadProgress {
    pub(crate) transferred: u64,
    pub(crate) total: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UploadFailureKind {
    Failed,
    Partial,
    Cancelled,
    Changed,
    Uncertain,
}

struct UploadFailure {
    kind: UploadFailureKind,
    message: String,
    residue_path: Option<String>,
}

impl From<String> for UploadFailure {
    fn from(message: String) -> Self {
        Self {
            kind: UploadFailureKind::Failed,
            message,
            residue_path: None,
        }
    }
}

impl From<&str> for UploadFailure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl UploadFailure {
    fn legacy_message(self) -> String {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct LegacyUploadError<'a> {
            kind: &'static str,
            message: &'a str,
            residue_path: &'a str,
        }
        let Some(residue_path) = self.residue_path.as_deref() else {
            return self.message;
        };
        let kind = match self.kind {
            UploadFailureKind::Failed => "failed",
            UploadFailureKind::Partial => "partial",
            UploadFailureKind::Cancelled => "cancelled",
            UploadFailureKind::Changed => "changed",
            UploadFailureKind::Uncertain => "uncertain",
        };
        serde_json::to_string(&LegacyUploadError {
            kind,
            message: &self.message,
            residue_path,
        })
        .map_or_else(|_| self.message, |json| format!("tunaraUploadError:{json}"))
    }

    fn into_outcome(self, bytes_transferred: u64) -> TransferOutcome {
        match self.kind {
            UploadFailureKind::Uncertain => {
                unknown_outcome(bytes_transferred, self.message, self.residue_path)
            }
            UploadFailureKind::Cancelled => TransferOutcome::Cancelled {
                bytes_transferred,
                residue_path: self.residue_path,
            },
            _ => failed_outcome(bytes_transferred, self.message, self.residue_path),
        }
    }
}

fn upload_residue_error(partial_path: &str, message: String) -> UploadFailure {
    // SFTP cannot conditionally unlink the inode we originally opened.
    let kind = if message == "upload cancelled" {
        UploadFailureKind::Cancelled
    } else if message.contains("permissions changed during upload") {
        UploadFailureKind::Changed
    } else {
        UploadFailureKind::Partial
    };
    UploadFailure {
        kind,
        message,
        residue_path: Some(partial_path.into()),
    }
}

fn uncertain_upload_error(partial_path: &str) -> UploadFailure {
    UploadFailure {
        kind: UploadFailureKind::Uncertain,
        message:
            "upload outcome unknown after replacement; refresh the remote directory before retrying"
                .into(),
        residue_path: Some(partial_path.into()),
    }
}

/// Download a remote file to a local path. The destination is validated to a
/// safe location (see `validate_download_target`) because the bytes are
/// remote-controlled. Streamed chunk-by-chunk (O(chunk) memory) and aborted
/// once a byte counter exceeds MAX_DOWNLOAD_BYTES.
pub(crate) async fn legacy_download_file(
    state: tauri::State<'_, PtyState>,
    id: u32,
    remote_path: String,
    local_path: String,
) -> Result<u64, String> {
    let target = validate_download_target(&local_path)?;
    let sftp = sftp_for(&state, id).await?;

    let (mut remote, mut local) = open_download(&sftp, &remote_path, &target, 0, true).await?;

    let mut written = 0;
    let result = async {
        stream_download(
            &mut remote,
            &mut local,
            &mut written,
            None,
            "write local file failed",
            None,
        )
        .await?;
        local
            .flush()
            .await
            .map_err(|e| format!("write local file failed: {e}"))
    }
    .await;
    if result.is_err() {
        drop(local);
        let _ = tokio::fs::remove_file(&target).await;
    }
    result.map(|()| written)
}

async fn open_download(
    sftp: &russh_sftp::client::SftpSession,
    remote_path: &str,
    local_path: &Path,
    offset: u64,
    legacy: bool,
) -> Result<(russh_sftp::client::fs::File, tokio::fs::File), String> {
    let mut remote = await_stage(
        "open remote download",
        CONTROL_TIMEOUT,
        sftp.open(remote_path),
    )
    .await?;
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true);
    let label = if offset > 0 {
        remote
            .seek(SeekFrom::Start(offset))
            .await
            .map_err(|error| format!("seek remote download failed: {error}"))?;
        options.append(true);
        "open local download partial failed"
    } else {
        options.create_new(true);
        if legacy {
            "write local file failed"
        } else {
            "create local download partial failed"
        }
    };
    let local = options.open(local_path).await.map_err(|error| {
        if legacy && error.kind() == std::io::ErrorKind::AlreadyExists {
            "destination already exists".into()
        } else {
            format!("{label}: {error}")
        }
    })?;
    Ok((remote, local))
}

async fn stream_download(
    remote: &mut (impl AsyncRead + Unpin),
    local: &mut tokio::fs::File,
    written: &mut u64,
    cancelled: Option<&AtomicBool>,
    write_error: &str,
    mut checkpoint: Option<&mut DownloadCheckpoint<'_>>,
) -> Result<(), String> {
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err("transfer cancelled".into());
        }
        let count = await_stage(
            "read remote download chunk",
            CHUNK_TIMEOUT,
            remote.read(&mut buffer),
        )
        .await?;
        if count == 0 {
            return Ok(());
        }
        let next = written.saturating_add(count as u64);
        if next > MAX_DOWNLOAD_BYTES {
            return Err(format!(
                "remote file exceeds download limit ({} MiB)",
                MAX_DOWNLOAD_BYTES / (1024 * 1024)
            ));
        }
        let chunk = &buffer[..count];
        local
            .write_all(chunk)
            .await
            .map_err(|e| format!("{write_error}: {e}"))?;
        *written = next;
        if let Some(checkpoint) = checkpoint.as_deref_mut() {
            checkpoint.record(local, chunk, next).await?;
        }
    }
}

async fn validate_upload_replace_target(
    sftp: &russh_sftp::client::SftpSession,
    remote_path: &str,
) -> Result<u32, String> {
    let metadata = await_stage(
        "validate remote upload replacement target",
        CONTROL_TIMEOUT,
        sftp.symlink_metadata(remote_path),
    )
    .await
    .map_err(|_| "remote destination changed before replacement".to_string())?;
    if metadata.is_symlink() || !metadata.is_regular() {
        return Err("remote upload replacement target must be a regular non-symlink file".into());
    }
    metadata
        .permissions
        .map(|mode| mode & 0o7777)
        .ok_or_else(|| "remote server did not report replacement file permissions".to_string())
}

async fn verify_remote_upload_content(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
    expected_bytes: u64,
    expected_hash: &str,
) -> Result<(), String> {
    let mut readback = await_stage(
        "open remote upload readback",
        CONTROL_TIMEOUT,
        sftp.open(path),
    )
    .await?;
    verify_remote_content(
        &mut readback,
        expected_bytes,
        expected_hash,
        "remote upload readback",
    )
    .await
}

pub(super) async fn verify_remote_content(
    file: &mut russh_sftp::client::fs::File,
    expected_bytes: u64,
    expected_hash: &str,
    operation: &str,
) -> Result<(), String> {
    let label = format!("read {operation}");
    let mut remote_hash = Sha256::new();
    let mut remote_bytes = 0_u64;
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = await_stage(&label, CHUNK_TIMEOUT, file.read(&mut buffer)).await?;
        if count == 0 {
            break;
        }
        remote_bytes = remote_bytes.saturating_add(count as u64);
        if remote_bytes > expected_bytes {
            return Err(format!("{operation} exceeded expected size"));
        }
        remote_hash.update(&buffer[..count]);
    }
    if remote_bytes != expected_bytes || format!("{:x}", remote_hash.finalize()) != expected_hash {
        return Err(format!("{operation} SHA-256 mismatch"));
    }
    Ok(())
}

fn preserved_upload_mode(initial_mode: u32, final_mode: u32) -> Result<u32, String> {
    if final_mode != initial_mode {
        return Err(
            "remote destination permissions changed during upload; retry after reviewing the file"
                .into(),
        );
    }
    Ok(final_mode & 0o7777)
}

/// Upload one user-selected regular local file to an absolute remote path.
/// New files and replacements are streamed to a hidden sibling.
/// New files are atomically published with OpenSSH's hardlink extension, whose
/// create-if-absent semantics cannot replace a racing destination. Replacements
/// use posix-rename. We fail before transfer when the required safe primitive is
/// unavailable. Cancellation and I/O failures never expose partial bytes at the
/// final pathname or truncate an existing destination.
#[allow(clippy::too_many_arguments)]
async fn upload_file(
    state: tauri::State<'_, PtyState>,
    session: UploadSession<'_>,
    registration: &UploadRegistration<'_>,
    upload_source: UploadSource,
    remote_path: String,
    overwrite: bool,
    mut on_progress: impl FnMut(UploadProgress),
    mut on_allocated: impl FnMut(&str, u64) -> Result<(), String>,
    mut on_checkpoint: impl FnMut(&str, u64, String) -> Result<(), String>,
    mut on_commit: impl FnMut(String) -> Result<Option<crate::modules::pty::CommitLease>, String>,
    resume: Option<(String, u64)>,
) -> Result<u64, UploadFailure> {
    validate_remote_edit_path(&remote_path)?;
    let mut opened_source = match upload_source {
        UploadSource::Opened(source) => source,
        UploadSource::Path(path) => {
            tokio::task::spawn_blocking(move || OpenedUploadSource::open(Path::new(&path)))
                .await
                .map_err(|error| format!("snapshot upload source task failed: {error}"))??
        }
    };
    let total = opened_source.length;
    let mut source = tokio::fs::File::from_std(
        opened_source
            .file
            .try_clone()
            .map_err(|error| format!("duplicate opened upload source failed: {error}"))?,
    );

    let session = match session {
        UploadSession::Bound(binding) => state
            .get_for_ssh_binding(binding)
            .ok_or("stale or invalid SSH session binding")?,
        UploadSession::Legacy(id) => state.get(id).ok_or("no session")?,
    };
    let ssh = match session.as_ref() {
        Session::Ssh(ssh) => ssh,
        Session::Local(_) => return Err("not a remote session".into()),
    };
    let sftp = ssh.sftp().await?;

    let replacement_mode = if overwrite {
        if !ssh.supports_sftp_posix_rename().await? {
            return Err(
                "remote SFTP server does not support safe atomic overwrite; upload with a new name"
                    .into(),
            );
        }
        Some(validate_upload_replace_target(&sftp, &remote_path).await?)
    } else {
        None
    };
    let resumed_direct_destination = resume
        .as_ref()
        .is_some_and(|(partial, _)| partial == &remote_path);
    let atomic_no_replace = !overwrite && !resumed_direct_destination;
    if atomic_no_replace {
        match await_stage(
            "check remote upload destination",
            CONTROL_TIMEOUT,
            sftp.symlink_metadata(&remote_path),
        )
        .await
        {
            Ok(_) => return Err("remote destination already exists".into()),
            Err(error) if error.to_ascii_lowercase().contains("no such") => {}
            Err(error) => return Err(error.into()),
        }
        if !ssh.supports_sftp_hardlink().await? {
            return Err("remote SFTP server does not support safe atomic new-file upload".into());
        }
    }

    let upload_path = if let Some((partial, offset)) = resume.clone() {
        if offset > total {
            return Err("upload resume offset exceeds source length".into());
        }
        let mut file = await_stage(
            "open remote upload partial for resume",
            CONTROL_TIMEOUT,
            sftp.open_with_flags(partial.clone(), OpenFlags::WRITE),
        )
        .await?;
        file.seek(std::io::SeekFrom::Start(offset))
            .await
            .map_err(|error| format!("seek remote upload partial failed: {error}"))?;
        (partial, file)
    } else {
        let sftp = &sftp;
        allocate_remote_temporary(
            &remote_path,
            "could not allocate remote upload temporary file after 16 attempts",
            |candidate| async move {
                let file = await_stage(
                    "create remote upload temporary file",
                    CONTROL_TIMEOUT,
                    sftp.open_with_flags_and_attributes(
                        candidate.clone(),
                        OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
                        FileAttributes {
                            permissions: Some(0o600),
                            ..FileAttributes::empty()
                        },
                    ),
                )
                .await
                .map_err(|message| {
                    let collision = remote_creation_collision(&message);
                    (message, collision)
                })?;
                Ok((candidate, file))
            },
        )
        .await?
    };
    let (partial_path, mut destination) = upload_path;
    let resume_offset = resume.as_ref().map(|(_, offset)| *offset).unwrap_or(0);
    if let Err(error) = on_allocated(&partial_path, total) {
        return Err(UploadFailure {
            kind: UploadFailureKind::Failed,
            message: format!("upload journal allocation failed: {error}"),
            residue_path: Some(partial_path),
        });
    }
    on_progress(UploadProgress {
        transferred: resume_offset,
        total,
    });
    let mut transferred = resume_offset;
    let mut content_hash = Sha256::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    if resume_offset > 0 {
        let mut hashed = 0_u64;
        while hashed < resume_offset {
            let want = std::cmp::min(buffer.len() as u64, resume_offset - hashed) as usize;
            let count = source
                .read(&mut buffer[..want])
                .await
                .map_err(|error| format!("rehash upload prefix failed: {error}"))?;
            if count == 0 {
                return Err("upload source ended before resume offset".into());
            }
            content_hash.update(&buffer[..count]);
            hashed += count as u64;
        }
    }

    let transfer_result: Result<(), String> = async {
        loop {
            if registration.cancelled.load(Ordering::Acquire) {
                return Err("upload cancelled".into());
            }
            let count = source
                .read(&mut buffer)
                .await
                .map_err(|error| format!("read upload source failed: {error}"))?;
            if count == 0 {
                break;
            }
            await_stage(
                "write remote upload chunk",
                CHUNK_TIMEOUT,
                destination.write_all(&buffer[..count]),
            )
            .await?;
            transferred = transferred.saturating_add(count as u64);
            content_hash.update(&buffer[..count]);
            on_checkpoint(
                &partial_path,
                transferred,
                format!("{:x}", content_hash.clone().finalize()),
            )?;
            on_progress(UploadProgress { transferred, total });
        }
        if let Some(initial_mode) = replacement_mode {
            let final_mode = validate_upload_replace_target(&sftp, &remote_path).await?;
            let preserved_mode = preserved_upload_mode(initial_mode, final_mode)?;
            await_stage(
                "preserve remote upload replacement permissions",
                CONTROL_TIMEOUT,
                destination.set_metadata(FileAttributes {
                    permissions: Some(preserved_mode),
                    ..FileAttributes::empty()
                }),
            )
            .await?;
        }
        await_stage(
            "finish remote upload",
            CHUNK_TIMEOUT,
            destination.shutdown(),
        )
        .await?;
        if registration.cancelled.load(Ordering::Acquire) {
            return Err("upload cancelled".into());
        }
        Ok(())
    }
    .await;

    drop(destination);
    if let Err(error) = transfer_result {
        return Err(upload_residue_error(&partial_path, error));
    }
    drop(source);
    let final_hash = format!("{:x}", content_hash.finalize());
    // Mandatory full SFTP readback proves the server-side partial bytes before
    // any upload is committed. Exclusive creation does not stop another remote
    // process from mutating the new path.
    verify_remote_upload_content(&sftp, &partial_path, transferred, &final_hash)
        .await
        .map_err(|error| upload_residue_error(&partial_path, error))?;
    let streamed_hash = final_hash.clone();
    tokio::task::spawn_blocking(move || {
        opened_source.validate_before_commit(transferred, &streamed_hash)
    })
    .await
    .map_err(|error| format!("validate upload source task failed: {error}"))
    .and_then(|result| result)
    .map_err(|error| upload_residue_error(&partial_path, error))?;
    let _commit_lease = on_commit(final_hash.clone())
        .map_err(|error| upload_residue_error(&partial_path, error))?;
    let publish_link = !overwrite && partial_path != remote_path;
    if overwrite {
        if ssh
            .sftp_posix_rename(&partial_path, &remote_path)
            .await
            .is_err()
        {
            // The server may have committed before its response was lost. Do
            // not unlink either pathname: SFTP cannot prove path ownership.
            return Err(uncertain_upload_error(&partial_path));
        }
    } else if publish_link {
        match await_stage(
            "publish remote upload without replacement",
            CONTROL_TIMEOUT,
            sftp.hardlink(&partial_path, &remote_path),
        )
        .await
        {
            Ok(true) => {}
            Ok(false) => {
                return Err(upload_residue_error(
                    &partial_path,
                    "remote SFTP hardlink support disappeared before publish".into(),
                ));
            }
            Err(_) => {
                // A lost response cannot prove whether the final hard link
                // was created. Keep both paths and require reconciliation.
                return Err(uncertain_upload_error(&partial_path));
            }
        }
    }
    if (overwrite || publish_link)
        && verify_remote_upload_content(&sftp, &remote_path, transferred, &final_hash)
            .await
            .is_err()
    {
        return Err(uncertain_upload_error(&remote_path));
    }
    if publish_link
        && await_stage(
            "remove published remote upload temporary file",
            CONTROL_TIMEOUT,
            sftp.remove_file(&partial_path),
        )
        .await
        .is_err()
    {
        return Err(uncertain_upload_error(&partial_path));
    }
    Ok(transferred)
}

enum UploadSource {
    Path(String),
    Opened(OpenedUploadSource),
}

enum UploadSession<'a> {
    Bound(&'a SessionBindingV1),
    Legacy(u32),
}

/// Legacy single-file upload IPC adapter. New callers should use
/// `ssh_transfer_upload`, which adds attempts and typed terminal outcomes.
pub(crate) async fn legacy_upload_file(
    state: tauri::State<'_, PtyState>,
    id: u32,
    transfer_id: String,
    local_path: String,
    remote_path: String,
    overwrite: bool,
    on_progress: Channel<UploadProgress>,
) -> Result<u64, String> {
    let registration = UploadRegistration::register(&transfer_id, None)?;
    upload_file(
        state,
        UploadSession::Legacy(id),
        &registration,
        UploadSource::Path(local_path),
        remote_path,
        overwrite,
        |progress| {
            let _ = on_progress.send(progress);
        },
        |_, _| Ok(()),
        |_, _, _| Ok(()),
        |_| registration.begin_commit().map(|()| None),
        None,
    )
    .await
    .map_err(UploadFailure::legacy_message)
}

#[cfg(test)]
mod compatibility_tests {
    use super::*;

    #[tokio::test]
    async fn download_stream_limits_resumed_bytes_before_writing() {
        let mut local = tokio::fs::File::from_std(
            std::fs::File::open(std::env::current_exe().unwrap()).unwrap(),
        );
        let mut remote = &[42_u8][..];
        let mut written = MAX_DOWNLOAD_BYTES;
        let error = stream_download(
            &mut remote,
            &mut local,
            &mut written,
            None,
            "must not write",
            None,
        )
        .await
        .unwrap_err();
        assert!(error.contains("exceeds download limit"));
        assert_eq!(written, MAX_DOWNLOAD_BYTES);
    }
    #[test]
    fn upload_cancellation_registry_distinguishes_cancel_from_commit() {
        let cancelled = UploadRegistration::register("test-upload-cancel", None).unwrap();
        assert!(cancel_upload("test-upload-cancel".into()));
        assert_eq!(cancelled.begin_commit().unwrap_err(), "upload cancelled");
        drop(cancelled);
        assert!(!cancel_upload("test-upload-cancel".into()));

        let committed = UploadRegistration::register("test-upload-commit", None).unwrap();
        committed.begin_commit().unwrap();
        assert!(!cancel_upload("test-upload-commit".into()));
    }

    #[test]
    fn failed_uploads_fail_closed_without_claiming_residue_was_removed() {
        let failed = upload_residue_error("/srv/.file.random.tmp", "upload cancelled".into());
        let failed = failed.legacy_message();
        let payload: serde_json::Value = serde_json::from_str(
            failed
                .strip_prefix("tunaraUploadError:")
                .expect("structured error prefix"),
        )
        .expect("structured error JSON");
        assert_eq!(payload["kind"], "cancelled");
        assert_eq!(payload["message"], "upload cancelled");
        assert_eq!(payload["residuePath"], "/srv/.file.random.tmp");
        let uncertain = uncertain_upload_error("/srv/.file.random.tmp");
        let uncertain = uncertain.legacy_message();
        let payload: serde_json::Value = serde_json::from_str(
            uncertain
                .strip_prefix("tunaraUploadError:")
                .expect("structured error prefix"),
        )
        .expect("structured error JSON");
        assert_eq!(payload["kind"], "uncertain");
        assert!(payload["message"]
            .as_str()
            .unwrap()
            .contains("outcome unknown"));
        assert_eq!(payload["residuePath"], "/srv/.file.random.tmp");
    }

    #[test]
    fn upload_attempt_and_compatibility_cancel_share_the_commit_window() {
        let id = "test-upload-shared-cancel";
        let attempt = Registration::register(transfer_key(id.into(), 1)).unwrap();
        let upload = UploadRegistration::register(id, Some(&attempt)).unwrap();
        assert!(cancel_upload(id.into()));
        assert!(attempt.cancelled.load(Ordering::Acquire));
        assert_eq!(upload.begin_commit().unwrap_err(), "upload cancelled");
        drop(upload);

        let attempt = Registration::register(transfer_key(id.into(), 2)).unwrap();
        let upload = UploadRegistration::register(id, Some(&attempt)).unwrap();
        upload.begin_commit().unwrap();
        assert!(!cancel_upload(id.into()));
        assert!(matches!(
            ssh_transfer_cancel(id.into(), 2),
            CancelResult::TooLate
        ));
    }

    #[test]
    fn overwrite_preserves_the_observed_mode_and_rejects_concurrent_chmod() {
        assert_eq!(preserved_upload_mode(0o755, 0o755), Ok(0o755));
        assert_eq!(preserved_upload_mode(0o104755, 0o104755), Ok(0o4755));
        assert!(preserved_upload_mode(0o644, 0o600)
            .unwrap_err()
            .contains("permissions changed"));
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn ssh_transfer_upload(
    app: tauri::AppHandle,
    state: tauri::State<'_, PtyState>,
    binding: SessionBindingV1,
    transfer_id: String,
    attempt: u32,
    local_path: String,
    remote_path: String,
    overwrite: bool,
    recovery_id: Option<String>,
    on_event: Channel<TransferEvent>,
) -> Result<TransferResponse, String> {
    (async {
        let key = transfer_key(transfer_id.clone(), attempt);
        let registration = Registration::register(key.clone())?;
        let emitter = Mutex::new(EventEmitter {
            channel: on_event,
            key: key.clone(),
            sequence: 0,
            last_progress: None,
        });
        emitter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .emit(TransferPhase::Preparing, 0, None, true);

        let _permit = match acquire_permit(binding.physical_pty_id, &registration.cancelled).await {
            Ok(permit) => permit,
            Err(()) => {
                emitter.lock().unwrap_or_else(|p| p.into_inner()).emit(
                    TransferPhase::Terminal,
                    0,
                    None,
                    true,
                );
                return Ok(TransferResponse {
                    outcome: TransferOutcome::Cancelled {
                        bytes_transferred: 0,
                        residue_path: None,
                    },
                });
            }
        };

        let bytes_transferred = AtomicU64::new(0);
        let total = AtomicU64::new(u64::MAX);
        let session = state
            .get_for_ssh_binding(&binding)
            .ok_or("stale or invalid SSH session binding")?;
        let (endpoint, user, host_key) = match session.as_ref() {
            Session::Ssh(ssh) => ssh.transfer_identity(),
            Session::Local(_) => return Err("not a remote session".into()),
        };
        let resume_record = match recovery_id.as_deref() {
            Some(recovery_id) => Some(validated_resume_record(
                transfer_journal::ssh_transfer_recovery_prepare(
                    app.clone(),
                    state.clone(),
                    binding.clone(),
                    recovery_id.into(),
                )
                .await?,
                "upload",
                &local_path,
                &remote_path,
            )?),
            None => None,
        };
        let overwrite = upload_overwrite(resume_record.as_ref(), overwrite);
        let opened_source = OpenedUploadSource::open(Path::new(&local_path))?;
        let resume = match resume_record.as_ref().map(|record| &record.partial) {
            Some(PartialIdentity::Remote { path, .. }) => {
                Some((path.clone(), resume_record.as_ref().unwrap().bytes))
            }
            Some(PartialIdentity::Local { .. }) => {
                return Err("upload recovery partial must be remote".into())
            }
            None => None,
        };
        #[cfg(unix)]
        let source_identity = SourceIdentity::Local {
            path: local_path.clone(),
            size: opened_source.length,
            dev: opened_source.dev,
            ino: opened_source.ino,
        };
        #[cfg(not(unix))]
        let source_identity = SourceIdentity::Unverified;
        struct UploadJournal {
            id: Option<String>,
            partial: Option<String>,
            bytes: u64,
            hash: String,
            last: Instant,
        }
        let journal = Mutex::new(UploadJournal {
            id: None,
            partial: None,
            bytes: 0,
            hash: format!("{:x}", Sha256::digest([])),
            last: Instant::now(),
        });
        let resume_snapshot = resume_record.clone();
        let result = async {
        let upload_registration = UploadRegistration::register(&transfer_id, Some(&registration))?;
        upload_file(
            state.clone(),
            UploadSession::Bound(&binding),
            &upload_registration,
            UploadSource::Opened(opened_source),
            remote_path.clone(),
            overwrite,
            |progress| {
                bytes_transferred.store(progress.transferred, Ordering::Release);
                total.store(progress.total, Ordering::Release);
                emitter
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .emit(
                        TransferPhase::Transferring,
                        progress.transferred,
                        Some(progress.total),
                        progress.transferred == 0,
                    );
            },
            |partial, _| {
                let (id, bytes, hash) = if let Some(record) = &resume_snapshot {
                    if !matches!(&record.partial, PartialIdentity::Remote { path, endpoint: record_endpoint, .. }
                        if path == partial && record_endpoint == &endpoint)
                    {
                        return Err("upload recovery partial changed before claim".into());
                    }
                    let claimed = transfer_journal::reactivate(
                        &app,
                        &record.recovery_id,
                        record,
                        &key.transfer_id,
                        attempt,
                        &binding.logical_session_id,
                    )?;
                    (claimed.recovery_id, claimed.bytes, claimed.prefix_sha256)
                } else {
                    let id = transfer_journal::create(
                        &app,
                        TransferJournalRecord {
                            recovery_id: String::new(),
                            transfer_id: key.transfer_id.clone(),
                            attempt,
                            direction: "upload".into(),
                            session: Some(binding.logical_session_id.clone()),
                            endpoint: endpoint.clone(),
                            user: user.clone(),
                            host_key: host_key.clone(),
                            source: local_path.clone(),
                            source_identity: source_identity.clone(),
                            final_path: remote_path.clone(),
                            overwrite: Some(overwrite),
                            partial: PartialIdentity::Remote {
                                path: partial.into(),
                                endpoint: endpoint.clone(),
                                size: 0,
                                permissions: None,
                            },
                            phase: "transferring".into(),
                            bytes: 0,
                            prefix_sha256: format!("{:x}", Sha256::digest([])),
                            final_sha256: None,
                            commit_intent: false,
                            paused: false,
                            needs_reconcile: false,
                        },
                    )?;
                    (id, 0, format!("{:x}", Sha256::digest([])))
                };
                let mut j = journal.lock().unwrap_or_else(|p| p.into_inner());
                j.id = Some(id);
                j.partial = Some(partial.into());
                j.bytes = bytes;
                j.hash = hash;
                Ok(())
            },
            |partial, bytes, hash| {
                let mut j = journal.lock().unwrap_or_else(|p| p.into_inner());
                j.bytes = bytes;
                j.hash = hash.clone();
                if j.last.elapsed() >= EVENT_INTERVAL {
                    let id = j.id.as_deref().ok_or("upload journal was not allocated")?;
                    transfer_journal::checkpoint(
                        &app,
                        id,
                        bytes,
                        hash,
                        PartialIdentity::Remote {
                            path: partial.into(),
                            endpoint: endpoint.clone(),
                            size: bytes,
                            permissions: None,
                        },
                    )?;
                    j.last = Instant::now();
                }
                Ok(())
            },
            |final_hash| {
                let id = journal.lock().unwrap_or_else(|p| p.into_inner()).id.clone();
                let partial = journal
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .partial
                    .clone();
                if id
                    .as_deref()
                    .zip(partial.as_deref())
                    .is_none_or(|(id, path)| {
                        transfer_journal::checkpoint(
                            &app,
                            id,
                            bytes_transferred.load(Ordering::Acquire),
                            final_hash.clone(),
                            PartialIdentity::Remote {
                                path: path.into(),
                                endpoint: endpoint.clone(),
                                size: bytes_transferred.load(Ordering::Acquire),
                                permissions: None,
                            },
                        )
                        .and_then(|_| transfer_journal::commit_intent(&app, id, final_hash))
                        .is_err()
                    })
                {
                    return Err("could not durably record upload commit intent".into());
                }
                upload_registration.begin_commit()?;
                let total = total.load(Ordering::Acquire);
                emitter
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .emit(
                        TransferPhase::Committing,
                        bytes_transferred.load(Ordering::Acquire),
                        (total != u64::MAX).then_some(total),
                        true,
                    );
                state.acquire_commit_lease(&binding).map(Some)
            },
            resume,
        )
        .await
        }.await;

        let mut outcome = match result {
            Ok(bytes_transferred) => TransferOutcome::Completed { bytes_transferred },
            Err(error) => error.into_outcome(bytes_transferred.load(Ordering::Acquire)),
        };
        let journal_snapshot = {
            let journal = journal.lock().unwrap_or_else(|p| p.into_inner());
            journal
                .id
                .clone()
                .zip(journal.partial.clone())
                .map(|(id, partial)| (id, partial, journal.bytes, journal.hash.clone()))
        };
        if let Some((id, partial, bytes, hash)) = journal_snapshot {
            let persistence = match &outcome {
                TransferOutcome::Completed { .. } => transfer_journal::remove(&app, &id),
                other => transfer_journal::checkpoint(
                    &app,
                    &id,
                    bytes,
                    hash,
                    PartialIdentity::Remote {
                        path: partial.clone(),
                        endpoint: endpoint.clone(),
                        size: bytes,
                        permissions: None,
                    },
                )
                .and_then(|_| {
                    transfer_journal::pause(
                        &app,
                        &id,
                        matches!(other, TransferOutcome::OutcomeUnknown { .. }),
                    )
                }),
            };
            if let Err(message) = persistence {
                let _ = transfer_journal::pause(&app, &id, true);
                outcome = unknown_outcome(
                    bytes_transferred.load(Ordering::Acquire),
                    format!("remote outcome could not be safely persisted: {message}"),
                    Some(partial),
                );
            }
        }
        let total = total.load(Ordering::Acquire);
        emitter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .emit(
                TransferPhase::Terminal,
                bytes_transferred.load(Ordering::Acquire),
                (total != u64::MAX).then_some(total),
                true,
            );
        Ok(TransferResponse { outcome })
    })
    .await
    .map_err(|error: String| {
        crate::modules::ssh::safe_ipc_error(crate::modules::ssh::SshIpcErrorKind::Transfer, error)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn download_checkpoint_validates_empty_and_changed_partials() {
        let path =
            std::env::temp_dir().join(format!("tunara-checkpoint-empty-{}", std::process::id()));
        let mut local = tokio::fs::File::create(&path).await.unwrap();
        assert!(download_checkpoint_identity(&mut local, &path, 0)
            .await
            .is_ok());
        assert_eq!(
            download_checkpoint_identity(&mut local, &path, 1)
                .await
                .unwrap_err(),
            "local partial identity changed"
        );
        std::fs::remove_file(&path).unwrap();
        assert!(download_checkpoint_identity(&mut local, &path, 0)
            .await
            .is_err());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn download_checkpoint_reports_pending_write_errors() {
        let path = Path::new("/dev/full");
        let mut local = tokio::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .await
            .unwrap();
        local.write_all(b"chunk").await.unwrap();
        let error = download_checkpoint_identity(&mut local, path, 5)
            .await
            .unwrap_err();
        assert!(
            error.starts_with("flush local download partial failed:"),
            "{error}"
        );
    }

    #[test]
    fn download_checkpoint_waits_for_pending_local_write() {
        use std::future::Future;

        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            for offset in [0, 17] {
                let path = std::env::temp_dir().join(format!(
                    "tunara-checkpoint-{}-{offset}",
                    std::process::id()
                ));
                std::fs::write(&path, vec![1; offset]).unwrap();
                let mut local = tokio::fs::OpenOptions::new()
                    .append(true)
                    .open(&path)
                    .await
                    .unwrap();
                let (started_tx, started_rx) = std::sync::mpsc::channel();
                let (release_tx, release_rx) = std::sync::mpsc::channel();
                let blocker = tokio::task::spawn_blocking(move || {
                    started_tx.send(()).unwrap();
                    let _ = release_rx.recv();
                });
                started_rx.recv().unwrap();
                let chunk = vec![7; 64 * 1024];
                local.write_all(&chunk).await.unwrap();
                let expected = (offset + chunk.len()) as u64;
                let actual = std::fs::metadata(&path).unwrap().len();
                assert_eq!(actual, offset as u64, "write must still be queued");
                let result = {
                    let mut checkpoint = std::pin::pin!(download_checkpoint_identity(
                        &mut local, &path, expected
                    ));
                    let mut release = Some(release_tx);
                    std::future::poll_fn(|cx| {
                        let polled = checkpoint.as_mut().poll(cx);
                        if let Some(sender) = release.take() {
                            sender.send(()).unwrap();
                        }
                        polled
                    })
                    .await
                };
                blocker.await.unwrap();
                local.flush().await.unwrap();
                std::fs::remove_file(&path).unwrap();
                assert!(
                    result.is_ok(),
                    "checkpoint failed: {}; expected size={expected}, actual size before checkpoint={actual}",
                    result.unwrap_err()
                );
            }
        });
    }

    fn recovery_preparation(direction: &str) -> RecoveryPreparation {
        let (source_identity, partial) = if direction == "download" {
            (
                SourceIdentity::Remote {
                    path: "/remote/source".into(),
                    size: 7,
                    permissions: Some(0o640),
                },
                PartialIdentity::Local {
                    path: "/home/user/.target.tunara-id.partial".into(),
                    size: 3,
                    dev: Some(1),
                    ino: Some(2),
                },
            )
        } else {
            (
                SourceIdentity::Local {
                    path: "/home/user/source".into(),
                    size: 7,
                    dev: 1,
                    ino: 2,
                },
                PartialIdentity::Remote {
                    path: "/remote/.target.tunara-id.partial".into(),
                    endpoint: "example:22".into(),
                    size: 3,
                    permissions: Some(0o600),
                },
            )
        };
        RecoveryPreparation {
            record: TransferJournalRecord {
                recovery_id: "recovery".into(),
                transfer_id: "old-transfer".into(),
                attempt: 1,
                direction: direction.into(),
                session: Some("session".into()),
                endpoint: "example:22".into(),
                user: "user".into(),
                host_key: "key".into(),
                source: if direction == "download" {
                    "/remote/source".into()
                } else {
                    "/home/user/source".into()
                },
                source_identity,
                final_path: if direction == "download" {
                    "/home/user/target".into()
                } else {
                    "/remote/target".into()
                },
                overwrite: Some(direction == "upload"),
                partial,
                phase: "paused".into(),
                bytes: 3,
                prefix_sha256: "a".repeat(64),
                final_sha256: None,
                commit_intent: false,
                paused: true,
                needs_reconcile: true,
            },
            observation: RecoveryObservation::PartialMatches,
        }
    }

    #[test]
    fn resume_uses_only_a_matching_verified_journal_record() {
        let download = validated_resume_record(
            recovery_preparation("download"),
            "download",
            "/remote/source",
            "/home/user/target",
        )
        .unwrap();
        assert_eq!(download.bytes, 3);
        assert!(matches!(download.partial, PartialIdentity::Local { .. }));

        assert!(validated_resume_record(
            recovery_preparation("download"),
            "download",
            "/remote/other",
            "/home/user/target",
        )
        .is_err());
        assert!(validated_resume_record(
            recovery_preparation("upload"),
            "download",
            "/home/user/source",
            "/remote/target",
        )
        .is_err());

        let mut committing = recovery_preparation("upload");
        committing.record.commit_intent = true;
        assert!(validated_resume_record(
            committing,
            "upload",
            "/home/user/source",
            "/remote/target",
        )
        .is_err());

        let mut no_replace = recovery_preparation("upload").record;
        no_replace.overwrite = Some(false);
        assert!(!upload_overwrite(Some(&no_replace), true));
        no_replace.overwrite = None;
        assert!(upload_overwrite(Some(&no_replace), false));
    }

    fn unique_key(name: &str) -> TransferKey {
        transfer_key(format!("{name}-{}", std::process::id()), 1)
    }

    #[test]
    fn cancel_before_register_is_not_lost() {
        let key = unique_key("cancel-before-register");
        assert!(matches!(
            ssh_transfer_cancel(key.transfer_id.clone(), key.attempt),
            CancelResult::Accepted
        ));
        let registration = Registration::register(key).unwrap();
        assert!(registration.cancelled.load(Ordering::Acquire));
    }

    #[test]
    fn commit_closes_the_cancellation_window() {
        let key = unique_key("cancel-vs-commit");
        let registration = Registration::register(key.clone()).unwrap();
        assert!(registration.begin_commit());
        assert!(matches!(
            ssh_transfer_cancel(key.transfer_id, key.attempt),
            CancelResult::TooLate
        ));
    }

    #[test]
    fn terminal_attempt_is_not_reused() {
        let key = unique_key("terminal-attempt");
        drop(Registration::register(key.clone()).unwrap());
        assert!(Registration::register(key.clone()).is_err());
        assert!(matches!(
            ssh_transfer_cancel(key.transfer_id, key.attempt),
            CancelResult::NotFound
        ));
    }

    #[test]
    fn lost_commit_ack_requires_reconciliation() {
        let outcome = uncertain_upload_error("/.tunara-partial").into_outcome(7);
        assert!(matches!(outcome, TransferOutcome::OutcomeUnknown { .. }));
    }

    #[test]
    fn ok_transfer_response_serialization_redacts_every_private_message_canary() {
        const PRIVATE: &str = "/home/alice/.ssh/id_ed25519 /run/user/1000/agent.sock \
passphrase=correct-horse-battery-staple SSH_FX_PERMISSION_DENIED server=/srv/private";
        let upload = UploadFailure {
            kind: UploadFailureKind::Uncertain,
            message: PRIVATE.into(),
            residue_path: Some("/safe-recovery-partial".into()),
        };
        let command_results: [Result<TransferResponse, String>; 3] = [
            Ok(TransferResponse {
                outcome: failed_outcome(3, PRIVATE, Some("/safe-recovery-partial".into())),
            }),
            Ok(TransferResponse {
                outcome: unknown_outcome(4, format!("await_stage: {PRIVATE}"), None),
            }),
            Ok(TransferResponse {
                outcome: upload.into_outcome(5),
            }),
        ];
        for result in command_results {
            let wire = serde_json::to_string(&result).expect("serialize production response");
            assert!(!wire.contains(PRIVATE));
            for canary in [
                "id_ed25519",
                "agent.sock",
                "correct-horse-battery-staple",
                "SSH_FX_PERMISSION_DENIED",
                "/srv/private",
            ] {
                assert!(!wire.contains(canary), "transfer IPC leaked {canary}");
            }
            assert!(wire.contains("code"));
            assert!(wire.contains("message"));
        }
    }

    #[test]
    fn early_download_eof_cannot_reach_commit() {
        assert!(validate_download_completion(7, 8)
            .unwrap_err()
            .contains("ended early"));
        assert!(validate_download_completion(8, 8).is_ok());
    }

    fn mutation_during_reads_does_not_commit(grow: bool) {
        use std::io::{Read, Write};

        let path = std::env::temp_dir().join(format!(
            "tunara-upload-mutation-{}-{}",
            std::process::id(),
            if grow { "grow" } else { "truncate" }
        ));
        std::fs::write(&path, vec![7_u8; 128 * 1024]).unwrap();
        let mut opened = OpenedUploadSource::open(&path).unwrap();
        let mut reader = opened.file.try_clone().unwrap();
        let mut transferred = 0_u64;
        let mut streamed_hash = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        let count = reader.read(&mut buffer).unwrap();
        transferred += count as u64;
        streamed_hash.update(&buffer[..count]);

        if grow {
            let mut writer = std::fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap();
            writer.write_all(&vec![9_u8; 64 * 1024]).unwrap();
        } else {
            std::fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_len(32 * 1024)
                .unwrap();
        }
        while let Ok(count) = reader.read(&mut buffer) {
            if count == 0 {
                break;
            }
            transferred += count as u64;
            streamed_hash.update(&buffer[..count]);
        }

        // Models the journaled partial allocated before streaming. A failed
        // gate leaves recovery state intact and never enters publication.
        let mut partial_recovery_state = Some(("partial", transferred));
        let mut commit_entered = false;
        let result = opened
            .validate_before_commit(transferred, &format!("{:x}", streamed_hash.finalize()))
            .map(|_| {
                commit_entered = true;
                partial_recovery_state = None;
            });
        assert!(result.is_err());
        assert!(!commit_entered);
        assert!(partial_recovery_state.is_some());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn truncated_upload_source_during_reads_preserves_partial_and_skips_commit() {
        mutation_during_reads_does_not_commit(false);
    }

    #[test]
    fn grown_upload_source_during_reads_preserves_partial_and_skips_commit() {
        mutation_during_reads_does_not_commit(true);
    }

    #[test]
    fn same_length_upload_source_mutation_skips_commit() {
        use std::io::{Read, Seek, SeekFrom, Write};

        let path = std::env::temp_dir().join(format!(
            "tunara-upload-same-length-mutation-{}",
            std::process::id()
        ));
        std::fs::write(&path, vec![1_u8; 128 * 1024]).unwrap();
        let mut opened = OpenedUploadSource::open(&path).unwrap();
        let mut reader = opened.file.try_clone().unwrap();
        let mut streamed_hash = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        let first = reader.read(&mut buffer).unwrap();
        streamed_hash.update(&buffer[..first]);

        let mut writer = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        writer.seek(SeekFrom::Start(0)).unwrap();
        writer.write_all(&vec![2_u8; 64 * 1024]).unwrap();
        let second = reader.read(&mut buffer).unwrap();
        streamed_hash.update(&buffer[..second]);

        let streamed_hash = format!("{:x}", streamed_hash.finalize());
        let mut commit_entered = false;
        let result = opened
            .validate_before_commit((first + second) as u64, &streamed_hash)
            .map(|_| commit_entered = true);
        assert!(result.is_err());
        assert!(!commit_entered);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn permits_enforce_global_and_connection_limits_without_partial_holds() {
        let never = AtomicBool::new(false);
        let a1 = acquire_permit(101, &never).await.unwrap();
        let a2 = acquire_permit(101, &never).await.unwrap();
        let b1 = acquire_permit(102, &never).await.unwrap();
        let b2 = acquire_permit(102, &never).await.unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let waiter_cancelled = Arc::clone(&cancelled);
        let waiter = tokio::spawn(async move { acquire_permit(103, &waiter_cancelled).await });
        cancelled.store(true, Ordering::Release);
        permits().changed.notify_waiters();
        assert!(waiter.await.unwrap().is_err());
        drop((a1, a2, b1, b2));

        let a1 = acquire_permit(104, &never).await.unwrap();
        let a2 = acquire_permit(104, &never).await.unwrap();
        // Connection 104 is full, but it has not consumed the two remaining
        // global slots while waiting: another connection can take both.
        let b1 = acquire_permit(105, &never).await.unwrap();
        let b2 = acquire_permit(105, &never).await.unwrap();
        drop((a1, a2, b1, b2));
    }
}
