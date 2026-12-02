//! Локализованные русские названия этапов Формулы 1 для уведомлений,
//! трея и центра событий. Общий контракт с TS: `src/shared/f1Contracts.json`.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Deserialize)]
struct F1Contract {
    races: HashMap<String, (String, String)>,
}

fn titles() -> &'static HashMap<String, String> {
    static VALUE: OnceLock<HashMap<String, String>> = OnceLock::new();
    VALUE.get_or_init(|| {
        let contract: F1Contract =
            serde_json::from_str(include_str!("../../src/shared/f1Contracts.json"))
                .expect("f1 contract must be valid");
        contract
            .races
            .into_iter()
            .map(|(name, (title, _country))| (name, title))
            .collect()
    })
}

pub fn grand_prix_title(race_name: &str) -> &str {
    let trimmed = race_name.trim();
    if trimmed.is_empty() {
        return "Гран-при";
    }
    titles().get(trimmed).map(String::as_str).unwrap_or(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_known_jolpica_names_and_keeps_russian_or_unknown() {
        assert_eq!(grand_prix_title("Monaco Grand Prix"), "Гран-при Монако");
        assert_eq!(
            grand_prix_title("São Paulo Grand Prix"),
            "Гран-при Сан-Паулу"
        );
        assert_eq!(
            grand_prix_title("Abu Dhabi Grand Prix"),
            "Гран-при Абу-Даби"
        );
        assert_eq!(grand_prix_title("Гран-при Бразилии"), "Гран-при Бразилии");
        assert_eq!(grand_prix_title("   "), "Гран-при");
        assert_eq!(grand_prix_title("Custom Prix"), "Custom Prix");
    }

    #[test]
    fn shared_f1_title_cases_match() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/f1Contracts.json")).unwrap();
        for case in value["titleCases"].as_array().unwrap() {
            assert_eq!(
                grand_prix_title(case["input"].as_str().unwrap()),
                case["expected"].as_str().unwrap(),
                "{case}"
            );
        }
        for (race_name, entry) in value["races"].as_object().unwrap() {
            let expected = entry.as_array().unwrap()[0].as_str().unwrap();
            assert_eq!(grand_prix_title(race_name), expected, "{race_name}");
        }
    }
}
