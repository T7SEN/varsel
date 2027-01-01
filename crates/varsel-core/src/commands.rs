use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{Mutex, watch};
use tokio::time::{Instant, timeout, timeout_at};
use varsel_lcu::{ClientApi, ClientCall, LcuError, Lookup, Map, SwapList, SwapStep};
use varsel_protocol::{
    Action, ActionStatus, Answer, Ask, Command, CommandId, DealtView, InviteId, Lane, Lanes,
    LobbyPick, LobbyView, MemberView, MomentId, Outcome, Permit, Phase, PlayerId, ReceivedView,
    RefuseReason, RemoteState, RiotId, RunePageView, RuneSave, Runes, RunesView, SeatView, Spells,
    Swap, SwapKind, SwapState, SwapView, Turn,
};

use crate::runes::{fits, perks, picked_runes, recommended_runes, same};
use crate::{PAGES, PICKS};

/// The longest name for a rune page that League lets a player type.
const LONGEST_NAME: usize = 25;
/// How long League's state gets to change, counted from when the tap arrived.
const LIMIT: Duration = Duration::from_secs(2);
/// The same for a lobby in another mode. It usually takes under a second, but League once stalled
/// and needed more than 6 seconds. The phone waits just as long.
const OPENING: Duration = Duration::from_secs(10);
/// How long a repeated command gets its first result again.
const KEPT: Duration = Duration::from_secs(600);
/// How long League gets to pick a rune page by itself after a change. It usually does.
const SETTLING: Duration = Duration::from_millis(300);
/// How long League gets to show who took a champion after it said no to the player.
const SHOWN: Duration = Duration::from_millis(500);

/// Runs what the phones ask for, one command at a time. Only rune pages have a line of their own,
/// because they can take several calls, and a ban or a lock-in can't wait for those.
pub struct CommandRunner(Arc<Runner>);

struct Runner {
    api: Arc<dyn ClientApi>,
    state: watch::Receiver<RemoteState>,
    usual: Line,
    runes: Line,
}

/// Commands that wait for each other.
#[derive(Default)]
struct Line {
    /// Holding this lock is what makes them wait.
    past: Mutex<Past>,
    /// How many taps there were in champion select, and the last one. The same tap can come twice
    /// when the phone lost its connection.
    taps: watch::Sender<(u64, Option<CommandId>)>,
}

#[derive(Default)]
struct Past {
    done: HashMap<CommandId, (Instant, Outcome)>,
    /// What was asked for last without a proof. League's state can still be about to show it, so
    /// what the state says now is no reason to leave out the next command.
    unsure: HashSet<Action>,
}

impl CommandRunner {
    /// `state` has to follow League by itself, like the one from `Live`.
    pub fn new(api: Arc<dyn ClientApi>, state: watch::Receiver<RemoteState>) -> Self {
        Self(Arc::new(Runner {
            api,
            state,
            usual: Line::default(),
            runes: Line::default(),
        }))
    }

    /// Runs a command, or returns its first result if it already ran. Needs a Tokio runtime.
    ///
    /// The command runs to its end even if nobody waits for it anymore. Otherwise a phone that
    /// lost its connection and sent the command again could run it twice.
    ///
    /// Its time runs from here, even while it waits in line. The phone counts the same way, and
    /// after that it has told the player that nothing is confirmed.
    pub async fn run(&self, command: Command) -> Outcome {
        let (runner, end) = (self.0.clone(), Instant::now() + limit(&command.ask));
        let taps = &runner.line(&command.ask).taps;
        if command.ask.action().needs_check() {
            taps.send_if_modified(|(number, last)| {
                let new = last.as_ref() != Some(&command.id);
                if new {
                    *number += 1;
                    *last = Some(command.id.clone());
                }
                new
            });
        }
        let number = taps.borrow().0;
        let task = tokio::spawn(async move { runner.run(command, end, number).await });
        task.await.unwrap_or(Outcome::NotConfirmed)
    }
}

impl Runner {
    fn line(&self, ask: &Ask) -> &Line {
        if changes_runes(ask) {
            &self.runes
        } else {
            &self.usual
        }
    }

    async fn run(&self, command: Command, end: Instant, number: u64) -> Outcome {
        let mut past = self.line(&command.ask).past.lock().await;
        past.done.retain(|_, (at, _)| at.elapsed() < KEPT);
        if let Some((_, outcome)) = past.done.get(&command.id) {
            return *outcome;
        }
        let subject = subject(&command.ask);
        let sure = !command.ask.action().needs_check() || !past.unsure.contains(&subject);
        let refusal = refusal(&self.state.borrow(), &command);
        let outcome = match refusal {
            Some(reason) => Outcome::Refused { reason },
            None if Instant::now() >= end => Outcome::NotConfirmed,
            None if changes_runes(&command.ask) => {
                self.change_runes(&command.ask, end, number, sure).await
            }
            None if let Ask::LobbyPicks(picks) = &command.ask => {
                self.change_picks(picks, &command, end).await
            }
            None if let Ask::LobbyInviteName(name) = &command.ask => {
                self.invite_by_name(name, &command, end).await
            }
            None => tokio::select! {
                biased;
                () = self.replaced(&command.ask, number) => Outcome::NotConfirmed,
                outcome = self.send(&command, end, sure) => outcome,
            },
        };
        match outcome {
            Outcome::Confirmed => past.unsure.remove(&subject),
            Outcome::NotConfirmed => past.unsure.insert(subject),
            Outcome::Refused { .. } => false,
        };
        past.done.insert(command.id, (Instant::now(), outcome));
        outcome
    }

    /// Waits until a newer tap makes this one pointless. League can ignore a selection or a spell,
    /// and then a lock-in would have to wait until the time for that one is up.
    async fn replaced(&self, ask: &Ask, number: u64) {
        let mut taps = self.line(ask).taps.subscribe();
        let last = matches!(ask, Ask::ChampSelectBan(_) | Ask::ChampSelectLock(_));
        if last
            || !ask.action().needs_check()
            || taps.wait_for(|(newest, _)| *newest > number).await.is_err()
        {
            std::future::pending::<()>().await;
        }
    }

