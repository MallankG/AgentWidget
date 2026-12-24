//! `agentwidget-hook`: the small program agents and browsers start.
//!
//! One rule above all: if anything goes wrong, print nothing and exit 0, so the agent shows its
//! own prompt. Any other exit code could block the agent.

mod hook;
mod ipc;
mod native_host;

use aw_protocol::AgentKind;

fn main() {
    // A panic would exit with 101. Its message could also contain request text.
    std::panic::set_hook(Box::new(|_| std::process::exit(0)));

    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    match args.first().map(String::as_str) {
        Some("hook") => {
            if let Some(agent) = option(&args, "--agent").and_then(parse_agent) {
                hook::run(agent, args.iter().any(|a| a == "--test"));
            }
        }
        Some("native-host") => native_host::run(),
        // Browsers cannot pass arguments of our choice, only the extension that called.
        Some(origin) if origin.starts_with("chrome-extension://") => native_host::run(),
        Some("--version" | "-V") => println!("agentwidget-hook {}", env!("CARGO_PKG_VERSION")),
        _ => eprintln!("Started by AI agents and browsers for AgentWidget. Nothing to do here."),
    }
    std::process::exit(0);
}

fn option<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    let at = args.iter().position(|a| a == name)?;
    args.get(at + 1).map(String::as_str)
}

fn parse_agent(name: &str) -> Option<AgentKind> {
    serde_json::from_value(name.into()).ok()
}

/// Runs async code on this one thread.
fn block_on<T>(work: impl std::future::Future<Output = T>) -> Option<T> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    Some(runtime.block_on(work))
}
