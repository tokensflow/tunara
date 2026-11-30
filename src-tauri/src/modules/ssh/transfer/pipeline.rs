use std::future::Future;
use std::time::Duration;

use futures_util::future::join_all;
use russh_sftp::client::{error::Error, Config, RawSftpSession};
use russh_sftp::extensions::{FSYNC, LIMITS};
use russh_sftp::protocol::{FileAttributes, OpenFlags, StatusCode};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};

use super::super::connection::await_stage;

const CHUNK: u64 = 64 * 1024;
const DEFAULT_PACKET: u64 = 32 * 1024;
const DEFAULT_WINDOW: usize = 64;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(15);

pub(in super::super) struct TransferSftp {
    raw: RawSftpSession,
    window: usize,
    read_size: u64,
    write_size: u64,
    packet_size: u64,
    fsync: bool,
}

impl TransferSftp {
    pub(in super::super) async fn new(
        stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    ) -> Result<Self, String> {
        let raw = RawSftpSession::new_with_config(
            stream,
            Config {
                request_timeout_secs: 30,
                ..Config::default()
            },
        );
        let version = await_stage("initialize SFTP transfer", CONTROL_TIMEOUT, raw.init()).await?;
        let has_extension = |name| version.extensions.get(name).is_some_and(|v| v == "1");
        let (packet, read_size, write_size) = if has_extension(LIMITS) {
            let limits =
                await_stage("get SFTP transfer limits", CONTROL_TIMEOUT, raw.limits()).await?;
            (
                nonzero(limits.max_packet_len, u64::MAX),
                nonzero(limits.max_read_len, DEFAULT_PACKET - 9),
                nonzero(limits.max_write_len, DEFAULT_PACKET),
            )
        } else {
            (DEFAULT_PACKET, DEFAULT_PACKET - 9, DEFAULT_PACKET)
        };
        let configured = std::env::var("TUNARA_SFTP_WINDOW").ok();
        Ok(Self {
            raw,
            window: window_size(configured.as_deref()),
            read_size: CHUNK.min(read_size).min(packet.saturating_sub(9)),
            write_size: CHUNK.min(write_size),
            packet_size: packet,
            fsync: has_extension(FSYNC),
        })
    }

    pub(in super::super) fn supports_fsync(&self) -> bool {
        self.fsync
    }

    pub(in super::super) async fn open(
        &self,
        path: &str,
        flags: OpenFlags,
        attrs: FileAttributes,
    ) -> Result<String, String> {
        Ok(await_stage(
            "open SFTP transfer file",
            CONTROL_TIMEOUT,
            self.raw.open(path, flags, attrs),
        )
        .await?
        .handle)
    }

    pub(in super::super) async fn close(&self, handle: &str) -> Result<(), String> {
        await_stage(
            "close SFTP transfer file",
            CONTROL_TIMEOUT,
            self.raw.close(handle),
        )
        .await?;
        Ok(())
    }

    pub(in super::super) async fn set_metadata(
        &self,
        handle: &str,
        attrs: FileAttributes,
    ) -> Result<(), String> {
        await_stage(
            "set SFTP transfer attributes",
            CONTROL_TIMEOUT,
            self.raw.fsetstat(handle, attrs),
        )
        .await?;
        Ok(())
    }

    pub(in super::super) async fn read_window(
        &self,
        handle: &str,
        offset: u64,
        remaining: u64,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.read_size == 0 {
            return Err("SFTP packet limit is too small for reading".into());
        }
        let requests = (0..self.window as u64)
            .map(|index| index * self.read_size)
            .take_while(|&start| start < remaining)
            .map(|start| {
                read_range(
                    offset + start,
                    self.read_size.min(remaining - start),
                    |at, len| async move {
                        match self.raw.read(handle, at, len).await {
                            Ok(data) => Ok(Some(data.data)),
                            Err(Error::Status(status)) if status.status_code == StatusCode::Eof => {
                                Ok(None)
                            }
                            Err(error) => {
                                Err(format!("read remote transfer chunk failed: {error}"))
                            }
                        }
                    },
                )
            });
        let replies = until_cancelled(join_all(requests), cancelled).await?;
        ordered_reads(replies)
    }