    /// Waits until this command would act on something other than what the player saw.
    async fn passed(&self, moment: &MomentId) -> RefuseReason {
        let mut state = self.state.clone();
        match state.wait_for(|state| state.moment != *moment).await {
            Ok(state) if state.phase != Phase::LeagueClosed => RefuseReason::MomentPassed,
            _ => RefuseReason::LeagueClosed,
        }
    }

    /// Sends the command once and waits for League's state to prove that it worked. If the state
    /// is `sure` and has it already, nothing is sent.
    async fn send(&self, command: &Command, end: Instant, sure: bool) -> Outcome {
        let before = Before::read(&self.state.borrow(), &command.ask);
        let Some(call) = call(&command.ask, &self.state.borrow()) else {
            let reason = RefuseReason::NotAllowedNow;
            return Outcome::Refused { reason };
        };
        let proven = |state: &RemoteState| proves(state, &command.ask, &command.moment, &before);
        let settled = |state: &RemoteState| proven(state) || too_late(state, command);
        let taken = Outcome::Refused {
            reason: RefuseReason::ChampionTaken,
        };
        let proof = async |anew: bool| {
            let mut state = self.state.clone();
            if anew && state.wait_for(|state| !proven(state)).await.is_err() {
                return Outcome::NotConfirmed;
            }
            match state.wait_for(settled).await {
                Ok(state) if proven(&state) => Outcome::Confirmed,
                Ok(state) if lost(&state, &command.ask) => taken,
                _ => Outcome::NotConfirmed,
            }
        };
        let answered = async {
            let reply = tokio::select! {
                biased;
                outcome = proof(!sure) => return outcome,
                reply = self.api.call(call) => reply,
            };
            let reason = match reply {
                Ok(200..300) => return proof(false).await,
                // League can say no a moment before it shows who has the champion.
                Ok(_) if matches!(command.ask, Ask::ChampSelectTake(_)) => {
                    match timeout(SHOWN, proof(false)).await {
                        Ok(outcome) => return outcome,
                        Err(_) => RefuseReason::ClientError,
                    }
                }
                Ok(_) => RefuseReason::ClientError,
                Err(LcuError::Closed) => RefuseReason::LeagueClosed,
                // League may have received it, so only its state can tell.
                Err(_) => return proof(false).await,
            };
            Outcome::Refused { reason }
        };
        let outcome = timeout_at(end, answered).await;
        outcome.unwrap_or(Outcome::NotConfirmed)
    }

    async fn invite_by_name(&self, who: &RiotId, command: &Command, end: Instant) -> Outcome {
        let refused = |reason| Outcome::Refused { reason };
        let find = self.api.look_up(Lookup::Player {
            name: who.name.trim().to_owned(),
            tag: who.tag.trim().to_owned(),
        });
        let found = tokio::select! {
            biased;
            reason = self.passed(&command.moment) => return refused(reason),
            found = timeout_at(end, find) => found,
        };
        let Ok(found) = found else {
            return Outcome::NotConfirmed;
        };
        let player = match found {
            Ok(None) => return refused(RefuseReason::NoSuchPlayer),
            found => read(found).map(|player| player["summonerId"].as_u64()),
        };
        let player = match player {
            Ok(Some(player)) if player > 0 => PlayerId(player),
            Ok(_) => return refused(RefuseReason::ClientError),
            Err(reason) => return refused(reason),
        };
        let invite = Command {
            ask: Ask::LobbyInvite(player),
            ..command.clone()
        };
        let is_me = |lobby: &LobbyView| member(lobby, player).is_some_and(|member| member.is_me);
        if self.state.borrow().lobby.as_ref().is_some_and(is_me) {
            return refused(RefuseReason::NotAllowedNow);
        }
        if let Some(reason) = refusal(&self.state.borrow(), command) {
            return refused(reason);
        }
        self.send(&invite, end, true).await
    }

    /// League takes both picks as one list, so the one that stays goes back the way it was a
    /// moment ago.
    async fn change_picks(
        &self,
        picks: &[Option<LobbyPick>],
        command: &Command,
        end: Instant,
    ) -> Outcome {
        let moment = &command.moment;
        let new = tokio::select! {
            biased;
            reason = self.passed(moment) => return Outcome::Refused { reason },
            new = timeout_at(end, self.new_picks(picks)) => new,
        };
        let new = match new {
            Ok(Ok(new)) => new,
            Ok(Err(reason)) => return Outcome::Refused { reason },
            Err(_) => return Outcome::NotConfirmed,
        };
        if new.there_already {
            return Outcome::Confirmed;
        }
        if let Some(reason) = refusal(&self.state.borrow(), command) {
            return Outcome::Refused { reason };
        }
        let proven = |state: &RemoteState| {
            let lobby = state.lobby.as_ref().filter(|_| state.moment == *moment);
            let shown = lobby.and_then(|lobby| lobby.picks.as_ref());
            shown.is_some_and(|shown| {
                let mut pairs = new.wanted.iter().zip(shown);
                pairs.all(|(wanted, shown)| wanted.as_ref().is_none_or(|pick| alike(pick, shown)))
            })
        };
        let picks = Value::Array(new.slots.clone());
        let tell = self.tell(ClientCall::LobbyPicks { picks });
        match timeout_at(end, tell).await {
            Ok(Ok(())) => {}
            Ok(Err(reason)) => return Outcome::Refused { reason },
            Err(_) => return Outcome::NotConfirmed,
        }
        let mut state = self.state.clone();
        let settled = |state: &RemoteState| proven(state) || state.moment != *moment;
        match timeout_at(end, state.wait_for(settled)).await {
            Ok(Ok(state)) if proven(&state) => Outcome::Confirmed,
            _ => Outcome::NotConfirmed,
        }
    }

