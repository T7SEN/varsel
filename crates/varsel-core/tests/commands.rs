//! Taps from the phone. The first half runs against the stand-in client, the second half against
//! a scripted one with a clock that can be moved.

#![allow(clippy::panic, clippy::unwrap_used)]

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{
    FRIEND_ID, Game, MY_BAN, MY_ID, MY_PICK, ban_turn, champions, check, chosen, dealt, finish,
    lobby, pick_turn, session, skin, spells, step, swaps,
};
use futures_util::future::{BoxFuture, FutureExt};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{Instant, sleep, timeout};
use varsel_core::{
    CARDS, CHAMPIONS, CommandRunner, Early, LOBBY, Live, PHASE, PICKABLE, Patches, READY_CHECK,
    SELECT, SKINS, SPELLS, WATCH,
};
use varsel_fake_client::{FakeClient, FakeResponse};
use varsel_lcu::{
    ClientApi, ClientCall, LcuError, Link, LinkConfig, LockfileSource, Lookup, Map, SwapList,
    SwapStep,
};
use varsel_protocol::{
    Action, ActionStatus, Answer, Ask, Command, CommandId, FriendStatus, FriendView, InviteId,
    InviteView, Lane, Lanes, LanesView, LobbyView, MemberView, ModeSection, ModeView, MomentId,
    Outcome, Permit, Phase, PlayerId, ReceivedView, RefuseReason, RemoteState, Spells, Swap,
    SwapKind,
};

fn refused(reason: RefuseReason) -> Outcome {
    Outcome::Refused { reason }
}

fn tap(id: &str, state: &RemoteState, ask: Ask) -> Command {
    Command {
        id: CommandId(id.into()),
        moment: state.moment.clone(),
        ask,
    }
}

// Against the stand-in client

struct Desk {
    fake: FakeClient,
    live: Live,
    runner: Arc<CommandRunner>,
}

impl Desk {
    async fn with(data: &[(&str, Value)]) -> Self {
        let fake = FakeClient::start().await;
        for (path, body) in data {
            fake.push(path, Some(body.clone()));
        }
        let (api, events) = Link::start(LinkConfig {
            lockfile: LockfileSource::At(fake.lockfile()),
            process_name: FakeClient::process_name(),
            ..LinkConfig::new(WATCH.to_vec())
        });
        let live = Live::start(api.clone(), events, Patches::none(), Early::default());
        let runner = Arc::new(CommandRunner::new(api, live.state()));
        Self { fake, live, runner }
    }

    async fn match_found() -> Self {
        let data = [
            (PHASE, json!("ReadyCheck")),
            (READY_CHECK, check("InProgress", "None", 0)),
        ];
        let desk = Self::with(&data).await;
        desk.wait_for(|state| state.ready_check.is_some()).await;
        desk
    }

    async fn wait_for(&self, wanted: impl Fn(&RemoteState) -> bool) -> RemoteState {
        let mut state = self.live.state();
        let found = timeout(Duration::from_secs(10), state.wait_for(wanted)).await;
        found.unwrap().unwrap().clone()
    }

    fn state(&self) -> RemoteState {
        self.live.state().borrow().clone()
    }

    /// Changes the client's data once it got a command, the way League does.
    async fn react(&self, path: &str, body: Value) {
        while self.fake.calls().is_empty() {
            sleep(Duration::from_millis(5)).await;
        }
        sleep(Duration::from_millis(50)).await;
        self.fake.push(path, Some(body));
    }
}

#[tokio::test]
async fn accept_is_confirmed_by_state_not_by_status() {
    let desk = Desk::match_found().await;
    let start = Instant::now();
    let outcome = desk.runner.run(tap("1", &desk.state(), Ask::ReadyAccept));
    assert_eq!(outcome.await, Outcome::NotConfirmed);
    let took = start.elapsed();
    // It waits two seconds. The rest is for a busy PC.
    assert!((1_950..3_000).contains(&took.as_millis()), "{took:?}");
    assert_eq!(desk.fake.calls().len(), 1);
}

#[tokio::test]
async fn accept_confirms_when_the_client_says_accepted() {
    let desk = Desk::match_found().await;
    let start = Instant::now();
    let accept = desk.runner.run(tap("1", &desk.state(), Ask::ReadyAccept));
    let accepted = check("InProgress", "Accepted", 0);
    let (outcome, ()) = tokio::join!(accept, desk.react(READY_CHECK, accepted));
    assert_eq!(outcome, Outcome::Confirmed);
    // Without the answer, it would be two seconds.
    assert!(start.elapsed() < Duration::from_millis(1500));
    let path = ClientCall::ReadyAccept.path().into_owned();
    let call = (ClientCall::ReadyAccept.method(), path);
    assert_eq!(desk.fake.calls(), [call]);
}

#[tokio::test]
async fn late_tap_is_refused() {
    let desk = Desk::match_found().await;
    let first = desk.state();
    desk.fake.push(PHASE, Some(json!("Matchmaking")));
    desk.fake.push(READY_CHECK, None);
    desk.fake.push(PHASE, Some(json!("ReadyCheck")));
    let next = check("InProgress", "None", 0);
    desk.fake.push(READY_CHECK, Some(next));
    desk.wait_for(|state| state.moment != first.moment && state.ready_check.is_some())
        .await;
    for (id, action) in [("1", Ask::ReadyAccept), ("2", Ask::ReadyDecline)] {
        let outcome = desk.runner.run(tap(id, &first, action)).await;
        assert_eq!(outcome, refused(RefuseReason::MomentPassed));
    }
    assert_eq!(desk.fake.calls(), []);
}

#[tokio::test]
async fn repeated_command_runs_once() {
    let desk = Desk::match_found().await;
    let command = tap("1", &desk.state(), Ask::ReadyAccept);
    // Sent twice at once, then again when it's long over.
    let accepted = check("InProgress", "Accepted", 0);
    let (first, second, ()) = tokio::join!(
        desk.runner.run(command.clone()),
        desk.runner.run(command.clone()),
        desk.react(READY_CHECK, accepted),
    );
    desk.fake.push(PHASE, Some(json!("ChampSelect")));
    desk.wait_for(|state| state.phase == Phase::ChampSelect)
        .await;
    let third = desk.runner.run(command).await;
    assert_eq!([first, second, third], [Outcome::Confirmed; 3]);
    assert_eq!(desk.fake.calls().len(), 1);
}

#[tokio::test]
async fn two_phones_disagree() {
    let desk = Desk::match_found().await;
    let state = desk.state();
    let (accept, decline, ()) = tokio::join!(
        biased;
        desk.runner.run(tap("1", &state, Ask::ReadyAccept)),
        desk.runner.run(tap("2", &state, Ask::ReadyDecline)),
        desk.react(READY_CHECK, check("InProgress", "Accepted", 0)),
    );
    assert_eq!(accept, Outcome::Confirmed);
    assert_eq!(decline, refused(RefuseReason::AlreadyAnswered));
    assert_eq!(desk.fake.calls().len(), 1);
}

#[tokio::test]
async fn league_closed_is_refused() {
    let mut desk = Desk::match_found().await;
    let before = desk.state();
    desk.fake.stop();
    let state = desk.wait_for(|state| state.phase == Phase::LeagueClosed);
    let state = state.await;
    for (id, state) in [("1", &before), ("2", &state)] {
        let outcome = desk.runner.run(tap(id, state, Ask::ReadyAccept)).await;
        assert_eq!(outcome, refused(RefuseReason::LeagueClosed));
    }
    assert_eq!(desk.fake.calls(), []);
}

