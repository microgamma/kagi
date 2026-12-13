//! kagi on the command line: the same core as the browser, std only.
use std::process::ExitCode;

const USAGE: &str = "usage: kagi <command>

commands:
  version    print the version";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("version" | "--version" | "-V") => {
            let [major, minor, patch] = kagi_core::VERSION;
            println!("kagi {major}.{minor}.{patch}");
            ExitCode::SUCCESS
        }
        Some("help" | "--help" | "-h") => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}
