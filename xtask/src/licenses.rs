//! Collects the license texts of everything that's inside the two apps.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;

use crate::failed;

struct App {
    /// The crate that everything else in the program hangs on.
    root: &'static str,
    target: &'static str,
    /// The folders with the package.json of each web part.
    web: &'static [&'static str],
    file: &'static str,
}

const APPS: [App; 2] = [
    App {
        root: "varsel",
        target: "x86_64-pc-windows-msvc",
        web: &["app/ui"],
        file: "app/ui/src/licenses.txt",
    },
    App {
        root: "varsel-wasm",
        target: "wasm32-unknown-unknown",
        // The page about Varsel is published together with the phone app.
        web: &["phone", "site"],
        file: "phone/public/licenses/packages.txt",
    },
];

/// Texts from the projects' websites, for the packages that come without one.
const MISSING: [(&str, &str); 6] = [
    ("alloc-stdlib", include_str!("../licenses/alloc-stdlib.txt")),
    (
        "ece-native",
        include_str!("../licenses/web-push-native.txt"),
    ),
    ("selectors", include_str!("../licenses/selectors.txt")),
    (
        "web-push-native",
        include_str!("../licenses/web-push-native.txt"),
    ),
    ("webview2-com", include_str!("../licenses/webview2-com.txt")),
    (
        "webview2-com-sys",
        include_str!("../licenses/webview2-com.txt"),
    ),
];

const RUST: (&str, &str) = (
    "Rust standard library, https://github.com/rust-lang/rust",
    include_str!("../licenses/rust-standard-library.txt"),
);
/// It's inside webview2-com-sys, but it isn't covered by that crate's license.
const WEBVIEW: (&str, &str) = (
    "WebView2 loader, https://developer.microsoft.com/microsoft-edge/webview2",
    include_str!("../licenses/webview2-loader.txt"),
);

/// It's the part of zxing-wasm that reads the codes, and it has a license of its own.
const READER: (&str, &str) = (
    "ZXing-C++, https://github.com/zxing-cpp/zxing-cpp",
    include_str!("../licenses/zxing-cpp.txt"),
);

const INTRO: &str = "\
Varsel is made with the packages below. Each license text comes after the packages it's for.
This list is made with `cargo xtask licenses`.";

/// The packages for each license text.
type Notices = BTreeMap<String, BTreeSet<String>>;

pub fn write() -> Result<String, String> {
    for app in &APPS {
        let file = project().join(app.file);
        fs::write(&file, collect(app)?).map_err(|error| failed(&file, error))?;
    }
    let files = APPS.map(|app| app.file).join(" and ");
    Ok(format!("The license texts are in {files}."))
}

fn project() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn collect(app: &App) -> Result<String, String> {
    let mut notices = Notices::new();
    crates(app, &mut notices)?;
    for web in app.web {
        web_packages(&project().join(web), &mut notices)?;
    }
    add(&mut notices, RUST.0, RUST.1);
    if app.root == "varsel" {
        add(&mut notices, WEBVIEW.0, WEBVIEW.1);
    } else {
        add(&mut notices, READER.0, READER.1);
    }
    let mut parts: Vec<_> = notices
        .into_iter()
        .map(|(text, packages)| (packages, text))
        .collect();
    parts.sort();
    let parts = parts.into_iter().map(|(packages, text)| {
        let packages: Vec<_> = packages.into_iter().collect();
        format!("{}\n\n{text}\n", packages.join("\n"))
    });
    let line = format!("\n{}\n\n", "-".repeat(80));
    let all: Vec<_> = [format!("{INTRO}\n")].into_iter().chain(parts).collect();
    Ok(all.join(&line))
}

fn add(notices: &mut Notices, package: &str, text: &str) {
    let lines: Vec<_> = text.lines().map(str::trim_end).collect();
    let text = lines.join("\n").trim_matches('\n').to_owned();
    notices.entry(text).or_default().insert(package.to_owned());
}

fn crates(app: &App, notices: &mut Notices) -> Result<(), String> {
    let output = Command::new(env!("CARGO"))
        .args(["metadata", "--format-version", "1", "--locked"])
        .args(["--filter-platform", app.target])
        .current_dir(project())
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    let project: Value =
        serde_json::from_slice(&output.stdout).map_err(|error| error.to_string())?;
    let by_id = |list: &'static str, list_in: &Value| -> BTreeMap<String, Value> {
        let all = list_in[list].as_array().into_iter().flatten();
        all.map(|one| (text(&one["id"]), one.clone())).collect()
    };
    let packages = by_id("packages", &project);
    let nodes = by_id("nodes", &project["resolve"]);
    let mut open: Vec<_> = packages
        .iter()
        .filter(|(_, package)| package["name"] == app.root)
        .map(|(id, _)| id.clone())
        .collect();
    let mut seen = BTreeSet::new();
    while let Some(id) = open.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        for needs in nodes[&id]["deps"].as_array().into_iter().flatten() {
            let mut kinds = needs["dep_kinds"].as_array().into_iter().flatten();
            // Not what only tests or build scripts use.
            if kinds.any(|kind| kind["kind"].is_null()) {
                open.push(text(&needs["pkg"]));
            }
        }
        let package = &packages[&id];
        if package["source"].is_null() || is_macro(package) {
            continue;
        }
        let manifest = text(&package["manifest_path"]);
        let folder = Path::new(&manifest).parent().unwrap_or(Path::new(""));
        let name = text(&package["name"]);
        let license = text(&package["license"]);
        let about = describe(&name, &package["version"], &package["repository"]);
        add_folder(notices, &name, &about, &license, folder)?;
    }
    Ok(())
}

