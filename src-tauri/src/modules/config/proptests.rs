//! config.toml roundtrip and partial-corruption recovery properties.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use proptest::prelude::*;
use toml_edit::{value, Array, DocumentMut};

use super::{load_config_from_path, write_config, TunaraConfig};

fn temp_config() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    std::env::temp_dir()
        .join(format!(
            "tunara-config-prop-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
        .join("config.toml")
}

fn config() -> impl Strategy<Value = TunaraConfig> {
    (
        (10u16..=22, 200u16..=400, 240u16..2_000, 1u32..=10_000),
        (any::<bool>(), any::<bool>(), any::<bool>(), 30u8..=100),
        (
            prop::sample::select(vec!["light", "dark", "system"]),
            prop::sample::select(vec!["bar", "block", "underline"]),
            prop::sample::select(vec!["auto", "gpu", "compat"]),
            "[A-Za-z0-9 ./_-]{0,24}",
        ),
        prop::collection::btree_map("[a-z][a-zA-Z.]{0,16}", "[A-Za-z+]{1,16}", 0..6),
    )
        .prop_map(
            |(
                (font, sidebar, panel, files),
                (blink, ligatures, bell, opacity),
                (theme, cursor, renderer, folder),
                keys,
            )| {
                let mut config = TunaraConfig::default();
                let a = &mut config.appearance;
                a.font_size = font;
                a.sidebar_width = sidebar;
                a.panel_width = panel;
                a.download_max_files = files;
                a.cursor_blink = blink;
                a.font_ligatures = ligatures;
                a.bell_notification = bell;
                a.background_opacity = f64::from(opacity) / 100.0;
                a.theme = theme.into();
                a.cursor_style = cursor.into();
                a.terminal_renderer = renderer.into();
                a.default_terminal_folder = folder;
                config.keybindings.extend(keys);
                config.clamp();
                config
            },
        )
}

fn json(config: &TunaraConfig) -> serde_json::Value {
    serde_json::to_value(config).unwrap()
}

/// (key, a value of the wrong type for it)
fn wrong_typed_key() -> impl Strategy<Value = (&'static str, toml_edit::Item)> {
    prop::sample::select(vec![
        "font_size",
        "sidebar_width",
        "cursor_blink",
        "theme",
        "font_ligatures",
        "background_opacity",
        "download_max_files",
    ])
    .prop_flat_map(|key| {
        let wrong = prop_oneof![
            "[a-z]{1,6}".prop_map(value),
            Just(value(Array::from_iter([1_i64, 2]))),
            Just(value(-1_i64)),
        ];
        (Just(key), wrong)
    })
    .prop_filter("value is wrong-typed for its key", |(key, item)| {
        let is_string_key = matches!(*key, "theme");
        let is_unsigned_key = !matches!(
            *key,
            "cursor_blink" | "font_ligatures" | "theme" | "background_opacity"
        );
        !(is_string_key && item.as_str().is_some())
            && !(*key == "background_opacity" && item.as_integer().is_some())
            && !(is_unsigned_key && item.as_integer().is_some_and(|n| n >= 0))
    })
}

/// A damaged file must never brick startup: the defaults or the recoverable
/// values load, invalid UTF-8 is reported, and saving replaces the damage.
fn assert_damaged_config_still_loads(
    path: &std::path::Path,
    bytes: &[u8],
) -> Result<(), TestCaseError> {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
    let loaded = load_config_from_path(path);
    prop_assert!(loaded.is_ok(), "{:?}", loaded.err());
    let loaded = loaded.unwrap();
    if std::str::from_utf8(bytes).is_err() {
        prop_assert!(loaded.error.is_some());
    }
    write_config(path, &loaded.config).unwrap();
    let reloaded = load_config_from_path(path).unwrap();
    prop_assert_eq!(reloaded.error, None);
    prop_assert_eq!(json(&reloaded.config), json(&loaded.config));
    let _ = fs::remove_dir_all(path.parent().unwrap());
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(96))]

    #[test]
    fn save_then_load_roundtrips_and_is_idempotent(config in config()) {
        let path = temp_config();
        write_config(&path, &config).unwrap();
        let first = fs::read(&path).unwrap();
        let loaded = load_config_from_path(&path).unwrap();
        prop_assert_eq!(loaded.error, None);
        prop_assert_eq!(json(&loaded.config), json(&config));
        write_config(&path, &loaded.config).unwrap();
        prop_assert_eq!(fs::read(&path).unwrap(), first);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn one_corrupt_value_keeps_every_other_preference(
        config in config(),
        (key, wrong) in wrong_typed_key(),
    ) {
        let path = temp_config();
        write_config(&path, &config).unwrap();
        let mut doc: DocumentMut = fs::read_to_string(&path).unwrap().parse().unwrap();
        doc["appearance"][key] = wrong;
        fs::write(&path, doc.to_string()).unwrap();

        let loaded = load_config_from_path(&path).unwrap();
        let error = loaded.error.expect("corruption is reported");
        let expected_key = format!("appearance.{key}");
        prop_assert!(error.contains(&expected_key), "{}", error);

        let mut expected = json(&config);
        expected["appearance"][key] = json(&TunaraConfig::default())["appearance"][key].clone();
        let mut got = json(&loaded.config);
        // Clamp may re-derive the corrupted key from its default; compare the rest.
        expected["appearance"].as_object_mut().unwrap().remove(key);
        got["appearance"].as_object_mut().unwrap().remove(key);
        prop_assert_eq!(got, expected);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn truncated_or_garbled_config_still_loads(
        config in config(),
        cut in any::<prop::sample::Index>(),
        garbage in prop::collection::vec(any::<u8>(), 0..8),
    ) {
        let path = temp_config();
        write_config(&path, &config).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        bytes.truncate(cut.index(bytes.len() + 1));
        bytes.extend(garbage);
        assert_damaged_config_still_loads(&path, &bytes)?;
    }

    #[test]
    fn arbitrary_bytes_never_block_startup(bytes in prop::collection::vec(any::<u8>(), 0..512)) {
        assert_damaged_config_still_loads(&temp_config(), &bytes)?;
    }
}
