//! Локализованные русские названия этапов Формулы 1 для уведомлений,
//! трея и центра событий. Таблица синхронизирована с `src/features/f1/calendarModel.ts`.

pub fn grand_prix_title(race_name: &str) -> &str {
    let trimmed = race_name.trim();
    if trimmed.is_empty() {
        return "Гран-при";
    }
    match trimmed {
        "Australian Grand Prix" => "Гран-при Австралии",
        "Chinese Grand Prix" => "Гран-при Китая",
        "Japanese Grand Prix" => "Гран-при Японии",
        "Bahrain Grand Prix" => "Гран-при Бахрейна",
        "Saudi Arabian Grand Prix" => "Гран-при Саудовской Аравии",
        "Miami Grand Prix" => "Гран-при Майами",
        "Canadian Grand Prix" => "Гран-при Канады",
        "Monaco Grand Prix" => "Гран-при Монако",
        "Spanish Grand Prix" => "Гран-при Испании",
        "Barcelona Grand Prix" => "Гран-при Барселоны",
        "Madrid Grand Prix" => "Гран-при Мадрида",
        "Austrian Grand Prix" => "Гран-при Австрии",
        "British Grand Prix" => "Гран-при Великобритании",
        "Belgian Grand Prix" => "Гран-при Бельгии",
        "Hungarian Grand Prix" => "Гран-при Венгрии",
        "Dutch Grand Prix" => "Гран-при Нидерландов",
        "Italian Grand Prix" => "Гран-при Италии",
        "Azerbaijan Grand Prix" => "Гран-при Азербайджана",
        "Singapore Grand Prix" => "Гран-при Сингапура",
        "United States Grand Prix" => "Гран-при США",
        "Mexico City Grand Prix" => "Гран-при Мехико",
        "Mexican Grand Prix" => "Гран-при Мексики",
        "São Paulo Grand Prix" | "Sao Paulo Grand Prix" => "Гран-при Сан-Паулу",
        "Brazilian Grand Prix" => "Гран-при Бразилии",
        "Las Vegas Grand Prix" => "Гран-при Лас-Вегаса",
        "Qatar Grand Prix" => "Гран-при Катара",
        "Abu Dhabi Grand Prix" => "Гран-при Абу-Даби",
        "Emilia Romagna Grand Prix" => "Гран-при Эмилии-Романьи",
        other => other,
    }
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
}
