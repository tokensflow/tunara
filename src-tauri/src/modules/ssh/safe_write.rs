use sha2::{Digest, Sha256};
use std::fmt;
use tokio::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) enum RemoteFileKind {
    Regular,
    Symlink,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RemoteFile {
    pub bytes: Vec<u8>,
    pub mode: u32,
    pub kind: RemoteFileKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct IoError(pub String);

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) enum ReplaceError {
    NotSent(String),
    Unsupported(String),
    StatusLost(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TransactionStage {
    InitialRead,
    Create,
    Write,
    Flush,
    SetMode,
    Sync,
    Close,
    AcquireReplaceLock,
    PreReplaceRead,
    Replace,
    Verify,
    ReleaseReplaceLock,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TransactionError {
    pub stage: TransactionStage,
    pub source: String,
    pub cleanup_pending: bool,
}

impl fmt::Display for TransactionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{:?}: {}", self.stage, self.source)?;
        if self.cleanup_pending {
            write!(formatter, " (temporary cleanup pending)")?;
        }
        Ok(())
    }
}

impl std::error::Error for TransactionError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum TransactionOutcome {
    Saved {
        fingerprint: String,
        size: u64,
    },
    Conflict {
        current_fingerprint: String,
        cleanup_pending: bool,
    },
    OutcomeUnknown {
        attempted_fingerprint: String,
        expected_mode: u32,
        replace_lock_owner: String,
        cleanup_pending: bool,
    },
}

pub(crate) struct WriteRequest<'a> {
    pub target: &'a str,
    pub temporary: &'a str,
    pub content: &'a [u8],
    pub expected_fingerprint: &'a str,
}

pub(super) struct Snapshot<R> {
    pub revision: R,
    pub mode: u32,
}

pub(super) enum Publication<T> {
    Consumed(T),
    Retained(T),
}

pub(super) enum Prepare<'a> {
    SetMode(u32),
    Write(&'a [u8]),
    Flush,
    Sync,
    Finish,
}

impl Prepare<'_> {
    fn stage(&self) -> TransactionStage {
        match self {
            Self::SetMode(_) => TransactionStage::SetMode,
            Self::Write(_) => TransactionStage::Write,
            Self::Flush => TransactionStage::Flush,
            Self::Sync => TransactionStage::Sync,
            Self::Finish => TransactionStage::Close,
        }
    }
}

pub(super) trait SafeWriteIo {
    type Revision: PartialEq;
    type Temp;
    type Outcome;
    type Error;
    const SET_MODE_BEFORE_WRITE: bool;

    async fn inspect(
        &self,
        stage: TransactionStage,
    ) -> Result<Snapshot<Self::Revision>, Self::Error>;
    fn conflict(&self, current: Self::Revision) -> Result<Self::Outcome, Self::Error>;
    async fn create(&self, mode: u32) -> Result<Self::Temp, Self::Error>;
    async fn prepare(
        &self,
        temporary: &mut Self::Temp,
        operation: Prepare<'_>,
    ) -> Result<(), Self::Error>;
    async fn lock(&self) -> Result<(), Self::Error> {
        Ok(())
    }
    async fn publish(
        &self,
        temporary: &mut Self::Temp,
        original: Snapshot<Self::Revision>,
    ) -> Publication<Result<Self::Outcome, Self::Error>>;
    async fn cleanup(
        &self,
        temporary: &mut Self::Temp,
        result: &mut Result<Self::Outcome, Self::Error>,
    );
    async fn unlock(
        &self,
        _mode: u32,
        result: Result<Self::Outcome, Self::Error>,
    ) -> Result<Self::Outcome, Self::Error> {
        result
    }
}

pub(super) async fn safe_write<IO: SafeWriteIo>(
    io: &IO,
    matches_expected: impl Fn(&IO::Revision) -> bool,
    bytes: &[u8],
) -> Result<IO::Outcome, IO::Error> {
    let original = io.inspect(TransactionStage::InitialRead).await?;
    if !matches_expected(&original.revision) {
        return io.conflict(original.revision);
    }
    let mode = original.mode;
    let mut temporary = io.create(mode).await?;
    if let Err(error) = async {
        if IO::SET_MODE_BEFORE_WRITE {
            io.prepare(&mut temporary, Prepare::SetMode(mode)).await?;
        }
        io.prepare(&mut temporary, Prepare::Write(bytes)).await?;
        io.prepare(&mut temporary, Prepare::Flush).await?;
        if !IO::SET_MODE_BEFORE_WRITE {
            io.prepare(&mut temporary, Prepare::SetMode(mode)).await?;
        }
        io.prepare(&mut temporary, Prepare::Sync).await?;
        io.prepare(&mut temporary, Prepare::Finish).await?;
        io.lock().await
    }
    .await
    {
        let mut result = Err(error);
        io.cleanup(&mut temporary, &mut result).await;
        return result;
    }
    let mut result = match io.inspect(TransactionStage::PreReplaceRead).await {
        Ok(current) if current.revision == original.revision => {
            match io.publish(&mut temporary, original).await {
                Publication::Consumed(result) => return io.unlock(mode, result).await,
                Publication::Retained(result) => result,
            }
        }
        Ok(current) => io.conflict(current.revision),
        Err(error) => Err(error),
    };
    io.cleanup(&mut temporary, &mut result).await;
    io.unlock(mode, result).await
}

