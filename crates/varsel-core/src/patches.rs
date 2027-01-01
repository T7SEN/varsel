use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use std::{fs, io};

use futures_util::future::{BoxFuture, FutureExt};
use reqwest::{Client, redirect};
use tokio::sync::{Notify, watch};
use tokio::time::sleep;

use crate::{PatchFile, verify_patch_file};

const EVERY: Duration = Duration::from_secs(60 * 60);
const AFTER_FAILURE: Duration = Duration::from_secs(5 * 60);
const TIMEOUT: Duration = Duration::from_secs(10);
/// Far more than the file will ever need.
const LARGEST: usize = 64 * 1024;

/// A patch file as it was downloaded. Nothing in it can be trusted yet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signed {
    pub json: Vec<u8>,
    pub sig: [u8; 64],
}

impl Signed {
    /// The file from the day this Varsel was built.
    pub fn built_in() -> Self {
        Self {
            json: include_bytes!("../../../relay/public/patch.json").to_vec(),
            sig: *include_bytes!("../../../relay/public/patch.sig"),
        }
    }
}

pub trait PatchSource: Send + Sync + 'static {
    /// `None` if the download failed.
    fn download(&self) -> BoxFuture<'_, Option<Signed>>;
}

/// The patch file in use. It's downloaded at the start, every hour and on request, and saved for
/// the times when that fails.
pub struct Patches {
    file: watch::Receiver<Option<PatchFile>>,
    now: Arc<Notify>,
}

impl Patches {
    /// Keeps the file current until this and every receiver is dropped. Needs a Tokio runtime.
    /// Nothing older than `came_with` is ever used, so nobody can bring back a file from before it.
    pub fn start(
        source: impl PatchSource,
        key: [u8; 32],
        saved: PathBuf,
        came_with: Signed,
    ) -> Self {
        let read = |signed: Signed| verify_patch_file(&signed.json, &signed.sig, &key).ok();
        let copies = [load(&saved), Some(came_with)];
        let copies = copies.into_iter().flatten().filter_map(read);
        let copy = copies.max_by_key(|file| file.issued);
        let (sender, file) = watch::channel(copy);
        let now = Arc::new(Notify::new());
        tokio::spawn(keep_current(source, key, saved, sender, now.clone()));
        Self { file, now }
    }

    /// Never has a file, so it switches nothing off.
    pub fn none() -> Self {
        let (_, file) = watch::channel(None);
        let now = Arc::default();
        Self { file, now }
    }

    pub fn file(&self) -> watch::Receiver<Option<PatchFile>> {
        self.file.clone()
    }

    /// Downloads now instead of waiting for the next try.
    pub fn refresh(&self) {
        self.now.notify_one();
    }
}

async fn keep_current(
    source: impl PatchSource,
    key: [u8; 32],
    saved: PathBuf,
    file: watch::Sender<Option<PatchFile>>,
    now: Arc<Notify>,
) {
    loop {
        let signed = source.download().await;
        let read = signed.and_then(|signed| {
            let file = verify_patch_file(&signed.json, &signed.sig, &key).ok()?;
            Some((signed, file))
        });
        let wait = if read.is_some() { EVERY } else { AFTER_FAILURE };
        if let Some((signed, new)) = read {
            let old = file.borrow().as_ref().map(|file| file.issued);
            if old.is_none_or(|old| new.issued > old) {
                // Without a saved copy, the file still counts until Varsel closes.
                let _ = save(&saved, &signed);
                file.send_replace(Some(new));
            }
        }
        tokio::select! {
            () = sleep(wait) => {}
            () = now.notified() => {}
            () = file.closed() => return,
        }
    }
}

/// The saved copy is the signature with the file right after it, so the two can't get mixed up.
fn load(path: &Path) -> Option<Signed> {
    let bytes = fs::read(path).ok()?;
    let (sig, json) = bytes.split_first_chunk()?;
    let json = json.to_vec();
    Some(Signed { json, sig: *sig })
}

fn save(path: &Path, signed: &Signed) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    // A crash while writing must not damage the copy that's already there.
    let new = path.with_extension("new");
    fs::write(&new, [&signed.sig, &signed.json[..]].concat())?;
    fs::rename(new, path)
}

/// `patch.json` and `patch.sig` from a website.
pub struct Web {
    http: Client,
    address: String,
}

impl Web {
    pub fn new(address: &str) -> Result<Self, reqwest::Error> {
        // An error means that the app already chose one.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let http = Client::builder()
            .timeout(TIMEOUT)
            .redirect(redirect::Policy::none())
            .build()?;
        let address = address.trim_end_matches('/').to_owned();
        Ok(Self { http, address })
    }

    async fn read(&self, name: &str) -> Option<Vec<u8>> {
        let url = format!("{}/{name}", self.address);
        let mut reply = self.http.get(url).send().await.ok()?;
        if !reply.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = reply.chunk().await.ok()? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > LARGEST {
                return None;
            }
        }
        Some(bytes)
    }
}

impl PatchSource for Web {
    fn download(&self) -> BoxFuture<'_, Option<Signed>> {
        async {
            let json = self.read("patch.json").await?;
            let sig = self.read("patch.sig").await?;
            let sig = sig.try_into().ok()?;
            Some(Signed { json, sig })
        }
        .boxed()
    }
}
