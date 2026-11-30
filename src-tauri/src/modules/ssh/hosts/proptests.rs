//! Property tests for OpenSSH config import: tokenizer, host patterns,
//! HostName/User/Port resolution (DNS, IPv4, IPv6) and literal ProxyJump.

use std::net::{Ipv4Addr, Ipv6Addr};

use proptest::prelude::*;

use super::import::{literal_jump_profile, parse_ssh_config};
use super::patterns::{glob_match, ssh_pattern_match};
use super::resolver::ssh_config_tokens;

fn alias() -> impl Strategy<Value = String> {
    "[a-z][a-z0-9-]{0,11}"
}

fn user() -> impl Strategy<Value = String> {
    "[a-z_][a-z0-9._-]{0,15}"
}

fn dns_host() -> impl Strategy<Value = String> {
    "[a-z][a-z0-9-]{0,9}(\\.[a-z][a-z0-9-]{0,9}){0,3}"
}

fn ipv6_host() -> impl Strategy<Value = String> {
    any::<u128>().prop_map(|bits| Ipv6Addr::from(bits).to_string())
}

fn any_host() -> impl Strategy<Value = String> {
    prop_oneof![
        dns_host(),
        any::<u32>().prop_map(|bits| Ipv4Addr::from(bits).to_string()),
        ipv6_host(),
    ]
}

/// The textual form OpenSSH accepts for `user@host:port` in ProxyJump.
fn jump_endpoint(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn tokenizer_never_panics(line in "\\PC{0,64}") {
        let _ = ssh_config_tokens(&line);
    }

    #[test]
    fn tokenizer_splits_plain_words_on_any_whitespace(
        words in prop::collection::vec("[A-Za-z0-9._/:@%~=-]{1,12}", 1..6),
        gaps in prop::collection::vec("[ \t]{1,3}", 6),
        lead in "[ \t]{0,3}",
    ) {
        let mut line = lead;
        for (index, word) in words.iter().enumerate() {
            if index > 0 {
                line.push_str(&gaps[index]);
            }
            line.push_str(word);
        }
        prop_assert_eq!(ssh_config_tokens(&line), Some(words));
    }

    #[test]
    fn tokenizer_keeps_quoted_spaces_and_hashes_inside_one_token(
        parts in prop::collection::vec("[A-Za-z0-9 #._-]{1,12}", 1..5),
    ) {
        let line = parts
            .iter()
            .map(|part| format!("\"{part}\""))
            .collect::<Vec<_>>()
            .join(" ");
        prop_assert_eq!(ssh_config_tokens(&line), Some(parts));
    }

    #[test]
    fn tokenizer_rejects_every_unterminated_quote(
        head in "[A-Za-z0-9 ]{0,12}",
        quote in prop::sample::select(vec!['"', '\'']),
        tail in "[A-Za-z0-9 ]{0,12}",
    ) {
        let line = format!("{head} {quote}{tail}");
        prop_assert_eq!(ssh_config_tokens(&line), None);
    }

    #[test]
    fn literal_patterns_match_only_themselves(
        pattern in "[a-z0-9.-]{0,16}",
        value in "[a-z0-9.-]{0,16}",
    ) {
        prop_assert_eq!(ssh_pattern_match(&pattern, &value, true), Ok(pattern == value));
        prop_assert_eq!(glob_match(&pattern, &value), Ok(pattern == value));
        prop_assert_eq!(
            ssh_pattern_match(&pattern.to_ascii_uppercase(), &value, false),
            Ok(pattern == value)
        );
    }

    #[test]
    fn star_wraps_any_infix(prefix in "[a-z]{0,6}", infix in "[a-z.]{0,12}", suffix in "[a-z]{0,6}") {
        let value = format!("{prefix}{infix}{suffix}");
        let pattern = format!("{prefix}*{suffix}");
        prop_assert_eq!(ssh_pattern_match(&pattern, &value, true), Ok(true));
        prop_assert_eq!(glob_match(&pattern, &value), Ok(true));
    }

    #[test]
    fn pattern_matchers_terminate_on_adversarial_input(
        pattern in "[a*?\\[\\]!-]{0,48}",
        value in "[a-c]{0,48}",
    ) {
        // Either an answer or the bounded-work error; never a hang or panic.
        let _ = ssh_pattern_match(&pattern, &value, true);
        let _ = glob_match(&pattern, &value);
    }

    #[test]
    fn literal_jump_roundtrips_user_host_and_port(
        user in user(),
        host in any_host(),
        port in 1u16..,
    ) {
        let value = format!("{user}@{}", jump_endpoint(&host, port));
        let profile = literal_jump_profile(&value).expect("well-formed literal jump");
        prop_assert_eq!(&profile.user, &user);
        prop_assert_eq!(&profile.host, &host);
        prop_assert_eq!(profile.port, port);
        prop_assert_eq!(&profile.label, &value);
        let again = literal_jump_profile(&value).unwrap();
        prop_assert_eq!(profile.id, again.id);
    }

    #[test]
    fn literal_jump_rejects_out_of_range_ports(
        user in user(),
        host in dns_host(),
        port in prop_oneof![Just(0u32), 65_536u32..1_000_000],
    ) {
        let value = format!("{user}@{host}:{port}");
        prop_assert!(literal_jump_profile(&value).is_none());
    }

    #[test]
    fn literal_jump_never_guesses_an_unbracketed_ipv6_port(
        user in user(),
        host in ipv6_host(),
        port in 1u16..,
    ) {
        // `::1:22` could be host `::1` port 22 or host `::1:22` with no port.
        let value = format!("{user}@{host}:{port}");
        prop_assert!(literal_jump_profile(&value).is_none());
    }

    #[test]
    fn literal_jump_rejects_dynamic_or_multi_hop_values(
        user in user(),
        host in dns_host(),
        port in 1u16..,
        marker in prop::sample::select(vec!["%h", "$HOME", "~", ",", "*", "?"]),
    ) {
        let value = format!("{user}@{host}{marker}:{port}");
        prop_assert!(literal_jump_profile(&value).is_none());
    }
}