pub(crate) trait RemoteWriteIo: Sync {
    type Temp: Send;

    async fn read_regular(&self, path: &str) -> Result<RemoteFile, IoError>;
    async fn create_exclusive(&self, path: &str, mode: u32) -> Result<Self::Temp, IoError>;
    async fn write_all(&self, temporary: &mut Self::Temp, bytes: &[u8]) -> Result<(), IoError>;
    async fn flush(&self, temporary: &mut Self::Temp) -> Result<(), IoError>;
    async fn set_mode(&self, temporary: &mut Self::Temp, mode: u32) -> Result<(), IoError>;
    async fn sync(&self, temporary: &mut Self::Temp) -> Result<(), IoError>;
    async fn close(&self, temporary: Self::Temp) -> Result<(), IoError>;
    async fn acquire_replace_lock(&self, target: &str, owner: &str) -> Result<(), IoError>;
    async fn release_replace_lock(&self, target: &str, owner: &str) -> Result<(), IoError>;
    async fn atomic_replace(&self, temporary: &str, target: &str) -> Result<(), ReplaceError>;
    async fn remove_temp(&self, path: &str) -> Result<(), IoError>;
}

pub(crate) fn fingerprint(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn temporary_nonce() -> Result<[u8; 16], getrandom::Error> {
    let mut random = [0; 16];
    getrandom::fill(&mut random)?;
    Ok(random)
}

pub(super) async fn allocate_temporary<T, E, F: std::future::Future<Output = Result<T, E>>>(
    attempts: u32,
    mut try_once: impl FnMut(u32) -> F,
    collision: impl Fn(&E) -> bool,
    exhausted: impl FnOnce() -> E,
) -> Result<T, E> {
    for attempt in 0..attempts {
        match try_once(attempt).await {
            Err(error) if collision(&error) => continue,
            result => return result,
        }
    }
    Err(exhausted())
}

fn regular(file: RemoteFile) -> Result<RemoteFile, IoError> {
    if file.kind != RemoteFileKind::Regular {
        return Err(IoError("editable path must be a regular file".into()));
    }
    Ok(file)
}

fn error(stage: TransactionStage, source: IoError) -> TransactionError {
    TransactionError {
        stage,
        source: source.0,
        cleanup_pending: false,
    }
}

type RemoteResult = Result<TransactionOutcome, TransactionError>;

pub(super) async fn allocate_remote_temporary<T, F>(
    target: &str,
    exhausted: &'static str,
    try_once: impl Fn(String) -> F,
) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, (String, bool)>>,
{
    allocate_temporary(
        16,
        |attempt| {
            let try_once = &try_once;
            async move {
                let candidate = super::sftp::remote_sibling_temp_path(target, attempt)
                    .map_err(|message| (message, false))?;
                try_once(candidate).await
            }
        },
        |(_, collision)| *collision,
        || (exhausted.into(), false),
    )
    .await
    .map_err(|(message, _)| message)
}

pub(super) fn remote_creation_collision(message: &str) -> bool {
    message.to_ascii_lowercase().contains("exist")
}

pub(super) async fn write_remote_text<IO: RemoteWriteIo>(
    io: &IO,
    path_lock: &Mutex<()>,
    target: &str,
    expected_fingerprint: &str,
    content: &[u8],
) -> Result<TransactionOutcome, String> {
    allocate_remote_temporary(
        target,
        "could not allocate remote temporary file after 16 attempts",
        |temporary| async move {
            write_text_transaction(
                io,
                path_lock,
                WriteRequest {
                    target,
                    temporary: &temporary,
                    content,
                    expected_fingerprint,
                },
            )
            .await
            .map_err(|error| {
                let collision = error.stage == TransactionStage::Create
                    && remote_creation_collision(&error.source);
                (error.to_string(), collision)
            })
        },
    )
    .await
}

pub(crate) async fn write_text_transaction<IO: RemoteWriteIo>(
    io: &IO,
    path_lock: &Mutex<()>,
    request: WriteRequest<'_>,
) -> RemoteResult {
    let _guard = path_lock.lock().await;
    let owner = fingerprint(request.temporary.as_bytes());
    let writer = RemoteWrite { io, request, owner };
    safe_write(
        &writer,
        |revision| revision == writer.request.expected_fingerprint,
        writer.request.content,
    )
    .await
}

struct RemoteWrite<'a, IO> {
    io: &'a IO,
    request: WriteRequest<'a>,
    owner: String,
}

