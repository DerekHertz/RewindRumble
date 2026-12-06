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
