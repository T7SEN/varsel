//! What the player takes into the match besides the champion: the spells and the skins League has.

use serde_json::Value;
use varsel_protocol::{ChromaView, SkinView, SpellView};

use crate::views::{list, owns, text};

/// Each part can be missing.
#[derive(Default)]
pub struct Loadout {
    spells: Vec<Spell>,
    /// The player's level. A new player can't take every spell.
    level: Option<u64>,
    skins: Vec<Skin>,
    /// The skins of the champion the player is choosing for Swiftplay. League has them elsewhere.
    wardrobe: Vec<Skin>,
}

struct Spell {
    level: u64,
    modes: Vec<String>,
    view: SpellView,
}

struct Skin {
    champion: i64,
    view: SkinView,
}

impl Loadout {
    pub fn hear_spells(&mut self, body: Option<&Value>) {
        let Some(body) = body else { return };
        self.spells = list(body).filter_map(Spell::read).collect();
    }

    pub fn hear_player(&mut self, body: Option<&Value>) {
        let level = body.and_then(|body| body["summonerLevel"].as_u64());
        self.level = level.or(self.level);
    }

    pub fn hear_skins(&mut self, body: Option<&Value>) {
        self.skins = body
            .map(|body| list(body).filter_map(Skin::read).collect())
            .unwrap_or_default();
        self.skins.sort_by_key(|skin| !skin.view.owned);
    }

    pub fn hear_wardrobe(&mut self, body: &Value) {
        self.wardrobe = list(body).filter_map(Skin::read).collect();
        self.wardrobe.sort_by_key(|skin| !skin.view.owned);
    }

    /// The spells the player can take in this mode, by League's word for it.
    pub fn spells(&self, mode: &str) -> Vec<SpellView> {
        let spells = self.spells.iter();
        let spells = spells.filter(|spell| spell.modes.iter().any(|one| one == mode));
        let spells = spells.filter(|spell| self.level.is_none_or(|level| spell.level <= level));
        spells.map(|spell| spell.view.clone()).collect()
    }

    /// The skins of this champion. League sends them a moment after the lock-in.
    pub fn skins(&self, champion: i64) -> Vec<SkinView> {
        let skins = self.skins.iter().filter(|skin| skin.champion == champion);
        skins.map(|skin| skin.view.clone()).collect()
    }

    pub fn wardrobe(&self, champion: i64) -> Vec<SkinView> {
        let skins = self.wardrobe.iter();
        let skins = skins.filter(|skin| skin.champion == champion);
        skins.map(|skin| skin.view.clone()).collect()
    }
}

impl Spell {
    fn read(spell: &Value) -> Option<Self> {
        Some(Self {
            modes: list(&spell["gameModes"]).map(text).collect(),
            level: spell["summonerLevel"].as_u64().unwrap_or_default(),
            view: SpellView {
                id: spell["id"].as_i64()?,
                name: text(&spell["name"]),
                text: text(&spell["description"]),
                cooldown: spell["cooldown"].as_f64().unwrap_or_default() as u32,
            },
        })
    }
}

impl Skin {
    fn read(skin: &Value) -> Option<Self> {
        // Champion select has another name for them.
        let chromas = list(&skin["childSkins"]).chain(list(&skin["chromas"]));
        let chromas = chromas.filter(|chroma| usable(chroma));
        let chromas = chromas.filter_map(|chroma| {
            Some(ChromaView {
                id: chroma["id"].as_i64()?,
                name: text(&chroma["name"]),
                colors: list(&chroma["colors"]).map(text).collect(),
            })
        });
        Some(Self {
            champion: skin["championId"].as_i64()?,
            view: SkinView {
                id: skin["id"].as_i64()?,
                name: text(&skin["name"]),
                owned: usable(skin),
                chromas: chromas.collect(),
            },
        })
    }
}

fn usable(skin: &Value) -> bool {
    let has = skin["unlocked"] == true || owns(&skin["ownership"]);
    has && skin["disabled"] != true
}
