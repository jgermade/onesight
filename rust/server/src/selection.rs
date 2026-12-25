use std::sync::{Mutex, PoisonError};

use indexmap::IndexMap;
use onesight_core::tree::NodePath;
use serde::Deserialize;

/// What one window of the editor shows.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Selection {
    /// Identifies the window.
    pub client: String,
    /// When the user went to the window, to tell which one they mean.
    pub used: f64,
    pub component: String,
    /// Of the component, when the path of the node was right.
    pub revision: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub node: Option<NodePath>,
    pub fixture: String,
    /// Of the texts, if the project has them.
    #[serde(default)]
    pub language: Option<String>,
    /// Of the canvas, in pixels. `None` if it fills the space.
    #[serde(deserialize_with = "Option::deserialize")]
    pub width: Option<f64>,
}

/// The selection of each open window. It lasts as long as the event stream of the window.
#[derive(Debug, Default)]
pub struct Selections(Mutex<IndexMap<u64, Window>>);

#[derive(Debug)]
struct Window {
    client: Option<String>,
    selection: Option<Selection>,
}

impl Selections {
    pub fn open(&self, stream: u64, client: Option<String>) {
        self.lock().insert(stream, Window { client, selection: None });
    }

    pub fn close(&self, stream: u64) {
        self.lock().shift_remove(&stream);
    }

    pub fn set(&self, selection: Selection) {
        // After a reconnection, the old stream may still be here.
        if let Some(window) = self.lock().values_mut().rev().find(|window| window.client.as_ref() == Some(&selection.client)) {
            window.selection = Some(selection);
        }
    }

    /// In the window that the user went to last.
    pub fn current(&self) -> Option<Selection> {
        self.lock().values().filter_map(|window| window.selection.as_ref()).max_by(|a, b| a.used.total_cmp(&b.used)).cloned()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, IndexMap<u64, Window>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
