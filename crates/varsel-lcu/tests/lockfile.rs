use varsel_lcu::{LcuError, parse_lockfile};

const GOOD: &str = "LeagueClient:4242:51234:s3cr3t-pass:https";

#[test]
fn parses_five_fields() {
    let lock = parse_lockfile(GOOD).unwrap();
    assert_eq!(lock.pid, 4242);
    assert_eq!(lock.port, 51234);
    assert_eq!(lock.password.expose(), "s3cr3t-pass");
}

#[test]
fn ignores_a_line_ending() {
    assert_eq!(parse_lockfile(&format!("{GOOD}\r\n")).unwrap().port, 51234);
}

#[test]
fn refuses_the_wrong_number_of_fields() {
    for text in [
        "",
        "LeagueClient:4242:51234:s3cr3t-pass",
        "LeagueClient:4242:51234:s3cr3t-pass:https:more",
    ] {
        assert!(
            matches!(parse_lockfile(text), Err(LcuError::Lockfile(_))),
            "{text}"
        );
    }
}

#[test]
fn refuses_a_bad_process_id_or_port() {
    for text in [
        "LeagueClient:abc:51234:pw:https",
        "LeagueClient:0:51234:pw:https",
        "LeagueClient:4242:0:pw:https",
        "LeagueClient:4242:70000:pw:https",
        "LeagueClient:4242:-1:pw:https",
    ] {
        assert!(
            matches!(parse_lockfile(text), Err(LcuError::Lockfile(_))),
            "{text}"
        );
    }
}

#[test]
fn a_lockfile_cannot_name_another_host() {
    for port in ["443@example.com", "example.com", "51234/../x", "51234 "] {
        let text = format!("LeagueClient:4242:{port}:pw:https");
        assert!(
            matches!(parse_lockfile(&text), Err(LcuError::Lockfile(_))),
            "{text}"
        );
    }
}

#[test]
fn the_password_never_appears_in_debug_output_or_errors() {
    let shown = format!("{:?}", parse_lockfile(GOOD).unwrap());
    assert!(shown.contains("Secret(..)"), "{shown}");
    assert!(!shown.contains("s3cr3t"), "{shown}");

    for text in [
        "LeagueClient:4242:s3cr3t-pass:https",
        "LeagueClient:s3cr3t:51234:s3cr3t-pass:https",
        "LeagueClient:4242:s3cr3t:s3cr3t-pass:https",
    ] {
        let error = parse_lockfile(text).unwrap_err();
        assert!(!format!("{error} {error:?}").contains("s3cr3t"), "{error}");
    }
}