    async fn new_picks(&self, picks: &[Option<LobbyPick>]) -> Result<NewPicks, RefuseReason> {
        // This can take a while, so it comes before League's list.
        let mut wanted = Vec::new();
        for pick in picks {
            wanted.push(match pick {
                Some(pick) => Some(self.complete(pick).await?),
                None => None,
            });
        }
        let list = read(self.api.get(PICKS).await)?;
        let list = list.as_array().cloned().unwrap_or_default();
        let lobby = self.state.borrow().lobby.clone();
        let shown = lobby.and_then(|lobby| lobby.picks).unwrap_or_default();
        let lost = |(place, pick): (usize, &Option<LobbyPick>)| {
            let there = list.get(place).and_then(|slot| slot["championId"].as_i64());
            let shown = shown
                .get(place)
                .is_some_and(|shown| shown.champion.is_some());
            pick.is_none() && shown && there.unwrap_or_default() <= 0
        };
        // Right after a lobby opens, the list is empty for a moment. Sending it back like that
        // would take away the other pick.
        if wanted.iter().enumerate().any(lost) {
            return Err(RefuseReason::ClientError);
        }
        let mut slots = list.clone();
        while slots.len() < picks.len() {
            slots.push(json!({
                "championId": 0,
                "perks": "",
                "positionPreference": "",
                "skinId": 0,
                "spell1": 0,
                "spell2": 0,
            }));
        }
        for (slot, pick) in slots.iter_mut().zip(&wanted) {
            let Some(pick) = pick else { continue };
            slot["championId"] = json!(pick.champion);
            slot["positionPreference"] = json!(pick.lane.map(word));
            slot["skinId"] = json!(pick.skin);
            slot["spell1"] = json!(pick.spells.map(|spells| spells.first));
            slot["spell2"] = json!(pick.spells.map(|spells| spells.second));
            slot["perks"] = pick.runes.as_ref().map_or_else(|| json!(""), perks);
        }
        Ok(NewPicks {
            there_already: slots == list,
            slots,
            wanted,
        })
    }

    /// Fills in the skin and the runes that League would use by itself.
    async fn complete(&self, pick: &LobbyPick) -> Result<LobbyPick, RefuseReason> {
        let (Some(champion), Some(lane), Some(_)) = (pick.champion, pick.lane, pick.spells) else {
            return Err(RefuseReason::NotAllowedNow);
        };
        let runes = match &pick.runes {
            Some(runes) => runes.clone(),
            None => {
                let lane = word(lane);
                let usual = Lookup::UsualRunes { champion, lane };
                let usual = read(self.api.look_up(usual).await)?;
                // Without any, or with ones this version doesn't have, the player would go into
                // the match without runes.
                let book = self.state.borrow().rune_book.clone();
                let usual = picked_runes(&usual).filter(|usual| fits(&book, usual));
                usual.ok_or(RefuseReason::ClientError)?
            }
        };
        Ok(LobbyPick {
            runes: Some(runes),
            skin: Some(pick.skin.unwrap_or_else(|| default_skin(champion))),
            ..pick.clone()
        })
    }

    /// These can take more than one call. A newer tap ends the waiting, but never leaves out a
    /// call, or the player could go into the match with a page they didn't pick.
    async fn change_runes(&self, ask: &Ask, end: Instant, number: u64, sure: bool) -> Outcome {
        let waiting = Waiting {
            ask,
            end,
            number,
            sure,
        };
        let worked = match ask {
            Ask::RunesPick(page) => self.pick_page(*page, &waiting).await,
            Ask::RunesUse(runes) => self.use_recommended(runes, &waiting).await,
            Ask::RunesSave(RuneSave { page, name, runes }) => match page {
                Some(page) => {
                    self.save_page(*page, name.as_deref(), runes, &waiting)
                        .await
                }
                None => self.add_page(name.as_deref(), runes, &waiting).await,
            },
            Ask::RunesDelete(page) => self.delete_page(*page, &waiting).await,
            _ => Ok(false),
        };
        match worked {
            Ok(true) => Outcome::Confirmed,
            Ok(false) => Outcome::NotConfirmed,
            Err(reason) => Outcome::Refused { reason },
        }
    }

    async fn pick_page(&self, page: i64, waiting: &Waiting<'_>) -> Result<bool, RefuseReason> {
        let picked = |runes: &RunesView| runes.current == Some(page);
        if waiting.sure && picked(&self.state.borrow().runes) {
            return Ok(true);
        }
        self.tell(ClientCall::RunesPick { page }).await?;
        Ok(self.see(waiting, picked).await)
    }

    async fn use_recommended(
        &self,
        runes: &Runes,
        waiting: &Waiting<'_>,
    ) -> Result<bool, RefuseReason> {
        let before = self.state.borrow().clone();
        // League has one page for this. It may still have these runes.
        let mut pages = before.runes.pages.iter();
        let there = pages.find(|page| page.recommended && works(page, runes));
        if let Some(page) = there {
            return self.pick_page(page.id, waiting).await;
        }
        let me = me(&before).and_then(|me| Some((me.champion?, me.lane)));
        let (champion, lane) = me.ok_or(RefuseReason::NotAllowedNow)?;
        let select = before.champ_select.as_ref();
        let map = match select.is_some_and(|select| select.dealt.is_some()) {
            true => Map::Abyss,
            false => Map::Rift,
        };
        let list = self.api.recommended_runes(map, champion, lane.map(word));
        let Some(list) = self.in_time(waiting, list).await else {
            return Ok(false);
        };
        let list = read(list)?;
        let mut list = list.as_array().into_iter().flatten().enumerate();
        let fresh = |page: &Value| recommended_runes(page).is_some_and(|fresh| same(&fresh, runes));
        let (index, page) = list
            .find(|(_, page)| fresh(page))
            .ok_or(RefuseReason::NotAllowedNow)?;
        let keystone = runes.picks.first();
        let mut names = before.rune_book.runes.iter();
        let keystone = names.find(|rune| Some(&rune.id) == keystone);
        let keystone = keystone.map_or("", |rune| &rune.name);
        let name = format!("{keystone} {}", champion_name(&before, champion));
        // The same as when the player uses it in League's own window.
        let page = json!({
            "name": name.trim(),
            "order": before.runes.pages.len(),
            "primaryStyleId": runes.tree,
            "subStyleId": runes.second,
            "selectedPerkIds": runes.picks,
            "isTemporary": true,
            "runeRecommendationId": page["recommendationId"],
            "isRecommendationOverride": page["isRecommendationOverride"],
            "recommendationChampionId": page["recommendationChampionId"],
            "recommendationIndex": index,
        });
        self.tell(ClientCall::RunesAdd { page }).await?;
        // The page keeps its number when League changes it, so only its runes can tell.
        let changed = |view: &RunesView| {
            let mut pages = view.pages.iter();
            let page = pages.find(|page| page.recommended && works(page, runes));
            page.map(|page| page.id)
        };
        self.settle(waiting, changed).await
    }

