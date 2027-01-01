use std::borrow::Cow;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::prelude::{BASE64_STANDARD, Engine};
use futures_util::future::{BoxFuture, FutureExt};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Client, Method, StatusCode, redirect, retry};
use rustls::ClientConfig;
use serde_json::{Value, json};

use crate::{LcuError, Lockfile, tls};

const TIMEOUT: Duration = Duration::from_secs(3);
/// The longest one, a player's, has 78 characters.
const LONGEST_ID: usize = 128;

/// The only things Varsel can ask the client to do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClientCall {
    QueueStart,
    QueueCancel,
    ReadyAccept,
    ReadyDecline,
    LobbyReturn,
    LobbyMode {
        queue: i64,
    },
    /// In League's own words, such as `MIDDLE`.
    LobbyLanes {
        first: &'static str,
        second: &'static str,
    },
    LobbyLeave,
    LobbyOpen {
        open: bool,
    },
    /// The player's number, as League gave it.
    LobbyInvite {
        player: u64,
    },
    /// The two picks of a Swiftplay lobby, all of what League keeps about them.
    LobbyPicks {
        picks: Value,
    },
    LobbyKick {
        player: u64,
    },
    LobbyPromote {
        player: u64,
    },
    LobbyPermit {
        player: u64,
        allowed: bool,
    },
    /// The invite's ID, as League gave it.
    InviteAccept {
        invite: String,
    },
    InviteDecline {
        invite: String,
    },
    /// Puts a champion into a ban or a pick. `action` is League's number for it.
    Choose {
        action: i64,
        champion: i64,
        /// Whether that's final, or only shows what the player is thinking of.
        done: bool,
    },
    /// Trades the player's champion for one of those nobody has.
    Bench {
        champion: i64,
    },
    /// By League's numbers: the spell on the D key and the one on F.
    Spells {
        first: i64,
        second: i64,
    },
    Skin {
        skin: i64,
    },
    /// `swap` is League's number for it.
    Swap {
        list: SwapList,
        swap: i64,
        step: SwapStep,
    },
    /// Picks one of the player's rune pages.
    RunesPick {
        page: i64,
    },
    /// Makes a rune page out of this.
    RunesAdd {
        page: Value,
    },
    /// Puts all of this on a rune page that's there.
    RunesSave {
        id: i64,
        page: Value,
    },
    RunesDelete {
        page: i64,
    },
}

/// What can be read about one thing that the player chose or typed. All of it is `None` if the
/// client has nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lookup {
    /// The champions the player can take in this queue.
    Playable { queue: i64 },
    /// Every skin of a champion, and which ones the player has.
    Skins { champion: i64 },
    /// The runes League puts on a Swiftplay pick by itself. `lane` is in League's own words.
    UsualRunes { champion: i64, lane: &'static str },
    /// Somebody, by their Riot ID.
    Player { name: String, tag: String },
}

/// Where a game is played, by League's number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Map {
    Rift = 11,
    Abyss = 12,
}

/// League keeps the swaps in three lists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SwapList {
    PickOrder,
    Lane,
    Champion,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SwapStep {
    Request,
    Accept,
    Decline,
    Cancel,
}

impl ClientCall {
    pub fn method(&self) -> Method {
        match self {
            Self::QueueCancel | Self::LobbyLeave | Self::RunesDelete { .. } => Method::DELETE,
            Self::LobbyLanes { .. }
            | Self::LobbyPicks { .. }
            | Self::LobbyOpen { .. }
            | Self::RunesPick { .. }
            | Self::RunesSave { .. } => Method::PUT,
            Self::Choose { .. } | Self::Spells { .. } | Self::Skin { .. } => Method::PATCH,
            Self::QueueStart
            | Self::ReadyAccept
            | Self::ReadyDecline
            | Self::LobbyReturn
            | Self::LobbyMode { .. }
            | Self::LobbyInvite { .. }
            | Self::LobbyKick { .. }
            | Self::LobbyPromote { .. }
            | Self::LobbyPermit { .. }
            | Self::InviteAccept { .. }
            | Self::InviteDecline { .. }
            | Self::Bench { .. }
            | Self::Swap { .. }
            | Self::RunesAdd { .. } => Method::POST,
        }
    }

