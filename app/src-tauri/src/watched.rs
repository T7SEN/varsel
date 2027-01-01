//! League's client, with every request to it in the log. What was asked for stays out when it's
//! about a person.

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::{BoxFuture, FutureExt};
use serde_json::Value;
use varsel_core::FRIENDS;
use varsel_lcu::{ClientApi, ClientCall, LcuError, Lookup, Map};

use crate::log::{Event, Log};

pub struct Watched {
    api: Arc<dyn ClientApi>,
    log: Arc<Log>,
}

impl Watched {
    pub fn new(api: Arc<dyn ClientApi>, log: Arc<Log>) -> Self {
        Self { api, log }
    }

    /// The client says that it has nothing with a 404.
    async fn read<T>(
        &self,
        path: &str,
        reading: BoxFuture<'_, Result<Option<T>, LcuError>>,
    ) -> Result<Option<T>, LcuError> {
        let start = Instant::now();
        let answer = reading.await;
        // The friends are read every few seconds. While that works, it says nothing.
        if path != FRIENDS || answer.is_err() {
            let status = answer
                .as_ref()
                .map(|it| if it.is_some() { 200 } else { 404 });
            self.note("GET", path, status, start.elapsed());
        }
        answer
    }

    fn note(&self, method: &str, path: &str, answer: Result<u16, &LcuError>, took: Duration) {
        self.log.add(&Event::Request {
            method,
            path,
            answer,
            took,
        });
    }
}

impl ClientApi for Watched {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        self.read(path, self.api.get(path)).boxed()
    }

    fn player_name<'a>(
        &'a self,
        puuid: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        let path = "/lol-summoner/v2/summoners/puuid/player";
        self.read(path, self.api.player_name(puuid)).boxed()
    }

    fn recommended_runes(
        &self,
        map: Map,
        champion: i64,
        lane: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async move {
            let start = "/lol-perks/v1/recommended-pages/champion";
            let path = format!("{start}/{champion}/position/{}", lane.unwrap_or("NONE"));
            let reading = self.api.recommended_runes(map, champion, lane);
            self.read(&path, reading).await
        }
        .boxed()
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async move {
            let path = match &what {
                Lookup::Playable { .. } => "/lol-champions/v1/champions-minimal-per-queue".into(),
                Lookup::Skins { champion } => {
                    format!("/lol-champions/v1/champions/{champion}/skins")
                }
                Lookup::UsualRunes { champion, lane } => {
                    let start = "/lol-perks/v1/quick-play-selections/champion";
                    format!("{start}/{champion}/position/{lane}")
                }
                Lookup::Player { .. } => "/lol-summoner/v1/alias/lookup".into(),
            };
            self.read(&path, self.api.look_up(what)).await
        }
        .boxed()
    }

    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        async move {
            let (method, path) = (call.method(), call.path().into_owned());
            let start = Instant::now();
            let answer = self.api.call(call).await;
            let status = answer.as_ref().copied();
            self.note(method.as_str(), &path, status, start.elapsed());
            answer
        }
        .boxed()
    }
}
