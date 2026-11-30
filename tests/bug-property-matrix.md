# Bug → property matrix (Rust backend)

Each historical bug class is pinned by a `proptest` property, so the whole class
(not one example) stays fixed. Run all of them with:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib proptests
```

| Bug class (fix) | Property | Test |
| --- | --- | --- |
| IPv6 SSH targets mangled ([#221](https://github.com/tokensflow/tunara/pull/221)) | `user@[v6]:port` ProxyJump and `HostName <v6>` round-trip exactly; an unbracketed `v6:port` is refused, never split at a guessed colon | `ssh::hosts::proptests::literal_jump_roundtrips_user_host_and_port`, `literal_jump_never_guesses_an_unbracketed_ipv6_port`, `imported_host_keeps_resolved_hostname_user_and_port` |
| Edited/explicit Port ignored ([#215](https://github.com/tokensflow/tunara/pull/215), [#223](https://github.com/tokensflow/tunara/pull/223)) | Imported port equals the first `Port` OpenSSH obtains (default 22); 0, >65535 or non-numeric ports fail closed with a located `invalid_port` diagnostic | `first_obtained_value_wins_like_openssh`, `invalid_port_fails_closed_with_a_located_diagnostic`, `literal_jump_rejects_out_of_range_ports` |
| ProxyJump routes mismatched ([#225](https://github.com/tokensflow/tunara/pull/225), [#232](https://github.com/tokensflow/tunara/pull/232)) | A literal single-hop jump yields a deterministic jump profile the target links to; multi-hop or dynamic (`%`, `$`, `~`, `*`, `?`) values are never imported as single-hop | `literal_proxy_jump_links_target_to_a_matching_jump_profile`, `multi_hop_proxy_jump_is_never_imported_as_single_hop`, `literal_jump_rejects_dynamic_or_multi_hop_values` |
| Config tokenizer mis-splits quotes/comments | Plain words split on any whitespace; quoted spaces and `#` stay in one token; an unterminated quote rejects the line; no input panics | `tokenizer_*`, `arbitrary_config_text_never_panics` |
| Host pattern blow-ups | Literal patterns match only themselves (case-insensitive where OpenSSH is); `*` covers any infix; adversarial `*?[!` patterns terminate within the work budget | `literal_patterns_match_only_themselves`, `star_wraps_any_infix`, `pattern_matchers_terminate_on_adversarial_input` |
| SFTP download escapes home (path-confinement hardening in `validate_download_target`) | An accepted target is a fresh file whose real parent is inside home and outside `~/.ssh`, `~/.config`, `~/.gnupg`; any `..`, symlink out of home, relative path, home-root rc file (any letter case) is refused | `ssh::sftp::sandbox_proptests::*` |
| Partially invalid config dropped every preference ([#222](https://github.com/tokensflow/tunara/pull/222)), download limits not persisted ([#217](https://github.com/tokensflow/tunara/pull/217)) | Save→load round-trips and re-saving is byte-identical; one wrong-typed key is reported by name and every other preference survives; a truncated config or one with arbitrary bytes (invalid UTF-8 included) still loads, reports the damage and re-saves cleanly | `config::proptests::*` |
| hosts.toml loss under concurrent/external edits | hosts.toml round-trips; truncation never alters earlier hosts; a writer with a stale revision cannot clobber an external edit | `ssh::hosts::proptests::hosts_file::*` |
| Diff file treated as a glob ([#237](https://github.com/tokensflow/tunara/pull/237)) | `git_diff` of a name containing `[ab]`, `*`, `?`, `[!a]` shows only that file, for worktree, unstaged and staged diffs | `git::proptests::diff_of_a_glob_like_name_contains_only_that_file` |
| Unreadable folder aborted search ([#202](https://github.com/tokensflow/tunara/pull/202)) | Filename search with locked folders still returns every readable match and counts each locked folder once | `fs::search::proptests::unreadable_folders_never_hide_readable_matches` |
| Search ranking / literal queries | Filename search returns exactly the names containing the literal query (metacharacters included), respects `limit`, ranks filename matches first; content search with an escaped literal hits exactly the matching lines and never exceeds its cap | `fs::search::proptests::*`, `fs::grep::proptests::*` |
| Download checkpoint/identity drift ([#197](https://github.com/tokensflow/tunara/pull/197)) | Under any sequence of create/checkpoint/commit/pause/remove/resume, app restarts and crashed saves: load always returns the last committed journal, a failed edit changes nothing, restart pauses everything, commit intent always has its final hash, no two records own one partial, committing records are never resumable, and a torn journal is refused | `ssh::transfer_journal::proptests::*` |
| Safe-write overwrite races | `replace` is compare-and-swap: a stale revision always conflicts and leaves the file untouched, a successful replace reads back exactly, crashed writers' temp files never change what is read and replace never leaks its own temp file | `ssh::local_safe_write::proptests::*` |

## Counterexamples found

| Invariant | Counterexample | Status |
| --- | --- | --- |
| A damaged config.toml never blocks startup | Any invalid UTF-8 byte: `load_config` returned `Err("read config failed: stream did not contain valid UTF-8")`, while invalid TOML syntax fell back to defaults | Fixed: invalid bytes are replaced and reported, valid preferences load, and saving rewrites the file; pinned by `truncated_or_garbled_config_still_loads` and `arbitrary_bytes_never_block_startup` over arbitrary bytes |
