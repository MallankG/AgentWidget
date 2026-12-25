use super::*;
use AgentKind::*;

/// Payloads below are the documentation's own examples, with paths filled in.
fn claude(event: &str, extra: Value) -> Value {
    let mut base = json!({
        "session_id": "abc123",
        "prompt_id": "550e8400-e29b-41d4-a716-446655440000",
        "transcript_path": "/Users/me/.claude/projects/x/00893aaf.jsonl",
        "cwd": "/Users/me/code/wayfare",
        "permission_mode": "default",
        "hook_event_name": event,
    });
    let map = base.as_object_mut().unwrap();
    for (k, v) in extra.as_object().unwrap() {
        map.insert(k.clone(), v.clone());
    }
    base
}

fn phase(agent: AgentKind, event: Value) -> Phase {
    read_event(agent, &event).unwrap().phase
}

fn ask(agent: AgentKind, name: &str, input: Value) -> Answerable {
    let event = claude(
        "PermissionRequest",
        json!({ "tool_name": name, "tool_input": input }),
    );
    let update = read_event(agent, &event).unwrap();
    assert_eq!(update.phase, Phase::Ask);
    Answerable::new(agent, update.tool.unwrap())
}

fn decision(ask: &Answerable, answer: Answer) -> Value {
    let out = ask.stdout(&answer).unwrap().unwrap();
    assert_eq!(
        out["hookSpecificOutput"]["hookEventName"],
        "PermissionRequest"
    );
    assert_eq!(out.as_object().unwrap().len(), 1);
    out["hookSpecificOutput"]["decision"].clone()
}

#[test]
fn claude_status_events() {
    let bash = json!({ "tool_name": "Bash", "tool_input": { "command": "npm test", "description": "Run test suite" }, "tool_use_id": "toolu_01" });
    let cases = [
        (
            "SessionStart",
            json!({ "source": "startup", "model": "claude-opus-5" }),
            Phase::Start,
        ),
        ("SessionStart", json!({ "source": "compact" }), Phase::Alive),
        ("UserPromptSubmit", json!({ "prompt": "hi" }), Phase::Prompt),
        ("PreToolUse", bash.clone(), Phase::ToolStart),
        ("PostToolUse", bash.clone(), Phase::ToolEnd),
        (
            "PostToolUseFailure",
            json!({ "tool_name": "Bash", "tool_input": {}, "error": "Exit code 1", "is_interrupt": false }),
            Phase::ToolEnd,
        ),
        (
            "Stop",
            json!({ "stop_hook_active": false, "background_tasks": [] }),
            Phase::Done,
        ),
        (
            "StopFailure",
            json!({ "error": "rate_limit", "error_details": "429" }),
            Phase::Failed,
        ),
        (
            "Interrupt",
            json!({ "source": "user", "reason": "stop" }),
            Phase::Interrupted,
        ),
        (
            "SubagentStart",
            json!({ "agent_id": "a1", "agent_type": "Explore" }),
            Phase::Alive,
        ),
        (
            "SubagentStop",
            json!({ "agent_id": "a1", "agent_type": "Explore" }),
            Phase::SubagentEnd,
        ),
        ("SessionEnd", json!({ "reason": "other" }), Phase::End),
        (
            "Notification",
            json!({ "message": "Claude needs your permission", "notification_type": "permission_prompt" }),
            Phase::Attention("Claude needs your permission".into()),
        ),
        (
            "Notification",
            json!({ "message": "Waiting", "notification_type": "idle_prompt" }),
            Phase::Alive,
        ),
        ("SomethingNew", json!({ "anything": [1, 2] }), Phase::Alive),
    ];
    for (event, extra, expected) in cases {
        assert_eq!(phase(ClaudeCode, claude(event, extra)), expected, "{event}");
    }
    let update = read_event(ClaudeCode, &claude("PreToolUse", bash)).unwrap();
    assert_eq!(update.session, "abc123");
    assert_eq!(update.step.as_deref(), Some("Running npm test"));
    assert_eq!(update.cwd.as_deref(), Some("/Users/me/code/wayfare"));
    let failed = read_event(
        ClaudeCode,
        &claude("StopFailure", json!({ "error": "rate_limit" })),
    );
    assert_eq!(failed.unwrap().step.as_deref(), Some("Rate limit reached"));
}