    pub fn path(&self) -> Cow<'static, str> {
        let member =
            |player: &u64, what| Cow::Owned(format!("/lol-lobby/v2/lobby/members/{player}/{what}"));
        let invite = |id: &str, answer| {
            Cow::Owned(format!("/lol-lobby/v2/received-invitations/{id}/{answer}"))
        };
        let path = match self {
            Self::QueueStart | Self::QueueCancel => "/lol-lobby/v2/lobby/matchmaking/search",
            Self::ReadyAccept => "/lol-matchmaking/v1/ready-check/accept",
            Self::ReadyDecline => "/lol-matchmaking/v1/ready-check/decline",
            Self::LobbyReturn => "/lol-lobby/v2/play-again",
            Self::LobbyMode { .. } | Self::LobbyLeave => "/lol-lobby/v2/lobby",
            Self::LobbyLanes { .. } => {
                "/lol-lobby/v2/lobby/members/localMember/position-preferences"
            }
            Self::LobbyPicks { .. } => "/lol-lobby/v1/lobby/members/localMember/player-slots",
            Self::LobbyOpen { .. } => "/lol-lobby/v2/lobby/partyType",
            Self::LobbyInvite { .. } => "/lol-lobby/v2/lobby/invitations",
            Self::LobbyKick { player } => return member(player, "kick"),
            Self::LobbyPromote { player } => return member(player, "promote"),
            Self::LobbyPermit { player, allowed } => {
                let what = if *allowed {
                    "grant-invite"
                } else {
                    "revoke-invite"
                };
                return member(player, what);
            }
            Self::InviteAccept { invite: id } => return invite(id, "accept"),
            Self::InviteDecline { invite: id } => return invite(id, "decline"),
            Self::Choose { action, .. } => {
                let path = format!("/lol-champ-select/v1/session/actions/{action}");
                return Cow::Owned(path);
            }
            Self::Bench { champion } => {
                let path = format!("/lol-champ-select/v1/session/bench/swap/{champion}");
                return Cow::Owned(path);
            }
            Self::Spells { .. } | Self::Skin { .. } => "/lol-champ-select/v1/session/my-selection",
            Self::Swap { list, swap, step } => {
                let list = match list {
                    SwapList::PickOrder => "pick-order-swaps",
                    SwapList::Lane => "position-swaps",
                    SwapList::Champion => "champion-swaps",
                };
                let step = match step {
                    SwapStep::Request => "request",
                    SwapStep::Accept => "accept",
                    SwapStep::Decline => "decline",
                    SwapStep::Cancel => "cancel",
                };
                let path = format!("/lol-champ-select/v1/session/{list}/{swap}/{step}");
                return Cow::Owned(path);
            }
            Self::RunesPick { .. } => "/lol-perks/v1/currentpage",
            Self::RunesAdd { .. } => "/lol-perks/v1/pages",
            Self::RunesSave { id, .. } | Self::RunesDelete { page: id } => {
                return Cow::Owned(format!("/lol-perks/v1/pages/{id}"));
            }
        };
        Cow::Borrowed(path)
    }

    fn body(&self) -> Option<Value> {
        match self {
            Self::LobbyMode { queue } => Some(json!({ "queueId": queue })),
            Self::LobbyLanes { first, second } => {
                Some(json!({ "firstPreference": first, "secondPreference": second }))
            }
            Self::LobbyOpen { open } => Some(json!(if *open { "open" } else { "closed" })),
            Self::LobbyPicks { picks } => Some(picks.clone()),
            Self::LobbyInvite { player } => Some(json!([{ "toSummonerId": player }])),
            Self::Choose { champion, done, .. } => Some(match done {
                true => json!({ "championId": champion, "completed": true }),
                false => json!({ "championId": champion }),
            }),
            Self::Spells { first, second } => {
                Some(json!({ "spell1Id": first, "spell2Id": second }))
            }
            Self::Skin { skin } => Some(json!({ "selectedSkinId": skin })),
            Self::RunesPick { page } => Some(json!(page)),
            Self::RunesAdd { page } | Self::RunesSave { page, .. } => Some(page.clone()),
            _ => None,
        }
    }
}

pub trait ClientApi: Send + Sync {
    /// Reads a path. `None` means the client has nothing there right now.
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>>;

    /// The name another player goes by, without the tag. `None` if the client has none.
    fn player_name<'a>(&'a self, puuid: &'a str)
    -> BoxFuture<'a, Result<Option<String>, LcuError>>;

    /// The rune pages League recommends for a champion on this map. `lane` is in League's own
    /// words, such as `MIDDLE`.
    fn recommended_runes(
        &self,
        map: Map,
        champion: i64,
        lane: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>>;

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>>;

    /// Sends one command, once, and returns the status. A success status only means that the
    /// client took the request. What happened shows up in the events.
    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>>;
}

/// Requests to one run of the client. A restart changes the port and password, so it needs a new
/// session.
#[derive(Clone)]
pub struct Session {
    http: Client,
    port: u16,
}

impl Session {
    pub fn new(lockfile: &Lockfile, tls: ClientConfig) -> Result<Self, LcuError> {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, login(lockfile)?);
        let http = Client::builder()
            .tls_backend_preconfigured(tls)
            .default_headers(headers)
            .timeout(TIMEOUT)
            .no_proxy()
            .redirect(redirect::Policy::none())
            .retry(retry::never())
            .build()
            .map_err(|_| LcuError::Tls)?;
        let port = lockfile.port;
        Ok(Self { http, port })
    }

