use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use notify::event::{EventKind, ModifyKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::paths::children;

enum Message {
    Changed,
    /// Also watches these directories, instead of the ones of the last time.
    Follow(Vec<PathBuf>),
    Stop,
}

/// Watches until it is dropped.
pub struct Watch(Sender<Message>);

impl Watch {
    pub fn follow(&self, paths: impl IntoIterator<Item = PathBuf>) {
        self.send(Message::Follow(paths.into_iter().collect()));
    }

    fn send(&self, message: Message) {
        // Nobody listens when it stopped.
        let _ = self.0.send(message);
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.send(Message::Stop);
    }
}

/// One save touches several files.
const QUIET: Duration = Duration::from_millis(40);

/// Calls `on_change` after a change in a components directory. It watches each directory and
/// not its files: a file is saved by putting another one in its place.
pub fn watch_components(directory: &Path, on_change: impl Fn() + Send + 'static) -> notify::Result<Watch> {
    let (sender, receiver) = channel();
    let events = sender.clone();
    let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.is_ok_and(|event| is_change(&event)) {
            let _ = events.send(Message::Changed);
        }
    })?;
    let mut watched = Watched { directory: directory.into(), watcher, paths: HashSet::new(), others: Vec::new() };
    watched.refresh();
    std::thread::spawn(move || watched.run(&receiver, on_change));
    Ok(Watch(sender))
}

/// Not when somebody only reads a file, or writes the one that will take its place.
fn is_change(event: &Event) -> bool {
    !matches!(event.kind, EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)))
        && !event.paths.iter().all(|path| path.extension().is_some_and(|end| end == "tmp"))
}

struct Watched {
    directory: PathBuf,
    watcher: RecommendedWatcher,
    paths: HashSet<PathBuf>,
    others: Vec<PathBuf>,
}

impl Watched {
    fn run(mut self, messages: &Receiver<Message>, on_change: impl Fn()) {
        let mut is_pending = false;
        loop {
            let message = if is_pending { messages.recv_timeout(QUIET).ok() } else { Some(messages.recv().unwrap_or(Message::Stop)) };
            match message {
                Some(Message::Changed) => is_pending = true,
                Some(Message::Follow(paths)) => {
                    self.others = paths;
                    self.refresh();
                }
                Some(Message::Stop) => return,
                None => {
                    is_pending = false;
                    self.refresh();
                    on_change();
                }
            }
        }
    }

    fn refresh(&mut self) {
        // The whole directory was deleted or moved.
        let Ok(inside) = children(&self.directory) else { return };
        let inside = inside.into_iter().filter(|child| child.is_directory).map(|child| child.path);
        let wanted: HashSet<PathBuf> = inside.chain([self.directory.clone()]).chain(self.others.iter().cloned()).collect();
        for path in self.paths.difference(&wanted) {
            // It is gone if the directory is.
            let _ = self.watcher.unwatch(path);
        }
        // One that cannot be watched now, because it was deleted in between, is tried again later.
        self.paths = wanted.into_iter().filter(|path| self.watcher.watch(path, RecursiveMode::NonRecursive).is_ok()).collect();
    }
}
