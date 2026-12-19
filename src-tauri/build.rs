fn main() {
    tauri_build::build();
    // Tauri links the Common Controls v6 manifest only to binaries. The
    // optional WebView2 test also needs it in the library test executable.
    #[cfg(all(windows, feature = "native-dock-test"))]
    println!(
        "cargo:rustc-link-arg={}/resource.lib",
        std::env::var("OUT_DIR").unwrap()
    );
}
