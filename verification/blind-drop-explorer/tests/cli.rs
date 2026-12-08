//! The explorer's command line, run as a user would (verification/README.md
//! documents `--help`). A typo must never explore less and still print PASS.

use std::process::Command;

fn explorer(args: &[&str]) -> (Option<i32>, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_blind-drop-explorer")).args(args).output().expect("run explorer");
    (out.status.code(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
}

#[test]
fn help_prints_usage_and_explores_nothing() {
    for args in [&["--help", "--mode", "help-probe"][..], &["-h"], &["--help"]] {
        let (code, stdout, stderr) = explorer(args);
        assert_eq!(code, Some(0), "{args:?}");
        assert!(stdout.contains("Usage: blind-drop-explorer") && stdout.contains("--mode") && stdout.contains("--depth"), "{args:?}: {stdout}");
        assert!(!stdout.lines().any(|l| l.starts_with("RESULT:")) && !stderr.contains("phase "), "{args:?} explored: {stdout}{stderr}");
    }
}

#[test]
fn an_unknown_mode_or_argument_fails_instead_of_passing() {
    for args in [&["--mode", "help-probe"][..], &["--mdoe", "show"], &["--depth", "two"]] {
        let (code, stdout, stderr) = explorer(args);
        assert_eq!(code, Some(2), "{args:?}: {stdout}{stderr}");
        assert!(!stdout.lines().any(|l| l.starts_with("RESULT: PASS")), "{args:?}: {stdout}");
        assert!(stderr.contains("Usage: blind-drop-explorer"), "{args:?}: {stderr}");
    }
}

#[test]
fn list_properties_prints_one_row_per_unique_id_and_explores_nothing() {
    let (code, stdout, stderr) = explorer(&["--list-properties"]);
    assert_eq!(code, Some(0), "{stdout}{stderr}");
    let ids: Vec<&str> = stdout.lines().skip(2).filter_map(|l| l.split('|').nth(1)).map(str::trim).collect();
    assert!(ids.contains(&"P1") && ids.contains(&"GG") && ids.iter().any(|i| i.starts_with("SH")), "{stdout}");
    let unique: std::collections::BTreeSet<_> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len(), "duplicate property IDs: {stdout}");
    assert!(!stdout.lines().any(|l| l.starts_with("RESULT:")) && !stderr.contains("phase "), "explored: {stdout}{stderr}");
}