proptest! {
    // Each case writes a temporary config file.
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn imported_host_keeps_resolved_hostname_user_and_port(
        alias in alias(),
        host in any_host(),
        user in user(),
        port in proptest::option::of(1u16..),
        indent in "[ \t]{0,4}",
    ) {
        let mut raw = format!("Host {alias}\n{indent}HostName {host}\n{indent}User {user}\n");
        if let Some(port) = port {
            raw.push_str(&format!("{indent}Port {port}\n"));
        }
        let result = parse_ssh_config(&raw);
        prop_assert_eq!(result.imported.len(), 1, "{:?}", result.diagnostics);
        let profile = &result.imported[0];
        prop_assert_eq!(&profile.id, &format!("ssh-config-{alias}"));
        prop_assert_eq!(&profile.host, &host);
        prop_assert_eq!(&profile.user, &user);
        prop_assert_eq!(profile.port, port.unwrap_or(22));
    }

    #[test]
    fn first_obtained_value_wins_like_openssh(
        alias in alias(),
        first in 1u16..,
        later in 1u16..,
    ) {
        let raw = format!("Host {alias}\n  Port {first}\nHost *\n  Port {later}\n");
        let result = parse_ssh_config(&raw);
        prop_assert_eq!(result.imported.len(), 1);
        prop_assert_eq!(result.imported[0].port, first);
    }

    #[test]
    fn invalid_port_fails_closed_with_a_located_diagnostic(
        alias in alias(),
        port in prop_oneof![
            Just("0".to_string()),
            (65_536u32..10_000_000).prop_map(|port| port.to_string()),
            "[a-z]{1,6}",
            "-[0-9]{1,4}",
        ],
    ) {
        let raw = format!("Host {alias}\n  HostName example.test\n  Port {port}\n");
        let result = parse_ssh_config(&raw);
        prop_assert!(result.imported.is_empty());
        let diagnostic = result
            .diagnostics
            .iter()
            .find(|d| d.code == "invalid_port")
            .expect("invalid_port diagnostic");
        prop_assert_eq!(&diagnostic.alias, &alias);
        prop_assert_eq!(diagnostic.line, 3);
    }

    #[test]
    fn literal_proxy_jump_links_target_to_a_matching_jump_profile(
        alias in alias(),
        target in dns_host(),
        user in user(),
        jump_host in any_host(),
        jump_port in 1u16..,
    ) {
        let jump = format!("{user}@{}", jump_endpoint(&jump_host, jump_port));
        let raw = format!("Host {alias}\n  HostName {target}\n  ProxyJump {jump}\n");
        let result = parse_ssh_config(&raw);
        prop_assert_eq!(result.imported.len(), 2, "{:?}", result.diagnostics);
        let routed = result.imported.iter().find(|p| p.label == alias).unwrap();
        let hop = result
            .imported
            .iter()
            .find(|p| p.id == routed.proxy_jump_profile_id)
            .expect("jump profile is imported alongside its target");
        prop_assert_eq!(&hop.host, &jump_host);
        prop_assert_eq!(hop.port, jump_port);
        prop_assert_eq!(&hop.user, &user);
    }

    #[test]
    fn multi_hop_proxy_jump_is_never_imported_as_single_hop(
        alias in alias(),
        hops in prop::collection::vec((user(), dns_host(), 1u16..), 2..4),
    ) {
        let chain = hops
            .iter()
            .map(|(user, host, port)| format!("{user}@{host}:{port}"))
            .collect::<Vec<_>>()
            .join(",");
        let raw = format!("Host {alias}\n  HostName t.example\n  ProxyJump {chain}\n");
        let result = parse_ssh_config(&raw);
        prop_assert!(result.imported.iter().all(|p| p.label != alias));
        prop_assert!(result.diagnostics.iter().any(|d| d.alias == alias));
    }

    #[test]
    fn arbitrary_config_text_never_panics(raw in "(\\PC{0,40}\n){0,8}") {
        let _ = parse_ssh_config(&raw);
    }
}

