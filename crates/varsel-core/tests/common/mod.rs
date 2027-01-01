//! Plays events and recordings into a tracker, on a clock the test controls.

#![allow(clippy::panic, clippy::unwrap_used, dead_code)]

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use varsel_core::{Clock, PHASE, Tracker, WATCH, Wanted};
use varsel_lcu::LinkEvent;
use varsel_protocol::{BlockView, Change, LobbyView, MomentId, Phase, PlayerId, RemoteState};

pub const RECORDINGS: [&str; 9] = [
    "custom-draft-ban",
    "custom-no-lock",
    "custom-select",
    "custom-skin",
    "full-game",
    "penalty",
    "queue-accept",
    "queue-cancel",
    "queue-decline",
];

pub struct TestClock(Mutex<Instant>);

impl Clock for TestClock {
    fn now(&self) -> Instant {
        *self.0.lock().unwrap()
    }
}

/// One event of a recording, with its time in milliseconds.
pub type Recorded = (u64, String, Option<Value>);

/// Only the paths Varsel watches.
pub fn recording(name: &str) -> Vec<Recorded> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../varsel-fake-client/recordings");
    let text = std::fs::read_to_string(folder.join(format!("{name}.jsonl"))).unwrap();
    let events = text.lines().map(|line| {
        let mut event: Value = serde_json::from_str(line).unwrap();
        let body = (event["type"] != "Delete").then(|| event["data"].take());
        let path = event["path"].as_str().unwrap().to_owned();
        (event["t"].as_u64().unwrap(), path, body)
    });
    events
        .filter(|(_, path, _)| WATCH.contains(&path.as_str()))
        .collect()
}

pub struct Game {
    pub tracker: Tracker,
    clock: Arc<TestClock>,
    start: Instant,
    /// Every change so far, in order.
    pub changes: Vec<Change>,
    /// What a phone knows after the first snapshot and every change since.
    pub phone: RemoteState,
}

impl Game {
    /// League is open and has only said which phase it's in.
    pub fn in_phase(phase: &str) -> Self {
        let mut game = Self::closed();
        game.apply(&LinkEvent::Connected {
            version: String::new(),
        });
        game.phase(phase);
        game
    }

    pub fn closed() -> Self {
        let start = Instant::now();
        let clock = Arc::new(TestClock(Mutex::new(start)));
        let tracker = Tracker::new(clock.clone());
        Self {
            phone: tracker.state(),
            tracker,
            clock,
            start,
            changes: Vec::new(),
        }
    }

    pub fn apply(&mut self, event: &LinkEvent) -> Vec<Change> {
        let changes = self.tracker.apply(event);
        self.note(changes)
    }

    pub fn note(&mut self, changes: Vec<Change>) -> Vec<Change> {
        for change in changes.clone() {
            match change {
                Change::Phase { phase, moment } => {
                    self.phone.phase = phase;
                    self.phone.moment = moment;
                }
                Change::League(league) => self.phone.league = league,
                Change::Lobby(lobby) => self.phone.lobby = lobby,
                Change::Queue(queue) => self.phone.queue = queue,
                Change::ReadyCheck(check) => self.phone.ready_check = check,
                Change::Actions(actions) => self.phone.actions = actions,
                Change::Friends(friends) => self.phone.friends = friends,
                Change::Received(received) => self.phone.received = received,
                Change::Removed(removed) => self.phone.removed = removed,
                Change::Dodged(dodged) => self.phone.dodged = dodged,
                Change::Game(game) => self.phone.game = game,
                Change::WatchOnly(on) => self.phone.watch_only = on,
                Change::Picking {
                    champ_select_on_phone,
                    early,
                } => {
                    self.phone.champ_select_on_phone = champ_select_on_phone;
                    self.phone.early = early;
                }
                Change::ChampSelect(select) => self.phone.champ_select = select,
                Change::Champions(champions) => self.phone.champions = champions,
                Change::Spells(spells) => self.phone.spells = spells,
                Change::Skins(skins) => self.phone.skins = skins,
                Change::Runes(runes) => self.phone.runes = runes,
                Change::RuneBook(book) => self.phone.rune_book = book,
            }
        }
        self.changes.extend(changes.clone());
        changes
    }

    pub fn hear(&mut self, path: &str, body: impl Into<Option<Value>>) -> Vec<Change> {
        self.apply(&LinkEvent::Data {
            path: path.to_owned(),
            body: body.into(),
        })
    }

