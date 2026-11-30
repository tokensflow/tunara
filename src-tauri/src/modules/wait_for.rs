use std::future::Future;

pub(super) async fn wait_for<T, F: Future<Output = ()>>(
    mut notified: impl FnMut() -> F,
    mut check: impl FnMut() -> Option<T>,
) -> T {
    loop {
        // Tokio's notify_waiters reaches futures created before the broadcast,
        // even if they have not been polled yet.
        let notification = notified();
        if let Some(result) = check() {
            return result;
        }
        notification.await;
    }
}

#[cfg(test)]
pub(super) mod model {
    use loom::sync::{Condvar, Mutex};
    use std::future::Future;

    // Model Notify's broadcast generation, not its notify_one permit.
    pub(crate) struct Broadcast {
        generation: Mutex<usize>,
        changed: Condvar,
    }

    impl Broadcast {
        pub(crate) fn new() -> Self {
            Self {
                generation: Mutex::new(0),
                changed: Condvar::new(),
            }
        }

        pub(crate) fn notified(&self) -> impl Future<Output = ()> + '_ {
            let snapshot = *self.generation.lock().unwrap();
            async move {
                let mut current = self.generation.lock().unwrap();
                while *current == snapshot {
                    current = self.changed.wait(current).unwrap();
                }
            }
        }

        pub(crate) fn notify_waiters(&self) {
            *self.generation.lock().unwrap() += 1;
            self.changed.notify_all();
        }
    }
}