    pub async fn get(&self, path: &str) -> Result<Option<Value>, LcuError> {
        let reply = self.http.get(self.url(path)).send().await;
        let reply = reply.map_err(|_| LcuError::NoAnswer)?;
        match reply.status() {
            StatusCode::NOT_FOUND => Ok(None),
            status if status.is_success() => {
                let body = reply.bytes().await.map_err(|_| LcuError::NoAnswer)?;
                let value = serde_json::from_slice(&body).map_err(|_| LcuError::BadAnswer)?;
                Ok(Some(value))
            }
            status => Err(LcuError::Status(status.as_u16())),
        }
    }

    async fn call(&self, call: ClientCall) -> Result<u16, LcuError> {
        if let ClientCall::InviteAccept { invite } | ClientCall::InviteDecline { invite } = &call {
            check_id(invite)?;
        }
        let mut request = self.http.request(call.method(), self.url(&call.path()));
        if let Some(body) = call.body() {
            request = request
                .header(CONTENT_TYPE, "application/json")
                .body(body.to_string());
        }
        let reply = request.send().await.map_err(|_| LcuError::NoAnswer)?;
        Ok(reply.status().as_u16())
    }

    fn url(&self, path: &str) -> String {
        format!("https://{}:{}{path}", tls::HOST, self.port)
    }
}

pub fn login(lockfile: &Lockfile) -> Result<HeaderValue, LcuError> {
    let login = BASE64_STANDARD.encode(format!("riot:{}", lockfile.password.expose()));
    let mut value = HeaderValue::try_from(format!("Basic {login}")).map_err(|_| LcuError::Tls)?;
    value.set_sensitive(true);
    Ok(value)
}

/// What the rest of the app holds on to. It keeps working across client restarts.
#[derive(Clone, Default)]
pub struct Api(Arc<Mutex<Option<Session>>>);

impl Api {
    pub fn set(&self, session: Option<Session>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = session;
    }

    fn session(&self) -> Result<Session, LcuError> {
        let session = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        session.clone().ok_or(LcuError::Closed)
    }
}

impl ClientApi for Api {
    fn get(&self, path: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async move { self.session()?.get(path).await }.boxed()
    }

    fn player_name<'a>(
        &'a self,
        puuid: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        async move {
            let path = player_path(puuid)?;
            let player = self.session()?.get(&path).await?;
            let name = player
                .as_ref()
                .and_then(|player| player["gameName"].as_str());
            let name = name.filter(|name| !name.trim().is_empty());
            Ok(name.map(str::to_owned))
        }
        .boxed()
    }

    fn recommended_runes(
        &self,
        map: Map,
        champion: i64,
        lane: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async move {
            let map = map as u8;
            let lane = lane.unwrap_or("NONE");
            let path = format!(
                "/lol-perks/v1/recommended-pages/champion/{champion}/position/{lane}/map/{map}"
            );
            self.session()?.get(&path).await
        }
        .boxed()
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        async move {
            let session = self.session()?;
            // League keeps what a player has under their number.
            let mine = async |rest: String| {
                let me = session.get("/lol-summoner/v1/current-summoner").await?;
                let Some(me) = me.and_then(|me| me["summonerId"].as_u64()) else {
                    return Ok(None);
                };
                let path = format!("/lol-champions/v1/inventories/{me}/{rest}");
                session.get(&path).await
            };
            match what {
                Lookup::Playable { queue } => {
                    mine(format!("{queue}/champions-minimal-per-queue")).await
                }
                Lookup::Skins { champion } => mine(format!("champions/{champion}/skins")).await,
                Lookup::UsualRunes { champion, lane } => {
                    let start = "/lol-perks/v1/quick-play-selections/champion";
                    let path = format!("{start}/{champion}/position/{lane}");
                    session.get(&path).await
                }
                Lookup::Player { name, tag } => {
                    let (name, tag) = (encoded(&name), encoded(&tag));
                    let path =
                        format!("/lol-summoner/v1/alias/lookup?gameName={name}&tagLine={tag}");
                    let found = session.get(&path).await?;
                    let puuid = found.as_ref().and_then(|found| found["puuid"].as_str());
                    // It's empty when nobody has this name.
                    match puuid.filter(|puuid| !puuid.is_empty()) {
                        Some(puuid) => session.get(&player_path(puuid)?).await,
                        None => Ok(None),
                    }
                }
            }
        }
        .boxed()
    }

    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        async move { self.session()?.call(call).await }.boxed()
    }
}

/// A text for the part of a path after the question mark.
fn encoded(text: &str) -> String {
    let letters = text.bytes().map(|byte| match byte {
        b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => char::from(byte).to_string(),
        _ => format!("%{byte:02X}"),
    });
    letters.collect()
}

fn player_path(puuid: &str) -> Result<String, LcuError> {
    check_id(puuid)?;
    Ok(format!("/lol-summoner/v2/summoners/puuid/{puuid}"))
}

/// The ID becomes part of a path, so it may only hold characters that can't lead elsewhere.
fn check_id(id: &str) -> Result<(), LcuError> {
    let plain = |c: u8| c.is_ascii_alphanumeric() || c == b'-' || c == b'_';
    if id.is_empty() || id.len() > LONGEST_ID || !id.bytes().all(plain) {
        return Err(LcuError::Id);
    }
    Ok(())
}