    async fn add_page(
        &self,
        name: Option<&str>,
        runes: &Runes,
        waiting: &Waiting<'_>,
    ) -> Result<bool, RefuseReason> {
        let before = self.state.borrow().clone();
        let name = name.map(|name| free_name(&before.runes, name, None));
        let page = json!({
            "name": name.unwrap_or_else(|| new_name(&before)),
            "primaryStyleId": runes.tree,
            "subStyleId": runes.second,
            "selectedPerkIds": runes.picks,
            "current": true,
        });
        self.tell(ClientCall::RunesAdd { page }).await?;
        self.settle(waiting, new_page(&before.runes, runes)).await
    }

    async fn save_page(
        &self,
        id: i64,
        name: Option<&str>,
        runes: &Runes,
        waiting: &Waiting<'_>,
    ) -> Result<bool, RefuseReason> {
        let name = name.map(|name| free_name(&self.state.borrow().runes, name, Some(id)));
        let named = |page: &RunePageView| name.as_ref().is_none_or(|name| page.name == *name);
        let saved = |view: &RunesView| {
            let mut pages = view.pages.iter();
            let page = pages.find(|page| page.id == id && works(page, runes) && named(page));
            page.map(|page| page.id)
        };
        if waiting.sure && saved(&self.state.borrow().runes).is_some() {
            return self.pick_page(id, waiting).await;
        }
        // Everything else on the page has to stay the way League has it.
        let Some(list) = self.in_time(waiting, self.api.get(PAGES)).await else {
            return Ok(false);
        };
        let list = read(list)?;
        let mut pages = list.as_array().into_iter().flatten();
        let page = pages.find(|page| page["id"] == id);
        let mut page = page.cloned().ok_or(RefuseReason::NotAllowedNow)?;
        page["primaryStyleId"] = json!(runes.tree);
        page["subStyleId"] = json!(runes.second);
        page["selectedPerkIds"] = json!(runes.picks);
        if let Some(name) = &name {
            page["name"] = json!(name);
        }
        self.tell(ClientCall::RunesSave { id, page }).await?;
        self.settle(waiting, saved).await
    }

    async fn delete_page(&self, page: i64, waiting: &Waiting<'_>) -> Result<bool, RefuseReason> {
        let before = self.state.borrow().runes.clone();
        let in_use = before.current == Some(page);
        let mut keep = before.current;
        if in_use {
            let mut pages = before.pages.iter().filter(|one| one.valid);
            let previous = before.previous.filter(|id| *id != page);
            keep = previous.filter(|id| pages.any(|one| one.id == *id));
        }
        self.tell(ClientCall::RunesDelete { page }).await?;
        if let Some(page) = keep {
            // League can pick another page after this. The first page is gone whatever it answers
            // here, so only the state can tell how it ended.
            let picked = self.tell(ClientCall::RunesPick { page }).await;
            // Without the page in use, there's nothing the player has to get back.
            keep = keep.filter(|_| !in_use || picked.is_ok());
        }
        let gone = |runes: &RunesView| {
            let kept = keep.is_none() || runes.current == keep;
            kept && !runes.pages.iter().any(|one| one.id == page)
        };
        Ok(self.see(waiting, gone).await)
    }

    /// Waits for a changed page, and picks it if League doesn't do that by itself.
    async fn settle(
        &self,
        waiting: &Waiting<'_>,
        find: impl Fn(&RunesView) -> Option<i64>,
    ) -> Result<bool, RefuseReason> {
        if !self.see(waiting, |runes| find(runes).is_some()).await {
            return Ok(false);
        }
        let mut state = self.state.clone();
        let picked = state.wait_for(|state| {
            let page = find(&state.runes);
            page.is_some() && page == state.runes.current
        });
        if matches!(timeout(SETTLING, picked).await, Ok(Ok(_))) {
            return Ok(true);
        }
        let page = find(&self.state.borrow().runes);
        match page {
            Some(page) => self.pick_page(page, waiting).await,
            None => Ok(false),
        }
    }

    async fn tell(&self, call: ClientCall) -> Result<(), RefuseReason> {
        match self.api.call(call).await {
            Ok(200..300) => Ok(()),
            Ok(_) => Err(RefuseReason::ClientError),
            Err(LcuError::Closed) => Err(RefuseReason::LeagueClosed),
            // League may have received it, so only its state can tell.
            Err(_) => Ok(()),
        }
    }

    /// For what League has to be asked before anything is changed. `None` if it took too long, or
    /// if there's a newer tap.
    async fn in_time<T>(
        &self,
        waiting: &Waiting<'_>,
        answer: impl Future<Output = T>,
    ) -> Option<T> {
        tokio::select! {
            biased;
            () = self.replaced(waiting.ask, waiting.number) => None,
            answer = timeout_at(waiting.end, answer) => answer.ok(),
        }
    }

    /// Whether League's state shows this in time.
    async fn see(&self, waiting: &Waiting<'_>, proven: impl Fn(&RunesView) -> bool) -> bool {
        let mut state = self.state.clone();
        let seen =
            state.wait_for(|state| state.phase != Phase::ChampSelect || proven(&state.runes));
        let seen = async {
            match timeout_at(waiting.end, seen).await {
                Ok(Ok(state)) => state.phase == Phase::ChampSelect,
                _ => false,
            }
        };
        tokio::select! {
            biased;
            seen = seen => seen,
            () = self.replaced(waiting.ask, waiting.number) => false,
        }
    }
}

/// Both Swiftplay picks for League, and what the lobby has to show after that.
struct NewPicks {
    slots: Vec<Value>,
    wanted: Vec<Option<LobbyPick>>,
    there_already: bool,
}

/// The number League gives the skin that every champion has.
fn default_skin(champion: i64) -> i64 {
    champion.saturating_mul(1000)
}

