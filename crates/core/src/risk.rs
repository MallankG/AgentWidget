//! Spots risky requests so the UI can ask for a press-and-hold.
//! This is a hint for the user, not a security barrier: a shell has endless ways to hide intent.

use crate::text::{has_hidden, strip_hidden};
use aw_protocol::{RequestBody, RiskFlag};

const SHELLS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "csh",
    "tcsh",
    "ash",
    "pwsh",
    "powershell",
    "cmd",
];
const INTERPRETERS: &[&str] = &[
    "python",
    "python3",
    "node",
    "perl",
    "ruby",
    "php",
    "iex",
    "invoke-expression",
];
const DOWNLOADERS: &[&str] = &[
    "curl",
    "wget",
    "fetch",
    "iwr",
    "irm",
    "invoke-webrequest",
    "invoke-restmethod",
];
const ELEVATORS: &[&str] = &[
    "sudo", "doas", "runas", "pkexec", "su", "gsudo", "sudoedit", "run0",
];
/// Commands that run the command named in their arguments.
const WRAPPERS: &[&str] = &[
    "env", "command", "builtin", "nohup", "time", "nice", "ionice", "exec", "timeout", "stdbuf",
    "busybox", "xargs", "setsid", "parallel", "then", "do", "else", "if", "while", "until", "!",
    "{", "&",
];
const MAX_DEPTH: usize = 8;

/// Flags for a request, in a stable order. Must see the raw text, before `reveal`.
pub fn assess(body: &RequestBody) -> Vec<RiskFlag> {
    let mut found = Found::default();
    match body {
        RequestBody::Command { command, .. } => found.command(command),
        RequestBody::Patch { patch } => {
            found.deletes = patch
                .lines()
                .any(|l| l.trim_start().starts_with("*** Delete File:"));
        }
        RequestBody::Tool { input, .. } => {
            if let Ok(input) = serde_json::from_str::<serde_json::Value>(input) {
                for key in ["command", "cmd", "script"] {
                    if let Some(command) = input.get(key).and_then(|v| v.as_str()) {
                        found.command(command);
                    }
                }
            }
        }
        _ => {}
    }
    found.hidden = strings(body).into_iter().any(has_hidden);
    found.flags()
}

fn strings(body: &RequestBody) -> Vec<&str> {
    match body {
        RequestBody::Command { command, reason } => vec![command, reason.as_deref().unwrap_or("")],
        RequestBody::FileEdit {
            path,
            before,
            after,
        } => vec![path, before.as_deref().unwrap_or(""), after],
        RequestBody::Patch { patch } => vec![patch],
        RequestBody::Plan { plan } => vec![plan],
        RequestBody::Questions { questions } => questions
            .iter()
            .flat_map(|q| {
                let options = q
                    .options
                    .iter()
                    .flat_map(|o| [o.label.as_str(), o.description.as_deref().unwrap_or("")]);
                [q.question.as_str(), q.header.as_deref().unwrap_or("")]
                    .into_iter()
                    .chain(options)
            })
            .collect(),
        RequestBody::Tool { tool, input } => vec![tool, input],
        RequestBody::Notice { message } => vec![message],
    }
}

#[derive(Default)]
struct Found {
    deletes: bool,
    force_push: bool,
    pipes_to_shell: bool,
    elevated: bool,
    hidden: bool,
}

impl Found {
    fn flags(&self) -> Vec<RiskFlag> {
        [
            (self.deletes, RiskFlag::Deletes),
            (self.force_push, RiskFlag::ForcePush),
            (self.pipes_to_shell, RiskFlag::PipesToShell),
            (self.elevated, RiskFlag::Elevated),
            (self.hidden, RiskFlag::HiddenText),
        ]
        .into_iter()
        .filter_map(|(on, flag)| on.then_some(flag))
        .collect()
    }

    fn command(&mut self, command: &str) {
        let clean = strip_hidden(command);
        // `\` is an escape in Unix shells and a path separator on Windows. Check both readings.
        for backslash_escapes in [true, false] {
            self.script(&clean, backslash_escapes, 0);
        }
    }