/// It writes code while the program is built and isn't in it.
fn is_macro(package: &Value) -> bool {
    let targets = package["targets"].as_array().into_iter().flatten();
    let mut kinds = targets.flat_map(|target| target["kind"].as_array().into_iter().flatten());
    kinds.any(|kind| kind == "proc-macro")
}

fn web_packages(web: &Path, notices: &mut Notices) -> Result<(), String> {
    let modules = web.join("node_modules");
    let mut open: Vec<_> = needs(&read_package(web)?)
        .into_iter()
        .map(|name| modules.join(name))
        .collect();
    // It leaves some of its own styles in the finished page.
    let styles = modules.join("tailwindcss");
    if styles.exists() {
        open.push(styles);
    }
    let mut seen = BTreeSet::new();
    while let Some(link) = open.pop() {
        let folder = fs::canonicalize(&link).map_err(|error| failed(&link, error))?;
        if !seen.insert(folder.clone()) {
            continue;
        }
        let package = read_package(&folder)?;
        let name = text(&package["name"]);
        // pnpm puts what a package needs next to it.
        let depth = 1 + name.matches('/').count();
        let modules = folder.ancestors().nth(depth).unwrap_or(&folder);
        open.extend(needs(&package).iter().map(|name| modules.join(name)));
        let repository = &package["repository"];
        let repository = match repository {
            Value::Object(_) => &repository["url"],
            _ => repository,
        };
        let about = describe(&name, &package["version"], repository);
        add_folder(notices, &name, &about, &text(&package["license"]), &folder)?;
    }
    Ok(())
}

fn read_package(folder: &Path) -> Result<Value, String> {
    let file = folder.join("package.json");
    let body = fs::read(&file).map_err(|error| failed(&file, error))?;
    serde_json::from_slice(&body).map_err(|error| format!("{}: {error}", file.display()))
}

fn needs(package: &Value) -> Vec<String> {
    let needs = package["dependencies"].as_object();
    needs
        .into_iter()
        .flat_map(|all| all.keys().cloned())
        .collect()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn describe(name: &str, version: &Value, repository: &Value) -> String {
    let repository = text(repository);
    let address = repository
        .trim_start_matches("git+")
        .trim_end_matches(".git");
    let version = text(version);
    match address.contains("://") {
        true => format!("{name} {version}, {address}"),
        false if address.is_empty() => format!("{name} {version}"),
        false => format!("{name} {version}, https://github.com/{address}"),
    }
}

fn add_folder(
    notices: &mut Notices,
    name: &str,
    about: &str,
    license: &str,
    folder: &Path,
) -> Result<(), String> {
    if let Some((_, text)) = MISSING.iter().find(|(missing, _)| *missing == name) {
        add(notices, about, text);
        return Ok(());
    }
    let files = fs::read_dir(folder).map_err(|error| failed(folder, error))?;
    let files = files.filter_map(|file| Some(file.ok()?.path()));
    let named = |file: &Path, words: &[&str]| {
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        let name = name.to_lowercase();
        words.iter().any(|word| name.contains(word))
    };
    let mut texts: Vec<_> = files
        .filter(|file| file.is_file())
        .filter(|file| {
            named(
                file,
                &["license", "licence", "copying", "copyright", "notice"],
            )
        })
        .collect();
    texts.sort();
    // With a choice, MIT asks for the least. The others only matter when all of them count.
    let mit = texts.iter().any(|file| named(file, &["mit"]));
    if mit && !license.contains(" AND ") {
        texts.retain(|file| named(file, &["mit", "copyright", "notice"]));
    }
    if texts.is_empty() {
        return Err(format!(
            "{name} comes without a license text. Add it to MISSING."
        ));
    }
    for file in texts {
        let text = fs::read(&file).map_err(|error| failed(&file, error))?;
        add(notices, about, &String::from_utf8_lossy(&text));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_license_texts_in_both_apps_are_up_to_date() {
        for app in &APPS {
            let kept = fs::read_to_string(project().join(app.file)).unwrap_or_default();
            let now = collect(app).unwrap();
            assert!(
                kept.replace('\r', "") == now,
                "{} is out of date. Run `cargo xtask licenses`.",
                app.file
            );
        }
    }

    #[test]
    fn every_kind_of_package_is_listed() {
        let texts = APPS.map(|app| collect(&app).unwrap());
        for name in [
            "react ",
            "react-dom ",
            "scheduler ",
            "snow ",
            "Rust standard library",
        ] {
            assert!(
                texts.iter().all(|text| text.contains(&format!("\n{name}"))),
                "{name}"
            );
        }
        assert!(texts[0].contains("\ntauri ") && texts[0].contains("\nWebView2 loader"));
        assert!(texts[1].contains("\nzxing-wasm "));
        // Only the page about Varsel has it, and that page comes with the phone app.
        assert!(texts[1].contains("\nlenis ") && !texts[0].contains("\nlenis "));
        // Only tests use it.
        assert!(!texts[0].contains("\nproptest "));
    }
}