#[test]
fn events_without_a_session_are_ignored() {
    for event in [
        json!({}),
        json!(null),
        json!([1]),
        json!("x"),
        json!({ "session_id": 4 }),
        json!({ "session_id": "" }),
    ] {
        assert_eq!(read_event(ClaudeCode, &event), None);
    }
    // Wrong types elsewhere are survivable.
    let odd =
        json!({ "session_id": "s", "hook_event_name": 7, "cwd": [], "tool_name": {}, "error": 1 });
    assert_eq!(read_event(ClaudeCode, &odd).unwrap().phase, Phase::Alive);
}

#[test]
fn codex_events() {
    let base = |event: &str| {
        json!({ "session_id": "thr_123", "transcript_path": null, "cwd": "/workspace",
        "hook_event_name": event, "model": "gpt-5", "turn_id": "t1", "permission_mode": "default" })
    };
    assert_eq!(phase(Codex, base("Stop")), Phase::Done);
    assert_eq!(phase(Codex, base("Interrupt")), Phase::Interrupted);
    assert_eq!(phase(Codex, base("PreModelRequest")), Phase::Alive);
    let mut end = base("SessionEnd");
    end["reason"] = json!("other");
    assert_eq!(phase(Codex, end), Phase::End);
}

#[test]
fn gemini_events() {
    let base = |event: &str, extra: Value| {
        let mut e = json!({ "session_id": "g1", "transcript_path": "/t.json", "cwd": "/w",
            "hook_event_name": event, "timestamp": "2026-12-24T10:00:00Z" });
        for (k, v) in extra.as_object().unwrap() {
            e[k] = v.clone();
        }
        e
    };
    assert_eq!(
        phase(GeminiCli, base("BeforeAgent", json!({ "prompt": "x" }))),
        Phase::Prompt
    );
    assert_eq!(phase(GeminiCli, base("AfterAgent", json!({}))), Phase::Done);
    let tool = base(
        "BeforeTool",
        json!({ "tool_name": "write_file", "tool_input": { "file_path": "/w/a.ts" } }),
    );
    let update = read_event(GeminiCli, &tool).unwrap();
    assert_eq!(update.step.as_deref(), Some("Writing a.ts"));
    let notice = base(
        "Notification",
        json!({ "notification_type": "ToolPermission", "message": "Tool needs permission", "details": {} }),
    );
    assert_eq!(
        phase(GeminiCli, notice),
        Phase::Attention("Tool needs permission".into())
    );
    // Gemini has no answerable request, whatever an event claims.
    let fake = base(
        "PermissionRequest",
        json!({ "tool_name": "Bash", "tool_input": {} }),
    );
    assert_eq!(phase(GeminiCli, fake), Phase::Alive);
}

#[test]
fn copilot_events_in_both_field_styles() {
    let notice = json!({ "sessionId": "c1", "timestamp": 1, "cwd": "/w", "hook_event_name": "Notification",
        "message": "Permission needed for bash", "notification_type": "permission_prompt" });
    assert_eq!(
        phase(CopilotCli, notice),
        Phase::Attention("Permission needed for bash".into())
    );
    let error = |recoverable: bool| {
        json!({ "hook_event_name": "ErrorOccurred", "session_id": "c1", "cwd": "/w",
        "error": { "message": "boom", "name": "E" }, "error_context": "model_call", "recoverable": recoverable })
    };
    assert_eq!(phase(CopilotCli, error(true)), Phase::Alive);
    let update = read_event(CopilotCli, &error(false)).unwrap();
    assert_eq!(
        (update.phase, update.step.as_deref()),
        (Phase::Failed, Some("Error: boom"))
    );
}