fn alike(one: &LobbyPick, other: &LobbyPick) -> bool {
    let parts = |pick: &LobbyPick| (pick.champion, pick.lane, pick.spells, pick.skin);
    let runes = match (&one.runes, &other.runes) {
        (Some(one), Some(other)) => same(one, other),
        (None, None) => true,
        _ => false,
    };
    runes && parts(one) == parts(other)
}

/// How long a command for runes may wait, and what it waits for.
struct Waiting<'a> {
    ask: &'a Ask,
    end: Instant,
    number: u64,
    /// Whether the state can be trusted to have the last change.
    sure: bool,
}

/// What a command changes. Several can change the same thing.
fn subject(ask: &Ask) -> Action {
    match ask.action() {
        Action::ChampSelectBan | Action::ChampSelectLock => Action::ChampSelectSelect,
        Action::RunesUse | Action::RunesSave | Action::RunesDelete => Action::RunesPick,
        action => action,
    }
}

fn changes_runes(ask: &Ask) -> bool {
    matches!(
        ask,
        Ask::RunesPick(_) | Ask::RunesUse(_) | Ask::RunesSave(_) | Ask::RunesDelete(_)
    )
}

fn read(answer: Result<Option<Value>, LcuError>) -> Result<Value, RefuseReason> {
    match answer {
        Ok(Some(body)) => Ok(body),
        Err(LcuError::Closed) => Err(RefuseReason::LeagueClosed),
        Ok(None) | Err(_) => Err(RefuseReason::ClientError),
    }
}

/// Whether a page has these runes and League can use it.
fn works(page: &RunePageView, runes: &Runes) -> bool {
    page.valid && same(&page.runes, runes)
}

/// Finds the page with these runes that wasn't there before.
fn new_page<'a>(
    before: &'a RunesView,
    runes: &'a Runes,
) -> impl Fn(&RunesView) -> Option<i64> + 'a {
    move |view| {
        let old = |page: &RunePageView| before.pages.iter().any(|old| old.id == page.id);
        let mut pages = view.pages.iter();
        let page = pages.find(|page| !old(page) && works(page, runes));
        page.map(|page| page.id)
    }
}

fn champion_name(state: &RemoteState, champion: i64) -> &str {
    let mut champions = state.champions.iter();
    let champion = champions.find(|one| one.id == champion);
    champion.map_or("", |champion| &champion.name)
}

/// What the player typed, with a number if another page has that name, the way League does it.
fn free_name(view: &RunesView, name: &str, own: Option<i64>) -> String {
    let name = name.trim();
    let others = view.pages.iter().filter(|page| Some(page.id) != own);
    let others: Vec<_> = others.map(|page| page.name.trim().to_lowercase()).collect();
    let numbered = (1..).map(|number| {
        let end = format!(" ({number})");
        let mut start = name.to_owned();
        while length(&start) + length(&end) > LONGEST_NAME {
            start.pop();
        }
        start + &end
    });
    let mut names = std::iter::once(name.to_owned()).chain(numbered);
    let free = |name: &String| !others.contains(&name.to_lowercase());
    names.find(free).unwrap_or_default()
}

/// The way the text field in League's own window counts.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The champion's name, with a number if there is a page with that one.
fn new_name(state: &RemoteState) -> String {
    let champion = me(state).and_then(|me| me.champion);
    let name = champion.map_or("", |champion| champion_name(state, champion));
    let name = if name.is_empty() { "Rune page" } else { name };
    let taken = |name: &str| state.runes.pages.iter().any(|page| page.name == name);
    let numbered = (2..).map(|number| format!("{name} {number}"));
    let mut names = std::iter::once(name.to_owned()).chain(numbered);
    names.find(|name| !taken(name)).unwrap_or_default()
}

/// Why a command can't run now.
fn refusal(state: &RemoteState, command: &Command) -> Option<RefuseReason> {
    if state.phase == Phase::LeagueClosed {
        return Some(RefuseReason::LeagueClosed);
    }
    if state.moment != command.moment {
        return Some(RefuseReason::MomentPassed);
    }
    let action = command.ask.action();
    let answers = matches!(action, Action::ReadyAccept | Action::ReadyDecline);
    let check = state.ready_check.as_ref();
    if answers && check.is_some_and(|check| check.answer != Answer::None) {
        return Some(RefuseReason::AlreadyAnswered);
    }
    let status = state.actions.get(&action);
    if let Ask::InviteAccept(id) | Ask::InviteDecline(id) = &command.ask
        && status != Some(&ActionStatus::OffThisPatch)
        && received(state, id).is_none()
    {
        return Some(RefuseReason::InviteGone);
    }
    if status != Some(&ActionStatus::OffThisPatch) && lost(state, &command.ask) {
        return Some(RefuseReason::ChampionTaken);
    }
    match status {
        Some(ActionStatus::Ready) if !makes_sense(state, &command.ask) => {
            Some(RefuseReason::NotAllowedNow)
        }
        Some(ActionStatus::Ready) => None,
        Some(ActionStatus::OffThisPatch) => Some(RefuseReason::ActionOff),
        Some(ActionStatus::NotNow) | None => Some(RefuseReason::NotAllowedNow),
    }
}