    fn script(&mut self, source: &str, escapes: bool, depth: usize) {
        if depth > MAX_DEPTH {
            return;
        }
        let parsed = parse(source, escapes);
        for inner in &parsed.nested {
            self.script(inner, escapes, depth + 1);
        }
        for pipeline in &parsed.pipelines {
            for (index, stage) in pipeline.iter().enumerate() {
                let words = self.unwrap(&stage.words);
                self.simple(words, index > 0, escapes, depth);
            }
        }
    }

    /// Skips `VAR=x`, wrappers and their options, noting sudo and friends on the way.
    fn unwrap<'a>(&mut self, mut words: &'a [String]) -> &'a [String] {
        loop {
            let Some(first) = words.first() else {
                return words;
            };
            let name = program(first);
            let is_elevator = ELEVATORS.contains(&name.as_str());
            if is_elevator {
                self.elevated = true;
            }
            if is_elevator || WRAPPERS.contains(&name.as_str()) {
                words = &words[1..];
                // Drop options, assignments and simple option values such as `-u root` or `5s`.
                while let Some(word) = words.first() {
                    let option = word.starts_with('-') && word.len() > 1;
                    let number = word.starts_with(|c: char| c.is_ascii_digit());
                    if option {
                        let value_follows = word.len() == 2
                            && words.get(1).is_some_and(|w| !w.starts_with('-'))
                            && words.get(2).is_some()
                            && !is_known(&program(&words[1]));
                        words = &words[if value_follows { 2 } else { 1 }..];
                    } else if number || is_assignment(word) {
                        words = &words[1..];
                    } else {
                        break;
                    }
                }
            } else if is_assignment(first) {
                words = &words[1..];
            } else {
                return words;
            }
        }
    }

    fn simple(&mut self, words: &[String], piped_into: bool, escapes: bool, depth: usize) {
        let Some(first) = words.first() else { return };
        let name = program(first);
        let args = &words[1..];
        let lower: Vec<String> = args.iter().map(|a| a.to_lowercase()).collect();
        let has = |flag: &str| lower.iter().any(|a| a == flag);

        match name.as_str() {
            "rm" | "rmdir" | "unlink" | "shred" | "rimraf" | "srm" | "remove-item" | "ri"
            | "del" | "erase" | "rd" | "clear-content" | "wipefs" => self.deletes = true,
            n if n.starts_with("mkfs") => self.deletes = true,
            "dd" => self.deletes |= lower.iter().any(|a| a.starts_with("of=/dev/")),
            "find" | "fd" => {
                self.deletes |= has("-delete");
                if let Some(at) = lower.iter().position(|a| {
                    matches!(
                        a.as_str(),
                        "-exec" | "-execdir" | "-ok" | "-x" | "--exec" | "-okdir"
                    )
                }) {
                    let inner = self.unwrap(&args[at + 1..]);
                    self.simple(inner, false, escapes, depth);
                }
            }
            "npx" | "bunx" | "pnpx" => {
                let skip = args.iter().take_while(|a| a.starts_with('-')).count();
                let inner = self.unwrap(&args[skip..]);
                self.simple(inner, false, escapes, depth);
            }
            "git" => self.git(args),
            "start-process" | "saps" | "start" => self.elevated |= has("runas"),
            "eval" | "ssh" | "invoke-expression" | "iex" => {
                self.script(&args.join(" "), escapes, depth + 1);
            }
            _ => {}
        }

        let shell = SHELLS.contains(&name.as_str());
        if shell {
            let inline = lower.iter().position(|a| {
                matches!(a.as_str(), "/c" | "/k" | "-command")
                    || (a.starts_with('-') && !a.starts_with("--") && a.ends_with('c'))
            });
            if let Some(at) = inline {
                self.script(&args[at + 1..].join(" "), escapes, depth + 1);
            }
        }
        let runs_code = shell
            || INTERPRETERS.contains(&name.as_str())
            || matches!(name.as_str(), "eval" | "source" | ".");
        // `curl x | sh`, `base64 -d | bash`: input is run as code unless a script is named.
        let reads_stdin = args.iter().all(|a| a.starts_with('-'));
        let inline_code = lower
            .iter()
            .any(|a| matches!(a.as_str(), "-c" | "-e" | "-command"));
        if piped_into && runs_code && reads_stdin && !inline_code {
            self.pipes_to_shell = true;
        }
        // `bash <(curl x)`, `eval "$(curl x)"`, `iex (iwr x)`.
        if runs_code && args.iter().any(|a| downloads(a)) {
            self.pipes_to_shell = true;
        }
    }

    fn git(&mut self, args: &[String]) {
        let mut rest = args;
        while let Some(first) = rest.first().filter(|a| a.starts_with('-')) {
            let takes_value = matches!(first.as_str(), "-C" | "-c" | "--git-dir" | "--work-tree");
            rest = rest.get(if takes_value { 2 } else { 1 }..).unwrap_or(&[]);
        }
        let Some((command, args)) = rest.split_first() else {
            return;
        };
        let has = |flag: &str| args.iter().any(|a| a == flag);
        let short = |flag: char| {
            args.iter()
                .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(flag))
        };
        match command.as_str() {
            "push" => {
                self.force_push |= short('f')
                    || has("--mirror")
                    || args
                        .iter()
                        .any(|a| a.starts_with("--force") || a.starts_with('+'));
                self.deletes |= short('d')
                    || has("--delete")
                    || args.iter().any(|a| a.len() > 1 && a.starts_with(':'));
            }
            "clean" => self.deletes |= !short('n') && !has("--dry-run"),
            "reset" => self.deletes |= has("--hard"),
            "checkout" => {
                self.deletes |= has("--") || has(".") || short('f') || has("--force");
            }
            "restore" => self.deletes |= !has("--staged") || has("--worktree"),
            "stash" => self.deletes |= has("drop") || has("clear"),
            "branch" => self.deletes |= short('D'),
            "rm" => self.deletes |= !has("--cached"),
            _ => {}
        }
    }
}