#[tokio::test]
async fn action_marked_not_now_is_refused() {
    let mut body = lobby(400);
    body["localMember"]["isLeader"] = json!(false);
    body["localMember"]["allowedStartActivity"] = json!(false);
    let desk = Desk::with(&[(PHASE, json!("Lobby")), (LOBBY, body)]).await;
    let state = desk.wait_for(|state| state.lobby.is_some()).await;
    let outcome = desk.runner.run(tap("1", &state, Ask::QueueStart)).await;
    assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    assert_eq!(desk.fake.calls(), []);
}

#[tokio::test]
async fn client_error_is_reported() {
    let desk = Desk::match_found().await;
    let start = Instant::now();
    for (id, status) in [("1", 500), ("2", 400), ("3", 404)] {
        let answer = FakeResponse::status(status);
        desk.fake.respond(ClientCall::ReadyAccept, answer);
        let accept = desk.runner.run(tap(id, &desk.state(), Ask::ReadyAccept));
        assert_eq!(accept.await, refused(RefuseReason::ClientError));
    }
    assert!(
        start.elapsed() < Duration::from_millis(1900),
        "told right away"
    );
    assert_eq!(desk.fake.calls().len(), 3);
}

// Against a scripted client

/// How the scripted client answers a command.
#[derive(Clone, Copy)]
enum Reply {
    Status(u16),
    Closed,
    /// The connection broke, so nobody knows whether League got it.
    Lost,
    Never,
}

struct Script {
    reply: Reply,
    calls: Mutex<Vec<ClientCall>>,
    running: AtomicUsize,
}

impl ClientApi for Script {
    fn get(&self, _: &'static str) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("a command reads nothing");
    }

    fn player_name<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<String>, LcuError>> {
        panic!("a command reads nothing");
    }

    fn recommended_runes(
        &self,
        _: Map,
        _: i64,
        _: Option<&'static str>,
    ) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("a command reads nothing");
    }

    fn look_up(&self, what: Lookup) -> BoxFuture<'_, Result<Option<Value>, LcuError>> {
        panic!("{what:?}");
    }

    fn call(&self, call: ClientCall) -> BoxFuture<'_, Result<u16, LcuError>> {
        async move {
            self.calls.lock().unwrap().push(call);
            assert_eq!(
                self.running.fetch_add(1, Ordering::SeqCst),
                0,
                "two at once"
            );
            sleep(Duration::from_millis(20)).await;
            self.running.fetch_sub(1, Ordering::SeqCst);
            match self.reply {
                Reply::Status(status) => Ok(status),
                Reply::Closed => Err(LcuError::Closed),
                Reply::Lost => Err(LcuError::NoAnswer),
                Reply::Never => std::future::pending().await,
            }
        }
        .boxed()
    }
}

struct Scripted {
    script: Arc<Script>,
    state: watch::Sender<RemoteState>,
    runner: Arc<CommandRunner>,
}

impl Scripted {
    fn new(phase: Phase, reply: Reply) -> Self {
        let script = Arc::new(Script {
            reply,
            calls: Mutex::default(),
            running: AtomicUsize::new(0),
        });
        let (state, receiver) = watch::channel(state(phase, "first"));
        let runner = Arc::new(CommandRunner::new(script.clone(), receiver));
        Self {
            script,
            state,
            runner,
        }
    }

    async fn run(&self, id: &str, ask: Ask) -> Outcome {
        let command = tap(id, &self.state.borrow(), ask);
        self.runner.run(command).await
    }

    async fn after(&self, ms: u64, state: RemoteState) {
        sleep(Duration::from_millis(ms)).await;
        self.state.send_replace(state);
    }

    fn calls(&self) -> Vec<ClientCall> {
        self.script.calls.lock().unwrap().clone()
    }
}

/// A state in which every action is ready.
fn state(phase: Phase, moment: &str) -> RemoteState {
    let mut state = Game::closed().state();
    state.phase = phase;
    state.moment = MomentId(moment.into());
    for status in state.actions.values_mut() {
        *status = ActionStatus::Ready;
    }
    state.league.modes = [400, 420].map(mode).into();
    if phase == Phase::MatchFound {
        state.ready_check = Some(varsel_protocol::ReadyCheckView {
            remaining_ms: 9_000,
            answer: Answer::None,
        });
    }
    state
}

fn mode(queue: i64) -> ModeView {
    ModeView {
        queue,
        name: "Ranked".into(),
        section: ModeSection::SummonersRift,
    }
}

fn lanes(first: Lane, second: impl Into<Option<Lane>>) -> Ask {
    let second = second.into();
    Ask::LobbyLanes(Lanes { first, second })
}

/// A lobby in this mode and with these lanes.
fn in_lobby(queue: i64, first: Option<Lane>, second: Option<Lane>) -> RemoteState {
    let mut state = state(Phase::Lobby, "first");
    state.lobby = Some(LobbyView {
        queue: Some(queue),
        mode: "Ranked".into(),
        lanes: Some(LanesView { first, second }),
        picks: None,
        members: Vec::new(),
        invites: Vec::new(),
        open: false,
        is_leader: true,
        blocks: Vec::new(),
    });
    state
}

fn answered(moment: &str, answer: Answer) -> RemoteState {
    let mut state = state(Phase::MatchFound, moment);
    state.ready_check.as_mut().unwrap().answer = answer;
    state
}

const OK: Reply = Reply::Status(204);

#[tokio::test(start_paused = true)]
async fn every_action_has_its_own_call_and_its_own_proof() {
    use Phase::*;
    let after = |phase| state(phase, "second");
    let same = |answer| answered("first", answer);
    let cases = [
        (
            Lobby,
            Ask::QueueStart,
            ClientCall::QueueStart,
            after(InQueue),
        ),
        // A match can pop before anyone looked.
        (
            Lobby,
            Ask::QueueStart,
            ClientCall::QueueStart,
            after(MatchFound),
        ),
        (
            InQueue,
            Ask::QueueCancel,
            ClientCall::QueueCancel,
            after(Lobby),
        ),
        (
            MatchFound,
            Ask::ReadyAccept,
            ClientCall::ReadyAccept,
            same(Answer::Accepted),
        ),
        (
            MatchFound,
            Ask::ReadyAccept,
            ClientCall::ReadyAccept,
            after(ChampSelect),
        ),
        (
            MatchFound,
            Ask::ReadyDecline,
            ClientCall::ReadyDecline,
            same(Answer::Declined),
        ),
        (
            Honor,
            Ask::LobbyReturn,
            ClientCall::LobbyReturn,
            after(Lobby),
        ),
        (
            AfterGame,
            Ask::LobbyReturn,
            ClientCall::LobbyReturn,
            after(Lobby),
        ),
    ];
    for (phase, action, call, proof) in cases {
        let desk = Scripted::new(phase, OK);
        let (outcome, ()) = tokio::join!(desk.run("1", action.clone()), desk.after(300, proof));
        assert_eq!(outcome, Outcome::Confirmed, "{action:?}");
        assert_eq!(desk.calls(), [call]);
    }
}