/// Whether the choice that came with an action is one the phone offers.
fn makes_sense(state: &RemoteState, ask: &Ask) -> bool {
    match ask {
        Ask::LobbyMode(queue) => state.league.modes.iter().any(|mode| mode.queue == *queue),
        Ask::LobbyLanes(Lanes { first, second }) => {
            *first == Lane::Fill || second.is_some_and(|second| second != *first)
        }
        Ask::LobbyInvite(player) => can_invite(state, *player),
        Ask::LobbyInviteName(RiotId { name, tag }) => {
            !name.trim().is_empty() && !tag.trim().is_empty()
        }
        Ask::LobbyPicks(picks) => {
            let shown = state.lobby.as_ref().and_then(|lobby| lobby.picks.as_ref());
            shown.is_some_and(|shown| {
                let mut pairs = picks.iter().zip(shown);
                shown.len() == picks.len()
                    && picks.iter().any(Option::is_some)
                    && pairs.all(|(pick, shown)| {
                        pick.as_ref().is_none_or(|pick| can_use(state, pick, shown))
                    })
            })
        }
        Ask::LobbyKick(player)
        | Ask::LobbyPromote(player)
        | Ask::LobbyPermit(Permit { player, .. }) => {
            let lobby = state.lobby.as_ref();
            let member = lobby.and_then(|lobby| member(lobby, *player));
            member.is_some_and(|member| !member.is_me)
        }
        Ask::InviteAccept(id) => received(state, id).is_some_and(|invite| invite.can_accept),
        Ask::ChampSelectSelect(id) | Ask::ChampSelectBan(id) | Ask::ChampSelectLock(id) => {
            can_choose(state, *id)
        }
        Ask::ChampSelectTake(id) => {
            let on_bench = dealt(state).is_some_and(|dealt| dealt.bench.contains(id));
            on_bench || me(state).is_some_and(|me| me.champion == Some(*id))
        }
        Ask::ChampSelectSpells(Spells { first, second }) => can_take(state, *first, *second),
        Ask::ChampSelectSkin(id) => can_wear(state, *id),
        Ask::SwapAsk(swap) => swap_state(state, swap) == Some(SwapState::Ready),
        Ask::SwapAccept(swap) | Ask::SwapDecline(swap) => {
            swap_state(state, swap) == Some(SwapState::Offered)
        }
        Ask::SwapCancel(swap) => swap_state(state, swap) == Some(SwapState::Asked),
        Ask::RunesPick(id) => page(state, *id).is_some_and(|page| page.valid),
        Ask::RunesUse(runes) => state.runes.recommended.contains(runes),
        Ask::RunesSave(RuneSave {
            page: id,
            name,
            runes,
        }) => {
            let place = match id {
                Some(id) => page(state, *id).is_some_and(|page| page.can_edit),
                None => state.runes.has_room,
            };
            let named = name.as_ref().is_none_or(|name| {
                let name = name.trim();
                !name.is_empty() && length(name) <= LONGEST_NAME
            });
            place && named && fits(&state.rune_book, runes)
        }
        Ask::RunesDelete(id) => page(state, *id).is_some_and(|page| page.can_delete),
        _ => true,
    }
}

fn can_take(state: &RemoteState, first: i64, second: i64) -> bool {
    let there = |id: i64| state.spells.iter().any(|spell| spell.id == id);
    first != second && there(first) && there(second)
}

fn can_wear(state: &RemoteState, id: i64) -> bool {
    let mut owned = state.skins.iter().filter(|skin| skin.owned);
    owned.any(|skin| skin.id == id || skin.chromas.iter().any(|one| one.id == id))
}

/// Whether this can be the pick for Swiftplay that is `shown` now.
fn can_use(state: &RemoteState, pick: &LobbyPick, shown: &LobbyPick) -> bool {
    let (Some(champion), Some(lane), Some(spells)) = (pick.champion, pick.lane, pick.spells) else {
        return false;
    };
    let mut champions = state.champions.iter();
    let playable = champions.any(|one| one.id == champion && one.can_pick && !one.disabled);
    let skin = pick.skin.is_none_or(|skin| {
        let kept = shown.champion == Some(champion) && shown.skin == Some(skin);
        kept || skin == default_skin(champion)
            || (skin.div_euclid(1000) == champion && can_wear(state, skin))
    });
    let runes = pick.runes.as_ref();
    playable
        && lane != Lane::Fill
        && can_take(state, spells.first, spells.second)
        && runes.is_none_or(|runes| fits(&state.rune_book, runes))
        && skin
}

/// Whether the phone shows this champion as one the player can take in this turn.
fn can_choose(state: &RemoteState, id: i64) -> bool {
    let Some(select) = &state.champ_select else {
        return false;
    };
    // League deals no champion that can't be played.
    if let Some(dealt) = &select.dealt {
        return dealt.cards.contains(&id);
    }
    let mut champions = state.champions.iter();
    let Some(champion) = champions.find(|one| one.id == id && !one.disabled) else {
        return false;
    };
    let seats = || select.mine.iter().chain(&select.theirs);
    let banned = seats().any(|seat| seat.ban == Some(id));
    let others = |seat: &&SeatView| !seat.is_me && seat.champion == Some(id);
    match select.turn {
        Turn::Ban => {
            let wanted = select.mine.iter().any(|seat| others(&seat));
            !banned && !(select.ally_picks_safe && wanted)
        }
        _ => {
            let taken = seats().filter(others).any(|seat| seat.locked);
            champion.can_pick && !banned && !taken
        }
    }
}

fn page(state: &RemoteState, id: i64) -> Option<&RunePageView> {
    state.runes.pages.iter().find(|page| page.id == id)
}

fn dealt(state: &RemoteState) -> Option<&DealtView> {
    state.champ_select.as_ref()?.dealt.as_ref()
}

/// Whether someone else on the team has the champion that the player wanted to take.
fn lost(state: &RemoteState, ask: &Ask) -> bool {
    let Ask::ChampSelectTake(champion) = ask else {
        return false;
    };
    let mine = me(state).is_some_and(|me| me.champion == Some(*champion));
    dealt(state).is_some_and(|dealt| !mine && !dealt.bench.contains(champion))
}

fn me(state: &RemoteState) -> Option<&SeatView> {
    let select = state.champ_select.as_ref()?;
    select.mine.iter().find(|seat| seat.is_me)
}

/// The teammate a swap is with.
fn partner<'a>(state: &'a RemoteState, swap: &Swap) -> Option<&'a SeatView> {
    let select = state.champ_select.as_ref()?;
    let mut seats = select.mine.iter();
    seats.find(|seat| seat.swaps.iter().any(|one| is(one, swap)))
}

fn is(view: &SwapView, swap: &Swap) -> bool {
    (view.kind, view.id) == (swap.kind, swap.id)
}

/// `None` when nothing can be done with it anymore.
fn swap_state(state: &RemoteState, swap: &Swap) -> Option<SwapState> {
    let mut swaps = partner(state, swap)?.swaps.iter();
    swaps.find(|one| is(one, swap)).map(|one| one.state)
}

/// What the two players of a swap trade.
#[derive(PartialEq, Eq)]
enum Held {
    Seat(i64),
    Lane(Lane),
    Champion(i64),
}

