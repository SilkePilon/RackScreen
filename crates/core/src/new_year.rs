//! When it is New Year's Eve: the local clock against the turn of the year.

const DAY: f64 = 86_400.0;

/// Days from 1970-01-01 to January 1 of `year`.
fn days_before(year: i32) -> i64 {
    let y = year as i64 - 1;
    // days before this year in the proleptic Gregorian calendar
    y * 365 + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) - 719_162
}

/// The year of a local time in seconds since the epoch.
fn year_of(local: f64) -> i32 {
    let day = (local / DAY).floor() as i64;
    let mut year = 1970 + day.div_euclid(366) as i32;
    while days_before(year + 1) <= day {
        year += 1;
    }
    year
}

/// The turn of the year that matters at `local` seconds since the epoch, and
/// the seconds since it, below 0 while it is to come: the last one for
/// `after` seconds, then the next.
pub fn moment(local: f64, after: f64) -> (i32, f64) {
    let year = year_of(local);
    let since = |y: i32| local - days_before(y) as f64 * DAY;
    if since(year) < after {
        (year, since(year))
    } else {
        (year + 1, since(year + 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2027-01-01 00:00 on the local clock.
    const NEW_YEAR_2027: f64 = 1_798_761_600.0;

    #[test]
    fn it_counts_down_to_the_next_year_and_then_since_it() {
        assert_eq!(moment(NEW_YEAR_2027 - 60.0, 300.0), (2027, -60.0));
        assert_eq!(moment(NEW_YEAR_2027 - 0.25, 300.0), (2027, -0.25));
        assert_eq!(moment(NEW_YEAR_2027, 300.0), (2027, 0.0));
        assert_eq!(moment(NEW_YEAR_2027 + 299.0, 300.0), (2027, 299.0));
        assert_eq!(
            moment(NEW_YEAR_2027 + 300.0, 300.0),
            (2028, 300.0 - 365.0 * DAY)
        );
    }

    #[test]
    fn leap_years_count() {
        // 2028 has 366 days
        let y2028 = NEW_YEAR_2027 + 365.0 * DAY;
        assert_eq!(moment(y2028 + 1000.0, 300.0), (2029, 1000.0 - 366.0 * DAY));
        assert_eq!(moment(0.0, 300.0), (1970, 0.0));
        assert_eq!(moment(951_782_400.0, 300.0).0, 2001, "29 February 2000");
    }
}
