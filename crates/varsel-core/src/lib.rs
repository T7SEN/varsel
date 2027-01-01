//! What the phone shows, worked out from what League says. Also runs what the phone
//! asks for. The tray and the window are in the app.

mod alerts;
mod commands;
mod early;
mod feed;
mod live;
mod loadout;
mod patch;
mod patches;
mod reasons;
mod runes;
mod select;
mod startup;
mod timer;
mod tracker;
mod views;

pub use alerts::{Alert, AlertError, AlertResult, alert_result, build_alert};
pub use commands::CommandRunner;
pub use early::Early;
pub use feed::{Feed, in_parts};
pub use live::Live;
pub use patch::{PATCH_KEY, PatchError, PatchFile, VersionEntry, action_status, verify_patch_file};
pub use patches::{PatchSource, Patches, Signed, Web};
pub use runes::Wanted;
pub use startup::startup_check;
pub use tracker::{Clock, SystemClock, Tracker};

pub const PHASE: &str = "/lol-gameflow/v1/gameflow-phase";
pub const QUEUES: &str = "/lol-game-queues/v1/queues";
pub const LOBBY: &str = "/lol-lobby/v2/lobby";
pub const RECEIVED: &str = "/lol-lobby/v2/received-invitations";
/// What League tells the player once, such as that somebody took them out of a lobby.
pub const NOTICES: &str = "/lol-lobby/v2/notifications";
pub const SEARCH: &str = "/lol-matchmaking/v1/search";
pub const READY_CHECK: &str = "/lol-matchmaking/v1/ready-check";

pub const SELECT: &str = "/lol-champ-select/v1/session";

/// The champions League dealt the player in ARAM.
pub const CARDS: &str = "/lol-lobby-team-builder/champ-select/v1/subset-champion-list";

/// Everything about the game that's coming up. It says whether it's played without runes.
pub const GAMEFLOW: &str = "/lol-gameflow/v1/session";

/// What is read once when champion select opens: every champion's name, what League shows about
/// each one, the lanes it recommends, and which ones the player can pick.
pub const CHAMPIONS: &str = "/lol-game-data/assets/v1/champion-summary.json";
pub const GRID: &str = "/lol-champ-select/v1/all-grid-champions";
pub const LANES: &str = "/lol-perks/v1/recommended-champion-positions";
pub const PICKABLE: &str = "/lol-champ-select/v1/pickable-champion-ids";

/// Read together with those: every spell in the game, and the player's level, which some need.
pub const SPELLS: &str = "/lol-game-data/assets/v1/summoner-spells.json";
pub const PLAYER: &str = "/lol-summoner/v1/current-summoner";

/// The skins of the player's champion. `pickable-skin-ids` leaves out the default one.
pub const SKINS: &str = "/lol-champ-select/v1/skin-carousel-skins";

/// Every rune and every tree, also read together with those.
pub const RUNES: &str = "/lol-game-data/assets/v1/perks.json";
pub const TREES: &str = "/lol-game-data/assets/v1/perkstyles.json";

/// The player's rune pages, the one that's picked, and whether there's room for another one.
pub const PAGES: &str = "/lol-perks/v1/pages";
pub const CURRENT_PAGE: &str = "/lol-perks/v1/currentpage";
pub const SLOTS: &str = "/lol-perks/v1/inventory";

/// League only sends one friend at a time as an event, so this one is read instead of watched.
pub const FRIENDS: &str = "/lol-chat/v1/friends";

/// The player's two picks for Swiftplay. The lobby shows them too, and changes are put here.
pub const PICKS: &str = "/lol-lobby/v1/lobby/members/localMember/player-slots";

/// What the link has to watch for the tracker. The phase comes first: if something else arrives
/// before it, the phase couldn't be read. The queue names come before the lobby that needs them.
pub const WATCH: [&str; 13] = [
    PHASE,
    QUEUES,
    LOBBY,
    RECEIVED,
    NOTICES,
    SEARCH,
    READY_CHECK,
    CARDS,
    SELECT,
    SKINS,
    PAGES,
    CURRENT_PAGE,
    SLOTS,
];