fn is_known(name: &str) -> bool {
    name == "rm"
        || name == "git"
        || SHELLS.contains(&name)
        || DOWNLOADERS.contains(&name)
        || INTERPRETERS.contains(&name)
}

fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(key, _)| {
        !key.is_empty()
            && !key.starts_with(|c: char| c.is_ascii_digit())
            && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// Does this word contain a download, as in `$(curl x)` or `(iwr x)`?
fn downloads(word: &str) -> bool {
    let lower = word.to_lowercase();
    lower.contains("downloadstring")
        || lower
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
            .any(|part| DOWNLOADERS.contains(&part))
            && (lower.contains('(') || lower.contains('`'))
}

/// `/bin/RM.exe` to `rm`.
fn program(word: &str) -> String {
    let name = crate::text::file_name(word).to_lowercase();
    match name.strip_suffix(".exe") {
        Some(stem) => stem.to_owned(),
        None => name,
    }
}

#[derive(Default)]
struct Stage {
    words: Vec<String>,
}

#[derive(Default)]
struct Parsed {
    pipelines: Vec<Vec<Stage>>,
    /// Text inside `$( )`, `` ` ` ``, `<( )` and plain brackets.
    nested: Vec<String>,
}

/// A forgiving shell splitter, good enough to find command names.
fn parse(source: &str, escapes: bool) -> Parsed {
    let chars: Vec<char> = source.chars().collect();
    let mut out = Parsed::default();
    let mut pipeline: Vec<Stage> = vec![Stage::default()];
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut i = 0;

    macro_rules! end_word {
        () => {
            if let Some(w) = word.take() {
                pipeline.last_mut().expect("never empty").words.push(w);
            }
        };
    }

    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        // Substitutions work inside double quotes too.
        if quote != Some('\'') {
            let opens = c == '(' && quote.is_none();
            let prefixed = matches!(c, '$' | '<' | '>') && next == Some('(');
            let prefixed = prefixed && (c == '$' || quote.is_none());
            if opens || prefixed {
                let start = i + if prefixed { 2 } else { 1 };
                let end = closing_bracket(&chars, start);
                let inner: String = chars[start..end].iter().collect();
                word.get_or_insert_default().push_str(&format!("({inner})"));
                out.nested.push(inner);
                i = end + 1;
                continue;
            }
            if c == '`' {
                // In PowerShell a backtick is an escape, in other shells it starts a command.
                if let Some(length) = chars[i + 1..].iter().position(|c| *c == '`') {
                    let inner: String = chars[i + 1..i + 1 + length].iter().collect();
                    word.get_or_insert_default().push_str(&format!("`{inner}`"));
                    out.nested.push(inner);
                    i += length + 2;
                    continue;
                }
                i += 1;
                continue;
            }
        }
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' && escapes && matches!(next, Some('"' | '\\' | '$')) {
                word.get_or_insert_default()
                    .push(next.expect("matched above"));
                i += 1;
            } else {
                word.get_or_insert_default().push(c);
            }
            i += 1;
            continue;
        }
        match c {
            '\'' | '"' => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            '\\' if escapes => {
                if let Some(n) = next {
                    if n != '\n' {
                        word.get_or_insert_default().push(n);
                    }
                    i += 1;
                }
            }
            '#' if word.is_none() => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            // `2>&1` and `&>` are redirects, not separators.
            '&' if i > 0 && chars[i - 1] == '>' || next == Some('>') => {
                word.get_or_insert_default().push(c);
            }
            ';' | '\n' | '&' => {
                end_word!();
                out.pipelines
                    .push(std::mem::replace(&mut pipeline, vec![Stage::default()]));
            }
            '|' if next == Some('|') => {
                end_word!();
                out.pipelines
                    .push(std::mem::replace(&mut pipeline, vec![Stage::default()]));
                i += 1;
            }
            '|' => {
                end_word!();
                pipeline.push(Stage::default());
                if next == Some('&') {
                    i += 1;
                }
            }
            c if c.is_whitespace() => end_word!(),
            c => word.get_or_insert_default().push(c),
        }
        i += 1;
    }
    end_word!();
    out.pipelines.push(pipeline);
    out
}