    /// League's answer to which runes it recommends.
    pub fn recommend(&mut self, wanted: Wanted, body: Value) -> Vec<Change> {
        let changes = self.tracker.recommend(wanted, &body);
        self.note(changes)
    }

    pub fn phase(&mut self, phase: &str) -> Vec<Change> {
        self.hear(PHASE, json!(phase))
    }

    pub fn close(&mut self) -> Vec<Change> {
        self.apply(&LinkEvent::Closed)
    }

    /// Lets time pass, and wakes the tracker when it asked for it.
    pub fn wait(&mut self, ms: u64) -> Vec<Change> {
        let end = self.clock.now() + Duration::from_millis(ms);
        let mut changes = Vec::new();
        while let Some(due) = self.tracker.due().filter(|due| *due <= end) {
            let now = self.clock.now().max(due);
            *self.clock.0.lock().unwrap() = now;
            let woken = self.tracker.tick();
            changes.extend(self.note(woken));
            assert!(self.tracker.due().is_none_or(|next| next > now));
        }
        *self.clock.0.lock().unwrap() = end;
        changes
    }

    pub fn wait_until(&mut self, ms: u64) {
        let passed = self.clock.now() - self.start;
        let left = Duration::from_millis(ms).saturating_sub(passed);
        self.wait(left.as_millis() as u64);
    }

    /// Plays a recording. `check` runs after every event.
    pub fn replay(&mut self, events: &[Recorded], mut check: impl FnMut(&mut Self, &Recorded)) {
        self.apply(&LinkEvent::Connected {
            version: String::new(),
        });
        for event in events {
            let (at, path, body) = event;
            self.wait_until(*at);
            self.hear(path, body.clone());
            check(self, event);
        }
        self.wait(5_000);
    }

    pub fn state(&self) -> RemoteState {
        self.tracker.state()
    }

    /// The phases and moments a phone was told about, in order.
    pub fn moments(&self) -> Vec<(Phase, MomentId)> {
        let phases = self.changes.iter().filter_map(|change| match change {
            Change::Phase { phase, moment } => Some((*phase, moment.clone())),
            _ => None,
        });
        phases.collect()
    }

    /// Each phase once, even if it had several moments in a row.
    pub fn phases(&self) -> Vec<Phase> {
        let mut phases: Vec<_> = self.moments().into_iter().map(|(phase, _)| phase).collect();
        phases.dedup();
        phases
    }

    pub fn lobbies(&self) -> Vec<Option<LobbyView>> {
        let lobbies = self.changes.iter().filter_map(|change| match change {
            Change::Lobby(lobby) => Some(lobby.clone()),
            _ => None,
        });
        lobbies.collect()
    }
}

/// Plays a whole recording.
pub fn replayed(name: &str) -> Game {
    let mut game = Game::closed();
    game.replay(&recording(name), |_, _| {});
    game
}

/// The same state with every running time set to zero.
pub fn without_times(mut state: RemoteState) -> RemoteState {
    if let Some(queue) = &mut state.queue {
        queue.elapsed_ms = 0;
    }
    if let Some(check) = &mut state.ready_check {
        check.remaining_ms = 0;
    }
    if let Some(select) = &mut state.champ_select {
        select.remaining_ms = select.remaining_ms.map(|_| 0);
    }
    if let Some(game) = &mut state.game {
        game.elapsed_ms = game.elapsed_ms.map(|_| 0);
    }
    for block in state.lobby.iter_mut().flat_map(|lobby| &mut lobby.blocks) {
        if let BlockView::Penalty { remaining_ms } = block {
            *remaining_ms = 0;
        }
    }
    state
}

pub const ME: &str = "00000000-0000-4000-8000-000000000001";
pub const FRIEND: &str = "00000000-0000-4000-8000-000000000002";
pub const MY_ID: PlayerId = PlayerId(1);
pub const FRIEND_ID: PlayerId = PlayerId(2);

