use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use crate::FakeClient;

const FOLDER: &str = "recordings";

pub async fn run(fake: &FakeClient, name: &str, speed: f32) {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join(FOLDER);
    let text = std::fs::read_to_string(folder.join(format!("{name}.jsonl"))).unwrap();
    let start = tokio::time::Instant::now();
    for line in text.lines() {
        let mut event: Value = serde_json::from_str(line).unwrap();
        let at = event["t"].as_u64().unwrap() as f32 / speed;
        tokio::time::sleep_until(start + Duration::from_secs_f32(at / 1000.0)).await;
        let path = event["path"].as_str().unwrap().to_owned();
        let deleted = event["type"] == "Delete";
        fake.push(&path, (!deleted).then(|| event["data"].take()));
    }
}