fn held(seat: &SeatView, kind: SwapKind) -> Option<Held> {
    match kind {
        SwapKind::PickOrder => Some(Held::Seat(seat.cell)),
        SwapKind::Lane => seat.lane.map(Held::Lane),
        SwapKind::Champion => seat.champion.map(Held::Champion),
    }
}

/// What has to be known from before a command to see whether it worked.
#[derive(Default)]
struct Before {
    /// Who sent the invite.
    sender: Option<PlayerId>,
    /// What the teammate had.
    theirs: Option<Held>,
}

impl Before {
    fn read(state: &RemoteState, ask: &Ask) -> Self {
        match ask {
            Ask::InviteAccept(id) => Self {
                sender: received(state, id).map(|invite| invite.player),
                theirs: None,
            },
            Ask::SwapAsk(swap) | Ask::SwapAccept(swap) | Ask::SwapCancel(swap) => Self {
                sender: None,
                theirs: partner(state, swap).and_then(|seat| held(seat, swap.kind)),
            },
            _ => Self::default(),
        }
    }
}

fn received<'a>(state: &'a RemoteState, id: &InviteId) -> Option<&'a ReceivedView> {
    state.received.iter().find(|invite| invite.id == *id)
}

/// Whether the phone shows this player as someone to invite. One who has joined or whose invite is
/// still open counts too, and then nothing is sent.
fn can_invite(state: &RemoteState, player: PlayerId) -> bool {
    let mut friends = state.friends.iter();
    let friend = friends.any(|friend| friend.player == player && friend.status.can_join());
    let known = state.lobby.as_ref().is_some_and(|lobby| {
        let joined = member(lobby, player).is_some_and(|member| !member.is_me);
        joined
            || lobby
                .invites
                .iter()
                .any(|invite| invite.player == player && !invite.declined)
    });
    friend || known
}

fn member(lobby: &LobbyView, player: PlayerId) -> Option<&MemberView> {
    let mut members = lobby.members.iter();
    members.find(|member| member.player == Some(player))
}

/// `None` when the player has nothing open in champion select. Some commands have their own calls.
fn call(ask: &Ask, state: &RemoteState) -> Option<ClientCall> {
    let choose = |champion: &i64, done| {
        Some(ClientCall::Choose {
            action: state.champ_select.as_ref()?.action?,
            champion: *champion,
            done,
        })
    };
    Some(match ask {
        Ask::ChampSelectSelect(champion) => return choose(champion, false),
        Ask::ChampSelectBan(champion) | Ask::ChampSelectLock(champion) => {
            return choose(champion, true);
        }
        Ask::ChampSelectTake(champion) => ClientCall::Bench {
            champion: *champion,
        },
        Ask::ChampSelectSpells(Spells { first, second }) => ClientCall::Spells {
            first: *first,
            second: *second,
        },
        Ask::ChampSelectSkin(skin) => ClientCall::Skin { skin: *skin },
        Ask::SwapAsk(swap) => swap_call(swap, SwapStep::Request),
        Ask::SwapAccept(swap) => swap_call(swap, SwapStep::Accept),
        Ask::SwapDecline(swap) => swap_call(swap, SwapStep::Decline),
        Ask::SwapCancel(swap) => swap_call(swap, SwapStep::Cancel),
        Ask::QueueStart => ClientCall::QueueStart,
        Ask::QueueCancel => ClientCall::QueueCancel,
        Ask::ReadyAccept => ClientCall::ReadyAccept,
        Ask::ReadyDecline => ClientCall::ReadyDecline,
        Ask::LobbyReturn => ClientCall::LobbyReturn,
        Ask::LobbyMode(queue) => ClientCall::LobbyMode { queue: *queue },
        Ask::LobbyLanes(Lanes { first, second }) => ClientCall::LobbyLanes {
            first: word(*first),
            second: second
                .filter(|_| *first != Lane::Fill)
                .map_or("UNSELECTED", word),
        },
        Ask::LobbyLeave => ClientCall::LobbyLeave,
        Ask::LobbyOpen(open) => ClientCall::LobbyOpen { open: *open },
        Ask::LobbyInvite(player) => ClientCall::LobbyInvite { player: player.0 },
        Ask::LobbyKick(player) => ClientCall::LobbyKick { player: player.0 },
        Ask::LobbyPromote(player) => ClientCall::LobbyPromote { player: player.0 },
        Ask::LobbyPermit(Permit { player, allowed }) => ClientCall::LobbyPermit {
            player: player.0,
            allowed: *allowed,
        },
        Ask::InviteAccept(InviteId(invite)) => ClientCall::InviteAccept {
            invite: invite.clone(),
        },
        Ask::InviteDecline(InviteId(invite)) => ClientCall::InviteDecline {
            invite: invite.clone(),
        },
        Ask::LobbyInviteName(_)
        | Ask::LobbyPicks(_)
        | Ask::RunesPick(_)
        | Ask::RunesUse(_)
        | Ask::RunesSave(_)
        | Ask::RunesDelete(_) => return None,
    })
}

fn swap_call(swap: &Swap, step: SwapStep) -> ClientCall {
    ClientCall::Swap {
        list: match swap.kind {
            SwapKind::PickOrder => SwapList::PickOrder,
            SwapKind::Lane => SwapList::Lane,
            SwapKind::Champion => SwapList::Champion,
        },
        swap: swap.id,
        step,
    }
}

pub fn word(lane: Lane) -> &'static str {
    match lane {
        Lane::Top => "TOP",
        Lane::Jungle => "JUNGLE",
        Lane::Middle => "MIDDLE",
        Lane::Bottom => "BOTTOM",
        Lane::Utility => "UTILITY",
        Lane::Fill => "FILL",
    }
}

fn limit(ask: &Ask) -> Duration {
    match ask {
        // Riot's servers have to find the player first.
        Ask::LobbyMode(_) | Ask::InviteAccept(_) | Ask::LobbyInviteName(_) => OPENING,
        _ => LIMIT,
    }
}