/// A lobby led by the player on this PC, ready to queue.
pub fn lobby(queue: i64) -> Value {
    json!({
        "canStartActivity": true,
        "gameConfig": { "isCustom": false, "queueId": queue, "showPositionSelector": true },
        "localMember": {
            "allowedChangeActivity": true,
            "allowedInviteOthers": true,
            "allowedKickOthers": true,
            "allowedStartActivity": true,
            "allowedToggleInvite": true,
            "firstPositionPreference": "MIDDLE",
            "isLeader": true,
            "puuid": ME,
            "secondPositionPreference": "TOP",
        },
        "members": [{
            "allowedInviteOthers": true,
            "firstPositionPreference": "MIDDLE",
            "isLeader": true,
            "puuid": ME,
            "secondPositionPreference": "TOP",
            "summonerIconId": 29,
            "summonerId": MY_ID.0,
            "summonerName": "",
        }],
        "partyType": "closed",
        "restrictions": [],
    })
}

/// The same lobby with a friend in it.
pub fn lobby_with_friend(queue: i64) -> Value {
    let mut lobby = lobby(queue);
    let friend = json!({
        "allowedInviteOthers": true,
        "isLeader": false,
        "puuid": FRIEND,
        "summonerId": FRIEND_ID.0,
        "summonerName": "",
    });
    lobby["members"].as_array_mut().unwrap().push(friend);
    lobby
}

/// The lobby with an invitation for each of these players, by the end of their ID.
pub fn lobby_with_invites(queue: i64, invites: &[(u64, &str)]) -> Value {
    let mut lobby = lobby(queue);
    let invites = invites.iter().map(|(player, state)| {
        json!({
            "state": state,
            "toPuuid": format!("00000000-0000-4000-8000-{player:012}"),
            "toSummonerId": player,
            "toSummonerName": "",
        })
    });
    lobby["invitations"] = invites.collect();
    lobby
}

/// An invite this player got, with the end of its sender's ID, the way League describes one.
pub fn received(id: &str, from: u64, queue: i64) -> Value {
    json!({
        "canAcceptInvitation": true,
        "fromPuuid": format!("00000000-0000-4000-8000-{from:012}"),
        "fromSummonerId": from,
        "fromSummonerName": "",
        "gameConfig": { "queueId": queue },
        "invitationId": id,
        "state": "Pending",
    })
}

/// Someone on the friends list, the way League lists them.
pub fn friend(player: u64, name: &str, availability: &str, doing: &str) -> Value {
    json!({
        "availability": availability,
        "gameName": name,
        "gameTag": "EUW",
        "icon": 29,
        "lol": { "gameStatus": doing },
        "product": if availability == "offline" { "" } else { "league_of_legends" },
        "summonerId": player,
    })
}

pub fn check(state: &str, answer: &str, timer: u64) -> Value {
    json!({ "playerResponse": answer, "state": state, "timer": timer })
}

pub fn search(seconds: u64) -> Value {
    json!({ "errors": [], "estimatedQueueTime": 98.845, "timeInQueue": seconds })
}

pub fn queues(names: &[(i64, &str)]) -> Value {
    let queues = names
        .iter()
        .map(|(id, name)| json!({ "id": id, "name": name }));
    queues.collect()
}

/// A mode the way League describes one that can be played now.
pub fn queue(id: i64, name: &str, group: &str, priority: i64) -> Value {
    json!({
        "gameSelectCategory": "kPvP",
        "gameSelectModeGroup": group,
        "gameSelectPriority": priority,
        "id": id,
        "isCustom": false,
        "isEnabled": true,
        "isVisible": true,
        "name": name,
        "queueAvailability": "Available",
    })
}

/// The numbers League gave to what this player does in `session`.
pub const MY_BAN: i64 = 1;
pub const MY_PICK: i64 = 11;

/// The start of a draft with two players on each team. This player is the second one.
pub fn session() -> Value {
    let step = |id: i64, cell: i64, kind: &str| {
        json!({
            "actorCellId": cell,
            "championId": 0,
            "completed": false,
            "id": id,
            "isAllyAction": cell < 5,
            "isInProgress": kind == "ban",
            "type": kind,
        })
    };
    let ally = |cell: i64, lane: &str, name: &str| {
        json!({
            "assignedPosition": lane,
            "cellId": cell,
            "championId": 0,
            "championPickIntent": 0,
            "gameName": name,
            "nameVisibilityType": "VISIBLE",
        })
    };
    let enemy = |cell: i64| {
        json!({
            "assignedPosition": "",
            "cellId": cell,
            "championId": 0,
            "championPickIntent": 0,
            "gameName": "",
            "nameVisibilityType": "HIDDEN",
        })
    };
    json!({
        "actions": [
            [step(0, 0, "ban"), step(MY_BAN, 1, "ban"), step(2, 5, "ban"), step(3, 6, "ban")],
            [step(10, 0, "pick")],
            [step(12, 5, "pick")],
            [step(MY_PICK, 1, "pick")],
            [step(13, 6, "pick")],
        ],
        "disallowBanningTeammateHoveredChampions": true,
        "localPlayerCellId": 1,
        "myTeam": [ally(0, "jungle", "Sable"), ally(1, "bottom", "Kestrel")],
        "queueId": 400,
        "theirTeam": [enemy(5), enemy(6)],
        "timer": timer("PLANNING", 12_000, 1),
    })
}

