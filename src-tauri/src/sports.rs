//! Shared TS/Rust fixture contract: explicit aliases, club normalization and exact status tokens.

use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

#[derive(Deserialize)]
struct Team {
    name: String,
    aliases: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawContract {
    teams: Vec<Team>,
    statuses: HashMap<String, Vec<String>>,
    club_form_words: Vec<String>,
    club_aliases: Vec<Vec<String>>,
}

struct Contract {
    team_aliases: HashMap<String, String>,
    statuses: HashMap<String, HashSet<String>>,
    #[allow(dead_code)]
    club_form_words: HashSet<String>,
    #[allow(dead_code)]
    club_aliases: HashMap<String, String>,
}

fn contract() -> &'static Contract {
    static VALUE: OnceLock<Contract> = OnceLock::new();
    VALUE.get_or_init(|| {
        let raw: RawContract =
            serde_json::from_str(include_str!("../../src/shared/sportsContracts.json"))
                .expect("sports contract must be valid");

        let mut team_aliases = HashMap::new();
        for team in &raw.teams {
            let canonical = name_key(&team.name);
            team_aliases
                .entry(canonical.clone())
                .or_insert_with(|| canonical.clone());
            for alias in &team.aliases {
                team_aliases
                    .entry(name_key(alias))
                    .or_insert_with(|| canonical.clone());
            }
        }

        let statuses = raw
            .statuses
            .into_iter()
            .map(|(state, aliases)| (state, aliases.into_iter().collect()))
            .collect();

        let club_form_words: HashSet<String> = raw.club_form_words.into_iter().collect();

        let mut club_aliases = HashMap::new();
        for group in &raw.club_aliases {
            if let Some((catalogue, others)) = group.split_first() {
                let target = strip_club_name(catalogue, &team_aliases, &club_form_words);
                for other in others {
                    let key = strip_club_name(other, &team_aliases, &club_form_words);
                    club_aliases.insert(key, target.clone());
                }
            }
        }

        Contract {
            team_aliases,
            statuses,
            club_form_words,
            club_aliases,
        }
    })
}

fn name_key(name: &str) -> String {
    name.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .map(|c| if c == 'ё' { 'е' } else { c })
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn canonical_name_with(name: &str, team_aliases: &HashMap<String, String>) -> String {
    let key = name_key(name);
    team_aliases.get(&key).cloned().unwrap_or(key)
}

fn canonical_name(name: &str) -> String {
    canonical_name_with(name, &contract().team_aliases)
}

fn strip_club_name(
    name: &str,
    team_aliases: &HashMap<String, String>,
    form_words: &HashSet<String>,
) -> String {
    let canonical = canonical_name_with(name, team_aliases);
    let words: Vec<&str> = canonical
        .split_whitespace()
        .filter(|word| !word.bytes().all(|b| b.is_ascii_digit()))
        .collect();
    let mut start = 0;
    let mut end = words.len();
    while end - start > 1 && form_words.contains(words[start]) {
        start += 1;
    }
    while end - start > 1 && form_words.contains(words[end - 1]) {
        end -= 1;
    }
    if start >= end {
        canonical
    } else {
        words[start..end].join(" ")
    }
}

/// Normalizes a football club name using the shared `sportsContracts.json` rules
/// (diacritics, numeric club tokens, legal form prefixes/suffixes, and explicit club aliases).
/// Kept public in `sports` so Rust matchers can reuse the exact same key as TS `clubKey()`.
#[allow(dead_code)]
pub fn club_key(name: &str) -> String {
    let c = contract();
    let key = strip_club_name(name, &c.team_aliases, &c.club_form_words);
    c.club_aliases.get(&key).cloned().unwrap_or(key)
}

pub fn favorite_name(team: &str, favorites: &[String]) -> bool {
    let key = canonical_name(team);
    !key.is_empty() && favorites.iter().any(|name| canonical_name(name) == key)
}

pub fn status(values: &[&str]) -> &'static str {
    let keys: Vec<String> = values
        .iter()
        .map(|v| {
            v.to_ascii_lowercase()
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .collect()
        })
        .collect();
    for state in ["finished", "cancelled", "postponed", "live", "scheduled"] {
        if let Some(aliases) = contract().statuses.get(state) {
            if keys.iter().any(|key| aliases.contains(key)) {
                return state;
            }
        }
    }
    "unknown"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_favorite_alias_cases_match() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/sportsContracts.json")).unwrap();
        for case in value["favoriteCases"].as_array().unwrap() {
            assert_eq!(
                favorite_name(
                    case["team"].as_str().unwrap(),
                    &[case["favorite"].as_str().unwrap().into()]
                ),
                case["matches"].as_bool().unwrap(),
                "{case}"
            );
        }
    }

    #[test]
    fn shared_status_cases_match() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/sportsContracts.json")).unwrap();
        for case in value["statusCases"].as_array().unwrap() {
            assert_eq!(
                status(&[
                    case["status"].as_str().unwrap(),
                    case["text"].as_str().unwrap()
                ]),
                case["expected"].as_str().unwrap(),
                "{case}"
            );
        }
    }

    #[test]
    fn shared_club_key_cases_match() {
        let value: serde_json::Value =
            serde_json::from_str(include_str!("../../src/shared/sportsContracts.json")).unwrap();
        for case in value["clubKeyCases"].as_array().unwrap() {
            assert_eq!(
                club_key(case["input"].as_str().unwrap()),
                case["expected"].as_str().unwrap(),
                "{case}"
            );
        }
    }
}
