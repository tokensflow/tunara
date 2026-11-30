//! Cross-transport terminal output flow control.
//!
//! Tauri channels are non-blocking, so a fast PTY/SSH producer can otherwise
//! enqueue hundreds of MiB before xterm has parsed the first frames. This
//! window is replenished only after xterm's write callback acknowledges bytes.

use std::sync::Arc;

use parking_lot::{Condvar, Mutex};
use tokio::sync::Notify;

use super::super::wait_for::wait_for;

pub(super) const OUTPUT_WINDOW_BYTES: usize = 2 * 1024 * 1024;

struct OutputFlowState {
    available: usize,
    closed: bool,
}

impl OutputFlowState {
    fn try_reserve(&mut self, bytes: usize) -> Option<bool> {
        if self.closed {
            Some(false)
        } else if self.available >= bytes {
            self.available -= bytes;
            Some(true)
        } else {
            None
        }
    }

    fn acknowledge(&mut self, bytes: usize) -> bool {
        if self.closed || bytes == 0 {
            return false;
        }
        self.available = self
            .available
            .saturating_add(bytes)
            .min(OUTPUT_WINDOW_BYTES);
        true
    }
}

pub(crate) struct OutputFlow {
    state: Mutex<OutputFlowState>,
    blocking_ready: Condvar,
    async_ready: Notify,
}

impl OutputFlow {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(OutputFlowState {
                available: OUTPUT_WINDOW_BYTES,
                closed: false,
            }),
            blocking_ready: Condvar::new(),
            async_ready: Notify::new(),
        })
    }

    pub(crate) fn reserve_blocking(&self, bytes: usize) -> bool {
        if bytes > OUTPUT_WINDOW_BYTES {
            return false;
        }
        let mut state = self.state.lock();
        loop {
            if let Some(result) = state.try_reserve(bytes) {
                return result;
            }
            self.blocking_ready.wait(&mut state);
        }
    }

    pub(crate) async fn reserve(&self, bytes: usize) -> bool {
        if bytes > OUTPUT_WINDOW_BYTES {
            return false;
        }
        wait_for(
            || self.async_ready.notified(),
            || self.state.lock().try_reserve(bytes),
        )
        .await
    }

    pub(crate) fn acknowledge(&self, bytes: usize) {
        if bytes == 0 {
            return;
        }
        if !self.state.lock().acknowledge(bytes) {
            return;
        }
        self.blocking_ready.notify_all();
        self.async_ready.notify_waiters();
    }

    pub(crate) fn close(&self) {
        {
            let mut state = self.state.lock();
            state.closed = true;
        }
        self.blocking_ready.notify_all();
        self.async_ready.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn blocking_producer_waits_until_the_frontend_acknowledges_bytes() {
        let flow = OutputFlow::new();
        assert!(flow.reserve_blocking(OUTPUT_WINDOW_BYTES));
        let waiting = flow.clone();
        let (tx, rx) = mpsc::channel();
        let thread = thread::spawn(move || {
            tx.send(waiting.reserve_blocking(1)).expect("send result");
        });
        assert!(rx.recv_timeout(Duration::from_millis(30)).is_err());
        flow.acknowledge(1);
        assert!(rx
            .recv_timeout(Duration::from_secs(1))
            .expect("producer resumes"));
        thread.join().expect("producer thread");
    }

    #[tokio::test]
    async fn close_releases_an_async_producer_waiting_for_credit() {
        let flow = OutputFlow::new();
        assert!(flow.reserve(OUTPUT_WINDOW_BYTES).await);
        let waiting = flow.clone();
        let waiter = tokio::spawn(async move { waiting.reserve(1).await });
        tokio::task::yield_now().await;
        flow.close();
        assert!(!waiter.await.expect("waiter task"));
    }

    #[test]
    fn duplicate_acknowledgements_never_expand_the_window() {
        let flow = OutputFlow::new();
        flow.acknowledge(OUTPUT_WINDOW_BYTES);
        assert!(flow.reserve_blocking(OUTPUT_WINDOW_BYTES));
        let waiting = flow.clone();
        let (tx, rx) = mpsc::channel();
        let thread = thread::spawn(move || {
            tx.send(waiting.reserve_blocking(1)).ok();
        });
        assert!(rx.recv_timeout(Duration::from_millis(30)).is_err());
        flow.close();
        thread.join().expect("producer thread");
    }

    #[test]
    fn loom_window_stays_bounded_and_acknowledge_or_close_wakes_producer() {
        use crate::modules::wait_for::model::Broadcast;
        use loom::sync::{Arc, Mutex};

        for close in [false, true] {
            loom::model(move || {
                let mut state = OutputFlowState {
                    available: OUTPUT_WINDOW_BYTES,
                    closed: false,
                };
                assert_eq!(state.try_reserve(OUTPUT_WINDOW_BYTES), Some(true));
                assert_eq!(state.available, 0);
                let flow = Arc::new((Mutex::new(state), Broadcast::new()));
                let waiting = flow.clone();
                let waiter = loom::thread::spawn(move || {
                    loom::future::block_on(wait_for(
                        || waiting.1.notified(),
                        || waiting.0.lock().unwrap().try_reserve(1),
                    ))
                });

                {
                    let mut state = flow.0.lock().unwrap();
                    if close {
                        state.closed = true;
                    } else {
                        assert!(state.acknowledge(usize::MAX));
                    }
                    assert!(state.available <= OUTPUT_WINDOW_BYTES);
                }
                flow.1.notify_waiters();

                assert_eq!(waiter.join().unwrap(), !close);
                let state = flow.0.lock().unwrap();
                assert_eq!(
                    state.available,
                    if close { 0 } else { OUTPUT_WINDOW_BYTES - 1 }
                );
            });
        }
    }
}