/// League's clock, read at this time of its own.
pub fn timer(phase: &str, left: u64, at: u64) -> Value {
    json!({
        "adjustedTimeLeftInPhase": left,
        "internalNowInEpochMs": at,
        "isInfinite": false,
        "phase": phase,
        "totalTimeInPhase": 30_000,
    })
}

/// Finds one ban or pick by its number.
pub fn step(session: &mut Value, id: i64) -> &mut Value {
    let groups = session["actions"].as_array_mut().unwrap();
    let mut steps = groups
        .iter_mut()
        .flat_map(|group| group.as_array_mut().unwrap());
    steps.find(|step| step["id"] == id).unwrap()
}

/// A ban or pick that's over.
pub fn finish(session: &mut Value, id: i64, champion: i64) {
    let step = step(session, id);
    step["championId"] = json!(champion);
    step["completed"] = json!(true);
    step["isInProgress"] = json!(false);
}

/// Everyone bans.
pub fn ban_turn() -> Value {
    let mut session = session();
    session["timer"] = timer("BAN_PICK", 25_000, 2);
    session
}

/// It's this player's turn to pick. The others banned 1 and 2, and picked 3 and 4.
pub fn pick_turn() -> Value {
    let mut session = ban_turn();
    session["timer"] = timer("BAN_PICK", 25_000, 3);
    for (id, champion) in [(0, 1), (MY_BAN, 5), (2, 2), (3, -1), (10, 3), (12, 4)] {
        finish(&mut session, id, champion);
    }
    step(&mut session, MY_PICK)["isInProgress"] = json!(true);
    session
}

/// ARAM, where League deals each player a few champions. Nobody has chosen one yet. This player is
/// the second one on their team.
pub fn dealt() -> Value {
    let step = |id: i64, cell: i64| {
        json!({
            "actorCellId": cell,
            "championId": 0,
            "completed": false,
            "id": id,
            "isAllyAction": cell < 5,
            "isInProgress": true,
            "type": "pick",
        })
    };
    let mut session = session();
    session["actions"] = json!([[step(0, 0), step(1, 1), step(2, 5)]]);
    for flag in [
        "allowRerolling",
        "allowSkinSelection",
        "allowSubsetChampionPicks",
        "benchEnabled",
        "hasSimultaneousPicks",
    ] {
        session[flag] = json!(true);
    }
    for player in session["myTeam"].as_array_mut().unwrap() {
        player["assignedPosition"] = json!("");
    }
    session["benchChampions"] = json!([]);
    session["queueId"] = json!(450);
    session["timer"] = timer("BAN_PICK", 15_000, 1);
    session
}

/// Everyone has chosen: the teammate has 3 and the player 29. These champions are left.
pub fn chosen(bench: &[i64]) -> Value {
    let mut session = dealt();
    for (cell, champion) in [(0, 3), (1, 29)] {
        finish(&mut session, cell, champion);
        let player = &mut session["myTeam"][cell as usize];
        player["championId"] = json!(champion);
        player["selectedSkinId"] = json!(champion * 1000);
        player["spell1Id"] = json!(4);
        player["spell2Id"] = json!(32);
    }
    finish(&mut session, 2, 0);
    let bench = bench.iter().map(|id| json!({ "championId": id }));
    session["benchChampions"] = bench.collect();
    session["timer"] = timer("FINALIZATION", 45_000, 3);
    session
}

/// The list of names, with a picture name for each, the way the client has it.
pub fn champions(names: &[(i64, &str)]) -> Value {
    let names = names
        .iter()
        .map(|(id, name)| json!({ "alias": name, "id": id, "name": name }));
    names.collect()
}

