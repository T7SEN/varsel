//! Rune pages: the player's own, the ones League recommends, and every rune there is.

use std::collections::HashSet;

use serde_json::{Value, json};
use varsel_protocol::{Lane, RuneBook, RunePageView, RuneView, Runes, RunesView, TreeView};

use crate::select::lane;
use crate::views::{list, text};

/// Four runes of the first tree, two of the second one and three stat runes.
const PICKS: usize = 9;
/// The second tree has no keystone.
const KEYSTONE: usize = 1;
/// The keystones and three rows. The rows after them are the stat runes.
const TREE_ROWS: usize = 4;

/// The champion and the lane that League should recommend runes for.
pub type Wanted = (i64, Option<Lane>);

/// The player's pages. Each part comes on its own.
#[derive(Default)]
pub struct Pages {
    pages: Vec<RunePageView>,
    current: Option<i64>,
    /// The one before that.
    previous: Option<i64>,
    has_room: bool,
}

impl Pages {
    pub fn hear_pages(&mut self, body: Option<&Value>) {
        let pages = body.into_iter().flat_map(list);
        self.pages = pages.filter_map(read_page).collect();
    }

    /// The list of pages has a mark for it too, but League often sends that before it changes.
    pub fn hear_current(&mut self, body: Option<&Value>) {
        let current = body.and_then(|body| body["id"].as_i64());
        if current != self.current && self.current.is_some() {
            self.previous = self.current;
        }
        self.current = current;
    }

    pub fn hear_slots(&mut self, body: Option<&Value>) {
        self.has_room = body.is_some_and(|body| body["canAddCustomPage"] == true);
    }

    pub fn view(
        &self,
        recommended: Vec<Runes>,
        recommended_lane: Option<Lane>,
        usual: Option<Runes>,
    ) -> RunesView {
        RunesView {
            current: self.current,
            previous: self.previous,
            pages: self.pages.clone(),
            has_room: self.has_room,
            recommended,
            recommended_lane,
            usual,
        }
    }
}

fn read_page(page: &Value) -> Option<RunePageView> {
    Some(RunePageView {
        id: page["id"].as_i64()?,
        name: text(&page["name"]),
        runes: Runes {
            tree: page["primaryStyleId"].as_i64()?,
            second: page["subStyleId"].as_i64()?,
            picks: numbers(&page["selectedPerkIds"]),
        },
        valid: page["isValid"] == true,
        can_edit: page["isEditable"] == true,
        can_delete: page["isDeletable"] == true,
        recommended: page["isTemporary"] == true,
    })
}

/// What League recommends for one champion in one lane.
#[derive(Default)]
pub struct Recommended {
    wanted: Option<Wanted>,
    runes: Vec<Runes>,
    /// League may have a lane in mind that isn't the player's.
    lane: Option<Lane>,
}

impl Recommended {
    pub fn read(wanted: Wanted, body: &Value) -> Self {
        Self {
            wanted: Some(wanted),
            runes: list(body).filter_map(recommended_runes).collect(),
            lane: list(body).find_map(|page| lane(&page["position"])),
        }
    }

    /// Nothing until they are read for this champion and lane.
    pub fn view(&self, wanted: Option<Wanted>, book: &RuneBook) -> (Vec<Runes>, Option<Lane>) {
        if wanted.is_none() || self.wanted != wanted {
            return (Vec::new(), None);
        }
        let mut runes: Vec<Runes> = Vec::new();
        for one in self.runes.iter().filter(|one| fits(book, one)) {
            if !runes.iter().any(|other| same(other, one)) {
                runes.push(one.clone());
            }
        }
        (runes, self.lane)
    }
}

/// The runes of a page the way League recommends it.
pub fn recommended_runes(page: &Value) -> Option<Runes> {
    Some(Runes {
        tree: page["primaryPerkStyleId"].as_i64()?,
        second: page["secondaryPerkStyleId"].as_i64()?,
        picks: list(&page["perks"])
            .filter_map(|rune| rune["id"].as_i64())
            .collect(),
    })
}

/// The runes on a Swiftplay pick. League keeps them there as text.
pub fn picked_runes(perks: &Value) -> Option<Runes> {
    let perks: Value = serde_json::from_str(perks.as_str()?).ok()?;
    Some(Runes {
        tree: perks["perkStyle"].as_i64()?,
        second: perks["perkSubStyle"].as_i64()?,
        picks: numbers(&perks["perkIds"]),
    })
}

/// The same text for these runes.
pub fn perks(runes: &Runes) -> Value {
    let perks = json!({
        "perkIds": runes.picks,
        "perkStyle": runes.tree,
        "perkSubStyle": runes.second,
    });
    Value::String(perks.to_string())
}

/// Precision, Domination, Sorcery, Resolve and Inspiration, the way League shows them. Its file has
/// them in another order.
const ORDER: [i64; 5] = [8000, 8100, 8200, 8400, 8300];

/// Every rune and every tree. League has them in two files, and either can be missing.
#[derive(Default)]
pub struct Book {
    runes: Vec<RuneView>,
    trees: Vec<TreeView>,
}