impl<IO: RemoteWriteIo> RemoteWrite<'_, IO> {
    fn unknown(&self, mode: u32, cleanup_pending: bool) -> TransactionOutcome {
        TransactionOutcome::OutcomeUnknown {
            attempted_fingerprint: fingerprint(self.request.content),
            expected_mode: mode,
            replace_lock_owner: self.owner.clone(),
            cleanup_pending,
        }
    }
}

fn mark_cleanup_pending(result: &mut RemoteResult) {
    match result {
        Ok(
            TransactionOutcome::Conflict {
                cleanup_pending, ..
            }
            | TransactionOutcome::OutcomeUnknown {
                cleanup_pending, ..
            },
        ) => *cleanup_pending = true,
        Err(error) => error.cleanup_pending = true,
        Ok(TransactionOutcome::Saved { .. }) => {}
    }
}

impl<IO: RemoteWriteIo> SafeWriteIo for RemoteWrite<'_, IO> {
    type Revision = String;
    type Temp = Option<IO::Temp>;
    type Outcome = TransactionOutcome;
    type Error = TransactionError;
    const SET_MODE_BEFORE_WRITE: bool = false;

    async fn inspect(&self, stage: TransactionStage) -> Result<Snapshot<String>, TransactionError> {
        let file = self
            .io
            .read_regular(self.request.target)
            .await
            .and_then(regular)
            .map_err(|source| error(stage, source))?;
        Ok(Snapshot {
            revision: fingerprint(&file.bytes),
            mode: file.mode,
        })
    }

    fn conflict(&self, current_fingerprint: String) -> RemoteResult {
        Ok(TransactionOutcome::Conflict {
            current_fingerprint,
            cleanup_pending: false,
        })
    }

    async fn create(&self, mode: u32) -> Result<Self::Temp, TransactionError> {
        self.io
            .create_exclusive(self.request.temporary, mode)
            .await
            .map(Some)
            .map_err(|source| error(TransactionStage::Create, source))
    }

    async fn prepare(
        &self,
        temporary: &mut Self::Temp,
        operation: Prepare<'_>,
    ) -> Result<(), TransactionError> {
        let stage = operation.stage();
        let file = temporary.as_mut().expect("staging file");
        match operation {
            Prepare::Write(bytes) => self.io.write_all(file, bytes).await,
            Prepare::Flush => self.io.flush(file).await,
            Prepare::SetMode(mode) => self.io.set_mode(file, mode).await,
            Prepare::Sync => self.io.sync(file).await,
            Prepare::Finish => self.io.close(temporary.take().expect("staging file")).await,
        }
        .map_err(|source| error(stage, source))
    }

    async fn lock(&self) -> Result<(), TransactionError> {
        self.io
            .acquire_replace_lock(self.request.target, &self.owner)
            .await
            .map_err(|source| error(TransactionStage::AcquireReplaceLock, source))
    }

    async fn publish(
        &self,
        _: &mut Self::Temp,
        original: Snapshot<String>,
    ) -> Publication<RemoteResult> {
        let stage = match self
            .io
            .atomic_replace(self.request.temporary, self.request.target)
            .await
        {
            Ok(()) => TransactionStage::Verify,
            Err(ReplaceError::StatusLost(_)) => TransactionStage::Replace,
            Err(ReplaceError::NotSent(source) | ReplaceError::Unsupported(source)) => {
                return Publication::Retained(Err(error(
                    TransactionStage::Replace,
                    IoError(source),
                )));
            }
        };
        match self
            .io
            .read_regular(self.request.target)
            .await
            .and_then(regular)
        {
            Ok(file) if file.bytes == self.request.content && file.mode == original.mode => {
                Publication::Consumed(Ok(TransactionOutcome::Saved {
                    fingerprint: fingerprint(self.request.content),
                    size: file.bytes.len() as u64,
                }))
            }
            Ok(file) => {
                let current = fingerprint(&file.bytes);
                Publication::Retained(if current == original.revision {
                    Err(error(
                        stage,
                        IoError("atomic replace did not take effect".into()),
                    ))
                } else {
                    self.conflict(current)
                })
            }
            Err(_) => Publication::Retained(Ok(self.unknown(original.mode, false))),
        }
    }

    async fn cleanup(&self, temporary: &mut Self::Temp, result: &mut RemoteResult) {
        drop(temporary.take());
        if self.io.remove_temp(self.request.temporary).await.is_err() {
            mark_cleanup_pending(result);
        }
    }

    async fn unlock(&self, mode: u32, mut result: RemoteResult) -> RemoteResult {
        if let Err(release_error) = self
            .io
            .release_replace_lock(self.request.target, &self.owner)
            .await
        {
            match &mut result {
                Ok(TransactionOutcome::Saved { .. }) => result = Ok(self.unknown(mode, true)),
                Err(error) => {
                    error.stage = TransactionStage::ReleaseReplaceLock;
                    error.source = format!(
                        "{}; release replace lock: {}",
                        error.source, release_error.0
                    );
                }
                _ => {}
            }
            mark_cleanup_pending(&mut result);
        }
        result
    }
}

#[cfg(test)]
mod tests;