/// The client's list of spells, with some that don't belong to a normal game.
pub fn spells() -> Value {
    let spell = |id: i64, name: &str, level: u64, modes: &[&str]| {
        json!({
            "cooldown": 300,
            "description": format!("About {name}"),
            "gameModes": modes,
            "id": id,
            "name": name,
            "summonerLevel": level,
        })
    };
    json!([
        spell(4, "Flash", 7, &["ARAM", "CLASSIC", "SWIFTPLAY"]),
        spell(5, "", 4, &[]),
        spell(7, "Heal", 1, &["CLASSIC", "SWIFTPLAY"]),
        spell(11, "Smite", 3, &["CLASSIC", "SWIFTPLAY"]),
        spell(14, "Ignite", 9, &["CLASSIC", "SWIFTPLAY"]),
        spell(32, "Mark", 6, &["ARAM"]),
        spell(4_294_967_295, "Primal Smite", 3, &[]),
    ])
}

/// A skin the way League's row of skins has it, with its chromas.
pub fn skin(id: i64, name: &str, unlocked: bool, chromas: &[(i64, bool)]) -> Value {
    let chromas = chromas.iter().map(|(chroma, unlocked)| {
        json!({
            "championId": id / 1000,
            "colors": ["#D33528", "#DF9117"],
            "disabled": false,
            "id": chroma,
            "name": format!("{name} (Ruby)"),
            "parentSkinId": id,
            "unlocked": unlocked,
        })
    });
    json!({
        "championId": id / 1000,
        "childSkins": chromas.collect::<Vec<_>>(),
        "disabled": false,
        "id": id,
        "name": name,
        "unlocked": unlocked,
    })
}

/// One of League's lists of swaps: the seat, the number and the state of each.
pub fn swaps(list: &[(i64, i64, &str)]) -> Value {
    let list = list
        .iter()
        .map(|(cell, id, state)| json!({ "cellId": cell, "id": id, "state": state }));
    list.collect()
}

/// Every rune in `styles`, and one that isn't in any tree.
pub fn perks() -> Value {
    let ids = [
        8005, 8008, 8009, 9101, 9104, 9105, 8014, 8017, 8214, 8229, 8224, 8226, 8210, 8233, 8232,
        8236, 5008, 5005, 5007, 5010, 5001, 5011, 5013, 7000,
    ];
    let runes = ids.map(|id| {
        let (name, text) = match id {
            8005 => (
                "Press the Attack".to_owned(),
                "Hit <b>3</b> times &amp; deal 40&nbsp;more <lol-uikit-tooltipped-keyword \
                 key='x'>damage</lol-uikit-tooltipped-keyword>.<br><br>Then wait.",
            ),
            _ => (format!("Rune {id}"), "Does something."),
        };
        json!({
            "iconPath": format!("/lol-game-data/assets/v1/perk-images/Styles/{id}.png"),
            "id": id,
            "name": name,
            "shortDesc": text,
        })
    });
    json!(runes)
}

/// Two trees, a little smaller than League's.
pub fn styles() -> Value {
    let slot = |kind: &str, perks: &[i64]| json!({ "perks": perks, "type": kind });
    let tree = |id: i64, name: &str, icon: &str, second: i64, rows: [&[i64]; 4]| {
        let kinds = ["kKeyStone"]
            .into_iter()
            .chain(["kMixedRegularSplashable"; 3]);
        let rows = kinds.zip(rows).map(|(kind, perks)| slot(kind, perks));
        let stats: [&[i64]; 3] = [
            &[5008, 5005, 5007],
            &[5008, 5010, 5001],
            &[5011, 5013, 5001],
        ];
        let stats = stats.map(|perks| slot("kStatMod", perks));
        json!({
            "allowedSubStyles": [second],
            "iconPath": format!("/lol-game-data/assets/v1/perk-images/Styles/{icon}.png"),
            "id": id,
            "name": name,
            "slots": rows.chain(stats).collect::<Vec<_>>(),
            "tooltip": "What it is for ",
        })
    };
    let precision: [&[i64]; 4] = [&[8005, 8008], &[8009, 9101], &[9104, 9105], &[8014, 8017]];
    let sorcery: [&[i64]; 4] = [&[8214, 8229], &[8224, 8226], &[8210, 8233], &[8232, 8236]];
    json!({ "schemaVersion": 2, "styles": [
        tree(8000, "Precision", "7201_Precision", 8200, precision),
        tree(8200, "Sorcery", "7202_Sorcery", 8000, sorcery),
    ] })
}