#[test]
fn steps_are_short_and_human() {
    let step = |name: &str, input: Value| {
        step_for(&ToolCall {
            id: None,
            name: name.into(),
            input,
        })
    };
    assert_eq!(
        step("Edit", json!({ "file_path": "/a/auth.ts" })),
        "Editing auth.ts"
    );
    assert_eq!(
        step("Edit", json!({ "file_path": "C:\\a\\auth.ts" })),
        "Editing auth.ts"
    );
    assert_eq!(
        step("Bash", json!({ "command": "\n npm test\nls" })),
        "Running npm test"
    );
    assert_eq!(step("Bash", json!({})), "Running a command");
    assert_eq!(
        step("mcp__github__get_issue", json!({})),
        "Using get_issue (github)"
    );
    assert_eq!(step("Newtool", json!(null)), "Using Newtool");
    let patch = "*** Begin Patch\n*** Update File: src/a.rs\n@@\n*** End Patch";
    assert_eq!(
        step("apply_patch", json!({ "command": patch })),
        "Editing a.rs"
    );
    let long = step("Bash", json!({ "command": "x".repeat(500) }));
    assert_eq!(long.chars().count(), STEP_CHARS);
    assert!(step("Bash", json!({ "command": "a\u{202E}b" })).contains("⟦U+202E⟧"));
}

#[test]
fn claude_command_allow_and_deny() {
    let ask = ask(
        ClaudeCode,
        "Bash",
        json!({ "command": "rm -rf node_modules", "description": "Remove node_modules directory" }),
    );
    assert_eq!(
        ask.body,
        RequestBody::Command {
            command: "rm -rf node_modules".into(),
            reason: Some("Remove node_modules directory".into())
        }
    );
    assert_eq!(
        decision(&ask, Answer::AllowOnce),
        json!({ "behavior": "allow" })
    );
    let note = Answer::Deny {
        note: Some("use pnpm".into()),
    };
    assert_eq!(
        decision(&ask, note),
        json!({ "behavior": "deny", "message": "use pnpm" })
    );
    let blank = Answer::Deny {
        note: Some("  ".into()),
    };
    assert_eq!(
        decision(&ask, blank),
        json!({ "behavior": "deny", "message": DEFAULT_DENY })
    );
    assert_eq!(ask.stdout(&Answer::AnswerInApp), Ok(None));
    assert!(ask.stdout(&Answer::Questions { answers: vec![] }).is_err());
}

#[test]
fn claude_file_changes() {
    let write = ask(
        ClaudeCode,
        "Write",
        json!({ "file_path": "/a.ts", "content": "x" }),
    );
    assert_eq!(
        write.body,
        RequestBody::FileEdit {
            path: "/a.ts".into(),
            before: None,
            after: "x".into()
        }
    );
    let edit =
        json!({ "file_path": "/a.ts", "old_string": "a", "new_string": "b", "replace_all": false });
    assert_eq!(
        ask(ClaudeCode, "Edit", edit).body,
        RequestBody::FileEdit {
            path: "/a.ts".into(),
            before: Some("a".into()),
            after: "b".into()
        }
    );
    // Wider than it looks, so the user must see the flag.
    let all =
        json!({ "file_path": "/a.ts", "old_string": "a", "new_string": "b", "replace_all": true });
    let RequestBody::Tool { input, .. } = ask(ClaudeCode, "Edit", all).body else {
        panic!()
    };
    assert!(input.contains("\"replace_all\": true"));
    let outside = json!({ "command": "ls", "dangerouslyDisableSandbox": true });
    let RequestBody::Command { reason, .. } = ask(ClaudeCode, "Bash", outside).body else {
        panic!()
    };
    assert_eq!(reason.as_deref(), Some("Runs outside the sandbox."));
}

#[test]
fn unknown_or_malformed_tools_show_raw_json() {
    let mcp = ask(
        ClaudeCode,
        "mcp__github__merge",
        json!({ "pr": 4, "title": "é" }),
    );
    assert_eq!(
        mcp.body,
        RequestBody::Tool {
            tool: "mcp__github__merge".into(),
            input: "{\n  \"pr\": 4,\n  \"title\": \"é\"\n}".into()
        }
    );
    assert_eq!(
        decision(&mcp, Answer::AllowOnce),
        json!({ "behavior": "allow" })
    );
    let odd = ask(ClaudeCode, "Bash", json!({ "command": ["ls"] }));
    assert!(matches!(odd.body, RequestBody::Tool { .. }));
}

fn questions() -> Value {
    json!({ "questions": [
        { "question": "Which framework?", "header": "Framework", "multiSelect": false,
          "options": [{ "label": "React", "description": "Component library" }, { "label": "Vue" }] },
        { "question": "Which extras?", "header": "Extras", "multiSelect": true,
          "options": [{ "label": "Lint" }, { "label": "Tests" }] },
    ]})
}