/// Index of the bracket that closes the one before `start`, or the end of the text.
fn closing_bracket(chars: &[char], start: usize) -> usize {
    let mut depth = 1;
    let mut quote = None;
    for (i, c) in chars.iter().enumerate().skip(start) {
        match (quote, c) {
            (Some(q), c) if q == *c => quote = None,
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(*c),
            (None, '(') => depth += 1,
            (None, ')') => {
                depth -= 1;
                if depth == 0 {
                    return i;
                }
            }
            _ => {}
        }
    }
    chars.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use RiskFlag::*;

    fn flags(command: &str) -> Vec<RiskFlag> {
        assess(&RequestBody::Command {
            command: command.into(),
            reason: None,
        })
    }

    #[track_caller]
    fn all_have(flag: RiskFlag, commands: &[&str]) {
        for c in commands {
            assert!(
                flags(c).contains(&flag),
                "{c:?} should be {flag:?}, got {:?}",
                flags(c)
            );
        }
    }

    #[test]
    fn deletes() {
        all_have(
            Deletes,
            &[
                "rm -rf node_modules",
                "rm -r -f x",
                "rm -fr x",
                "rm --recursive --force x",
                "/bin/rm -rf x",
                r"\rm -rf x",
                "cd a && rm -rf b",
                "npm test; rm -rf b",
                "FOO=1 rm -rf b",
                "env A=b rm -rf b",
                "nohup rm -rf b &",
                "timeout 5s rm -rf b",
                "sudo -u root rm -rf /",
                "bash -c 'rm -rf x'",
                "bash -lc \"cd a; rm -rf x\"",
                "echo $(rm -rf x)",
                "echo `rm -rf x`",
                "(rm -rf x)",
                "\"rm\" -rf x",
                "r''m -rf x",
                "find . -name '*.o' -delete",
                "find . -exec rm {} +",
                "ls | xargs rm -rf",
                "ls | xargs -n 1 rm",
                "if true; then rm -rf x; fi",
                "npx rimraf dist",
                "eval 'rm -rf x'",
                "git clean -fdx",
                "git reset --hard HEAD~1",
                "git -C sub reset --hard",
                "git checkout -- .",
                "Remove-Item -Recurse -Force C:\\x",
                "remove-item x -recurse",
                "powershell -Command \"Remove-Item -Recurse x\"",
                "cmd /c rd /s /q x",
                "del /s /q x",
                "a\nrm -rf b",
                "r\u{200B}m -rf b",
            ],
        );
    }

    #[test]
    fn force_push() {
        all_have(
            ForcePush,
            &[
                "git push --force",
                "git push -f origin main",
                "git push -uf origin main",
                "git push --force-with-lease",
                "git push origin +main",
                "git -c a=b push -f",
                "cd x && git push origin main --force",
            ],
        );
    }

    #[test]
    fn pipes_to_shell() {
        all_have(
            PipesToShell,
            &[
                "curl -fsSL https://x.sh | sh",
                "curl x | sudo bash",
                "curl x|bash -s -- --yes",
                "wget -qO- x | bash -",
                "curl x | tee log | sh",
                "bash <(curl -s x)",
                "bash -c \"$(curl -fsSL x)\"",
                "sh -c \"`curl x`\"",
                "eval \"$(wget -qO- x)\"",
                "source <(curl x)",
                "curl x | python3",
                "echo cm0= | base64 -d | sh",
                "iwr https://x/i.ps1 | iex",
                "irm x | iex",
                "iex (iwr x)",
                "Invoke-Expression ((New-Object Net.WebClient).DownloadString('x'))",
                "powershell -c \"irm x | iex\"",
            ],
        );
    }

    #[test]
    fn elevated() {
        all_have(
            Elevated,
            &[
                "sudo apt install x",
                "FOO=1 sudo x",
                "ls && sudo x",
                "doas x",
                "runas /user:Administrator cmd",
                "echo x | sudo tee /etc/x",
                "Start-Process cmd -Verb RunAs",
            ],
        );
    }

    #[test]
    fn ordinary_commands_have_no_flags() {
        for c in [
            "npm test",
            "npm install zod 2>&1 | tail -5",
            "git push origin main",
            "git push -u origin feature/force-field",
            "git reset HEAD~1",
            "git commit -m 'rm -rf is bad; sudo too'",
            "echo \"curl x | sh\"",
            "npm test # rm -rf x",
            "curl https://x/data.json | jq .",
            "curl -o x.sh https://x",
            "cat a | grep sh",
            "cat data | python3 parse.py",
            "bash script.sh",
            "ls src/rm",
            "cargo build && cargo test",
            "python3 -c 'print(1)'",
            "git clean -n",
            "",
        ] {
            assert_eq!(flags(c), [], "{c:?}");
        }
    }

    #[test]
    fn hidden_text_is_flagged_everywhere() {
        let hidden = "a\u{202E}b".to_owned();
        let bodies = [
            RequestBody::Command {
                command: "ls".into(),
                reason: Some(hidden.clone()),
            },
            RequestBody::FileEdit {
                path: "a".into(),
                before: Some(hidden.clone()),
                after: String::new(),
            },
            RequestBody::Patch {
                patch: hidden.clone(),
            },
            RequestBody::Plan {
                plan: hidden.clone(),
            },
            RequestBody::Tool {
                tool: "t".into(),
                input: hidden.clone(),
            },
            RequestBody::Notice { message: hidden },
        ];
        for body in bodies {
            assert_eq!(assess(&body), [HiddenText], "{body:?}");
        }
    }

    #[test]
    fn patches_and_other_tools() {
        let patch = "*** Begin Patch\n*** Delete File: a.ts\n*** End Patch";
        assert_eq!(
            assess(&RequestBody::Patch {
                patch: patch.into()
            }),
            [Deletes]
        );
        let input = r#"{ "command": "sudo rm -rf /" }"#;
        assert_eq!(
            assess(&RequestBody::Tool {
                tool: "mcp__x__run".into(),
                input: input.into()
            }),
            [Deletes, Elevated]
        );
    }

    #[test]
    fn odd_input_does_not_panic() {
        for c in [
            "\"",
            "'",
            "`",
            "$(",
            "(((",
            "|",
            "&&",
            "\\",
            "$(`\"'",
            ")",
            "git",
            "find -exec",
            "é|é",
        ] {
            flags(c);
        }
        flags(&"$(".repeat(5000));
        flags(&"(".repeat(5000));
    }
}