/// One of the player's own pages, with Precision and Sorcery.
pub fn page(id: i64, name: &str, picks: &[i64]) -> Value {
    json!({
        "current": false,
        "id": id,
        "isDeletable": true,
        "isEditable": true,
        "isTemporary": false,
        "isValid": true,
        "name": name,
        "order": 1,
        "primaryStyleId": 8000,
        "selectedPerkIds": picks,
        "subStyleId": 8200,
    })
}

pub const RECOMMENDED: [i64; 9] = [8008, 9101, 9104, 8017, 8224, 8236, 5005, 5008, 5011];

/// A page League recommends. This is how the client answered on 2026-12-30.
pub fn recommended(lane: &str, picks: &[i64]) -> Value {
    let perks = picks.iter().map(|id| json!({ "id": id, "name": "" }));
    json!({
        "isDefaultPosition": true,
        "isRecommendationOverride": false,
        "keystone": { "id": picks[0], "name": "" },
        "perks": perks.collect::<Vec<_>>(),
        "position": lane,
        "primaryPerkStyleId": 8000,
        "recommendationChampionId": 29,
        "recommendationId": "2026-03-16.001179",
        "secondaryPerkStyleId": 8200,
        "summonerSpellIds": [21, 4],
    })
}

pub const PICKS_OF_TWITCH: [i64; 9] = [8008, 9101, 9104, 8017, 8224, 8236, 5005, 5008, 5011];

/// Runes the way League keeps them on a pick: as text.
pub fn perks_text(picks: &[i64]) -> Value {
    json!(json!({ "perkIds": picks, "perkStyle": 8000, "perkSubStyle": 8200 }).to_string())
}

/// One pick, the way League describes it.
pub fn slot(champion: i64, lane: &str, skin: i64, spells: [i64; 2], perks: Value) -> Value {
    json!({
        "championId": champion,
        "perks": perks,
        "positionPreference": lane,
        "skinId": skin,
        "spell1": spells[0],
        "spell2": spells[1],
    })
}

/// A pick nobody has made yet.
pub fn empty_slot(lane: &str) -> Value {
    slot(0, lane, 0, [0, 0], json!(""))
}

pub fn twitch() -> Value {
    slot(29, "BOTTOM", 29_000, [7, 4], perks_text(&PICKS_OF_TWITCH))
}

pub const SWIFTPLAY: i64 = 480;

/// A Swiftplay lobby with these picks, the way League described one on 2026-12-30.
pub fn swiftplay(slots: &[Value]) -> Value {
    let mut lobby = lobby(SWIFTPLAY);
    let config = &mut lobby["gameConfig"];
    config["gameMode"] = json!("SWIFTPLAY");
    config["showPositionSelector"] = json!(false);
    config["showQuickPlaySlotSelection"] = json!(true);
    for name in ["firstPositionPreference", "secondPositionPreference"] {
        lobby["localMember"][name] = json!("");
        lobby["members"][0][name] = json!("");
    }
    lobby["localMember"]["playerSlots"] = json!(slots);
    lobby["localMember"]["summonerId"] = json!(MY_ID.0);
    lobby["members"][0]["playerSlots"] = json!(slots);
    lobby["scarcePositions"] = json!(["JUNGLE", "UTILITY"]);
    lobby
}

/// One of the skins a player has for a champion, the way League lists them outside a match.
pub fn owned_skin(id: i64, name: &str, owned: bool, chromas: &[(i64, bool)]) -> Value {
    let has = |owned: bool| json!({ "owned": owned, "rental": { "rented": false } });
    let chromas = chromas.iter().map(|(chroma, owned)| {
        json!({
            "championId": id / 1000,
            "colors": ["#D33528", "#DF9117"],
            "disabled": false,
            "id": chroma,
            "name": format!("{name} (Ruby)"),
            "ownership": has(*owned),
        })
    });
    json!({
        "championId": id / 1000,
        "chromas": chromas.collect::<Vec<_>>(),
        "disabled": false,
        "id": id,
        "name": name,
        "ownership": has(owned),
    })
}