fn qa(question: &str, answers: &[&str]) -> QuestionAnswer {
    QuestionAnswer {
        question: question.into(),
        answers: answers.iter().map(|a| a.to_string()).collect(),
    }
}

#[test]
fn claude_questions() {
    let ask = ask(ClaudeCode, "AskUserQuestion", questions());
    let can = ask.capabilities();
    assert_eq!(
        (
            can.approve,
            can.deny,
            can.deny_with_note,
            can.answer_questions
        ),
        (false, true, true, true)
    );
    assert!(ask.stdout(&Answer::AllowOnce).is_err());

    let answers = vec![
        qa("Which framework?", &["React"]),
        qa("Which extras?", &["Lint", "Tests"]),
    ];
    let decision = decision(&ask, Answer::Questions { answers });
    let mut expected = questions();
    expected["answers"] = json!({ "Which framework?": "React", "Which extras?": "Lint, Tests" });
    assert_eq!(
        decision,
        json!({ "behavior": "allow", "updatedInput": expected })
    );

    for bad in [
        vec![qa("Which framework?", &["React"])],
        vec![
            qa("Which framework?", &["React", "Vue"]),
            qa("Which extras?", &["Lint"]),
        ],
        vec![
            qa("Which framework?", &[" "]),
            qa("Which extras?", &["Lint"]),
        ],
        vec![
            qa("Which framework?", &["React"]),
            qa("Which extras?", &["Lint"]),
            qa("Another?", &["x"]),
        ],
    ] {
        assert!(ask.stdout(&Answer::Questions { answers: bad }).is_err());
    }
    let free = vec![
        qa("Which framework?", &["Svelte, please"]),
        qa("Which extras?", &["none"]),
    ];
    assert!(ask.stdout(&Answer::Questions { answers: free }).is_ok());
}

#[test]
fn answers_map_back_to_the_original_hidden_text() {
    let input = json!({ "questions": [{ "question": "A\u{200B}?", "options": [{ "label": "x\u{202E}" }] }] });
    let ask = ask(ClaudeCode, "AskUserQuestion", input);
    let RequestBody::Questions { questions } = shown(&ask.body) else {
        panic!()
    };
    assert_eq!(questions[0].question, "A⟦U+200B⟧?");
    let answers = vec![qa(
        &questions[0].question,
        &[&questions[0].options[0].label],
    )];
    let out = decision(&ask, Answer::Questions { answers });
    assert_eq!(
        out["updatedInput"]["answers"],
        json!({ "A\u{200B}?": "x\u{202E}" })
    );
}

/// The user could not tell these apart, or we could not tell the answers apart.
#[test]
fn questions_that_look_equal_cannot_be_answered() {
    let q = |text: &str, labels: [&str; 2]| json!({ "question": text, "options": labels.map(|l| json!({ "label": l })) });
    for input in [
        json!([q("Sure?", ["Yes", "No"]), q("Sure?", ["Yes", "No"])]),
        json!([
            q("Sure\u{200B}?", ["Yes", "No"]),
            q("Sure⟦U+200B⟧?", ["Yes", "No"])
        ]),
        json!([q("Sure?", ["Yes", "Yes"])]),
        json!([q("Sure?", ["Yes\u{200B}", "Yes⟦U+200B⟧"])]),
    ] {
        let ask = ask(ClaudeCode, "AskUserQuestion", json!({ "questions": input }));
        assert!(matches!(ask.shown, RequestBody::Tool { .. }), "{input}");
        let can = ask.capabilities();
        assert!(!can.approve && !can.answer_questions && can.deny);
    }
}

