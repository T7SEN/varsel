//! Varsel without a tray or a window, for the end-to-end tests. It pairs any phone that asks.

use serde_json::json;
use varsel_app::background::{PairingStage, Varsel};

use crate::{config, test_folder};

/// Prints one line of JSON for each invite, and runs until it's ended.
#[expect(clippy::expect_used, reason = "a test should see why this can't run")]
pub fn run() {
    std::thread::spawn(|| {
        // Ends together with the test that started it.
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        std::process::exit(0);
    });
    let runtime = tokio::runtime::Runtime::new().expect("no runtime");
    runtime.block_on(async {
        let folder = test_folder().expect("VARSEL_FOLDER has to be set");
        let varsel = Varsel::start(config(folder)).expect("Varsel can't start");
        let mut view = varsel.view();
        let mut offered = false;
        loop {
            let stage = view.borrow_and_update().pairing.clone();
            if let Some(PairingStage::Compare { id, .. }) = stage {
                varsel.approve_pairing(id, true).await;
            }
            // A new one for the next phone, or once the relay is there.
            if !offered || !matches!(stage, Some(PairingStage::Open)) {
                offered = false;
                if let Ok(offer) = varsel.start_pairing().await {
                    let invite = json!({
                        "link": offer.link,
                        "code": offer.code,
                        "expiresInMs": offer.expires_in_ms,
                    });
                    println!("{invite}");
                    offered = true;
                    view.mark_unchanged();
                }
            }
            if view.changed().await.is_err() {
                return;
            }
        }
    });
}