impl Book {
    pub fn hear_runes(&mut self, body: Option<&Value>) {
        let runes = body.into_iter().flat_map(list).filter_map(|rune| {
            Some(RuneView {
                id: rune["id"].as_i64()?,
                name: text(&rune["name"]),
                text: plain(&text(&rune["shortDesc"])),
                icon: icon(&rune["iconPath"]),
            })
        });
        self.runes = runes.collect();
    }

    pub fn hear_trees(&mut self, body: Option<&Value>) {
        let trees = body.into_iter().flat_map(|body| list(&body["styles"]));
        let trees = trees.filter_map(|tree| {
            let rows = list(&tree["slots"]).map(|row| numbers(&row["perks"]));
            Some(TreeView {
                id: tree["id"].as_i64()?,
                name: text(&tree["name"]),
                text: plain(&text(&tree["tooltip"])),
                icon: icon(&tree["iconPath"]),
                seconds: numbers(&tree["allowedSubStyles"]),
                rows: rows.collect(),
            })
        });
        // The phone has seven rows to fill.
        self.trees = trees.filter(|tree| tree.rows.len() == 7).collect();
        let place = |tree: &TreeView| ORDER.iter().position(|id| *id == tree.id);
        self.trees
            .sort_by_key(|tree| place(tree).unwrap_or(ORDER.len()));
    }

    /// Empty until both parts are there.
    pub fn view(&self) -> RuneBook {
        if self.runes.is_empty() || self.trees.is_empty() {
            return RuneBook::default();
        }
        let rows = self.trees.iter().flat_map(|tree| &tree.rows);
        let used: HashSet<i64> = rows.flatten().copied().collect();
        let runes = self.runes.iter().filter(|rune| used.contains(&rune.id));
        RuneBook {
            runes: runes.cloned().collect(),
            trees: self.trees.clone(),
        }
    }
}

/// Whether League can use these runes. League would save others too, but that page wouldn't work.
pub fn fits(book: &RuneBook, runes: &Runes) -> bool {
    let tree = |id| book.trees.iter().find(|tree| tree.id == id);
    let (Some(tree), Some(second)) = (tree(runes.tree), tree(runes.second)) else {
        return false;
    };
    if runes.picks.len() != PICKS || tree.id == second.id || !tree.seconds.contains(&second.id) {
        return false;
    }
    let (own, rest) = runes.picks.split_at(TREE_ROWS);
    let (pair, stats) = rest.split_at(2);
    let in_order = |rows: &[Vec<i64>], picks: &[i64]| {
        rows.len() == picks.len() && rows.iter().zip(picks).all(|(row, id)| row.contains(id))
    };
    let mut rows = second.rows.iter().take(TREE_ROWS).skip(KEYSTONE);
    let row = |id: i64| rows.clone().position(|row| row.contains(&id));
    let apart = matches!((row(pair[0]), row(pair[1])), (Some(one), Some(two)) if one != two);
    let known = rows.next().is_some() && tree.rows.len() > TREE_ROWS;
    known
        && apart
        && in_order(&tree.rows[..TREE_ROWS], own)
        && in_order(&tree.rows[TREE_ROWS..], stats)
}

/// Whether two pages do the same. League can turn the two runes of the second tree around.
pub fn same(one: &Runes, other: &Runes) -> bool {
    let sorted = |runes: &Runes| {
        let mut picks = runes.picks.clone();
        if let Some(pair) = picks.get_mut(TREE_ROWS..TREE_ROWS + 2) {
            pair.sort_unstable();
        }
        picks
    };
    (one.tree, one.second) == (other.tree, other.second) && sorted(one) == sorted(other)
}

fn numbers(body: &Value) -> Vec<i64> {
    list(body).filter_map(Value::as_i64).collect()
}

/// The part of the path that Data Dragon has too. The phone puts it into an address.
fn icon(path: &Value) -> String {
    let path = path
        .as_str()
        .and_then(|path| path.split_once("/perk-images/"));
    let path = path.map(|(_, path)| path).filter(|path| {
        let plain = |c: u8| c.is_ascii_alphanumeric() || b"_-./".contains(&c);
        path.bytes().all(plain) && !path.contains("..")
    });
    path.unwrap_or_default().to_owned()
}

/// A text without its HTML, on one line.
fn plain(html: &str) -> String {
    let mut text = String::new();
    let mut rest = html;
    while let Some((before, tag)) = rest.split_once('<') {
        text.push_str(before);
        let (tag, after) = tag.split_once('>').unwrap_or((tag, ""));
        if tag.starts_with("br") {
            text.push(' ');
        }
        rest = after;
    }
    text.push_str(rest);
    for (code, sign) in [
        ("&nbsp;", "\u{a0}"),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        // The last one, or it would make new codes.
        ("&amp;", "&"),
    ] {
        text = text.replace(code, sign);
    }
    let words = text.split([' ', '\n', '\r', '\t']);
    words
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