#[tokio::test(start_paused = true)]
async fn another_change_is_no_proof() {
    use Phase::*;
    let cases = [
        (Lobby, Ask::QueueStart, state(NoLobby, "second")),
        (InQueue, Ask::QueueCancel, state(MatchFound, "second")),
        (
            MatchFound,
            Ask::ReadyAccept,
            answered("first", Answer::Declined),
        ),
        (MatchFound, Ask::ReadyAccept, state(InQueue, "second")),
        // The next match, accepted at the PC.
        (
            MatchFound,
            Ask::ReadyAccept,
            answered("second", Answer::Accepted),
        ),
        (
            MatchFound,
            Ask::ReadyDecline,
            answered("second", Answer::Declined),
        ),
        (
            MatchFound,
            Ask::ReadyDecline,
            answered("first", Answer::Accepted),
        ),
        (AfterGame, Ask::LobbyReturn, state(NoLobby, "second")),
    ];
    for (phase, action, change) in cases {
        let desk = Scripted::new(phase, OK);
        let (outcome, ()) = tokio::join!(desk.run("1", action.clone()), desk.after(300, change));
        assert_eq!(outcome, Outcome::NotConfirmed, "{action:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_call_without_an_answer_counts_only_if_the_state_changes() {
    for reply in [Reply::Lost, Reply::Never] {
        let desk = Scripted::new(Phase::MatchFound, reply);
        let start = Instant::now();
        let outcome = desk.run("1", Ask::ReadyAccept).await;
        assert_eq!(outcome, Outcome::NotConfirmed);
        // The time starts before the call, however long that takes.
        assert_eq!(start.elapsed().as_millis(), 2_000);

        let accepted = desk.after(1_500, answered("first", Answer::Accepted));
        let (outcome, ()) = tokio::join!(desk.run("2", Ask::ReadyAccept), accepted);
        assert_eq!(outcome, Outcome::Confirmed);
    }
}

#[tokio::test(start_paused = true)]
async fn league_closing_at_the_last_moment_is_refused() {
    let desk = Scripted::new(Phase::MatchFound, Reply::Closed);
    let outcome = desk.run("1", Ask::ReadyAccept).await;
    assert_eq!(outcome, refused(RefuseReason::LeagueClosed));
}

#[tokio::test(start_paused = true)]
async fn switched_off_action_is_refused() {
    let desk = Scripted::new(Phase::MatchFound, OK);
    let mut off = state(Phase::MatchFound, "first");
    let status = ActionStatus::OffThisPatch;
    off.actions.insert(Action::ReadyAccept, status);
    desk.state.send_replace(off);
    let outcome = desk.run("1", Ask::ReadyAccept).await;
    assert_eq!(outcome, refused(RefuseReason::ActionOff));
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn a_tap_that_waited_is_checked_when_its_turn_comes() {
    let desk = Scripted::new(Phase::MatchFound, OK);
    let (first, second, ()) = tokio::join!(
        biased;
        desk.run("1", Ask::ReadyAccept),
        desk.run("2", Ask::ReadyAccept),
        desk.after(1_000, state(Phase::MatchFound, "second")),
    );
    assert_eq!(first, Outcome::NotConfirmed);
    assert_eq!(second, refused(RefuseReason::MomentPassed));
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_tap_is_finished_even_if_the_phone_is_gone() {
    let desk = Scripted::new(Phase::MatchFound, OK);
    let run = desk.run("1", Ask::ReadyAccept);
    let gone = timeout(Duration::from_millis(5), run).await;
    assert!(gone.is_err());
    // The phone is back and asks again with the same ID.
    let (outcome, ()) = tokio::join!(
        desk.run("1", Ask::ReadyAccept),
        desk.after(300, answered("first", Answer::Accepted)),
    );
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_unconfirmed_tap_can_be_tried_again_with_a_new_id() {
    let desk = Scripted::new(Phase::MatchFound, OK);
    for id in ["1", "2"] {
        let outcome = desk.run(id, Ask::ReadyAccept).await;
        assert_eq!(outcome, Outcome::NotConfirmed);
    }
    assert_eq!(desk.calls().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn results_are_kept_for_ten_minutes() {
    let desk = Scripted::new(Phase::MatchFound, OK);
    desk.run("1", Ask::ReadyAccept).await;
    sleep(Duration::from_secs(599)).await;
    desk.run("1", Ask::ReadyAccept).await;
    assert_eq!(desk.calls().len(), 1);
    // Asking again doesn't keep it any longer.
    sleep(Duration::from_secs(2)).await;
    desk.run("1", Ask::ReadyAccept).await;
    assert_eq!(desk.calls().len(), 2);
}

// The lobby

#[tokio::test(start_paused = true)]
async fn a_mode_is_confirmed_when_the_lobby_has_it() {
    for before in [state(Phase::NoLobby, "first"), in_lobby(400, None, None)] {
        let desk = Scripted::new(Phase::Lobby, Reply::Status(200));
        desk.state.send_replace(before);
        let opened = in_lobby(420, None, None);
        let (outcome, ()) =
            tokio::join!(desk.run("1", Ask::LobbyMode(420)), desk.after(300, opened));
        assert_eq!(outcome, Outcome::Confirmed);
        assert_eq!(desk.calls(), [ClientCall::LobbyMode { queue: 420 }]);

        // Another mode, or only the old lobby while League still opens the new one.
        let mut early = in_lobby(400, None, None);
        early.phase = Phase::NoLobby;
        for other in [in_lobby(440, None, None), early] {
            let run = desk.run("2", Ask::LobbyMode(400));
            let (outcome, ()) = tokio::join!(run, desk.after(300, other));
            assert_eq!(outcome, Outcome::NotConfirmed);
            desk.state.send_replace(in_lobby(420, None, None));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_lobby_that_opens_slowly_still_counts() {
    let desk = Scripted::new(Phase::NoLobby, OK);
    let opened = desk.after(9_900, in_lobby(420, None, None));
    let (outcome, ()) = tokio::join!(desk.run("1", Ask::LobbyMode(420)), opened);
    assert_eq!(outcome, Outcome::Confirmed);
    let start = Instant::now();
    let outcome = desk.run("2", Ask::LobbyMode(400)).await;
    assert_eq!(outcome, Outcome::NotConfirmed);
    assert_eq!(start.elapsed(), Duration::from_secs(10));
}

#[tokio::test(start_paused = true)]
async fn accept_never_waits_for_a_mode_that_didnt_change() {
    let desk = Scripted::new(Phase::Lobby, OK);
    desk.state.send_replace(in_lobby(400, None, None));
    let start = Instant::now();
    let queued = desk.after(300, state(Phase::InQueue, "second"));
    let (outcome, ()) = tokio::join!(desk.run("1", Ask::LobbyMode(420)), queued);
    assert_eq!(outcome, Outcome::NotConfirmed);
    assert_eq!(start.elapsed(), Duration::from_millis(300));
}

#[tokio::test(start_paused = true)]
async fn a_mode_league_doesnt_offer_is_refused() {
    let desk = Scripted::new(Phase::NoLobby, OK);
    for queue in [870, 3100, -1] {
        let outcome = desk.run(&queue.to_string(), Ask::LobbyMode(queue)).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    }
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn lanes_are_confirmed_when_the_lobby_shows_them() {
    use Lane::*;
    let desk = Scripted::new(Phase::Lobby, Reply::Status(201));
    desk.state
        .send_replace(in_lobby(420, Some(Middle), Some(Top)));
    let half = in_lobby(420, Some(Bottom), Some(Top));
    let (outcome, ()) = tokio::join!(desk.run("1", lanes(Bottom, Utility)), desk.after(300, half));
    assert_eq!(outcome, Outcome::NotConfirmed);
    let both = in_lobby(420, Some(Bottom), Some(Utility));
    let (outcome, ()) = tokio::join!(desk.run("2", lanes(Bottom, Utility)), desk.after(300, both));
    assert_eq!(outcome, Outcome::Confirmed);
    let call = ClientCall::LobbyLanes {
        first: "BOTTOM",
        second: "UTILITY",
    };
    assert_eq!(desk.calls(), [call.clone(), call]);
}

#[tokio::test(start_paused = true)]
async fn the_same_lane_twice_is_refused() {
    let desk = Scripted::new(Phase::Lobby, OK);
    for (id, ask) in [
        ("1", lanes(Lane::Top, Lane::Top)),
        ("2", lanes(Lane::Top, None)),
    ] {
        let outcome = desk.run(id, ask).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    }
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn fill_first_leaves_the_second_lane_empty() {
    for (id, second) in [("1", None), ("2", Some(Lane::Top))] {
        let desk = Scripted::new(Phase::Lobby, OK);
        desk.state
            .send_replace(in_lobby(420, Some(Lane::Top), Some(Lane::Middle)));
        let run = desk.run(id, lanes(Lane::Fill, second));
        let filled = desk.after(300, in_lobby(420, Some(Lane::Fill), None));
        let (outcome, ()) = tokio::join!(run, filled);
        assert_eq!(outcome, Outcome::Confirmed);
        let call = ClientCall::LobbyLanes {
            first: "FILL",
            second: "UNSELECTED",
        };
        assert_eq!(desk.calls(), [call]);
    }
}

#[tokio::test(start_paused = true)]
async fn what_league_already_has_is_not_sent() {
    let desk = Scripted::new(Phase::Lobby, OK);
    desk.state
        .send_replace(in_lobby(420, Some(Lane::Top), Some(Lane::Middle)));
    for (id, ask) in [
        ("1", Ask::LobbyMode(420)),
        ("2", lanes(Lane::Top, Lane::Middle)),
    ] {
        assert_eq!(desk.run(id, ask).await, Outcome::Confirmed);
    }
    assert_eq!(desk.calls(), []);
}

// The group

fn member(player: PlayerId) -> MemberView {
    MemberView {
        player: Some(player),
        name: "Kestrel".into(),
        icon: None,
        lanes: Vec::new(),
        is_leader: player == MY_ID,
        is_me: player == MY_ID,
        can_invite: true,
    }
}

/// The player's own lobby with a friend in it, after this change.
fn group(change: impl FnOnce(&mut LobbyView)) -> RemoteState {
    let mut state = in_lobby(400, None, None);
    let lobby = state.lobby.as_mut().unwrap();
    lobby.members = vec![member(MY_ID), member(FRIEND_ID)];
    change(lobby);
    state
}

const SABLE: PlayerId = PlayerId(3);

fn invite(player: PlayerId, declined: bool) -> InviteView {
    InviteView {
        player,
        name: "Sable".into(),
        icon: None,
        declined,
    }
}

fn with_friend(mut state: RemoteState, player: PlayerId, status: FriendStatus) -> RemoteState {
    state.friends.push(FriendView {
        player,
        name: "Sable".into(),
        icon: None,
        status,
    });
    state
}

const fn permit(player: PlayerId, allowed: bool) -> Ask {
    Ask::LobbyPermit(Permit { player, allowed })
}

#[tokio::test(start_paused = true)]
async fn what_happens_to_the_group_is_confirmed_by_the_lobby() {
    let cases = [
        (
            Ask::LobbyOpen(true),
            ClientCall::LobbyOpen { open: true },
            group(|lobby| lobby.open = true),
        ),
        (
            Ask::LobbyInvite(SABLE),
            ClientCall::LobbyInvite { player: 3 },
            group(|lobby| lobby.invites = vec![invite(SABLE, false)]),
        ),
        // Someone can join before the invitation was ever seen.
        (
            Ask::LobbyInvite(SABLE),
            ClientCall::LobbyInvite { player: 3 },
            group(|lobby| lobby.members.push(member(SABLE))),
        ),
        (
            Ask::LobbyKick(FRIEND_ID),
            ClientCall::LobbyKick { player: 2 },
            group(|lobby| lobby.members.truncate(1)),
        ),
        (
            Ask::LobbyPromote(FRIEND_ID),
            ClientCall::LobbyPromote { player: 2 },
            group(|lobby| lobby.members[1].is_leader = true),
        ),
        (
            permit(FRIEND_ID, false),
            ClientCall::LobbyPermit {
                player: 2,
                allowed: false,
            },
            group(|lobby| lobby.members[1].can_invite = false),
        ),
        (
            Ask::LobbyLeave,
            ClientCall::LobbyLeave,
            state(Phase::NoLobby, "second"),
        ),
    ];
    for (ask, call, proof) in cases {
        let before = with_friend(group(|_| {}), SABLE, FriendStatus::Online);
        let desk = Scripted::new(Phase::Lobby, OK);
        desk.state.send_replace(before.clone());
        let (outcome, ()) = tokio::join!(desk.run("1", ask.clone()), desk.after(300, proof));
        assert_eq!(outcome, Outcome::Confirmed, "{ask:?}");
        assert_eq!(desk.calls(), [call]);

        // The lobby as it was proves nothing.
        desk.state.send_replace(before);
        let outcome = desk.run("2", ask.clone()).await;
        assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_lobby_that_is_gone_for_another_reason_proves_no_kick() {
    let desk = Scripted::new(Phase::Lobby, OK);
    for (id, after) in [("1", Phase::NoLobby), ("2", Phase::LeagueClosed)] {
        desk.state.send_replace(group(|_| {}));
        let run = desk.run(id, Ask::LobbyKick(FRIEND_ID));
        let (outcome, ()) = tokio::join!(run, desk.after(300, state(after, "second")));
        assert_eq!(outcome, Outcome::NotConfirmed, "{after:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn only_players_the_phone_can_see_are_acted_on() {
    let stranger = PlayerId(99);
    let desk = Scripted::new(Phase::Lobby, OK);
    let state = group(|lobby| lobby.members[1].is_leader = false);
    desk.state
        .send_replace(with_friend(state, SABLE, FriendStatus::InGame));
    let asks = [
        Ask::LobbyInvite(stranger),
        Ask::LobbyPromote(stranger),
        permit(stranger, false),
        Ask::LobbyKick(stranger),
        // Themselves.
        Ask::LobbyInvite(MY_ID),
        Ask::LobbyKick(MY_ID),
        Ask::LobbyPromote(MY_ID),
        permit(MY_ID, false),
        // In a game.
        Ask::LobbyInvite(SABLE),
    ];
    for (id, ask) in asks.into_iter().enumerate() {
        let outcome = desk.run(&id.to_string(), ask.clone()).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow), "{ask:?}");
    }
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn someone_who_declined_can_be_asked_again() {
    let desk = Scripted::new(Phase::Lobby, OK);
    let declined = group(|lobby| lobby.invites = vec![invite(SABLE, true)]);
    // Their list says what they're doing, so without it nobody knows whether they can come.
    let busy = with_friend(declined.clone(), SABLE, FriendStatus::InGame);
    for (id, state) in [("a", declined.clone()), ("b", busy)] {
        desk.state.send_replace(state);
        let outcome = desk.run(id, Ask::LobbyInvite(SABLE)).await;
        assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    }
    desk.state
        .send_replace(with_friend(declined, SABLE, FriendStatus::Online));
    let waiting = group(|lobby| lobby.invites = vec![invite(SABLE, false)]);
    let run = desk.run("1", Ask::LobbyInvite(SABLE));
    let (outcome, ()) = tokio::join!(run, desk.after(300, waiting));
    assert_eq!(outcome, Outcome::Confirmed);
    // A second tap changes nothing.
    let outcome = desk.run("2", Ask::LobbyInvite(SABLE)).await;
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 1);
}

// Invites from others

fn from_sable(id: &str) -> ReceivedView {
    ReceivedView {
        id: InviteId(id.into()),
        player: SABLE,
        name: "Sable".into(),
        icon: None,
        queue: Some(440),
        mode: "Ranked Flex".into(),
        can_accept: true,
    }
}

fn accept(id: &str) -> Ask {
    Ask::InviteAccept(InviteId(id.into()))
}

fn decline(id: &str) -> Ask {
    Ask::InviteDecline(InviteId(id.into()))
}

/// The same state after an invite from Sable came in.
fn invited(mut state: RemoteState) -> RemoteState {
    state.received = vec![from_sable("i-1")];
    state
}

#[tokio::test(start_paused = true)]
async fn an_accepted_invite_is_confirmed_by_its_sender_being_in_the_lobby() {
    let joined = |phase| {
        let mut state = group(|lobby| lobby.members.push(member(SABLE)));
        (state.phase, state.moment) = (phase, MomentId("second".into()));
        state
    };
    // Their leader can start the queue right away.
    for (before, after) in [
        (state(Phase::NoLobby, "first"), joined(Phase::Lobby)),
        (group(|_| {}), joined(Phase::Lobby)),
        (state(Phase::NoLobby, "first"), joined(Phase::InQueue)),
    ] {
        let desk = Scripted::new(Phase::NoLobby, OK);
        desk.state.send_replace(invited(before));
        let run = desk.run("1", accept("i-1"));
        let (outcome, ()) = tokio::join!(run, desk.after(9_900, after));
        assert_eq!(outcome, Outcome::Confirmed);
        let invite = "i-1".into();
        assert_eq!(desk.calls(), [ClientCall::InviteAccept { invite }]);
    }
}

#[tokio::test(start_paused = true)]
async fn another_lobby_or_a_match_is_no_proof_of_joining() {
    let desk = Scripted::new(Phase::NoLobby, OK);
    let mut other = group(|_| {});
    other.moment = MomentId("second".into());
    let mut queued = other.clone();
    queued.phase = Phase::InQueue;
    let cases = [
        (state(Phase::NoLobby, "first"), 10_000),
        // League can pass through this on the way from one lobby to the next.
        (state(Phase::NoLobby, "second"), 10_000),
        // The other taps would have to wait, though nothing can prove it anymore.
        (other, 300),
        (queued, 300),
        (state(Phase::MatchFound, "second"), 300),
    ];
    for (id, (after, ms)) in cases.into_iter().enumerate() {
        desk.state
            .send_replace(invited(state(Phase::NoLobby, "first")));
        let start = Instant::now();
        let id = id.to_string();
        let run = desk.run(&id, accept("i-1"));
        let (outcome, ()) = tokio::join!(run, desk.after(300, after));
        assert_eq!(outcome, Outcome::NotConfirmed);
        assert_eq!(start.elapsed().as_millis(), ms);
    }
}

#[tokio::test(start_paused = true)]
async fn a_declined_invite_is_confirmed_when_its_gone() {
    let desk = Scripted::new(Phase::NoLobby, OK);
    let before = invited(state(Phase::NoLobby, "first"));
    desk.state.send_replace(before.clone());
    let mut after = before.clone();
    after.received = vec![from_sable("i-2")];
    let (outcome, ()) = tokio::join!(desk.run("1", decline("i-1")), desk.after(300, after));
    assert_eq!(outcome, Outcome::Confirmed);
    let invite = "i-1".into();
    assert_eq!(desk.calls(), [ClientCall::InviteDecline { invite }]);

    desk.state.send_replace(before.clone());
    let outcome = desk.run("2", decline("i-1")).await;
    assert_eq!(outcome, Outcome::NotConfirmed);
    // A game that starts hides every invite.
    let started = desk.after(300, state(Phase::InGame, "second"));
    let (outcome, ()) = tokio::join!(desk.run("3", decline("i-1")), started);
    assert_eq!(outcome, Outcome::NotConfirmed);
}

#[tokio::test(start_paused = true)]
async fn only_an_invite_league_lists_is_answered() {
    let desk = Scripted::new(Phase::NoLobby, OK);
    desk.state
        .send_replace(invited(state(Phase::NoLobby, "first")));
    for (id, ask) in [("1", accept("i-2")), ("2", decline("../../lobby"))] {
        let outcome = desk.run(id, ask).await;
        assert_eq!(outcome, refused(RefuseReason::InviteGone));
    }
    // With the last one gone, the action isn't ready either.
    let mut none = state(Phase::NoLobby, "first");
    none.actions
        .insert(Action::InviteAccept, ActionStatus::NotNow);
    desk.state.send_replace(none);
    let outcome = desk.run("3", accept("i-1")).await;
    assert_eq!(outcome, refused(RefuseReason::InviteGone));

    let mut locked = invited(state(Phase::NoLobby, "first"));
    locked.received[0].can_accept = false;
    desk.state.send_replace(locked.clone());
    let outcome = desk.run("4", accept("i-1")).await;
    assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    locked
        .actions
        .insert(Action::InviteAccept, ActionStatus::OffThisPatch);
    desk.state.send_replace(locked);
    let outcome = desk.run("5", accept("i-9")).await;
    assert_eq!(outcome, refused(RefuseReason::ActionOff));
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn a_tap_that_waited_too_long_is_not_run() {
    let desk = Scripted::new(Phase::Lobby, OK);
    desk.state.send_replace(in_lobby(400, None, None));
    // The other lobby never opens, and League stays where it was.
    let start = desk.run("1", Ask::LobbyMode(420));
    let queue = async {
        sleep(Duration::from_millis(100)).await;
        desk.run("2", Ask::QueueStart).await
    };
    let (_, outcome) = tokio::join!(start, queue);
    // The phone said so 8 seconds ago. Starting the queue now would be a surprise.
    assert_eq!(outcome, Outcome::NotConfirmed);
    assert_eq!(desk.calls(), [ClientCall::LobbyMode { queue: 420 }]);
    assert_eq!(desk.run("2", Ask::QueueStart).await, Outcome::NotConfirmed);
}

#[tokio::test(start_paused = true)]
async fn a_new_match_does_not_wait_for_an_old_tap() {
    let desk = Scripted::new(Phase::InQueue, OK);
    let start = Instant::now();
    let accept = async {
        desk.after(300, state(Phase::MatchFound, "second")).await;
        let outcome = desk.run("2", Ask::ReadyAccept);
        let answer = desk.after(200, answered("second", Answer::Accepted));
        tokio::join!(outcome, answer).0
    };
    let (cancel, accept) = tokio::join!(desk.run("1", Ask::QueueCancel), accept);
    assert_eq!(cancel, Outcome::NotConfirmed);
    assert_eq!(accept, Outcome::Confirmed);
    assert_eq!(start.elapsed().as_millis(), 500);
}

#[tokio::test(start_paused = true)]
async fn another_lobby_proves_nothing() {
    let desk = Scripted::new(Phase::Lobby, OK);
    // The other lobby already has what each tap asks for.
    let mut other = group(|lobby| {
        lobby.members[1] = member(SABLE);
        lobby.members[1].is_leader = true;
        lobby.open = true;
        lobby.lanes = Some(LanesView {
            first: Some(Lane::Top),
            second: Some(Lane::Jungle),
        });
    });
    other.moment = MomentId("second".into());
    let lanes = Lanes {
        first: Lane::Top,
        second: Some(Lane::Jungle),
    };
    let asks = [
        Ask::LobbyKick(FRIEND_ID),
        Ask::LobbyOpen(true),
        Ask::LobbyLanes(lanes),
    ];
    for (id, ask) in asks.into_iter().enumerate() {
        desk.state.send_replace(group(|_| {}));
        let id = id.to_string();
        let run = desk.run(&id, ask.clone());
        let (outcome, ()) = tokio::join!(run, desk.after(300, other.clone()));
        assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
    }
}

// Champion select

/// Champion select as the tracker describes it. 1, 2 and 5 are banned in the pick turn, 3 and 4
/// are taken, and 6 can't be picked by this player.
fn selecting(session: Value) -> RemoteState {
    let mut game = Game::in_phase("ChampSelect");
    let names = [1, 2, 3, 4, 5, 6, 29, 39].map(|id| (id, "Champion"));
    game.hear(CHAMPIONS, champions(&names));
    game.hear(PICKABLE, json!([1, 2, 3, 4, 5, 29, 39]));
    game.hear(SELECT, session);
    let mut state = game.state();
    // No two games make up the same moment, but here the same turn has to keep its moment.
    state.moment = MomentId(format!("{:?}", state.champ_select.as_ref().unwrap().turn));
    state
}

fn desk_in(state: &RemoteState) -> Scripted {
    let desk = Scripted::new(Phase::ChampSelect, OK);
    desk.state.send_replace(state.clone());
    desk
}

fn choose(action: i64, champion: i64, done: bool) -> ClientCall {
    ClientCall::Choose {
        action,
        champion,
        done,
    }
}

/// The turn with this champion selected in one of its actions.
fn with_selected(mut session: Value, action: i64, champion: i64) -> RemoteState {
    step(&mut session, action)["championId"] = json!(champion);
    selecting(session)
}

fn banned(champion: i64) -> RemoteState {
    let mut session = ban_turn();
    finish(&mut session, MY_BAN, champion);
    selecting(session)
}

fn locked_in(champion: i64) -> RemoteState {
    let mut session = pick_turn();
    finish(&mut session, MY_PICK, champion);
    selecting(session)
}

#[tokio::test(start_paused = true)]
async fn choices_are_confirmed_by_the_session() {
    let wish = |champion: i64| {
        let mut session = session();
        session["myTeam"][1]["championPickIntent"] = json!(champion);
        selecting(session)
    };
    let cases = [
        (
            selecting(session()),
            Ask::ChampSelectSelect(29),
            choose(MY_PICK, 29, false),
            wish(29),
        ),
        (
            selecting(ban_turn()),
            Ask::ChampSelectSelect(29),
            choose(MY_BAN, 29, false),
            with_selected(ban_turn(), MY_BAN, 29),
        ),
        (
            selecting(ban_turn()),
            Ask::ChampSelectBan(29),
            choose(MY_BAN, 29, true),
            banned(29),
        ),
        (
            selecting(pick_turn()),
            Ask::ChampSelectLock(29),
            choose(MY_PICK, 29, true),
            locked_in(29),
        ),
    ];
    for (before, ask, call, after) in cases {
        let desk = desk_in(&before);
        let (outcome, ()) = tokio::join!(desk.run("1", ask.clone()), desk.after(120, after));
        assert_eq!(outcome, Outcome::Confirmed, "{ask:?}");
        assert_eq!(desk.calls(), [call]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_choice_league_ignores_is_not_confirmed() {
    let cases = [
        (ban_turn(), Ask::ChampSelectBan(29), None),
        // Only selected, not banned.
        (
            ban_turn(),
            Ask::ChampSelectBan(29),
            Some(with_selected(ban_turn(), MY_BAN, 29)),
        ),
        // The player did something else on the PC.
        (ban_turn(), Ask::ChampSelectBan(29), Some(banned(39))),
        (pick_turn(), Ask::ChampSelectLock(29), Some(locked_in(39))),
        (
            pick_turn(),
            Ask::ChampSelectLock(29),
            Some(with_selected(pick_turn(), MY_PICK, 29)),
        ),
    ];
    for (before, ask, after) in cases {
        let desk = desk_in(&selecting(before));
        let change = async {
            if let Some(after) = after {
                desk.after(120, after).await;
            }
        };
        let (outcome, ()) = tokio::join!(desk.run("1", ask.clone()), change);
        assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_late_ban_tap_cannot_become_a_pick() {
    let banning = selecting(ban_turn());
    let picking = selecting(pick_turn());
    let desk = desk_in(&picking);
    for ask in [Ask::ChampSelectBan(29), Ask::ChampSelectSelect(29)] {
        let id = format!("{ask:?}");
        let outcome = desk.runner.run(tap(&id, &banning, ask)).await;
        assert_eq!(outcome, refused(RefuseReason::MomentPassed));
    }
    // Even a tap that was made for this turn can't ban anymore.
    let outcome = desk.run("3", Ask::ChampSelectBan(29)).await;
    assert_eq!(outcome, refused(RefuseReason::NotAllowedNow));
    assert_eq!(desk.calls(), []);
}

#[tokio::test(start_paused = true)]
async fn a_champion_that_is_gone_is_refused() {
    let mut wanted = ban_turn();
    wanted["myTeam"][0]["championPickIntent"] = json!(3);
    finish(&mut wanted, 0, 1);
    let mut free = wanted.clone();
    free["disallowBanningTeammateHoveredChampions"] = json!(false);
    let cases = [
        // Banned by someone, banned by the other team, taken, unknown, and not owned.
        (pick_turn(), Ask::ChampSelectLock(1), false),
        (pick_turn(), Ask::ChampSelectLock(2), false),
        (pick_turn(), Ask::ChampSelectLock(3), false),
        (pick_turn(), Ask::ChampSelectSelect(4), false),
        (pick_turn(), Ask::ChampSelectLock(777), false),
        (pick_turn(), Ask::ChampSelectLock(6), false),
        (pick_turn(), Ask::ChampSelectLock(29), true),
        // A champion the player doesn't own can still be banned.
        (ban_turn(), Ask::ChampSelectBan(6), true),
        (wanted.clone(), Ask::ChampSelectBan(1), false),
        (wanted, Ask::ChampSelectBan(3), false),
        (free, Ask::ChampSelectBan(3), true),
    ];
    for (session, ask, sent) in cases {
        let desk = desk_in(&selecting(session));
        let outcome = desk.run("1", ask.clone()).await;
        let expected = match sent {
            true => Outcome::NotConfirmed,
            false => refused(RefuseReason::NotAllowedNow),
        };
        assert_eq!(outcome, expected, "{ask:?}");
        assert_eq!(desk.calls().len(), usize::from(sent), "{ask:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_lock_in_does_not_wait_behind_an_ignored_selection() {
    let desk = desk_in(&selecting(pick_turn()));
    let start = Instant::now();
    let lock = async {
        sleep(Duration::from_millis(300)).await;
        let outcome = desk.run("3", Ask::ChampSelectLock(29)).await;
        (outcome, start.elapsed().as_millis())
    };
    let (first, second, (last, took), ()) = tokio::join!(
        biased;
        desk.run("1", Ask::ChampSelectSelect(39)),
        desk.run("2", Ask::ChampSelectSelect(29)),
        lock,
        desk.after(450, locked_in(29)),
    );
    assert_eq!(
        (first, second),
        (Outcome::NotConfirmed, Outcome::NotConfirmed)
    );
    assert_eq!((last, took), (Outcome::Confirmed, 450));
    let calls = desk.calls();
    assert_eq!(calls.last(), Some(&choose(MY_PICK, 29, true)));
}

/// League shows a change about 0.1 s after it happened, and until then the one before.
#[tokio::test(start_paused = true)]
async fn going_back_to_the_choice_before_is_sent_as_well() {
    let on = |champion| with_selected(pick_turn(), MY_PICK, champion);
    let desk = desk_in(&on(29));
    let back = async {
        sleep(Duration::from_millis(30)).await;
        desk.run("2", Ask::ChampSelectSelect(29)).await
    };
    let league = async {
        desk.after(100, on(39)).await;
        desk.after(30, on(29)).await;
    };
    let (_, back, ()) = tokio::join!(
        biased;
        desk.run("1", Ask::ChampSelectSelect(39)),
        back,
        league,
    );
    assert_eq!(back, Outcome::Confirmed);
    let calls = [choose(MY_PICK, 39, false), choose(MY_PICK, 29, false)];
    assert_eq!(desk.calls(), calls);
    // Now it's certain again, so there's nothing to send.
    let again = desk.run("3", Ask::ChampSelectSelect(29)).await;
    assert_eq!(again, Outcome::Confirmed);
    assert_eq!(desk.calls().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_selection_sent_twice_does_not_end_itself() {
    let desk = desk_in(&selecting(pick_turn()));
    let (first, again, ()) = tokio::join!(
        biased;
        desk.run("1", Ask::ChampSelectSelect(29)),
        desk.run("1", Ask::ChampSelectSelect(29)),
        desk.after(500, with_selected(pick_turn(), MY_PICK, 29)),
    );
    assert_eq!((first, again), (Outcome::Confirmed, Outcome::Confirmed));
    assert_eq!(desk.calls().len(), 1);
}

// Spells, skins and swaps

/// The player has locked in Twitch, and the teammate has 3.
fn dressing() -> Value {
    let mut body = pick_turn();
    finish(&mut body, MY_PICK, 29);
    for (seat, champion) in [(0, 3), (1, 29)] {
        body["myTeam"][seat]["championId"] = json!(champion);
        body["myTeam"][seat]["spell1Id"] = json!(4);
        body["myTeam"][seat]["spell2Id"] = json!(7);
    }
    body["myTeam"][1]["selectedSkinId"] = json!(29_000);
    body["allowSkinSelection"] = json!(true);
    body
}

fn dressed(change: impl FnOnce(&mut Value)) -> RemoteState {
    let mut body = dressing();
    change(&mut body);
    let mut game = Game::in_phase("ChampSelect");
    game.hear(SPELLS, spells());
    let skins = [
        skin(29_000, "Twitch", true, &[]),
        skin(29_002, "Whistler Village Twitch", false, &[]),
        skin(
            29_055,
            "Cheddar Chief Twitch",
            true,
            &[(29_056, true), (29_057, false)],
        ),
    ];
    game.hear(SKINS, json!(skins));
    game.hear(SELECT, body);
    let mut state = game.state();
    state.moment = MomentId("champSelect-1".into());
    state
}

const fn key(first: i64, second: i64) -> Ask {
    Ask::ChampSelectSpells(Spells { first, second })
}

#[tokio::test(start_paused = true)]
async fn a_spell_and_a_skin_are_confirmed_by_the_players_entry() {
    type Change = fn(&mut Value);
    let cases: [(Ask, ClientCall, Change); 3] = [
        (
            key(4, 14),
            ClientCall::Spells {
                first: 4,
                second: 14,
            },
            |body| body["myTeam"][1]["spell2Id"] = json!(14),
        ),
        (
            Ask::ChampSelectSkin(29_055),
            ClientCall::Skin { skin: 29_055 },
            |body| body["myTeam"][1]["selectedSkinId"] = json!(29_055),
        ),
        (
            Ask::ChampSelectSkin(29_056),
            ClientCall::Skin { skin: 29_056 },
            |body| body["myTeam"][1]["selectedSkinId"] = json!(29_056),
        ),
    ];
    for (ask, call, change) in cases {
        let desk = desk_in(&dressed(|_| {}));
        let (outcome, ()) =
            tokio::join!(desk.run("1", ask.clone()), desk.after(20, dressed(change)));
        assert_eq!(outcome, Outcome::Confirmed, "{ask:?}");
        assert_eq!(desk.calls(), [call]);
        // League answers 204 to these as well.
        let desk = desk_in(&dressed(|_| {}));
        assert_eq!(desk.run("1", ask).await, Outcome::NotConfirmed);
    }
}

/// The next turn can begin before League shows the change.
#[tokio::test(start_paused = true)]
async fn a_new_turn_does_not_end_the_wait_for_a_spell() {
    let desk = desk_in(&dressed(|_| {}));
    let league = async {
        let mut next = dressed(|_| {});
        next.moment = MomentId("champSelect-2".into());
        desk.after(50, next.clone()).await;
        let mut changed = dressed(|body| body["myTeam"][1]["spell2Id"] = json!(14));
        changed.moment = next.moment;
        desk.after(50, changed).await;
    };
    let (outcome, ()) = tokio::join!(desk.run("1", key(4, 14)), league);
    assert_eq!(outcome, Outcome::Confirmed);
}

#[tokio::test(start_paused = true)]
async fn the_same_spell_twice_is_refused() {
    let refused = refused(RefuseReason::NotAllowedNow);
    // Twice the same, one from another mode, an unknown one, a skin and a chroma the player
    // doesn't have, and a skin that belongs to no champion.
    for ask in [
        key(4, 4),
        key(4, 32),
        key(999, 4),
        Ask::ChampSelectSkin(29_002),
        Ask::ChampSelectSkin(29_057),
        Ask::ChampSelectSkin(1),
    ] {
        let desk = desk_in(&dressed(|_| {}));
        assert_eq!(desk.run("1", ask.clone()).await, refused, "{ask:?}");
        assert_eq!(desk.calls(), []);
    }
}

const LISTS: [(SwapKind, SwapList, &str); 3] = [
    (SwapKind::PickOrder, SwapList::PickOrder, "pickOrderSwaps"),
    (SwapKind::Lane, SwapList::Lane, "positionSwaps"),
    (SwapKind::Champion, SwapList::Champion, "trades"),
];

/// After a pick, its place in the order can't be traded anymore.
fn nobody_picked(body: &mut Value) {
    let rounds = body["actions"].as_array_mut().unwrap().iter_mut();
    for step in rounds.flat_map(|round| round.as_array_mut().unwrap()) {
        if step["type"] == "pick" {
            step["completed"] = json!(false);
        }
    }
}

/// Both players have what the other one had.
fn traded(kind: SwapKind) -> RemoteState {
    dressed(|body| {
        let team = body["myTeam"].as_array_mut().unwrap();
        let mut trade = |name: &str| {
            let first = team[0][name].clone();
            team[0][name] = team[1][name].clone();
            team[1][name] = first;
        };
        match kind {
            SwapKind::Lane => trade("assignedPosition"),
            SwapKind::Champion => trade("championId"),
            SwapKind::PickOrder => {
                trade("cellId");
                team.reverse();
                body["localPlayerCellId"] = json!(0);
            }
        }
    })
}

#[tokio::test(start_paused = true)]
async fn an_accepted_swap_is_proven_by_what_the_player_got() {
    for (kind, list, name) in LISTS {
        let swap = Swap { kind, id: 9 };
        let with = |state: &str| {
            dressed(|body| {
                body[name] = swaps(&[(0, 9, state)]);
                if kind == SwapKind::PickOrder {
                    nobody_picked(body);
                }
            })
        };
        let call = |step| {
            [ClientCall::Swap {
                list,
                swap: 9,
                step,
            }]
        };
        let cases = [
            (
                "AVAILABLE",
                Ask::SwapAsk(swap),
                SwapStep::Request,
                with("SENT"),
            ),
            // A friend can say yes before anyone looked.
            (
                "AVAILABLE",
                Ask::SwapAsk(swap),
                SwapStep::Request,
                traded(kind),
            ),
            (
                "RECEIVED",
                Ask::SwapAccept(swap),
                SwapStep::Accept,
                traded(kind),
            ),
            (
                "RECEIVED",
                Ask::SwapDecline(swap),
                SwapStep::Decline,
                with("AVAILABLE"),
            ),
            (
                "SENT",
                Ask::SwapCancel(swap),
                SwapStep::Cancel,
                with("AVAILABLE"),
            ),
        ];
        for (before, ask, step, after) in cases {
            let desk = desk_in(&with(before));
            let (outcome, ()) = tokio::join!(desk.run("1", ask.clone()), desk.after(120, after));
            assert_eq!(outcome, Outcome::Confirmed, "{ask:?}");
            assert_eq!(desk.calls(), call(step));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_swap_league_ignores_is_not_confirmed() {
    for (kind, _, name) in LISTS {
        let swap = Swap { kind, id: 9 };
        let with = |state: &str| {
            dressed(|body| {
                body[name] = swaps(&[(0, 9, state)]);
                if kind == SwapKind::PickOrder {
                    nobody_picked(body);
                }
            })
        };
        let cases = [
            ("AVAILABLE", Ask::SwapAsk(swap), with("AVAILABLE")),
            // They asked someone else.
            ("AVAILABLE", Ask::SwapAsk(swap), with("BUSY")),
            // They took it back just before the yes.
            ("RECEIVED", Ask::SwapAccept(swap), with("AVAILABLE")),
            ("RECEIVED", Ask::SwapDecline(swap), with("RECEIVED")),
            // They said yes just before it was taken back.
            ("SENT", Ask::SwapCancel(swap), traded(kind)),
        ];
        for (before, ask, after) in cases {
            let desk = desk_in(&with(before));
            let (outcome, ()) = tokio::join!(desk.run("1", ask.clone()), desk.after(120, after));
            assert_eq!(outcome, Outcome::NotConfirmed, "{ask:?}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_swap_that_is_gone_is_refused() {
    let swap = |kind, id| Swap { kind, id };
    let state = dressed(|body| {
        body["pickOrderSwaps"] = swaps(&[(0, 9, "AVAILABLE")]);
        body["positionSwaps"] = swaps(&[(0, 9, "RECEIVED")]);
        body["trades"] = swaps(&[(0, 12, "SENT")]);
    });
    for ask in [
        Ask::SwapAccept(swap(SwapKind::PickOrder, 9)),
        Ask::SwapAsk(swap(SwapKind::Lane, 9)),
        Ask::SwapDecline(swap(SwapKind::Lane, 8)),
        Ask::SwapAsk(swap(SwapKind::PickOrder, 12)),
        Ask::SwapCancel(swap(SwapKind::Champion, 9)),
    ] {
        let desk = desk_in(&state);
        let refused = refused(RefuseReason::NotAllowedNow);
        assert_eq!(desk.run("1", ask.clone()).await, refused, "{ask:?}");
        assert_eq!(desk.calls(), []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_lock_in_does_not_wait_behind_an_ignored_spell() {
    let mut before = selecting(pick_turn());
    before.spells = dressed(|_| {}).spells;
    let ready = (Action::ChampSelectSpells, ActionStatus::Ready);
    before.actions.extend([ready]);
    let desk = desk_in(&before);
    let lock = async {
        sleep(Duration::from_millis(300)).await;
        desk.run("2", Ask::ChampSelectLock(29)).await
    };
    let start = Instant::now();
    let (spell, lock, ()) = tokio::join!(
        biased;
        desk.run("1", key(4, 7)),
        lock,
        desk.after(450, locked_in(29)),
    );
    assert_eq!((spell, lock), (Outcome::NotConfirmed, Outcome::Confirmed));
    assert_eq!(start.elapsed().as_millis(), 450);
}

// ARAM

/// `body` as the phone sees it, with 25 and 29 as the player's cards.
fn aram(body: Value) -> RemoteState {
    let mut game = Game::in_phase("ChampSelect");
    game.hear(CARDS, json!([25, 29]));
    game.hear(SELECT, body);
    let mut state = game.state();
    state.moment = MomentId("champSelect-1".into());
    state
}

/// The player has `mine` and the teammate `theirs`.
fn with_champions(mine: i64, theirs: i64, bench: &[i64]) -> Value {
    let mut body = chosen(bench);
    body["myTeam"][0]["championId"] = json!(theirs);
    body["myTeam"][1]["championId"] = json!(mine);
    body
}

#[tokio::test(start_paused = true)]
async fn only_a_card_that_was_dealt_can_be_chosen() {
    let desk = desk_in(&aram(dealt()));
    let mut locked = aram(chosen(&[29]));
    locked.champ_select.as_mut().unwrap().mine[1].champion = Some(25);
    let choose_it = desk.run("1", Ask::ChampSelectLock(25));
    let (outcome, ()) = tokio::join!(choose_it, desk.after(100, locked));
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls(), [choose(1, 25, true)]);

    let no = refused(RefuseReason::NotAllowedNow);
    // An unknown champion, one that isn't a card, and a card that's only looked at.
    for ask in [
        Ask::ChampSelectLock(777),
        Ask::ChampSelectLock(3),
        Ask::ChampSelectSelect(25),
        Ask::ChampSelectBan(25),
    ] {
        let desk = desk_in(&aram(dealt()));
        assert_eq!(desk.run("1", ask.clone()).await, no, "{ask:?}");
        assert_eq!(desk.calls(), []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_champion_is_taken_only_when_the_player_has_it() {
    let take = Ask::ChampSelectTake(25);
    let desk = desk_in(&aram(chosen(&[25, 77])));
    let league = async {
        // Something else happens first.
        desk.after(50, aram(chosen(&[25, 78]))).await;
        desk.after(50, aram(with_champions(25, 3, &[29, 78]))).await;
    };
    let (outcome, ()) = tokio::join!(desk.run("1", take.clone()), league);
    assert_eq!(outcome, Outcome::Confirmed);
    assert_eq!(desk.calls(), [ClientCall::Bench { champion: 25 }]);
    // League answers 204 to what it ignores.
    let desk = desk_in(&aram(chosen(&[25, 77])));
    assert_eq!(desk.run("1", take).await, Outcome::NotConfirmed);
}

#[tokio::test(start_paused = true)]
async fn someone_else_can_be_faster() {
    let take = Ask::ChampSelectTake(25);
    let taken = refused(RefuseReason::ChampionTaken);
    let theirs = || aram(with_champions(29, 25, &[3, 77]));
    let desk = desk_in(&theirs());
    assert_eq!(desk.run("1", take.clone()).await, taken);
    assert_eq!(desk.calls(), []);

    let before = || aram(chosen(&[25, 77]));
    for status in [204, 400, 500] {
        let desk = Scripted::new(Phase::ChampSelect, Reply::Status(status));
        desk.state.send_replace(before());
        let start = Instant::now();
        let (outcome, took) = tokio::join!(
            async { (desk.run("1", take.clone()).await, start.elapsed()) },
            desk.after(150, theirs()),
        )
        .0;
        assert_eq!(outcome, taken, "{status}");
        assert_eq!(took.as_millis(), 150);
    }
    // League didn't want it, and nobody took it.
    let desk = Scripted::new(Phase::ChampSelect, Reply::Status(500));
    desk.state.send_replace(before());
    let outcome = desk.run("1", take).await;
    assert_eq!(outcome, refused(RefuseReason::ClientError));
}

/// League says `ACCEPTED` when the player takes another champion while a request is open.
#[tokio::test(start_paused = true)]
async fn an_accepted_trade_without_the_champion_is_no_proof() {
    let swap = Swap {
        kind: SwapKind::Champion,
        id: 9,
    };
    let with = |mut body: Value, state: &str| {
        body["trades"] = swaps(&[(0, 9, state)]);
        aram(body)
    };
    for (after, expected) in [
        (with_champions(3, 29, &[25]), Outcome::Confirmed),
        (with_champions(25, 3, &[29]), Outcome::NotConfirmed),
    ] {
        let desk = desk_in(&with(chosen(&[25]), "RECEIVED"));
        let accept = desk.run("1", Ask::SwapAccept(swap));
        let (outcome, ()) = tokio::join!(accept, desk.after(120, with(after, "ACCEPTED")));
        assert_eq!(outcome, expected);
    }
}
