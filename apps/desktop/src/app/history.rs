//! Scheduling rules for the single history reader and its thumbnail workers.
//! No browser, IPC or timer dependency, so these run under plain rustc --test.
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet, VecDeque},
    future::{Future, poll_fn},
    hash::Hash,
    pin::pin,
    task::{Poll, Waker},
};

/// An event during a request must also wake the *next* wait. Only the reader
/// clears the flag, immediately before starting a fresh snapshot.
#[derive(Default)]
pub struct Refresh {
    pending: Cell<bool>,
    waiter: RefCell<Option<Waker>>,
}

impl Refresh {
    pub fn request(&self) {
        self.pending.set(true);
        let waiter = self.waiter.take();
        if let Some(waiter) = waiter {
            waiter.wake();
        }
    }

    pub fn begin(&self) -> bool {
        self.pending.replace(false)
    }

    pub async fn wait(&self, fallback: impl Future<Output = ()>) {
        let mut fallback = pin!(fallback);
        poll_fn(|cx| {
            if self.pending.get() || fallback.as_mut().poll(cx).is_ready() {
                self.waiter.take();
                Poll::Ready(())
            } else {
                self.waiter.replace(Some(cx.waker().clone()));
                Poll::Pending
            }
        })
        .await;
    }
}

/// A version sampled before a successful read is a safe lower bound. A write
/// racing that read causes one extra refresh. Never remember failed reads.
#[derive(Default)]
pub struct IdlePage {
    revision: Option<(i64, i64)>,
    skipped: u8,
}

impl IdlePage {
    pub fn can_reuse(&mut self, revision: Option<(i64, i64)>) -> bool {
        // Reconcile periodically even in a quiet database for expiring icons,
        // thumbnail retries, and writes such as backup restore.
        if revision.is_some() && revision == self.revision && self.skipped < 19 {
            self.skipped += 1;
            true
        } else {
            *self = Self::default();
            false
        }
    }

    pub fn loaded(&mut self, revision: Option<(i64, i64)>) {
        self.revision = revision;
        self.skipped = 0;
    }
}

type ContentHash = [u8; 32];
const MAX_THUMBNAILS: usize = 4;
const RETRY_MS: f64 = 60_000.0;

/// Keep only the latest page's queued work. Workers already inside a native
/// call retain their slots until they finish, even across rapid searches.
pub struct Thumbnails<K> {
    queue: VecDeque<(K, ContentHash)>,
    running: HashSet<K>,
    attempts: HashMap<K, (ContentHash, f64)>,
}

impl<K> Default for Thumbnails<K> {
    fn default() -> Self {
        Self {
            queue: VecDeque::new(),
            running: HashSet::new(),
            attempts: HashMap::new(),
        }
    }
}

impl<K: Copy + Hash + Eq> Thumbnails<K> {
    pub fn reconcile(&mut self, media: &[(K, ContentHash)], now: f64, cached: impl Fn(K) -> bool) {
        let current: HashMap<_, _> = media.iter().copied().collect();
        self.attempts
            .retain(|id, (hash, _)| current.get(id) == Some(hash));
        self.queue.clear();
        for &(id, hash) in media {
            if !self.attempts.get(&id).is_some_and(|(_, at)| {
                self.running.contains(&id) || cached(id) || (0.0..RETRY_MS).contains(&(now - at))
            }) {
                self.queue.push_back((id, hash));
            }
        }
    }

    pub fn accepts(&self, id: K) -> bool {
        self.attempts.contains_key(&id)
    }

    pub fn start(&mut self, now: f64) -> Option<(K, ContentHash)> {
        if self.running.len() >= MAX_THUMBNAILS {
            return None;
        }
        // A newer hash may be waiting behind a decode of the same ID.
        // Other cards can run now, then finish() frees the ID for its successor.
        let available = self
            .queue
            .iter()
            .position(|(id, _)| !self.running.contains(id))?;
        let (id, hash) = self.queue.remove(available)?;
        self.running.insert(id);
        self.attempts.insert(id, (hash, now));
        Some((id, hash))
    }

