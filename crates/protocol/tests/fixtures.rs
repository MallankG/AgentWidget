//! Every fixture must parse and serialise back to the same JSON.
use aw_protocol::*;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

fn round_trip<T: DeserializeOwned + Serialize>(json: &str) {
    let original: Value = serde_json::from_str(json).unwrap();
    let typed: T = serde_json::from_str(json).unwrap();
    let back = serde_json::to_value(&typed).unwrap();
    // Compare numerically: 1 and 1.0 are the same JSON number to JavaScript.
    assert_eq!(normalise(back), normalise(original));
}

fn normalise(v: Value) -> Value {
    match v {
        Value::Number(n) => serde_json::json!(n.as_f64().unwrap()),
        Value::Array(a) => a.into_iter().map(normalise).collect(),
        Value::Object(o) => o.into_iter().map(|(k, v)| (k, normalise(v))).collect(),
        v => v,
    }
}

macro_rules! fixture {
    ($name:ident, $ty:ty, $file:literal) => {
        #[test]
        fn $name() {
            round_trip::<$ty>(include_str!(concat!("../../../fixtures/protocol/", $file)));
        }
    };
}

fixture!(snapshot, Snapshot, "snapshot.json");
fixture!(answers, Vec<Answer>, "answers.json");
fixture!(settings, Settings, "settings.json");
fixture!(client_messages, Vec<ClientMessage>, "client-messages.json");
fixture!(server_messages, Vec<ServerMessage>, "server-messages.json");