/// Whether waiting has become pointless. Every other tap comes after this one in line, and a new
/// match can't wait.
fn too_late(state: &RemoteState, Command { ask, moment, .. }: &Command) -> bool {
    let matched = matches!(
        state.phase,
        Phase::InQueue | Phase::MatchFound | Phase::ChampSelect | Phase::InGame
    );
    let lobby = state.phase == Phase::Lobby && state.lobby.is_some();
    match ask {
        Ask::LobbyMode(_) => matched,
        // Whoever sent it may have left their lobby before the player got there.
        Ask::InviteAccept(_) => matched || (lobby && state.moment != *moment),
        Ask::ChampSelectTake(_) => state.phase != Phase::ChampSelect || lost(state, ask),
        // The next turn can begin before League shows one of these.
        Ask::ChampSelectSpells(_)
        | Ask::ChampSelectSkin(_)
        | Ask::SwapAsk(_)
        | Ask::SwapAccept(_)
        | Ask::SwapDecline(_)
        | Ask::SwapCancel(_) => state.phase != Phase::ChampSelect,
        // The turn is over.
        _ if ask.action().needs_check() => state.moment != *moment,
        _ => state.phase == Phase::MatchFound && state.moment != *moment,
    }
}

/// Whether the state shows that what was asked for in `moment` worked.
fn proves(state: &RemoteState, ask: &Ask, moment: &MomentId, before: &Before) -> bool {
    // An answer to the next match says nothing about this one.
    let check = state.ready_check.as_ref();
    let check = check.filter(|_| state.moment == *moment);
    let answered = |answer| check.is_some_and(|check| check.answer == answer);
    let lobby = state.lobby.as_ref();
    let lobby = lobby.filter(|_| state.phase == Phase::Lobby);
    // The player may have gone to another lobby on the PC, which can look as if this worked.
    let same_lobby = lobby.filter(|_| state.moment == *moment);
    match ask {
        // A match can pop so soon that the queue itself was never seen.
        Ask::QueueStart => matches!(state.phase, Phase::InQueue | Phase::MatchFound),
        Ask::QueueCancel | Ask::LobbyReturn => state.phase == Phase::Lobby,
        Ask::ReadyAccept => answered(Answer::Accepted) || state.phase == Phase::ChampSelect,
        Ask::ReadyDecline => answered(Answer::Declined),
        Ask::LobbyMode(queue) => lobby.is_some_and(|lobby| lobby.queue == Some(*queue)),
        Ask::LobbyLanes(Lanes { first, second }) => {
            let lanes = same_lobby.and_then(|lobby| lobby.lanes);
            lanes.is_some_and(|lanes| {
                lanes.first == Some(*first) && (*first == Lane::Fill || lanes.second == *second)
            })
        }
        Ask::LobbyLeave => state.phase == Phase::NoLobby,
        Ask::LobbyOpen(open) => same_lobby.is_some_and(|lobby| lobby.open == *open),
        Ask::LobbyInvite(player) => same_lobby.is_some_and(|lobby| {
            let mut invites = lobby.invites.iter();
            let waiting = invites.any(|invite| invite.player == *player && !invite.declined);
            waiting || member(lobby, *player).is_some()
        }),
        Ask::LobbyKick(player) => same_lobby.is_some_and(|lobby| member(lobby, *player).is_none()),
        Ask::LobbyPromote(player) => {
            let member = same_lobby.and_then(|lobby| member(lobby, *player));
            member.is_some_and(|member| member.is_leader)
        }
        Ask::LobbyPermit(Permit { player, allowed }) => {
            let member = same_lobby.and_then(|lobby| member(lobby, *player));
            member.is_some_and(|member| member.can_invite == *allowed)
        }
        // Their leader can start the queue before anyone looked.
        Ask::InviteAccept(_) => {
            let there = matches!(
                state.phase,
                Phase::Lobby | Phase::InQueue | Phase::MatchFound
            );
            let lobby = state.lobby.as_ref().filter(|_| there);
            let sender = lobby
                .zip(before.sender)
                .and_then(|(lobby, from)| member(lobby, from));
            sender.is_some()
        }
        Ask::ChampSelectSelect(champion) => {
            let select = state.champ_select.as_ref();
            let select = select.filter(|_| state.moment == *moment);
            select.is_some_and(|select| select.chosen == Some(*champion))
        }
        // The next turn has already begun when these show up.
        Ask::ChampSelectBan(champion) => me(state).is_some_and(|me| me.ban == Some(*champion)),
        Ask::ChampSelectLock(champion) => {
            me(state).is_some_and(|me| me.locked && me.champion == Some(*champion))
        }
        // League shows this one only in the player's own entry.
        Ask::ChampSelectTake(champion) => {
            me(state).is_some_and(|me| me.champion == Some(*champion))
        }
        // None of these depend on the turn, and an accepted swap can start a new one.
        Ask::ChampSelectSpells(spells) => me(state).is_some_and(|me| me.spells == Some(*spells)),
        Ask::ChampSelectSkin(skin) => {
            let select = state.champ_select.as_ref();
            select.is_some_and(|select| select.skin == Some(*skin))
        }
        Ask::SwapAsk(swap) => {
            swap_state(state, swap) == Some(SwapState::Asked) || traded(state, swap, before)
        }
        Ask::SwapAccept(swap) => traded(state, swap, before),
        Ask::SwapDecline(swap) => {
            state.champ_select.is_some() && swap_state(state, swap) != Some(SwapState::Offered)
        }
        Ask::SwapCancel(swap) => {
            let open = swap_state(state, swap) == Some(SwapState::Asked);
            // The other player may have said yes just before.
            state.champ_select.is_some() && !open && !traded(state, swap, before)
        }
        // These wait for their own proof.
        Ask::LobbyInviteName(_)
        | Ask::LobbyPicks(_)
        | Ask::RunesPick(_)
        | Ask::RunesUse(_)
        | Ask::RunesSave(_)
        | Ask::RunesDelete(_) => false,
        // The other phases show no invites at all.
        Ask::InviteDecline(id) => {
            matches!(state.phase, Phase::NoLobby | Phase::Lobby) && received(state, id).is_none()
        }
    }
}

/// Whether the player has what the teammate had before.
fn traded(state: &RemoteState, swap: &Swap, before: &Before) -> bool {
    let mine = me(state).and_then(|me| held(me, swap.kind));
    mine.is_some() && mine == before.theirs
}