    pub fn finish(&mut self, id: K, discarded: bool) {
        self.running.remove(&id);
        if discarded {
            self.attempts.remove(&id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::{pending, ready},
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        task::{Context, Wake},
    };

    #[derive(Default)]
    struct Counter(AtomicUsize);
    impl Wake for Counter {
        fn wake(self: Arc<Self>) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[test]
    fn events_coalesce_before_and_during_sleep_without_losing_requests() {
        let refresh = Refresh::default();
        let counter = Arc::new(Counter::default());
        let waker = Waker::from(counter.clone());
        let mut cx = Context::from_waker(&waker);
        assert!(!refresh.begin());
        refresh.request();
        assert!(pin!(refresh.wait(pending())).poll(&mut cx).is_ready());
        assert!(refresh.begin());
        let mut sleep = pin!(refresh.wait(pending()));
        assert!(sleep.as_mut().poll(&mut cx).is_pending());
        refresh.request();
        refresh.request();
        assert_eq!(counter.0.load(Ordering::Relaxed), 1);
        assert!(sleep.poll(&mut cx).is_ready());
        refresh.begin();
        assert!(pin!(refresh.wait(ready(()))).poll(&mut cx).is_ready());
    }

    #[test]
    fn only_reuses_a_verified_idle_page_until_a_write_or_deadline() {
        let mut page = IdlePage::default();
        let before = Some((2, 3));
        assert!(!page.can_reuse(None));
        assert!(!page.can_reuse(before));
        page.loaded(before);
        for _ in 0..19 {
            assert!(page.can_reuse(before));
        }
        assert!(!page.can_reuse(before));
        // If a read fails or is discarded it must be retried.
        assert!(!page.can_reuse(before));
        for changed in [Some((3, 3)), Some((2, 4)), None] {
            page.loaded(before);
            assert!(!page.can_reuse(changed));
            assert!(!page.can_reuse(before));
        }
    }

    #[test]
    fn thumbnail_work_is_bounded_and_superseded_by_new_page() {
        let mut work = Thumbnails::default();
        let page = (0..200).map(|n| (n, [n; 32])).collect::<Vec<_>>();
        work.reconcile(&page, 0.0, |_| false);
        for &job in page.iter().take(MAX_THUMBNAILS) {
            assert_eq!(work.start(0.0), Some(job));
        }
        assert_eq!(work.start(0.0), None);
        work.reconcile(&[(250, [99; 32])], 1.0, |_| false);
        assert_eq!(work.start(1.0), None);
        work.finish(0, true);
        assert_eq!(work.start(1.0), Some((250, [99; 32])));
        work.finish(1, true);
        assert_eq!(work.start(1.0), None);
        assert!(!work.accepts(0));
    }

    #[test]
    fn superseded_thumbnail_runs_as_soon_as_its_old_decode_finishes() {
        let mut work = Thumbnails::default();
        work.reconcile(&[(1, [1; 32])], 0.0, |_| false);
        assert_eq!(work.start(0.0), Some((1, [1; 32])));
        work.reconcile(&[(1, [2; 32]), (2, [3; 32])], 1.0, |_| false);
        assert_eq!(work.start(1.0), Some((2, [3; 32])));
        assert_eq!(work.start(1.0), None);
        work.finish(1, true);
        assert_eq!(work.start(2.0), Some((1, [2; 32])));
        work.finish(1, true);
        work.reconcile(&[(1, [2; 32])], 3.0, |_| false);
        assert_eq!(work.start(3.0), Some((1, [2; 32])));
    }

    #[test]
    fn only_failed_assets_retry_and_new_content_invalidates_a_cached_id() {
        let mut work = Thumbnails::default();
        let page = [(1, [1; 32]), (2, [2; 32])];
        work.reconcile(&page, 0.0, |_| false);
        for job in page {
            assert_eq!(work.start(0.0), Some(job));
            work.finish(job.0, false);
        }
        work.reconcile(&page, 59_999.0, |id| id == 1);
        assert_eq!(work.start(59_999.0), None);
        work.reconcile(&page, 60_000.0, |id| id == 1);
        assert_eq!(work.start(60_000.0), Some(page[1]));
        work.reconcile(&[(1, [3; 32])], 60_001.0, |_| true);
        assert!(!work.accepts(1));
        assert_eq!(work.start(60_001.0), Some((1, [3; 32])));
    }
}