#[test]
fn unknown_fields_are_never_hidden() {
    let known = [
        ("Bash", json!({ "command": "ls" })),
        ("Write", json!({ "file_path": "/a", "content": "x" })),
        (
            "Edit",
            json!({ "file_path": "/a", "old_string": "x", "new_string": "y" }),
        ),
        ("AskUserQuestion", questions()),
        ("ExitPlanMode", json!({ "plan": "tidy" })),
        ("apply_patch", json!({ "command": "*** Begin Patch" })),
    ];
    for (tool, input) in known {
        let agent = if tool == "apply_patch" {
            Codex
        } else {
            ClaudeCode
        };
        for value in [json!("odd-value"), json!({ "a": ["odd-value"] })] {
            let mut input = input.clone();
            input["new_key"] = value;
            let shown = serde_json::to_string(&ask(agent, tool, input).shown).unwrap();
            assert!(
                shown.contains("new_key") && shown.contains("odd-value"),
                "{shown}"
            );
        }
        // A known key of an unexpected type.
        if tool == "Bash" {
            let input = json!({ "command": "ls", "description": ["odd-value"] });
            let shown = serde_json::to_string(&ask(agent, tool, input).shown).unwrap();
            assert!(shown.contains("odd-value"), "{shown}");
        }
    }
    for path in ["question", "option"] {
        let mut input = questions();
        let question = &mut input["questions"][0];
        match path {
            "question" => question["new_key"] = json!(1),
            _ => question["options"][0]["new_key"] = json!(1),
        }
        let ask = ask(ClaudeCode, "AskUserQuestion", input);
        assert!(matches!(ask.shown, RequestBody::Tool { .. }), "{path}");
    }
}

#[test]
fn command_options_are_listed_with_the_reason() {
    let reason = |agent, input| match ask(agent, "Bash", input).shown {
        RequestBody::Command { reason, .. } => reason.unwrap_or_default(),
        other => panic!("{other:?}"),
    };
    let input = json!({ "command": "ls", "description": "List", "run_in_background": true,
        "timeout": 5000, "dangerouslyDisableSandbox": true });
    assert_eq!(
        reason(ClaudeCode, input),
        "List\nRuns in the background.\ntimeout: 5000\nRuns outside the sandbox."
    );
    let input =
        json!({ "command": "ls", "run_in_background": false, "dangerouslyDisableSandbox": false });
    assert_eq!(reason(ClaudeCode, input), "");
    let input = json!({ "command": "ls", "sandbox_permissions": "with_additional_permissions",
        "additional_permissions": { "network": { "enabled": true } } });
    assert_eq!(
        reason(Codex, input),
        "Sandbox permission: with_additional_permissions\n\
         additional_permissions: {\"network\":{\"enabled\":true}}"
    );
}

#[test]
fn plans_and_previews_show_everything() {
    let input = json!({ "plan": "# Tidy", "planFilePath": "/p.md",
        "allowedPrompts": [{ "tool": "Bash", "prompt": "run anything" }] });
    let RequestBody::Plan { plan } = ask(ClaudeCode, "ExitPlanMode", input).shown else {
        panic!()
    };
    assert_eq!(
        plan,
        "# Tidy\n\nAlso in this request:\n\
         allowedPrompts: [{\"tool\":\"Bash\",\"prompt\":\"run anything\"}]"
    );
    let mut input = questions();
    input["questions"][0]["options"][0]["preview"] = json!("<App/>");
    input["questions"][0]["options"][1]["preview"] = json!("<template>");
    let RequestBody::Questions { questions } = ask(ClaudeCode, "AskUserQuestion", input).shown
    else {
        panic!()
    };
    let description = |i: usize| questions[0].options[i].description.clone().unwrap();
    assert_eq!(description(0), "Component library\n<App/>");
    assert_eq!(description(1), "<template>");
}

#[test]
fn browsers_get_steps_without_details() {
    let step = |name: &str, input: Value| {
        let tool = ToolCall {
            id: None,
            name: name.into(),
            input,
        };
        generic_step(&step_for(&tool))
    };
    assert_eq!(
        step("Bash", json!({ "command": "curl -H SECRET" })),
        Some("Running a command")
    );
    assert_eq!(step("Bash", json!({})), Some("Running a command"));
    assert_eq!(
        step("Edit", json!({ "file_path": "/w/SECRET" })),
        Some("Editing a file")
    );
    assert_eq!(
        step("Write", json!({ "file_path": "/w/SECRET" })),
        Some("Writing a file")
    );
    assert_eq!(
        step("Read", json!({ "file_path": "/w/SECRET" })),
        Some("Reading a file")
    );
    assert_eq!(step("mcp__SECRET__x", json!({})), Some("Using a tool"));
    assert_eq!(step("Glob", json!({})), Some("Searching files"));
    assert_eq!(generic_step("Error: SECRET"), Some("Turn failed"));
    assert_eq!(
        generic_step("Waiting for approval"),
        Some("Waiting for approval")
    );
    assert_eq!(generic_step("SECRET"), None);
}