mod hosts_file {
    use std::fs;

    use proptest::prelude::*;

    use super::super::profile::{
        read_hosts, read_hosts_with_revision, write_hosts, SshHostProfile,
    };
    use super::super::temp_path;
    use crate::modules::ssh::local_safe_write::{self, Revision};

    fn profile() -> impl Strategy<Value = SshHostProfile> {
        (
            (
                "[a-z0-9-]{1,12}",
                "\\PC{0,16}",
                "[a-z0-9.:-]{1,24}",
                any::<u16>(),
            ),
            ("[a-z_]{0,12}", "\\PC{0,24}", any::<bool>(), "\\PC{0,16}"),
        )
            .prop_map(
                |((id, label, host, port), (user, identity, reconnect, command))| SshHostProfile {
                    id,
                    label,
                    host,
                    port,
                    user,
                    identity_file: identity,
                    auto_reconnect: reconnect,
                    post_connect_command: command,
                    ..SshHostProfile::default()
                },
            )
    }

    fn json(hosts: &[SshHostProfile]) -> Vec<serde_json::Value> {
        hosts
            .iter()
            .map(|h| serde_json::to_value(h).unwrap())
            .collect()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        #[test]
        fn hosts_file_roundtrips(hosts in prop::collection::vec(profile(), 0..6)) {
            let path = temp_path("prop-roundtrip");
            write_hosts(&path, &hosts, &Revision::Missing).unwrap();
            prop_assert_eq!(json(&read_hosts(&path).unwrap()), json(&hosts));
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        #[test]
        fn truncation_never_invents_or_alters_earlier_hosts(
            hosts in prop::collection::vec(profile(), 1..6),
            cut in any::<prop::sample::Index>(),
        ) {
            let path = temp_path("prop-truncate");
            write_hosts(&path, &hosts, &Revision::Missing).unwrap();
            let bytes = fs::read(&path).unwrap();
            fs::write(&path, &bytes[..cut.index(bytes.len())]).unwrap();
            if let Ok(parsed) = read_hosts(&path) {
                prop_assert!(parsed.len() <= hosts.len());
                let intact = parsed.len().saturating_sub(1);
                prop_assert_eq!(json(&parsed[..intact]), json(&hosts[..intact]));
            }
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }

        #[test]
        fn stale_writer_cannot_clobber_an_external_edit(
            before in prop::collection::vec(profile(), 0..4),
            ours in prop::collection::vec(profile(), 0..4),
            external in prop::collection::vec(any::<u8>(), 1..64),
        ) {
            let path = temp_path("prop-cas");
            write_hosts(&path, &before, &Revision::Missing).unwrap();
            let (_, revision) = read_hosts_with_revision(&path).unwrap();
            fs::write(&path, &external).unwrap();
            let conflict = write_hosts(&path, &ours, &revision);
            if local_safe_write::revision(&external) != revision {
                prop_assert!(conflict.is_err());
                prop_assert_eq!(fs::read(&path).unwrap(), external);
            }
            let _ = fs::remove_dir_all(path.parent().unwrap());
        }
    }
}