    pub(in super::super) async fn hash_remote(
        &self,
        handle: &str,
        expected: u64,
        cancelled: impl Fn() -> bool,
    ) -> Result<(u64, Sha256), String> {
        let mut hash = Sha256::new();
        let mut offset = 0;
        loop {
            let chunks = self
                .read_window(
                    handle,
                    offset,
                    expected.saturating_sub(offset).saturating_add(1),
                    &cancelled,
                )
                .await?;
            if chunks.is_empty() {
                return Ok((offset, hash));
            }
            for chunk in chunks {
                offset += chunk.len() as u64;
                if offset > expected {
                    return Err("remote verification exceeded expected size".into());
                }
                hash.update(chunk);
            }
        }
    }

    pub(in super::super) async fn write_window(
        &self,
        handle: &str,
        offset: u64,
        source: &mut (impl AsyncRead + Unpin),
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<Vec<u8>>, String> {
        // WRITE framing: length, type, id, handle string, offset, data string.
        let chunk_size = self
            .write_size
            .min(self.packet_size.saturating_sub(25 + handle.len() as u64))
            as usize;
        if chunk_size == 0 {
            return Err("SFTP packet limit is too small for writing".into());
        }
        let mut chunks = Vec::with_capacity(self.window);
        for _ in 0..self.window {
            if cancelled() {
                return Err("upload cancelled".into());
            }
            let mut chunk = vec![0; chunk_size];
            let count = source
                .read(&mut chunk)
                .await
                .map_err(|error| format!("read upload source failed: {error}"))?;
            if count == 0 {
                break;
            }
            chunk.truncate(count);
            chunks.push(chunk);
        }
        if chunks.is_empty() {
            return Ok(chunks);
        }
        if cancelled() {
            return Err("upload cancelled".into());
        }

        let mut position = offset;
        let replies = join_all(chunks.iter().map(|data| {
            let request = self.raw.write(handle, position, data.clone());
            position += data.len() as u64;
            request
        }))
        .await;
        // Settle every WRITE before closing or restoring the previous prefix.
        // Only explicit server replies prove that no later write can land.
        if let Some(error) = replies.iter().find_map(|reply| reply.as_ref().err()) {
            let message = format!("write remote upload chunk failed: {error}");
            if replies
                .iter()
                .filter_map(|reply| reply.as_ref().err())
                .all(|error| matches!(error, Error::Status(_)))
            {
                self.restore_prefix(handle, offset)
                    .await
                    .map_err(|rollback| format!("{message}; {rollback}"))?;
            }
            return Err(message);
        }
        if let Err(error) = self.sync(handle).await {
            self.restore_prefix(handle, offset)
                .await
                .map_err(|rollback| format!("{error}; {rollback}"))?;
            return Err(error);
        }
        Ok(chunks)
    }

    async fn sync(&self, handle: &str) -> Result<(), String> {
        if self.fsync {
            await_stage(
                "sync remote upload",
                CONTROL_TIMEOUT,
                self.raw.fsync(handle),
            )
            .await?;
        }
        Ok(())
    }

    async fn restore_prefix(&self, handle: &str, offset: u64) -> Result<(), String> {
        self.set_metadata(
            handle,
            FileAttributes {
                size: Some(offset),
                ..FileAttributes::empty()
            },
        )
        .await?;
        self.sync(handle).await
    }
}

fn nonzero(value: u64, fallback: u64) -> u64 {
    if value == 0 {
        fallback
    } else {
        value
    }
}

fn window_size(configured: Option<&str>) -> usize {
    configured
        .and_then(|value| value.parse::<usize>().ok())
        .map_or(DEFAULT_WINDOW, |value| value.clamp(16, 64))
}

async fn until_cancelled<T>(
    operation: impl Future<Output = T>,
    cancelled: impl Fn() -> bool,
) -> Result<T, String> {
    if cancelled() {
        return Err("transfer cancelled".into());
    }
    tokio::select! {
        biased;
        _ = async {
            while !cancelled() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        } => Err("transfer cancelled".into()),
        result = operation => Ok(result),
    }
}

async fn read_range<Fut>(
    offset: u64,
    len: u64,
    mut fetch: impl FnMut(u64, u32) -> Fut,
) -> Result<(Vec<u8>, bool), String>
where
    Fut: Future<Output = Result<Option<Vec<u8>>, String>>,
{
    let mut data = Vec::new();
    while (data.len() as u64) < len {
        let requested = (len - data.len() as u64) as u32;
        let Some(part) = fetch(offset + data.len() as u64, requested).await? else {
            return Ok((data, true));
        };
        if part.is_empty() || part.len() > requested as usize {
            return Err("invalid SFTP read response length".into());
        }
        if data.is_empty() {
            data = part;
        } else {
            data.extend(part);
        }
    }
    Ok((data, false))
}

fn ordered_reads(replies: Vec<Result<(Vec<u8>, bool), String>>) -> Result<Vec<Vec<u8>>, String> {
    let mut chunks = Vec::with_capacity(replies.len());
    let mut eof = false;
    for reply in replies {
        let (data, end) = reply?;
        if !data.is_empty() {
            if eof {
                return Err("received SFTP data after end of file".into());
            }
            chunks.push(data);
        }
        eof |= end;
    }
    Ok(chunks)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use russh_sftp::protocol::{Data, Packet, Status, Version};
    use serde::Serialize;
    use tokio::io::{AsyncWriteExt, DuplexStream};

    use super::*;

    async fn receive(peer: &mut DuplexStream) -> Packet {
        tokio::time::timeout(Duration::from_secs(2), async {
            let len = peer.read_u32().await.unwrap();
            let mut data = vec![0; len as usize];
            peer.read_exact(&mut data).await.unwrap();
            Packet::try_from(&mut data.into()).unwrap()
        })
        .await
        .expect("request should already be in flight")
    }

    async fn reply(peer: &mut DuplexStream, kind: u8, payload: &impl Serialize) {
        let data = russh_sftp::ser::to_bytes(payload).unwrap();
        peer.write_u32(data.len() as u32 + 1).await.unwrap();
        peer.write_u8(kind).await.unwrap();
        peer.write_all(&data).await.unwrap();
    }

    async fn status(peer: &mut DuplexStream, id: u32, status_code: StatusCode) {
        reply(
            peer,
            101,
            &Status {
                id,
                status_code,
                error_message: status_code.to_string(),
                language_tag: String::new(),
            },
        )
        .await;
    }

    async fn pair() -> (TransferSftp, DuplexStream) {
        let (stream, mut peer) = tokio::io::duplex(4096);
        let (client, ()) = tokio::join!(TransferSftp::new(stream), async {
            assert!(matches!(receive(&mut peer).await, Packet::Init(_)));
            let mut version = Version::new();
            version.extensions.insert(FSYNC.into(), "1".into());
            reply(&mut peer, 2, &version).await;
        });
        let mut client = client.unwrap();
        client.window = 16;
        client.read_size = 4;
        client.write_size = 4;
        (client, peer)
    }

    #[test]
    fn production_window_is_bounded() {
        assert_eq!(window_size(None), 64);
        assert_eq!(window_size(Some("invalid")), 64);
        assert_eq!(window_size(Some("0")), 16);
        assert_eq!(window_size(Some("32")), 32);
        assert_eq!(window_size(Some("512")), 64);
    }

    #[tokio::test]
    async fn reads_order_out_of_order_replies_at_resume_offset_and_fill_short_reads() {
        let (client, mut peer) = pair().await;
        let (result, ()) = tokio::join!(client.read_window("file", 17, 64, || false), async {
            let mut requests = Vec::new();
            for i in 0..16 {
                let Packet::Read(read) = receive(&mut peer).await else {
                    panic!("expected READ")
                };
                assert_eq!(read.offset, 17 + i * 4);
                assert_eq!(read.len, 4);
                requests.push(read);
            }
            for request in requests.into_iter().rev() {
                let count = if request.offset == 17 { 2 } else { 4 };
                reply(
                    &mut peer,
                    103,
                    &Data {
                        id: request.id,
                        data: vec![request.offset as u8; count],
                    },
                )
                .await;
            }
            let Packet::Read(tail) = receive(&mut peer).await else {
                panic!("expected tail READ")
            };
            assert_eq!((tail.offset, tail.len), (19, 2));
            reply(
                &mut peer,
                103,
                &Data {
                    id: tail.id,
                    data: vec![17; 2],
                },
            )
            .await;
        });
        let expected: Vec<_> = (0..16).map(|i| vec![17 + i * 4; 4]).collect();
        assert_eq!(result.unwrap(), expected);
    }

    #[tokio::test]
    async fn read_cancels_with_requests_in_flight() {
        let (client, mut peer) = pair().await;
        let cancelled = AtomicBool::new(false);
        let (result, ()) = tokio::join!(
            client.read_window("file", 0, 64, || cancelled.load(Ordering::Acquire)),
            async {
                for _ in 0..16 {
                    assert!(matches!(receive(&mut peer).await, Packet::Read(_)));
                }
                cancelled.store(true, Ordering::Release);
            },
        );
        assert_eq!(result.unwrap_err(), "transfer cancelled");
    }

    async fn take_writes(peer: &mut DuplexStream, offset: u64) -> Vec<u32> {
        let mut ids = Vec::new();
        for i in 0..16 {
            let Packet::Write(write) = receive(peer).await else {
                panic!("expected WRITE")
            };
            assert_eq!(write.offset, offset + i * 4);
            assert_eq!(write.data, vec![i as u8; 4]);
            ids.push(write.id);
        }
        ids
    }

    async fn ack_sync(peer: &mut DuplexStream) {
        let Packet::Extended(sync) = receive(peer).await else {
            panic!("expected FSYNC")
        };
        assert_eq!(sync.request, FSYNC);
        status(peer, sync.id, StatusCode::Ok).await;
    }

    #[tokio::test]
    async fn write_cancel_drains_and_syncs_only_the_in_flight_window() {
        let (client, mut peer) = pair().await;
        let data: Vec<_> = (0..16).flat_map(|i| [i; 4]).cycle().take(128).collect();
        let mut source = data.as_slice();
        let cancelled = AtomicBool::new(false);
        let is_cancelled = || cancelled.load(Ordering::Acquire);
        let (result, ()) = tokio::join!(
            client.write_window("file", 17, &mut source, is_cancelled),
            async {
                let ids = take_writes(&mut peer, 17).await;
                cancelled.store(true, Ordering::Release);
                for id in ids.into_iter().rev() {
                    status(&mut peer, id, StatusCode::Ok).await;
                }
                ack_sync(&mut peer).await;
            },
        );
        assert_eq!(result.unwrap().concat(), data[..64]);
        assert_eq!(
            client
                .write_window("file", 81, &mut source, is_cancelled)
                .await
                .unwrap_err(),
            "upload cancelled"
        );
        assert_eq!(source, &data[64..]);
    }

    #[tokio::test]
    async fn write_error_restores_checkpoint_before_resuming() {
        let (client, mut peer) = pair().await;
        let data: Vec<_> = (0..16).flat_map(|i| [i; 4]).collect();
        let mut source = data.as_slice();
        let (result, ()) = tokio::join!(
            client.write_window("file", 17, &mut source, || false),
            async {
                let ids = take_writes(&mut peer, 17).await;
                for (i, id) in ids.into_iter().enumerate().rev() {
                    let code = if i == 6 {
                        StatusCode::Failure
                    } else {
                        StatusCode::Ok
                    };
                    status(&mut peer, id, code).await;
                }
                let Packet::FSetStat(restore) = receive(&mut peer).await else {
                    panic!("expected prefix rollback")
                };
                assert_eq!(restore.attrs.size, Some(17));
                status(&mut peer, restore.id, StatusCode::Ok).await;
                ack_sync(&mut peer).await;
            },
        );
        assert!(result
            .unwrap_err()
            .contains("write remote upload chunk failed:"));
        let mut source = data.as_slice();
        let (resumed, ()) = tokio::join!(
            client.write_window("file", 17, &mut source, || false),
            async {
                for id in take_writes(&mut peer, 17).await {
                    status(&mut peer, id, StatusCode::Ok).await;
                }
                ack_sync(&mut peer).await;
            },
        );
        assert_eq!(resumed.unwrap().concat(), data);
    }
}