#[test]
fn malformed_questions_cannot_be_approved() {
    let ask = ask(ClaudeCode, "AskUserQuestion", json!({ "questions": [] }));
    let can = ask.capabilities();
    assert!(!can.approve && !can.answer_questions && can.deny);
    assert!(ask.stdout(&Answer::AllowOnce).is_err());
}

#[test]
fn claude_plan_sends_its_input_back() {
    let input = json!({ "plan": "## Refactor auth\n1. Extract", "planFilePath": "/p/refactor.md" });
    let ask = ask(ClaudeCode, "ExitPlanMode", input.clone());
    assert_eq!(
        ask.body,
        RequestBody::Plan {
            plan: "## Refactor auth\n1. Extract".into()
        }
    );
    assert_eq!(
        decision(&ask, Answer::AllowOnce),
        json!({ "behavior": "allow", "updatedInput": input })
    );
}

#[test]
fn codex_never_gets_reserved_fields() {
    let tools = [
        (
            "Bash",
            json!({ "command": "cargo publish", "description": "needs network" }),
        ),
        (
            "apply_patch",
            json!({ "command": "*** Begin Patch\n*** End Patch" }),
        ),
        ("mcp__fs__read", json!({ "path": "/x" })),
        ("ExitPlanMode", json!({ "plan": "x" })),
        ("AskUserQuestion", questions()),
    ];
    for (name, input) in tools {
        let ask = ask(Codex, name, input);
        assert!(!ask.capabilities().answer_questions);
        for answer in [
            Answer::AllowOnce,
            Answer::Deny { note: None },
            Answer::Questions { answers: vec![] },
        ] {
            let Ok(Some(out)) = ask.stdout(&answer) else {
                continue;
            };
            let decision = out["hookSpecificOutput"]["decision"].as_object().unwrap();
            assert!(decision
                .keys()
                .all(|k| matches!(k.as_str(), "behavior" | "message")));
        }
    }
    let patch = ask(
        Codex,
        "apply_patch",
        json!({ "command": "*** Begin Patch\n*** End Patch" }),
    );
    assert_eq!(
        patch.body,
        RequestBody::Patch {
            patch: "*** Begin Patch\n*** End Patch".into()
        }
    );
}

#[test]
fn codex_escalation_is_shown() {
    let ask = ask(
        Codex,
        "Bash",
        json!({ "command": "ls", "description": "needs network", "sandbox_permissions": "require_escalated" }),
    );
    let RequestBody::Command { reason, .. } = ask.body else {
        panic!()
    };
    assert_eq!(
        reason.as_deref(),
        Some("needs network\nSandbox permission: require_escalated")
    );
}

#[test]
fn same_call_matching() {
    let call = |name: &str, input: Value| ToolCall {
        id: None,
        name: name.into(),
        input,
    };
    let asked = call(
        "Bash",
        json!({ "command": "ls", "description": "needs network" }),
    );
    assert!(asked.same_call(&call("Bash", json!({ "command": "ls" }))));
    assert!(!asked.same_call(&call("Bash", json!({ "command": "ls -a" }))));
    assert!(!asked.same_call(&call("Other", json!({ "command": "ls" }))));
    let edit = call("Edit", json!({ "file_path": "/a", "old_string": "x" }));
    assert!(!edit.same_call(&call(
        "Edit",
        json!({ "file_path": "/b", "old_string": "x" })
    )));
    let question = call("AskUserQuestion", questions());
    let mut answered = questions();
    answered["answers"] = json!({});
    assert!(question.same_call(&call("AskUserQuestion", answered)));
}

#[test]
fn long_bodies_are_never_cut() {
    let command = "echo 1\n".repeat(200_000);
    let ask = ask(ClaudeCode, "Bash", json!({ "command": command }));
    assert_eq!(
        shown(&ask.body),
        RequestBody::Command {
            command,
            reason: None
        }
    );
}
