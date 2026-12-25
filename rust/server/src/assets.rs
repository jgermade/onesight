//! The built editor and the scripts for the browser.

use std::collections::HashMap;
use std::io;
use std::path::Path;

use crate::browser::Scripts;
use crate::paths::{descendants, extension, relative};
use crate::site::Asset;

mod built {
    include!(concat!(env!("OUT_DIR"), "/assets.rs"));
}

/// The files of the editor by their address.
pub type Assets = HashMap<String, Asset>;

fn kind_of(name: &str) -> Option<&'static str> {
    Some(match extension(name).as_str() {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".wasm" => "application/wasm",
        ".css" => "text/css; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".woff2" => "font/woff2",
        _ => return None,
    })
}

/// The ones in the program, or in a directory.
pub fn load_assets(directory: Option<&Path>) -> io::Result<Assets> {
    let mut assets = Assets::new();
    let Some(directory) = directory else {
        if built::EDITOR.is_empty() {
            return Err(io::Error::other("This onesight was built without the editor. Run \"npm run build\" before building it."));
        }
        let files =
            built::EDITOR.iter().filter_map(|(address, content)| Some(((*address).into(), Asset { content: (*content).into(), kind: kind_of(address)? })));
        return Ok(files.collect());
    };
    for file in descendants(directory)?.into_iter().filter(|file| file.is_file) {
        if let Some(kind) = kind_of(&file.name) {
            assets.insert(format!("/{}", relative(directory, &file.path)), Asset { content: std::fs::read(&file.path)?.into(), kind });
        }
    }
    Ok(assets)
}

/// The ones in the program, or in a directory, where they may not be built yet.
pub fn load_scripts(directory: Option<&Path>) -> Scripts {
    let Some(directory) = directory else { return Scripts { page: built::PAGE.into(), check: built::CHECK.into() } };
    let read = |name: &str| std::fs::read_to_string(directory.join(name)).unwrap_or_default();
    Scripts { page: read("page.js"), check: read("check-page.js") }
}
