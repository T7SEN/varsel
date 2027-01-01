fn main() {
    // tauri-build puts this into varsel.exe but doesn't watch it.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build();
}
